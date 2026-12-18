// Idea 15: fotos familiares. Una biblioteca nueva de tipo «Fotos» (JPG, PNG, HEIC, WebP y videos MP4/MOV de la casa).
//
// - Línea de tiempo por fecha: la fecha sale del EXIF (DateTimeOriginal) de la foto; si no tiene, de la fecha del
//   video (ffprobe) o del archivo.
// - Álbumes: cada carpeta es un álbum.
// - «Un día como hoy»: las fotos de este mismo día en años anteriores.
// - Búsqueda: sin servicio, por fecha («diciembre 2019»), carpeta y nombre del archivo. Si el admin conecta el
//   servidor de aprendizaje de Immich (immich-machine-learning, API /predict), de noche se le pasa cada foto y
//   se guarda su «huella» CLIP (para buscar por texto: «perro en la playa») y las caras (que se agrupan por persona;
//   cualquiera de la casa les puede poner nombre).
// Las miniaturas se hacen con ffmpeg la primera vez que se piden y quedan en data/fotos/mini.
'use strict';

const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { JsonStore } = require('./store');
const { TrabajoNocturno, baseUrl, cosine, run } = require('./ia-servicios');

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe';
const FOTO_EXT = new Set(['.jpg', '.jpeg', '.png', '.heic', '.heif', '.webp']);
const VIDEO_EXT = new Set(['.mp4', '.mov', '.m4v']);
const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.heic': 'image/heic', '.heif': 'image/heif',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime' };
const SKIP_DIRS = /^(\.|@eadir$|#recycle$|\$recycle\.bin$|system volume information$|thumbs?$)/i;
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const INDICE_V = 1;
const MISMA_PERSONA = 0.55; // parecido mínimo (coseno) para decir que dos caras son la misma persona
const sha = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);
const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

// ---------- EXIF (sin librerías) ----------
// Busca el bloque «Exif\0\0» y lee la fecha en que se tomó la foto y la orientación.
function leerExif(buf) {
  const i = buf.indexOf(Buffer.from('Exif\0\0', 'binary'));
  if (i < 0 || i + 14 > buf.length) return null;
  const t = i + 6;
  const le = buf.toString('ascii', t, t + 2) === 'II';
  const u16 = (o) => (t + o + 2 <= buf.length ? (le ? buf.readUInt16LE(t + o) : buf.readUInt16BE(t + o)) : 0);
  const u32 = (o) => (t + o + 4 <= buf.length ? (le ? buf.readUInt32LE(t + o) : buf.readUInt32BE(t + o)) : 0);
  const out = {};
  const ascii = (e) => { const n = u32(e + 4); const off = n <= 4 ? e + 8 : u32(e + 8); return buf.toString('ascii', t + off, Math.min(buf.length, t + off + n)).replace(/\0.*$/, ''); };
  const ifd = (off, depth) => {
    if (!off || depth > 2) return;
    const n = u16(off);
    if (n > 500) return;
    for (let k = 0; k < n; k++) {
      const e = off + 2 + k * 12;
      const tag = u16(e);
      if (tag === 0x0112) out.orientacion = u16(e + 8);
      else if (tag === 0x0132 && !out.fecha) out.fechaArchivo = ascii(e);
      else if (tag === 0x9003) out.fecha = ascii(e);
      else if (tag === 0x9004 && !out.fecha) out.fecha = ascii(e);
      else if (tag === 0x8769) ifd(u32(e + 8), depth + 1);
    }
  };
  ifd(u32(4), 0);
  const f = out.fecha || out.fechaArchivo;
  const m = f && /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(f);
  const fecha = m && Number(m[1]) > 1900 ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])).getTime() : null;
  return { fecha: Number.isFinite(fecha) ? fecha : null, orientacion: out.orientacion || 1 };
}

async function leerPedazos(file, size) {
  const fh = await fsp.open(file, 'r');
  try {
    const head = Buffer.alloc(Math.min(size, 1024 * 1024));
    await fh.read(head, 0, head.length, 0);
    let tail = Buffer.alloc(0);
    if (size > head.length) {
      tail = Buffer.alloc(Math.min(256 * 1024, size - head.length));
      await fh.read(tail, 0, tail.length, size - tail.length);
    }
    return [head, tail];
  } finally { await fh.close(); }
}

