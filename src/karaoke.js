// Karaoke (como Apple Music Sing): separa la voz de la música de una canción con Demucs, una sola vez, y lo guarda.
// Las apps tocan a la vez instrumental.m4a y voz.m4a, y la barrita del micrófono baja o sube el volumen de la voz.
//
// - Se separa a pedido (la primera vez que alguien toca el micrófono en esa canción) o de noche, para los álbumes
//   que el administrador marca (de 1 a 6 a. m., para no gastar el procesador de día).
// - Va de una canción a la vez, en prioridad baja, y espera mientras TicoVibes convierte una película.
// - Necesita lo que deja scripts/windows/instalar-karaoke.ps1: Python con Demucs en data/karaoke/python y el
//   modelo en data/karaoke/hf. Sin eso, las apps no muestran el micrófono.
// - Lo separado queda en data/karaoke/stems/<id>/. Si la canción cambia (otro tamaño o fecha), se vuelve a separar.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { JsonStore } = require('./store');

const VERSION = 1;
const FILES = ['instrumental', 'voz'];
const SCRIPT = path.join(__dirname, '..', 'scripts', 'karaoke', 'separar.py');
// Cuánto tarda, en segundos por segundo de canción, antes de tener una medida propia
// (medido en server-ticovibes, i5-8500 con 5 hilos: canción de 3:49 en 3:02).
const DEFAULT_RATIO = 0.8;
const NIGHT_FROM = 1; const NIGHT_TO = 6; // horas del server

class Karaoke {
  constructor({ dataDir, ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg', python = process.env.TICOVIBES_KARAOKE_PYTHON,
    model = process.env.TICOVIBES_KARAOKE_MODELO, isNight = null } = {}) {
    this.dir = path.join(dataDir, 'karaoke');
    this.stemsDir = path.join(this.dir, 'stems');
    this.store = new JsonStore(path.join(dataDir, 'karaoke.json'));
    this.ffmpeg = ffmpeg;
    this.pythonOverride = python || null;
    this.model = model || null; // solo para pruebas (p. ej. demucs_unittest); por defecto htdemucs
    this.isNight = isNight || (() => { const h = new Date().getHours(); return h >= NIGHT_FROM && h < NIGHT_TO; });
    this.blocked = () => false; // lo pone el server: convirtiendo video, preparando descargas…
    this.library = null;
    this.queue = []; // a pedido, en orden
    this.current = null; // { id, progress, startedAt, child }
    this.waiting = false;
    this.tool = undefined;
    this.checkedAt = 0;
    this.timer = null;
  }

  // ---------- ¿Está instalado? ----------
  detect() {
    this.checkedAt = Date.now();
    const py = this.pythonOverride || path.join(this.dir, 'python', process.platform === 'win32' ? 'python.exe' : 'bin/python3');
    const hasModel = !!this.model || fs.existsSync(path.join(this.dir, 'hf', 'hub', 'models--adefossez--HTDemucs'));
    const hasPy = this.pythonOverride ? true : fs.existsSync(py);
    this.tool = hasPy && hasModel && fs.existsSync(SCRIPT) ? { python: py } : null;
    return this.tool;
  }

  // Si no está, vuelve a mirar como mucho una vez por minuto: así, al correr el instalador, aparece sin reiniciar.
  get available() {
    if (this.tool === undefined || (!this.tool && Date.now() - this.checkedAt > 60000)) this.detect();
    return !!this.tool;
  }

  // ---------- Estado de una canción ----------
  record(id) { return (this.store.get('songs') || {})[id] || null; }
  setRecord(id, r) {
    const songs = { ...(this.store.get('songs') || {}) };
    if (r) songs[id] = r; else delete songs[id];
    this.store.set('songs', songs);
  }
  night() { return this.store.get('night') || []; }
  setNight(list) { this.store.set('night', [...new Set(list)]); }

  fresh(item, r) {
    return !!r && r.v === VERSION && r.size === item.size && r.mtime === item.mtime &&
      FILES.every((f) => fs.existsSync(this.file(item.id, f)));
  }

