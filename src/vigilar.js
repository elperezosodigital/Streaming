// Lo nuevo entra solo: vigila las carpetas de cada biblioteca y, cuando algo cambia (una película, un episodio
// o un álbum copiado, borrado o renombrado), escanea solo esa biblioteca, sin tocar el botón Escanear.
//
// Dos formas de enterarse, porque no todos los discos avisan igual:
//   1. fs.watch: Windows avisa al momento en discos NTFS. Algunos discos (p. ej. el SSD Mac por Hashido)
//      pueden no avisar nada, por eso existe la segunda.
//   2. Revisión cada pocos minutos: una "firma" de la carpeta (nombre, tamaño y fecha de cada archivo que le
//      importa a TicoVibes). Si la firma cambia, hubo algo nuevo.
//
// Para no escanear a media copia, espera a que la firma deje de cambiar ("quietMs") antes de escanear: un álbum
// o una película que se sigue copiando cambia de tamaño y la espera vuelve a empezar.
// Si una carpeta de la biblioteca no se encuentra (disco desconectado), no escanea: si no, la biblioteca
// quedaría vacía hasta que el disco vuelva.
'use strict';

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');

// Archivos que cambian lo que TicoVibes muestra: video, audio, carátulas, .nfo y subtítulos.
const EXT = new Set(['.mp4', '.m4v', '.webm', '.mov', '.mkv', '.avi', '.wmv', '.flv', '.mpg', '.mpeg', '.ts', '.m2ts',
  '.mp3', '.m4a', '.aac', '.ogg', '.opus', '.flac', '.wav', '.ec3', '.eac3', '.mka',
  '.jpg', '.jpeg', '.png', '.webp', '.nfo', '.srt', '.vtt']);
// Carpetas del sistema que no son parte de la biblioteca.
const SKIP_DIRS = new Set(['$recycle.bin', 'system volume information', '.trashes', '.spotlight-v100', '.fseventsd']);

const relevant = (name) => !!name && !path.basename(name).startsWith('.') && EXT.has(path.extname(name).toLowerCase());
// Un cambio que fs.watch reporta sin extensión puede ser una carpeta nueva o renombrada: también cuenta.
const relevantEvent = (name) => {
  if (!name) return true; // Windows a veces no dice qué cambió
  const base = path.basename(String(name));
  if (base.startsWith('.')) return false;
  if (/\.(part|tmp|crdownload|!qb)$/i.test(base)) return false;
  return relevant(base) || !path.extname(base);
};

// Firma de una carpeta: todo lo relevante con su tamaño y fecha. null si la carpeta no está.
async function signature(dir) {
  const lines = [];
  let incomplete = false;
  try {
    const st = await fsp.stat(dir);
    if (!st.isDirectory()) return null;
  } catch {
    return null;
  }
  const walk = async (d, rel) => {
    let entries;
    try { entries = await fsp.readdir(d, { withFileTypes: true }); } catch { incomplete = true; return; }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const full = path.join(d, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name.toLowerCase())) await walk(full, r);
      } else if (relevant(e.name)) {
        try {
          const st = await fsp.stat(full);
          lines.push(`${r}|${st.size}|${Math.floor(st.mtimeMs)}`);
        } catch (err) { if (err.code !== 'ENOENT') incomplete = true; }
      }
    }
  };
  await walk(dir, '');
  if (incomplete) return null;
  lines.sort();
  return crypto.createHash('sha1').update(lines.join('\n')).digest('hex');
}

// Firma de una biblioteca entera (todas sus carpetas). null si falta alguna carpeta.
async function librarySignature(lib) {
  const parts = [];
  for (const dir of lib.paths || []) {
    const s = await signature(dir);
    if (s == null) return null;
    parts.push(`${dir}:${s}`);
  }
  return parts.join(';');
}

class Vigilante {
  // library: la instancia de Library. quietMs: cuánto tiempo sin cambios antes de escanear.
  // everyMs: cada cuánto revisar aunque fs.watch no avise.
  constructor({ library, quietMs = 2 * 60 * 1000, everyMs = 10 * 60 * 1000, watch = true, log = console.log } = {}) {
    this.library = library;
    this.quietMs = quietMs;
    this.everyMs = everyMs;
    this.useWatch = watch;
    this.log = log;
    this.state = new Map(); // libId -> { base, pending, pendingSince, timer, checking }
    this.watchers = new Map(); // "libId|dir" -> FSWatcher
    this.timer = null;
    this.running = false;
    this.lastAuto = null; // { library, at } del último escaneo automático (para la pantalla Bibliotecas)
  }

  st(id) {
    if (!this.state.has(id)) this.state.set(id, { base: null, pending: null, pendingSince: 0, timer: null, checking: null });
    return this.state.get(id);
  }