async function fechaVideo(file) {
  const r = await run(FFPROBE, ['-v', 'error', '-show_entries', 'format_tags=creation_time:format=duration', '-of', 'json', file], { timeout: 30000 });
  try {
    const d = JSON.parse(r.out).format || {};
    const t = Date.parse((d.tags || {}).creation_time || '');
    return { fecha: Number.isFinite(t) && t > 0 ? t : null, duracion: Number(d.duration) || null };
  } catch { return { fecha: null, duracion: null }; }
}

// Giro según el EXIF (ffmpeg no siempre lo aplica en las fotos).
const GIRO = { 3: 'transpose=1,transpose=1,', 6: 'transpose=1,', 8: 'transpose=2,' };

class Fotos {
  constructor({ dataDir, ia, fondo = null }) {
    this.dir = path.join(dataDir, 'fotos');
    this.store = new JsonStore(path.join(dataDir, 'fotos.json'));
    this.ia = ia;
    this.fotos = new Map(Object.entries(this.store.get('fotos') || {}));
    this.libs = [];
    this.ffmpeg = true;
    this.trabajando = 0;
    this.espera = [];
    this.vectores = null; // id -> Float32Array (CLIP), se cargan al buscar
    this.indice = new IndiceFotos({ fotos: this, ia, fondo });
    this.status = { scanning: false };
  }

  // ---------- Escaneo ----------
  async scan(libraries) {
    this.libs = (libraries || []).filter((l) => l.type === 'photos');
    if (this.scanning) { this.again = libraries; return; }
    this.scanning = true;
    this.status.scanning = true;
    try {
      const nuevas = new Map();
      for (const lib of this.libs) {
        for (const root of lib.paths || []) {
          const walk = async (dir, depth) => {
            let entries;
            try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
            for (const e of entries) {
              const full = path.join(dir, e.name);
              if (e.isDirectory()) { if (depth < 10 && !SKIP_DIRS.test(e.name)) await walk(full, depth + 1); continue; }
              const ext = path.extname(e.name).toLowerCase();
              if (!FOTO_EXT.has(ext) && !VIDEO_EXT.has(ext)) continue;
              if (e.name.startsWith('._')) continue; // basura de Mac
              let st;
              try { st = await fsp.stat(full); } catch { continue; }
              const id = sha(`foto:${full}`);
              const old = this.fotos.get(id);
              if (old && old.size === st.size && old.mtime === Math.round(st.mtimeMs)) { nuevas.set(id, old); continue; }
              const rel = path.relative(root, dir);
              const f = { f: full, lib: lib.id, album: rel || '', raiz: root, size: st.size, mtime: Math.round(st.mtimeMs),
                tipo: VIDEO_EXT.has(ext) ? 'video' : 'foto', ext };
              if (f.tipo === 'foto') {
                try {
                  const [head, tail] = await leerPedazos(full, st.size);
                  const ex = leerExif(head) || leerExif(tail);
                  if (ex) { f.fecha = ex.fecha; if (ex.orientacion > 1) f.giro = ex.orientacion; }
                } catch { /* sin EXIF */ }
              } else {
                const v = await fechaVideo(full);
                f.fecha = v.fecha; f.duracion = v.duracion;
              }
              f.fechaDe = f.fecha ? (f.tipo === 'foto' ? 'exif' : 'video') : 'archivo';
              if (!f.fecha) f.fecha = Math.round(st.mtimeMs);
              nuevas.set(id, f);
            }
          };
          await walk(root, 0);
        }
      }
      this.fotos = nuevas;
      this.store.set('fotos', Object.fromEntries(nuevas));
      this.store.saveNow();
      this.vectores = null;
      this.indice.start({ items: new Map() });
      console.log(`[fotos] ${nuevas.size} fotos y videos en ${this.libs.length} bibliotecas de fotos`);
    } finally {
      this.scanning = false;
      this.status.scanning = false;
      const again = this.again; this.again = null;
      if (again) this.scan(again);
    }
  }