  file(id, name) { return path.join(this.stemsDir, id, `${name}.m4a`); }

  ratio() { return this.store.get('ratio') || DEFAULT_RATIO; }

  status(item) {
    const out = { available: this.available, state: 'none' };
    if (!item) return out;
    const r = this.record(item.id);
    if (this.fresh(item, r)) return { ...out, state: 'ready', duration: r.duration };
    const dur = item.duration || (r && r.duration) || 240;
    if (this.current && this.current.id === item.id) {
      const left = Math.max(5, Math.round(dur * this.ratio() * (1 - this.current.progress)));
      return { ...out, state: 'working', progress: Math.round(this.current.progress * 100) / 100, etaSec: left };
    }
    const pos = this.queue.indexOf(item.id);
    if (pos >= 0) {
      const ahead = (this.current ? 1 : 0) + pos;
      return { ...out, state: 'queued', position: ahead + 1, waiting: this.waiting,
        etaSec: Math.round((ahead + 1) * dur * this.ratio()) };
    }
    if (this.night().includes(item.id)) return { ...out, state: 'night' };
    if (r && r.error && r.size === item.size && r.mtime === item.mtime) return { ...out, state: 'error', error: r.error };
    return out;
  }

  // ---------- Pedir ----------
  // A pedido: pasa adelante de lo de la noche. Devuelve el estado.
  request(item) {
    if (!item || item.kind !== 'audio') return { available: this.available, state: 'none' };
    if (!this.available) return this.status(item);
    const r = this.record(item.id);
    if (this.fresh(item, r)) return this.status(item);
    if (r && r.error && r.size === item.size && r.mtime === item.mtime) this.setRecord(item.id, null); // reintentar
    if (!(this.current && this.current.id === item.id) && !this.queue.includes(item.id)) this.queue.push(item.id);
    this.kick();
    return this.status(item);
  }

  // De noche: el administrador marca canciones (un álbum entero, por ejemplo).
  addNight(items) {
    const ids = items.filter((it) => it && it.kind === 'audio' && !this.fresh(it, this.record(it.id))).map((it) => it.id);
    this.setNight([...this.night(), ...ids]);
    this.kick();
    return ids.length;
  }
  removeNight(ids) {
    const drop = new Set(ids);
    this.setNight(this.night().filter((id) => !drop.has(id)));
  }

  forget(id) {
    this.setRecord(id, null);
    fs.rmSync(path.join(this.stemsDir, id), { recursive: true, force: true });
  }

  summary(library = this.library) {
    const songs = this.store.get('songs') || {};
    let ready = 0; let bytes = 0;
    for (const [id, r] of Object.entries(songs)) {
      if (r.error) continue;
      ready++;
      for (const f of FILES) { try { bytes += fs.statSync(this.file(id, f)).size; } catch {} }
    }
    const cur = this.current && library && library.items.get(this.current.id);
    return {
      available: this.available, ready, bytes, queue: this.queue.length, night: this.night().length,
      nightHours: `${NIGHT_FROM}:00–${NIGHT_TO}:00`, waiting: this.waiting,
      current: cur ? { id: cur.id, title: cur.title, artist: cur.artist || null, progress: this.current.progress } : null,
      ratio: this.store.get('ratio') || null,
    };
  }

  // ---------- Trabajar ----------
  start(library) {
    this.library = library;
    if (!this.timer) { this.timer = setInterval(() => this.kick(), 60000); this.timer.unref(); }
    this.kick();
  }

  stop() {
    clearInterval(this.timer); this.timer = null;
    if (this.current && this.current.child) this.current.child.kill();
  }

  nextId() {
    while (this.queue.length) {
      const id = this.queue[0];
      const it = this.library && this.library.items.get(id);
      if (it && !this.fresh(it, this.record(id))) return id;
      this.queue.shift();
    }
    if (!this.isNight()) return null;
    for (const id of this.night()) {
      const it = this.library && this.library.items.get(id);
      if (it && !this.fresh(it, this.record(id))) return id;
      this.removeNight([id]); // ya está o ya no existe
    }
    return null;
  }

