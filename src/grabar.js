// Grabar TV en vivo (como Channels DVR, en versión de casa): se programa la grabación de un canal con hora de
// inicio y de fin; a esa hora ffmpeg copia la señal tal cual llega (-c copy, sin convertir: casi no usa
// procesador) a la carpeta de grabaciones, que entra sola como biblioteca «Grabaciones de TV».
// Solo los canales que el administrador marcó como grabables y que tienen señal propia (.m3u8): lo que sale por
// YouTube no se puede grabar. Si la señal se corta, se reintenta y al final se juntan los pedazos.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { JsonStore } = require('./store');

const MAX_HOURS = 6;
const MAX_AT_ONCE = 3;
const MAX_RETRIES = 8;
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36';
const clip = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
function err(message, status = 400) { return Object.assign(new Error(message), { status }); }
// Nombre de archivo seguro en Windows.
const safe = (t) => String(t || '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90) || 'Grabación';
function crStamp(ms) {
  const d = new Date(ms - 6 * 3600000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}.${p(d.getUTCMinutes())}`;
}

class Grabador {
  constructor({ dataDir, tv, ffmpegPath, now = () => Date.now(), tickMs = 5000 } = {}) {
    this.dataDir = dataDir;
    this.tv = tv;
    this.store = new JsonStore(path.join(dataDir, 'grabaciones.json'));
    this.ffmpeg = ffmpegPath || process.env.FFMPEG_PATH || 'ffmpeg';
    this.now = now;
    this.tickMs = tickMs;
    this.procs = new Map(); // id -> proceso de ffmpeg
    this.onDone = () => {}; // lo pone el server: agrega la biblioteca y la escanea
    this.timer = null;
    // Lo que estaba grabando cuando el server se apagó: sigue (con otro pedazo) si todavía no terminó.
    for (const r of this.list()) if (r.status === 'grabando') this.patch(r.id, { status: 'programada', resumed: true });
  }

  list() { return this.store.get('list') || []; }
  save(list) { this.store.set('list', list); this.store.saveNow(); }
  get(id) { return this.list().find((r) => r.id === id) || null; }
  patch(id, changes) { this.save(this.list().map((r) => (r.id === id ? { ...r, ...changes } : r))); }

  folder() { return this.store.get('folder') || path.join(this.dataDir, 'grabaciones'); }
  setFolder(dir) {
    const d = clip(dir, 500);
    if (!d) { this.store.delete('folder'); this.store.saveNow(); return this.folder(); }
    if (!path.isAbsolute(d)) throw err('Escriba la carpeta completa, por ejemplo D:\\Grabaciones');
    this.store.set('folder', d); this.store.saveNow();
    return d;
  }

  schedule(user, body = {}) {
    const c = this.tv.get(body.channelId);
    if (!c) throw err('No existe ese canal', 404);
    if (!c.grabable) throw err('El administrador no marcó este canal para poder grabarlo', 403);
    if (!c.hls) throw err('Este canal no tiene señal propia: lo que sale por YouTube no se puede grabar', 409);
    const now = this.now();
    const start = Math.max(Number(body.start) || now, now);
    const end = Number(body.end);
    if (!Number.isFinite(end) || end <= start + 60000) throw err('La hora de fin tiene que ser al menos un minuto después del inicio');
    if (end - start > MAX_HOURS * 3600000) throw err(`Se puede grabar hasta ${MAX_HOURS} horas seguidas`);
    if (start > now + 14 * 86400000) throw err('Se puede programar hasta dos semanas antes');
    const busy = this.list().filter((r) => ['programada', 'grabando'].includes(r.status) && r.start < end && r.end > start);
    if (busy.some((r) => r.channelId === c.id)) throw err('Ese canal ya tiene una grabación a esa hora', 409);
    if (busy.length >= MAX_AT_ONCE) throw err(`Ya hay ${MAX_AT_ONCE} grabaciones a esa hora`, 409);
    const r = { id: crypto.randomBytes(6).toString('hex'), userId: user.id, userName: user.name, channelId: c.id, channelName: c.name,
      title: clip(body.title, 100) || c.name, start, end, status: 'programada', createdAt: now, parts: [], retries: 0 };
    this.save([...this.list(), r]);
    this.tick();
    return r;
  }

  // Cancelar algo programado, detener lo que graba (queda lo grabado) o quitarlo de la lista.
  cancel(user, id) {
    const r = this.get(id);
    if (!r || (r.userId !== user.id && !user.admin)) throw err('No existe esa grabación', 404);
    if (r.status === 'programada') { this.patch(id, { status: 'cancelada' }); return this.get(id); }
    if (r.status === 'grabando') { this.patch(id, { end: this.now() }); this.stopProc(id); return this.get(id); }
    this.save(this.list().filter((x) => x.id !== id)); // ya terminada: solo sale de la lista (el archivo queda en la biblioteca)
    return null;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), this.tickMs);
    this.timer.unref();
    this.tick();
  }
  stop() { clearInterval(this.timer); this.timer = null; for (const id of [...this.procs.keys()]) this.stopProc(id); }

  tick() {
    const now = this.now();
    for (const r of this.list()) {
      if (r.status === 'programada' && r.start <= now) {
        if (r.end <= now) { this.finish(r.id); continue; }
        this.record(r.id);
      } else if (r.status === 'grabando' && r.end <= now && this.procs.has(r.id)) {
        this.stopProc(r.id);
      }
    }
  }

  partFile(r, n) { return path.join(this.folder(), '.partes', `${r.id}-${n}.ts`); }

  record(id) {
    const r = this.get(id);
    const c = r && this.tv.get(r.channelId);
    if (!r || this.procs.has(id)) return;
    if (!c || !c.hls) { this.patch(id, { status: 'error', error: 'El canal ya no tiene señal' }); return; }
    const n = (r.parts || []).length;
    const file = this.partFile(r, n);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const secs = Math.max(1, Math.ceil((r.end - this.now()) / 1000));
    const args = ['-hide_banner', '-loglevel', 'error', '-y', '-user_agent', BROWSER_UA, '-i', c.hls,
      '-map', '0:v:0?', '-map', '0:a?', '-c', 'copy', '-t', String(secs), '-f', 'mpegts', file];
    let p;
    try { p = spawn(this.ffmpeg, args, { stdio: ['pipe', 'ignore', 'pipe'] }); } catch (e) { this.patch(id, { status: 'error', error: e.message }); return; }
    this.procs.set(id, p);
    this.patch(id, { status: 'grabando', parts: [...(r.parts || []), file], startedAt: r.startedAt || this.now() });
    let errText = '';
    p.stderr.on('data', (d) => { errText += d; if (errText.length > 4000) errText = errText.slice(-2000); });
    p.on('error', (e) => { errText += e.message; });
    p.on('close', () => {
      this.procs.delete(id);
      const cur = this.get(id);
      if (!cur || cur.status !== 'grabando') return;
      const size = (() => { try { return fs.statSync(file).size; } catch { return 0; } })();
      if (!size) cur.parts = cur.parts.filter((f) => f !== file);
      // ¿Se cortó antes de la hora? Se reintenta con otro pedazo.
      if (this.now() < cur.end - 5000 && cur.retries < MAX_RETRIES) {
        this.patch(id, { status: 'programada', parts: cur.parts, retries: cur.retries + 1, lastError: errText.trim().slice(0, 300) || null });
        setTimeout(() => this.tick(), Math.min(15000, 1000 * (cur.retries + 1))).unref();
        return;
      }
      this.patch(id, { parts: cur.parts, lastError: errText.trim().slice(0, 300) || null });
      this.finish(id);
    });
  }

  stopProc(id) {
    const p = this.procs.get(id);
    if (!p) return;
    try { p.stdin.write('q'); } catch { /* ya cerró */ }
    setTimeout(() => { try { p.kill('SIGKILL'); } catch { /* ya terminó */ } }, 4000).unref();
  }

  // Junta los pedazos en un MP4 (sin convertir) con un nombre que TMDB no confunda.
  async finish(id) {
    const r = this.get(id);
    if (!r) return;
    const parts = (r.parts || []).filter((f) => { try { return fs.statSync(f).size > 0; } catch { return false; } });
    if (!parts.length) { this.patch(id, { status: 'error', error: r.lastError || 'No llegó señal del canal' }); return; }
    this.patch(id, { status: 'guardando' });
    const name = `${safe(r.title)} - ${safe(r.channelName)} ${crStamp(r.start)}`;
    const out = path.join(this.folder(), `${name}.mp4`);
    let ok;
    if (parts.length === 1) ok = await this.run(['-hide_banner', '-loglevel', 'error', '-y', '-i', parts[0], '-map', '0', '-c', 'copy', '-movflags', '+faststart', out]);
    else {
      const listFile = path.join(path.dirname(parts[0]), `${r.id}.txt`);
      fs.writeFileSync(listFile, parts.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join('\n'));
      ok = await this.run(['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-map', '0', '-c', 'copy', '-movflags', '+faststart', out]);
      fs.rm(listFile, { force: true }, () => {});
    }
    let file = out;
    if (!ok) {
      // Si no se pudo pasar a MP4 (códec raro), queda el .ts tal cual: también se ve.
      file = out.replace(/\.mp4$/, '.ts');
      try { fs.copyFileSync(parts[0], file); ok = true; } catch { ok = false; }
    }
    if (!ok) { this.patch(id, { status: 'error', error: 'No se pudo guardar la grabación' }); return; }
    for (const f of parts) fs.rm(f, { force: true }, () => {});
    let size = 0;
    try { size = fs.statSync(file).size; } catch { /* nada */ }
    this.patch(id, { status: 'lista', file, size, doneAt: this.now(), parts: [] });
    try { this.onDone(this.get(id)); } catch (e) { console.error('[grabar]', e.message); }
  }

  run(args) {
    return new Promise((resolve) => {
      let p;
      try { p = spawn(this.ffmpeg, args, { stdio: ['ignore', 'ignore', 'ignore'] }); } catch { return resolve(false); }
      p.on('error', () => resolve(false));
      p.on('close', (code) => resolve(code === 0));
    });
  }

  view(r) {
    return { id: r.id, channelId: r.channelId, channelName: r.channelName, title: r.title, start: r.start, end: r.end, status: r.status,
      by: r.userName, error: r.status === 'error' ? r.error : undefined, size: r.size || null,
      fileName: r.file ? path.basename(r.file) : null };
  }

  // Cada quien ve las suyas; el administrador, todas.
  forUser(user) {
    return this.list().filter((r) => user.admin || r.userId === user.id).sort((a, b) => b.start - a.start).map((r) => this.view(r));
  }
}

module.exports = { Grabador, crStamp, safe };