  hay() { return this.libs.length > 0 || this.fotos.size > 0; }
  get(id) { return /^[a-f0-9]{16}$/.test(String(id)) ? this.fotos.get(id) || null : null; }
  albumId(f) { return sha(`album:${f.lib}:${f.album}`); }
  albumNombre(f) {
    if (!f.album) { const lib = this.libs.find((l) => l.id === f.lib); return lib ? lib.name : 'Fotos'; }
    return f.album.split(/[\\/]/).pop();
  }

  pub(id, f) { return { id, fecha: f.fecha, tipo: f.tipo, album: this.albumId(f), albumNombre: this.albumNombre(f), duracion: f.duracion || undefined }; }

  ordenadas() {
    if (!this.cacheOrden || this.cacheOrden.n !== this.fotos.size) {
      this.cacheOrden = { n: this.fotos.size, list: [...this.fotos.entries()].sort((a, b) => b[1].fecha - a[1].fecha) };
    }
    return this.cacheOrden.list;
  }

  // Línea de tiempo y filtros. antes: fecha (ms) para la página siguiente.
  async lista({ antes = null, limite = 200, album = null, persona = null, q = '', anio = null, mes = null } = {}) {
    limite = Math.min(500, Math.max(1, Number(limite) || 200));
    let list = this.ordenadas();
    if (album) list = list.filter(([, f]) => this.albumId(f) === album);
    if (persona) { const set = new Set(this.indice.fotosDe(persona)); list = list.filter(([id]) => set.has(id)); }
    if (anio) list = list.filter(([, f]) => new Date(f.fecha).getFullYear() === Number(anio));
    if (mes) list = list.filter(([, f]) => new Date(f.fecha).getMonth() + 1 === Number(mes));
    let modo = 'fecha';
    if (q && String(q).trim()) {
      const r = await this.buscar(String(q).trim(), list);
      list = r.list; modo = r.modo;
    }
    if (antes != null && modo === 'fecha') list = list.filter(([, f]) => f.fecha < Number(antes));
    const page = list.slice(0, limite);
    return { fotos: page.map(([id, f]) => this.pub(id, f)), mas: list.length > page.length, modo };
  }

  // Sin servicio: palabras contra la carpeta, el nombre del archivo, el mes y el año. Con servicio: también CLIP.
  async buscar(q, list) {
    const ws = norm(q).split(/[^a-z0-9ñ]+/).filter(Boolean);
    const texto = (f) => norm(`${f.album} ${path.basename(f.f, f.ext)} ${MESES[new Date(f.fecha).getMonth()]} ${new Date(f.fecha).getFullYear()} ${f.tipo === 'video' ? 'video' : 'foto'}`);
    const porTexto = list.filter(([, f]) => { const t = texto(f); return ws.every((w) => t.includes(w)); });
    if (!this.indice.listo()) return { list: porTexto, modo: 'fecha' };
    let vec;
    try { vec = await this.indice.textoAVector(q); } catch { return { list: porTexto, modo: 'fecha' }; }
    const vecs = this.cargarVectores();
    const allowed = new Map(list);
    const scored = [];
    for (const [id, v] of vecs) if (allowed.has(id)) { const s = cosine(vec, v); if (s >= 0.2) scored.push([id, s]); }
    scored.sort((a, b) => b[1] - a[1]);
    const seen = new Set();
    const out = [];
    for (const [id, f] of porTexto) { seen.add(id); out.push([id, f]); }
    for (const [id] of scored.slice(0, 300)) if (!seen.has(id)) { seen.add(id); out.push([id, allowed.get(id)]); }
    return { list: out, modo: 'ia' };
  }

  cargarVectores() {
    if (this.vectores) return this.vectores;
    const m = new Map();
    const dir = path.join(this.dir, 'clip');
    let files = [];
    try { files = fs.readdirSync(dir); } catch { files = []; }
    for (const name of files) {
      const id = name.replace(/\.bin$/, '');
      if (!this.fotos.has(id)) continue;
      const b = fs.readFileSync(path.join(dir, name));
      m.set(id, new Float32Array(b.buffer, b.byteOffset, Math.floor(b.length / 4)));
    }
    this.vectores = m;
    return m;
  }

