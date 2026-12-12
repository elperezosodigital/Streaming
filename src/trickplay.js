// Miniaturas al adelantar (como Netflix): una foto cada 10 segundos de cada película y episodio, juntas en
// hojas de 10 x 10. Las apps muestran la foto del minuto al que uno mueve la barra.
//
// Se hacen con ffmpeg leyendo solo los cuadros clave (rápido, sin convertir el video entero), una película
// a la vez. Si alguien empieza a ver algo que todavía no las tiene, ese va primero; el resto se hace solo
// en segundo plano cuando la PC no está convirtiendo video.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { JsonStore } = require('./store');
const { probe, caps } = require('./transcode');

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const INTERVAL = 10; // segundos entre fotos
const WIDTH = 240; // ancho de cada foto
const COLS = 10; const ROWS = 10;
const VERSION = 1; // las hojas salen igual que antes: lo ya hecho sigue sirviendo
const PARTS = 'v2'; // marca de una carpeta .tmp que se puede continuar
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Una hoja (10 x 10 fotos = 1000 segundos de video) por vez: si el server se reinicia a medio camino, al volver
// sigue desde la hoja que faltaba en vez de empezar la película otra vez.
const SHEET_SECS = INTERVAL * COLS * ROWS;
function trickArgs(file, info, out, height, sheet = 0) {
  const filters = [`fps=1/${INTERVAL}`, `scale=${WIDTH}:${height}`];
  // HDR: sin pasarlo a colores normales las fotos se ven lavadas.
  if (info.hdr && caps.tonemap) {
    filters.push('zscale=t=linear:npl=100', 'format=gbrpf32le', 'zscale=p=bt709', 'tonemap=tonemap=hable:desat=0',
      'zscale=t=bt709:m=bt709:r=tv');
  }
  filters.push('format=yuvj420p', `tile=${COLS}x${ROWS}`);
  const seek = sheet > 0 ? ['-ss', String(sheet * SHEET_SECS)] : [];
  // Decodificar en la GPU (si hay): un cuadro clave 4K HEVC cuesta mucho al procesador. Si la GPU no puede con
  // ese archivo, ffmpeg sigue solo con el procesador.
  const hw = caps.decoder ? ['-hwaccel', caps.decoder] : [];
  return ['-v', 'error', '-nostdin', '-y', '-skip_frame', 'nokey', '-threads', '2', ...hw, ...seek, '-t', String(SHEET_SECS), '-i', file,
    '-an', '-sn', '-dn', '-map', '0:v:0', '-vf', filters.join(','), '-q:v', '6', '-frames:v', '1', '-update', '1', out];
}

// Los trabajos de fondo van con prioridad baja: quien está viendo algo siempre gana.
function lowPriority(child) {
  try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* sin permiso: sigue normal */ }
}

class Trickplay {
  constructor({ dataDir }) {
    this.root = path.join(dataDir, 'trickplay');
    this.store = new JsonStore(path.join(dataDir, 'trickplay.json'));
    this.enabled = false;
    this.blocked = () => false;
    this.urgent = []; // pedidos de quien está viendo: van primero
    this.queue = []; // el resto, en segundo plano
    this.busy = null;
    this.lib = null;
    this.failed = new Set();
    this.fondo = null; // turno de los trabajos de fondo (src/fondo.js), lo pone el server
    this.done = 0; this.sheetsDone = 0; this.sheetsTotal = 0;
  }

  // Lo que necesitan las apps para recortar cada foto, o null si aún no está.
  info(item) {
    const t = this.store.get(item.id);
    if (!t || t.v !== VERSION || t.size !== item.size || t.mtime !== item.mtime) return null;
    if (!fs.existsSync(path.join(this.root, item.id, '0.jpg'))) return null;
    return { interval: t.interval, width: t.width, height: t.height, cols: t.cols, rows: t.rows, count: t.count, sheets: t.sheets };
  }

  sheet(item, n) {
    if (!this.info(item)) return null;
    const f = path.join(this.root, item.id, `${Number(n)}.jpg`);
    return fs.existsSync(f) ? f : null;
  }

  // Alguien empezó a verlo: se hace ya (si no está).
  request(item) {
    if (!this.enabled || !item || item.kind !== 'video' || this.info(item) || this.failed.has(item.id)) return false;
    if (this.busy !== item.id && !this.urgent.includes(item.id)) this.urgent.push(item.id);
    this.loop();
    return true;
  }