  kick() {
    if (this.current || !this.library || !this.available) return;
    const id = this.nextId();
    if (!id) { this.waiting = false; return; }
    if (this.blocked()) { this.waiting = true; setTimeout(() => this.kick(), 15000).unref(); return; }
    this.waiting = false;
    const item = this.library.items.get(id);
    this.current = { id, progress: 0, startedAt: Date.now(), child: null };
    this.separate(item)
      .then((info) => {
        const r = { v: VERSION, size: item.size, mtime: item.mtime, duration: info.duracion, seconds: info.segundos, at: Date.now() };
        this.setRecord(id, r);
        if (info.duracion > 30) { // promedio móvil de lo que tarda, para la cuenta regresiva de las apps
          const ratio = info.segundos / info.duracion;
          this.store.set('ratio', Math.round(((this.store.get('ratio') || ratio) * 0.7 + ratio * 0.3) * 1000) / 1000);
        }
        console.log(`[karaoke] ${item.artist ? `${item.artist} - ` : ''}${item.title}: listo en ${info.segundos} s (dura ${Math.round(info.duracion)} s)`);
      })
      .catch((err) => {
        this.setRecord(id, { v: VERSION, size: item.size, mtime: item.mtime, error: String(err.message || err).slice(0, 300), at: Date.now() });
        console.error(`[karaoke] ${item.title}: ${err.message}`);
      })
      .finally(() => {
        if (this.queue[0] === id) this.queue.shift();
        this.queue = this.queue.filter((x) => x !== id);
        this.removeNight([id]);
        this.current = null;
        setImmediate(() => this.kick());
      });
  }

  separate(item) {
    return new Promise((resolve, reject) => {
      const tmp = path.join(this.stemsDir, `${item.id}.tmp`);
      const dest = path.join(this.stemsDir, item.id);
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.mkdirSync(tmp, { recursive: true });
      const threads = Math.max(1, os.cpus().length - 1);
      const args = ['-I', SCRIPT, '--entrada', item.file, '--salida', tmp, '--hilos', String(threads), '--ffmpeg', this.ffmpeg];
      if (this.model) args.push('--modelo', this.model);
      const env = { ...process.env, HF_HOME: path.join(this.dir, 'hf'), HF_HUB_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1', PYTHONIOENCODING: 'utf-8' };
      const child = spawn(this.tool.python, args, { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      this.current.child = child;
      try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch {}
      let info = null; let error = null; let buf = ''; let errTail = '';
      const timer = setTimeout(() => { error = 'Tardó demasiado (más de 30 min)'; child.kill(); }, 30 * 60000);
      child.stdout.on('data', (d) => {
        buf += d.toString('utf8');
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          let m;
          if ((m = /^PROGRESO ([\d.]+)/.exec(line))) { if (this.current) this.current.progress = Math.min(0.99, Number(m[1]) || 0); }
          else if ((m = /^LISTO (.+)/.exec(line))) { try { info = JSON.parse(m[1]); } catch {} }
          else if ((m = /^ERROR (.+)/.exec(line))) error = m[1];
        }
      });
      child.stderr.on('data', (d) => { errTail = (errTail + d.toString('utf8')).slice(-600); });
      child.on('error', (e) => { error = error || `No se pudo abrir Python: ${e.message}`; });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0 && info && FILES.every((f) => fs.existsSync(path.join(tmp, `${f}.m4a`)))) {
          fs.rmSync(dest, { recursive: true, force: true });
          fs.renameSync(tmp, dest);
          return resolve(info);
        }
        fs.rmSync(tmp, { recursive: true, force: true });
        reject(new Error(error || `Demucs terminó con código ${code}${errTail ? `: ${errTail.trim().split('\n').pop()}` : ''}`));
      });
    });
  }
}

module.exports = { Karaoke, FILES };