  albumes() {
    const map = new Map();
    for (const [id, f] of this.ordenadas()) {
      const a = this.albumId(f);
      if (!map.has(a)) map.set(a, { id: a, nombre: this.albumNombre(f), ruta: f.album, n: 0, portada: id, hasta: f.fecha, desde: f.fecha });
      const x = map.get(a);
      x.n++; x.desde = Math.min(x.desde, f.fecha);
    }
    return [...map.values()].sort((a, b) => b.hasta - a.hasta);
  }

  // Un día como hoy: las fotos de este día y mes en otros años (de la más reciente a la más vieja).
  diaComoHoy(d = new Date()) {
    const grupos = new Map();
    for (const [id, f] of this.ordenadas()) {
      const x = new Date(f.fecha);
      if (x.getDate() !== d.getDate() || x.getMonth() !== d.getMonth() || x.getFullYear() >= d.getFullYear()) continue;
      const y = x.getFullYear();
      if (!grupos.has(y)) grupos.set(y, []);
      grupos.get(y).push(this.pub(id, f));
    }
    return [...grupos.entries()].sort((a, b) => b[0] - a[0]).map(([anio, fotos]) => ({ anio, hace: d.getFullYear() - anio, fotos: fotos.slice(0, 60) }));
  }

  // ---------- Archivos para ver ----------
  mime(f) { return MIME[f.ext] || 'application/octet-stream'; }

  // ffmpeg de a 2 a la vez (para no ahogar la PC si alguien abre una línea de tiempo enorme).
  async turno(fn) {
    if (this.trabajando >= 2) await new Promise((r) => this.espera.push(r));
    this.trabajando++;
    try { return await fn(); } finally { this.trabajando--; const next = this.espera.shift(); if (next) next(); }
  }

  // Miniatura cuadrada de 320 px (JPG). null si no se pudo.
  async mini(id) {
    const f = this.get(id);
    if (!f || !this.ffmpeg) return null;
    const out = path.join(this.dir, 'mini', `${id}.jpg`);
    try { if (fs.statSync(out).mtimeMs >= f.mtime) return out; } catch { /* hay que hacerla */ }
    if (this.fallaron && this.fallaron.has(id)) return null;
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const vf = `${GIRO[f.giro] || ''}scale=320:320:force_original_aspect_ratio=increase,crop=320:320`;
    const args = f.tipo === 'video' ? ['-v', 'error', '-y', '-ss', '1', '-i', f.f, '-frames:v', '1', '-vf', vf, '-q:v', '4', out]
      : ['-v', 'error', '-y', '-noautorotate', '-i', f.f, '-frames:v', '1', '-vf', vf, '-q:v', '4', out];
    let r = await this.turno(() => run(FFMPEG, args, { timeout: 60000 }));
    if (!r.ok && f.tipo === 'video') r = await this.turno(() => run(FFMPEG, args.filter((x, i) => !(x === '-ss' || args[i - 1] === '-ss')), { timeout: 60000 }));
    if (!r.ok && f.tipo === 'foto') r = await this.turno(() => run(FFMPEG, args.filter((x) => x !== '-noautorotate'), { timeout: 60000 }));
    if (!r.ok || !fs.existsSync(out)) { (this.fallaron = this.fallaron || new Set()).add(id); return null; }
    return out;
  }