  // Arranca: toma la firma actual de cada biblioteca como punto de partida (ya escaneada al arrancar).
  async start() {
    if (this.running) return;
    this.running = true;
    // Cualquier escaneo (manual o automático) deja la firma de ese momento como punto de partida.
    this.library.onScanStart = (ids) => Promise.all(ids.map((id) => this.rebase(id)));
    await this.sync();
    this.timer = setInterval(() => { this.sync().catch((e) => this.log(`[vigilar] ${e.message}`)); }, this.everyMs);
    if (this.timer.unref) this.timer.unref();
  }

  stop() {
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const w of this.watchers.values()) { try { w.close(); } catch { /* ya cerrado */ } }
    this.watchers.clear();
    for (const s of this.state.values()) if (s.timer) clearTimeout(s.timer);
    if (this.library.onScanStart) this.library.onScanStart = null;
  }

  rebase(id) {
    const lib = this.library.libraries.find((l) => l.id === id);
    if (!lib) return Promise.resolve();
    const s = this.st(id);
    s.pending = null;
    if (s.timer) { clearTimeout(s.timer); s.timer = null; }
    s.rebasing = librarySignature(lib).then((sig) => { if (sig != null) s.base = sig; }).catch(() => {}).finally(() => { s.rebasing = null; });
    return s.rebasing;
  }

  // Ajusta vigilantes a las bibliotecas actuales (se crean, cambian o borran desde la pantalla) y revisa todas.
  async sync() {
    if (!this.running) return;
    const libs = this.library.libraries;
    const ids = new Set(libs.map((l) => l.id));
    for (const [id, s] of this.state) if (!ids.has(id)) { if (s.timer) clearTimeout(s.timer); this.state.delete(id); }
    if (this.useWatch) this.syncWatchers(libs);
    for (const lib of libs) await this.check(lib.id);
  }

  syncWatchers(libs) {
    const want = new Set();
    for (const lib of libs) for (const dir of lib.paths || []) want.add(`${lib.id}|${dir}`);
    for (const [key, w] of this.watchers) if (!want.has(key)) { try { w.close(); } catch { /* */ } this.watchers.delete(key); }
    for (const key of want) {
      if (this.watchers.has(key)) continue;
      const sep = key.indexOf('|');
      const id = key.slice(0, sep);
      const dir = key.slice(sep + 1);
      try {
        const w = fs.watch(dir, { recursive: true, persistent: false }, (_type, name) => {
          if (relevantEvent(name)) this.soon(id);
        });
        // Si el disco se desconecta, el vigilante se cae: se vuelve a crear en la próxima revisión.
        w.on('error', () => { try { w.close(); } catch { /* */ } this.watchers.delete(key); this.soon(id); });
        this.watchers.set(key, w);
      } catch {
        // Carpeta que no está o disco que no avisa: revisar por firma sin esperar todo el intervalo.
        this.soon(id);
      }
    }
  }

  // Algo cambió: revisar cuando pase la espera (cada aviso nuevo la vuelve a empezar).
  soon(id) {
    if (!this.running) return;
    const s = this.st(id);
    if (s.timer) clearTimeout(s.timer);
    s.timer = setTimeout(() => { s.timer = null; this.check(id).catch((e) => this.log(`[vigilar] ${e.message}`)); }, this.quietMs);
    if (s.timer.unref) s.timer.unref();
  }

  // Compara la firma con la del último escaneo. Escanea solo si cambió y lleva "quietMs" sin cambiar.
  async check(id) {
    const s = this.st(id);
    if (s.checking) return s.checking;
    s.checking = (async () => {
      if (s.rebasing) await s.rebasing;
      const lib = this.library.libraries.find((l) => l.id === id);
      if (!lib) return false;
      const sig = await librarySignature(lib);
      // Falta un disco: no escanear (la biblioteca quedaría vacía). Se recuerda para escanear cuando vuelva.
      if (sig == null) { s.pending = null; s.missing = true; return false; }
      if (s.base == null && !s.missing) { s.base = sig; return false; }
      s.missing = false;
      if (sig === s.base) { s.pending = null; return false; }
      const now = Date.now();
      if (sig !== s.pending) {
        // Cambio nuevo (o algo se sigue copiando): esperar a que deje de cambiar.
        s.pending = sig;
        s.pendingSince = now;
        this.soon(id);
        return false;
      }
      if (now - s.pendingSince < this.quietMs) { this.soon(id); return false; }
      this.log(`[vigilar] Cambios en «${lib.name}»: escaneando solo esa biblioteca.`);
      s.pending = null;
      await this.library.scan(id); // onScanStart deja la firma nueva como punto de partida
      this.lastAuto = { library: lib.name, at: new Date().toISOString() };
      return true;
    })().finally(() => { s.checking = null; });
    return s.checking;
  }

  publicStatus() {
    return { active: this.running, everyMinutes: Math.round(this.everyMs / 60000), quietMinutes: Math.round(this.quietMs / 60000), lastAuto: this.lastAuto, watchers: this.watchers.size };
  }
}

module.exports = { Vigilante, signature, librarySignature, relevantEvent };