  // Después de cada escaneo: todas las películas y episodios que falten, sin apuro.
  start(lib) {
    this.lib = lib;
    if (!this.enabled) return;
    this.queue = [...lib.items.values()].filter((i) => i.kind === 'video' && !this.info(i)).map((i) => i.id);
    this.loop();
  }

  loop() {
    if (this.running) return;
    this.running = true;
    (async () => {
      for (;;) {
        let id = this.urgent.shift();
        let bulk = false;
        if (!id) {
          if (!this.queue.length) break;
          if (this.fondo ? !this.fondo.take('miniaturas') : this.blocked()) { await sleep(30000); continue; }
          id = this.queue.shift();
          bulk = true;
        }
        const item = this.lib && this.lib.items.get(id);
        if (item && !this.info(item) && !this.failed.has(id)) {
          this.busy = id;
          try { await this.make(item, bulk); } catch (err) { console.error('[miniaturas]', err.message); this.failed.add(id); }
          this.busy = null;
        }
        if (bulk && this.fondo) this.fondo.free('miniaturas');
      }
    })().finally(() => { this.running = false; if (this.fondo) this.fondo.free('miniaturas'); });
  }

  status() {
    const cur = this.busy && this.lib && this.lib.items.get(this.busy);
    return { pending: this.queue.length + this.urgent.length, current: cur ? cur.title : null,
      sheet: cur ? `${this.sheetsDone}/${this.sheetsTotal}` : null };
  }

  // bulk = de la cola de fondo: si en medio alguien empieza a ver algo, se detiene entre hojas y sigue después.
  async make(item, bulk = false) {
    const info = (await probe(item.file)) || {};
    const duration = item.duration || info.duration;
    if (!duration || !info.width || !info.height) { this.failed.add(item.id); return; }
    const height = Math.max(2, Math.round((WIDTH * info.height) / info.width / 2) * 2);
    const dir = path.join(this.root, item.id);
    const tmp = `${dir}.tmp`;
    const mark = path.join(tmp, `.${PARTS}-${item.size}-${item.mtime}`);
    if (!fs.existsSync(mark)) { // carpeta vieja o de otro archivo: se empieza de cero
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.mkdirSync(tmp, { recursive: true });
      fs.writeFileSync(mark, '');
    }
    const total = Math.max(1, Math.ceil(duration / SHEET_SECS));
    this.sheetsTotal = total;
    const started = Date.now();
    for (let n = 0; n < total; n++) {
      this.sheetsDone = n;
      const out = path.join(tmp, `${n}.jpg`);
      if (fs.existsSync(out)) continue;
      // Entre hojas: si ahora alguien está viendo o convirtiendo, se suelta el turno y se sigue luego.
      if (bulk && this.fondo && !this.fondo.take('miniaturas')) { this.queue.unshift(item.id); return; }
      const part = path.join(tmp, `${n}.part.jpg`);
      const ok = await new Promise((resolve) => {
        const ff = spawn(FFMPEG, trickArgs(item.file, info, part, height, n), { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
        lowPriority(ff);
        let err = '';
        ff.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
        ff.on('error', () => resolve(false));
        ff.on('close', (code) => { if (code) console.warn(`[miniaturas] ${item.title}: ${err.trim().slice(0, 300)}`); resolve(code === 0); });
      });
      if (!ok || !fs.existsSync(part)) {
        fs.rmSync(part, { force: true });
        if (n === 0) { fs.rmSync(tmp, { recursive: true, force: true }); this.failed.add(item.id); return; }
        break; // el final del archivo no dio más fotos: lo hecho sirve
      }
      fs.renameSync(part, out);
    }
    const sheets = fs.readdirSync(tmp).filter((f) => /^\d+\.jpg$/.test(f)).length;
    if (!sheets) { fs.rmSync(tmp, { recursive: true, force: true }); this.failed.add(item.id); return; }
    fs.rmSync(dir, { recursive: true, force: true });
    fs.renameSync(tmp, dir);
    const count = Math.min(Math.ceil(duration / INTERVAL), sheets * COLS * ROWS);
    this.store.set(item.id, { v: VERSION, size: item.size, mtime: item.mtime, interval: INTERVAL, width: WIDTH, height,
      cols: COLS, rows: ROWS, count, sheets });
    this.store.saveNow();
    this.done++;
    console.log(`[miniaturas] ${item.showName ? `${item.showName} · ` : ''}${item.title}: ${count} fotos en ${Math.round((Date.now() - started) / 1000)} s`);
  }
}

module.exports = { Trickplay, trickArgs, INTERVAL, SHEET_SECS, lowPriority };
