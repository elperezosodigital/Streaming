// Respaldo nocturno: guarda la configuración, los usuarios, el progreso, las playlists y todo lo que no se
// puede volver a bajar o calcular, en un .zip por día dentro de una carpeta (por defecto C:\TicoVibes\respaldos).
// Esa carpeta se sube sola a Google Drive con Drive para computadoras (ver docs/respaldos.md).
// Deja fuera las cachés pesadas que TicoVibes rehace solo: carátulas, miniaturas, versiones livianas,
// karaoke, copias estéreo, descargas, programas (bin) y modelos.
// Sin dependencias: el .zip se arma aquí con zlib (deflate), y Windows lo abre con el Explorador o Expand-Archive.
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { promisify } = require('util');
const { JsonStore } = require('./store');

const deflateRaw = promisify(zlib.deflateRaw);

// Carpetas de data\ que son caché o programas: se rehacen solas (o con el instalador) y pesan mucho.
const EXCLUIR = new Set([
  'art', 'online', 'optimized', 'stereo', 'hls', 'karaoke', 'trickplay', 'subs', 'lyrics', 'downloads',
  'apps', 'bin', 'models', 'respaldos', 'tmp', 'cache',
  'fotos', 'mejoradas', 'locutor', // IA: miniaturas y huellas de las fotos, videos mejorados y voces del locutor
]);
const MAX_ARCHIVO = 50 * 1024 * 1024; // un archivo de datos más grande que esto no es configuración: se salta
const NOMBRE = /^TicoVibes-respaldo-(\d{4}-\d{2}-\d{2})\.zip$/;

// ---------- CRC32 y zip ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buf) >>> 0;
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function dosTime(d) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const date = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

// Escribe un .zip con [{ name, data, mtime }]. Devuelve los bytes escritos.
async function writeZip(file, entries) {
  const fd = fs.openSync(file, 'w');
  let offset = 0;
  const central = [];
  const put = (buf) => { fs.writeSync(fd, buf); offset += buf.length; };
  try {
    for (const e of entries) {
      const name = Buffer.from(e.name, 'utf8');
      const crc = crc32(e.data);
      const packed = await deflateRaw(e.data, { level: 6 });
      const stored = packed.length >= e.data.length; // lo que no comprime va tal cual
      const body = stored ? e.data : packed;
      const method = stored ? 0 : 8;
      const { time, date } = dosTime(e.mtime || new Date());
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(0x0800, 6); // nombres en UTF-8 (tildes y ñ)
      local.writeUInt16LE(method, 8);
      local.writeUInt16LE(time, 10);
      local.writeUInt16LE(date, 12);
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(body.length, 18);
      local.writeUInt32LE(e.data.length, 22);
      local.writeUInt16LE(name.length, 26);
      local.writeUInt16LE(0, 28);
      const at = offset;
      put(local); put(name); put(body);
      const c = Buffer.alloc(46);
      c.writeUInt32LE(0x02014b50, 0);
      c.writeUInt16LE(20, 4);
      c.writeUInt16LE(20, 6);
      c.writeUInt16LE(0x0800, 8);
      c.writeUInt16LE(method, 10);
      c.writeUInt16LE(time, 12);
      c.writeUInt16LE(date, 14);
      c.writeUInt32LE(crc, 16);
      c.writeUInt32LE(body.length, 20);
      c.writeUInt32LE(e.data.length, 24);
      c.writeUInt16LE(name.length, 28);
      c.writeUInt32LE(at, 42);
      central.push(c, name);
    }
    const start = offset;
    for (const b of central) put(b);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(offset - start, 12);
    end.writeUInt32LE(start, 16);
    put(end);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  return offset;
}

// Lee un .zip hecho por writeZip (para las pruebas y para revisar que quedó bien).
function readZip(file) {
  const buf = fs.readFileSync(file);
  const endAt = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (endAt < 0) throw new Error('No es un .zip');
  const count = buf.readUInt16LE(endAt + 10);
  let p = buf.readUInt32LE(endAt + 16);
  const out = new Map();
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const at = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nameLen).toString('utf8');
    const lName = buf.readUInt16LE(at + 26);
    const lExtra = buf.readUInt16LE(at + 28);
    const body = buf.slice(at + 30 + lName + lExtra, at + 30 + lName + lExtra + size);
    const data = method === 8 ? zlib.inflateRawSync(body) : Buffer.from(body);
    if (crc32(data) !== crc) throw new Error(`${name} está dañado`);
    out.set(name, data);
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

// ---------- Qué se respalda ----------
// Todo data\ menos las cachés, más config.json. Devuelve [{ name, full, size, mtime }].
function listar(dataDir, configFile) {
  const files = [];
  const skipped = [];
  const walk = (dir, rel) => {
    let names;
    try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const d of names) {
      const full = path.join(dir, d.name);
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) {
        if (!rel && EXCLUIR.has(d.name.toLowerCase())) continue;
        walk(full, r);
      } else if (d.isFile()) {
        if (/\.(tmp|part)$/i.test(d.name)) continue;
        let st;
        try { st = fs.statSync(full); } catch { continue; }
        if (st.size > MAX_ARCHIVO) { skipped.push(r); continue; }
        files.push({ name: `data/${r}`, full, size: st.size, mtime: st.mtime });
      }
    }
  };
  walk(dataDir, '');
  if (configFile && fs.existsSync(configFile)) {
    const st = fs.statSync(configFile);
    files.push({ name: 'config.json', full: configFile, size: st.size, mtime: st.mtime });
  }
  return { files, skipped };
}