  // Para ver en grande: JPG, PNG y WebP tal cual; HEIC pasada a JPG (los navegadores casi no la abren).
  async ver(id) {
    const f = this.get(id);
    if (!f) return null;
    if (f.tipo === 'video' || !['.heic', '.heif'].includes(f.ext)) return { file: f.f, mime: this.mime(f), size: f.size };
    const out = path.join(this.dir, 'ver', `${id}.jpg`);
    try { if (fs.statSync(out).mtimeMs >= f.mtime) return { file: out, mime: 'image/jpeg', size: fs.statSync(out).size }; } catch { /* hay que hacerla */ }
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const r = this.ffmpeg ? await this.turno(() => run(FFMPEG, ['-v', 'error', '-y', '-i', f.f, '-frames:v', '1', '-vf', "scale='min(2560,iw)':-2", '-q:v', '3', out], { timeout: 90000 })) : { ok: false };
    if (r.ok && fs.existsSync(out)) return { file: out, mime: 'image/jpeg', size: fs.statSync(out).size };
    return { file: f.f, mime: this.mime(f), size: f.size }; // el iPhone y Android sí la abren
  }

  // Foto mediana (1280 px, JPG) para mandársela al servicio de IA. Se borra después.
  async preview(id) {
    const f = this.get(id);
    if (!f || f.tipo !== 'foto') return null;
    const out = path.join(os.tmpdir(), `tv-foto-${id}-${crypto.randomBytes(3).toString('hex')}.jpg`);
    const r = await this.turno(() => run(FFMPEG, ['-v', 'error', '-y', '-noautorotate', '-i', f.f, '-frames:v', '1', '-vf', `${GIRO[f.giro] || ''}scale='min(1280,iw)':-2`, '-q:v', '4', out], { timeout: 90000 }));
    return r.ok && fs.existsSync(out) ? out : null;
  }

  estado() {
    return { hay: this.hay(), total: this.fotos.size, fotos: [...this.fotos.values()].filter((f) => f.tipo === 'foto').length,
      videos: [...this.fotos.values()].filter((f) => f.tipo === 'video').length, ia: this.indice.listo(), indexadas: this.indice.hechas(),
      personas: this.indice.personas().length, scanning: this.status.scanning };
  }
}

// ---------- Índice de noche: CLIP y caras con el servidor de aprendizaje de Immich ----------
class IndiceFotos extends TrabajoNocturno {
  constructor({ fotos, ia, fondo }) {
    super({ nombre: 'fotos', titulo: 'Fotos: búsqueda por texto y caras', ia, fondo });
    this.fotos = fotos;
    this.fetch = (...a) => globalThis.fetch(...a);
  }

  get url() { return baseUrl(this.ia.cfg().fotosMl.url) ? String(this.ia.cfg().fotosMl.url).replace(/\/+$/, '') : ''; }
  listo() { return this.ia.on('fotos') && !!this.url; }
  puede() { return this.listo() && this.fotos.ffmpeg; }
  st() { return this.fotos.store; }
  idx() { return this.st().get('indice') || {}; }
  hechas() { return Object.keys(this.idx()).length; }
  nombreDe(id) { const f = this.fotos.get(id); return f ? path.basename(f.f) : id; }

  pendientes() {
    const idx = this.idx();
    return [...this.fotos.fotos.entries()].filter(([id, f]) => f.tipo === 'foto' && !(idx[id] && idx[id].v === INDICE_V && idx[id].mtime === f.mtime)).map(([id]) => id);
  }

  async predict(entries, { image = null, text = null }) {
    const fd = new FormData();
    fd.append('entries', JSON.stringify(entries));
    if (image) fd.append('image', new Blob([fs.readFileSync(image)], { type: 'image/jpeg' }), 'foto.jpg');
    if (text != null) fd.append('text', text);
    const headers = {};
    const clave = this.ia.cfg().fotosMl.clave;
    if (clave) headers.Authorization = `Bearer ${clave}`;
    const res = await this.fetch(`${this.url}/predict`, { method: 'POST', body: fd, headers, signal: AbortSignal.timeout(120000) });
    if (!res.ok) throw new Error(`El servicio de fotos respondió ${res.status}`);
    return res.json();
  }

  static vec(x) {
    const a = typeof x === 'string' ? JSON.parse(x) : x;
    return Array.isArray(a) ? Float32Array.from(a) : null;
  }

  async textoAVector(text) {
    const m = this.ia.cfg().fotosMl.clip;
    const r = await this.predict({ clip: { textual: { modelName: m } } }, { text });
    const v = IndiceFotos.vec(r.clip);
    if (!v) throw new Error('El servicio de fotos no devolvió el texto como vector');
    return v;
  }