function hoy(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

class Respaldo {
  // root: carpeta de TicoVibes (C:\TicoVibes). dataDir: data\. configFile: config.json.
  constructor({ root, dataDir, configFile, now = () => new Date() }) {
    this.root = root;
    this.dataDir = dataDir;
    this.configFile = configFile;
    this.now = now;
    this.store = new JsonStore(path.join(dataDir, 'respaldo.json'));
    this.running = null;
    this.timer = null;
  }

  settings() {
    const s = this.store.get('settings') || {};
    return {
      enabled: s.enabled !== false,
      folder: s.folder || path.join(this.root, 'respaldos'),
      keep: Math.max(1, Math.min(365, Number(s.keep) || 14)),
      hour: Number.isInteger(s.hour) && s.hour >= 0 && s.hour <= 23 ? s.hour : 3,
    };
  }

  setSettings(body) {
    const cur = this.store.get('settings') || {};
    const next = { ...cur };
    if (typeof body.enabled === 'boolean') next.enabled = body.enabled;
    if (typeof body.folder === 'string') {
      const f = body.folder.trim();
      if (f && !path.isAbsolute(f)) throw new Error('La carpeta tiene que ser una ruta completa, por ejemplo C:\\TicoVibes\\respaldos');
      const full = f ? path.resolve(f) : '';
      const data = path.resolve(this.dataDir);
      if (full && (full === data || full.startsWith(data + path.sep))) throw new Error('La carpeta de respaldos no puede estar dentro de data');
      next.folder = full || undefined;
    }
    if (body.keep != null) {
      const k = Number(body.keep);
      if (!Number.isInteger(k) || k < 1 || k > 365) throw new Error('Guarda entre 1 y 365 respaldos');
      next.keep = k;
    }
    if (body.hour != null) {
      const h = Number(body.hour);
      if (!Number.isInteger(h) || h < 0 || h > 23) throw new Error('La hora va de 0 a 23');
      next.hour = h;
    }
    this.store.set('settings', next);
    this.store.saveNow();
    return this.settings();
  }

  // Los .zip que hay en la carpeta, del más nuevo al más viejo.
  list() {
    const { folder } = this.settings();
    let names = [];
    try { names = fs.readdirSync(folder); } catch { return []; }
    return names.filter((n) => NOMBRE.test(n)).sort().reverse().map((n) => {
      let size = 0; let mtime = 0;
      try { const st = fs.statSync(path.join(folder, n)); size = st.size; mtime = st.mtimeMs; } catch {}
      return { name: n, day: NOMBRE.exec(n)[1], size, at: mtime };
    });
  }

  status() {
    return {
      settings: this.settings(),
      running: !!this.running,
      last: this.store.get('last') || null,
      lastOk: this.store.get('lastOk') || null,
      files: this.list(),
    };
  }

  // Hace el respaldo de hoy (lo reemplaza si ya había uno de hoy) y borra los que sobran.
  run(reason = 'a mano') {
    if (this.running) return this.running;
    this.running = this._run(reason).finally(() => { this.running = null; });
    return this.running;
  }

  async _run(reason) {
    const { folder, keep } = this.settings();
    const started = this.now();
    const name = `TicoVibes-respaldo-${hoy(started)}.zip`;
    const dest = path.join(folder, name);
    const tmp = `${dest}.part`;
    try {
      fs.mkdirSync(folder, { recursive: true });
      const { files, skipped } = listar(this.dataDir, this.configFile);
      const entries = [];
      for (const f of files) {
        let data;
        try { data = fs.readFileSync(f.full); } catch { continue; } // se borró mientras tanto
        entries.push({ name: f.name, data, mtime: f.mtime });
      }
      const size = await writeZip(tmp, entries);
      readZip(tmp); // revisa que se pueda abrir y que nada salió dañado antes de darlo por bueno
      fs.renameSync(tmp, dest);
      const removed = this.prune(folder, keep);
      const last = { ok: true, at: started.getTime(), day: hoy(started), file: dest, size, count: entries.length, skipped, removed, reason };
      this.store.set('last', last);
      this.store.set('lastOk', last);
      this.store.saveNow();
      console.log(`[respaldo] ${name}: ${entries.length} archivos, ${Math.round(size / 1024)} KB en ${folder}${removed.length ? ` (borré ${removed.length} viejo${removed.length > 1 ? 's' : ''})` : ''}`);
      return last;
    } catch (err) {
      try { fs.unlinkSync(tmp); } catch {}
      const last = { ok: false, at: started.getTime(), day: hoy(started), error: err.message, folder, reason };
      this.store.set('last', last);
      this.store.saveNow();
      console.error(`[respaldo] No se pudo respaldar en ${folder}: ${err.message}`);
      return last;
    }
  }

  // Deja solo los `keep` más nuevos (cuenta solo los .zip de TicoVibes; nada más de la carpeta se toca).
  prune(folder, keep) {
    const removed = [];
    let names = [];
    try { names = fs.readdirSync(folder).filter((n) => NOMBRE.test(n)).sort().reverse(); } catch { return removed; }
    for (const n of names.slice(keep)) {
      try { fs.unlinkSync(path.join(folder, n)); removed.push(n); } catch {}
    }
    return removed;
  }

  // ¿Toca respaldar ahora? Una vez por día, a partir de la hora elegida. Si el server estaba apagado a esa hora,
  // lo hace en cuanto arranca. Si falló, reintenta cada hora ese mismo día.
  due() {
    const s = this.settings();
    if (!s.enabled || this.running) return false;
    const now = this.now();
    if (now.getHours() < s.hour) return false;
    const ok = this.store.get('lastOk');
    if (ok && ok.day === hoy(now)) return false;
    const last = this.store.get('last');
    if (last && !last.ok && last.day === hoy(now) && now.getTime() - last.at < 3600 * 1000) return false;
    return true;
  }

  start() {
    const tick = () => { if (this.due()) this.run('programado'); };
    setTimeout(tick, 2 * 60 * 1000).unref(); // deja arrancar el server tranquilo primero
    this.timer = setInterval(tick, 10 * 60 * 1000);
    this.timer.unref();
  }
}

module.exports = { Respaldo, listar, writeZip, readZip, EXCLUIR };