  async probar() {
    if (!this.url) return { ok: false, error: 'Falta la dirección del servicio de fotos' };
    try { const v = await this.textoAVector('una foto'); return { ok: true, dimensiones: v.length }; } catch (err) { return { ok: false, error: err.message }; }
  }

  async hacer(id) {
    const f = this.fotos.get(id);
    if (!f) return;
    const prev = await this.fotos.preview(id);
    if (!prev) { this.marcar(id, f, { error: 'no se pudo leer' }); return; }
    try {
      const c = this.ia.cfg().fotosMl;
      const r = await this.predict({ clip: { visual: { modelName: c.clip } },
        'facial-recognition': { detection: { modelName: c.rostros, options: { minScore: 0.7 } }, recognition: { modelName: c.rostros } } }, { image: prev });
      const v = IndiceFotos.vec(r.clip);
      if (v) {
        const dir = path.join(this.fotos.dir, 'clip');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, `${id}.bin`), Buffer.from(v.buffer));
        if (this.fotos.vectores) this.fotos.vectores.set(id, v);
      }
      const caras = [];
      for (const face of r['facial-recognition'] || []) {
        const b = face.boundingBox || {};
        if ((b.x2 - b.x1) < 40 || (b.y2 - b.y1) < 40) continue; // caras muy chiquitas: no se reconocen bien
        const e = IndiceFotos.vec(face.embedding);
        if (!e) continue;
        caras.push({ p: this.agrupar(e, id), box: [b.x1, b.y1, b.x2, b.y2].map(Math.round) });
      }
      this.marcar(id, f, { clip: !!v, caras });
    } finally { fs.rm(prev, { force: true }, () => {}); }
  }

  marcar(id, f, data) {
    const idx = this.idx();
    idx[id] = { v: INDICE_V, mtime: f.mtime, ...data };
    this.st().set('indice', idx);
    this.st().saveSoon();
  }

  // Une la cara con la persona más parecida, o crea una persona nueva. Devuelve el id de la persona.
  agrupar(e, fotoId) {
    const ps = this.st().get('personas') || {};
    let best = null;
    for (const [pid, p] of Object.entries(ps)) {
      const s = cosine(e, p.c);
      if (s >= MISMA_PERSONA && (!best || s > best.s)) best = { pid, s };
    }
    if (best) {
      const p = ps[best.pid];
      const n = p.n + 1;
      p.c = p.c.map((x, i) => Math.round(((x * p.n + e[i]) / n) * 1e5) / 1e5);
      p.n = n;
    } else {
      best = { pid: crypto.randomBytes(6).toString('hex') };
      ps[best.pid] = { n: 1, c: Array.from(e, (x) => Math.round(x * 1e5) / 1e5), portada: fotoId, nombre: '' };
    }
    this.st().set('personas', ps);
    return best.pid;
  }

  // Personas con al menos 3 fotos (las demás suelen ser gente de paso).
  personas() {
    const ps = this.st().get('personas') || {};
    return Object.entries(ps).filter(([, p]) => p.n >= 3).map(([id, p]) => ({ id, nombre: p.nombre || '', n: p.n, portada: p.portada }))
      .sort((a, b) => (b.nombre ? 1 : 0) - (a.nombre ? 1 : 0) || b.n - a.n);
  }

  nombrar(pid, nombre) {
    const ps = this.st().get('personas') || {};
    if (!ps[pid]) throw Object.assign(new Error('Esa persona no existe'), { status: 404 });
    ps[pid].nombre = String(nombre || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 60);
    this.st().set('personas', ps);
    this.st().saveNow();
    return { id: pid, nombre: ps[pid].nombre, n: ps[pid].n, portada: ps[pid].portada };
  }

  fotosDe(pid) {
    const idx = this.idx();
    return Object.entries(idx).filter(([, x]) => (x.caras || []).some((c) => c.p === pid)).map(([id]) => id);
  }
}

module.exports = { Fotos, IndiceFotos, leerExif, MIME };
