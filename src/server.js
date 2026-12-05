// TicoVibes: servidor de streaming que sirve la biblioteca y el reproductor web.
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { Library, TYPE_LABELS } = require('./library');
const { JsonStore } = require('./store');
const { hasFfmpeg, probe, streamTranscoded, detectCapabilities, caps, QUALITIES } = require('./transcode');
const { Meta } = require('./meta');
const { createVoice } = require('./voice');
const { Optimizer } = require('./optimize');

// ---------- Configuración ----------
function loadConfig() {
  const file = process.env.CONFIG || path.join(__dirname, '..', 'config.json');
  let cfg = {};
  if (fs.existsSync(file)) cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  const list = (v) => (v ? v.split(',').map((s) => s.trim()).filter(Boolean) : null);
  const root = path.join(__dirname, '..');
  return {
    port: Number(process.env.PORT || cfg.port || 8080),
    host: process.env.HOST || cfg.host || '0.0.0.0',
    // "videoDirs" (versión anterior) se trata como películas.
    movieDirs: list(process.env.MOVIE_DIRS) || cfg.movieDirs || list(process.env.VIDEO_DIRS) || cfg.videoDirs || [],
    showDirs: list(process.env.SHOW_DIRS) || cfg.showDirs || [],
    musicDirs: list(process.env.MUSIC_DIRS) || cfg.musicDirs || [],
    password: process.env.PASSWORD || cfg.password || '',
    // Voz (Siri/Alexa): token secreto, puerto aparte que solo atiende voz (para Tailscale Funnel)
    // y dirección pública con la que se arman los enlaces firmados.
    voiceToken: process.env.VOICE_TOKEN || cfg.voiceToken || '',
    voicePort: Number(process.env.VOICE_PORT || cfg.voicePort || 0),
    publicUrl: process.env.PUBLIC_URL || cfg.publicUrl || '',
    // Tarjeta gráfica para convertir: "auto", "none", "h264_nvenc", "h264_qsv" o "h264_amf".
    hwaccel: process.env.HWACCEL || cfg.hwaccel || 'auto',
    // Aquí se guardan miniaturas, etiquetas leídas y el minuto donde quedaste.
    dataDir: path.resolve(root, process.env.DATA_DIR || cfg.dataDir || 'data'),
  };
}

const config = loadConfig();
const meta = new Meta(config);

// Bibliotecas: se crean y editan desde la pantalla "Bibliotecas" y se guardan en data/libraries.json.
const libStore = new JsonStore(path.join(config.dataDir, 'libraries.json'));
if (!libStore.get('list')) {
  // Primera vez: si hay carpetas en config.json o variables de entorno, se convierten en bibliotecas.
  const seed = [];
  if (config.movieDirs.length) seed.push({ name: 'Películas', type: 'movies', paths: config.movieDirs });
  if (config.showDirs.length) seed.push({ name: 'Series', type: 'shows', paths: config.showDirs });
  if (config.musicDirs.length) seed.push({ name: 'Música', type: 'music', paths: config.musicDirs });
  libStore.set('list', seed.map((l) => ({ id: crypto.randomBytes(6).toString('hex'), ...l })));
  libStore.saveNow();
}
const library = new Library({ libraries: libStore.get('list') });
const optimizer = new Optimizer(config);
optimizer.library = library;
library.onScanned = (lib) => {
  meta.enrich(lib).catch((err) => console.error('[etiquetas]', err)).finally(() => optimizer.next());
};
const PUBLIC = path.join(__dirname, '..', 'public');
let ffmpegAvailable = false;

// ---------- Utilidades ----------
const STATIC_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.json': 'application/json; charset=utf-8',
};

function sendJSON(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function checkAuth(req, res) {
  if (!config.password) return true;
  const header = req.headers.authorization || '';
  const [scheme, encoded] = header.split(' ');
  if (scheme === 'Basic' && encoded) {
    const pass = Buffer.from(encoded, 'base64').toString().split(':').slice(1).join(':');
    const a = Buffer.from(pass);
    const b = Buffer.from(config.password);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) return true;
  }
  res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="TicoVibes", charset="UTF-8"' });
  res.end('Se necesita contraseña');
  return false;
}

function serveStatic(urlPath, res) {
  const rel = urlPath === '/' ? 'index.html' : urlPath.slice(1);
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep)) return sendJSON(res, 403, { error: 'Prohibido' });
  fs.readFile(file, (err, data) => {
    if (err) return sendJSON(res, 404, { error: 'No encontrado' });
    res.writeHead(200, { 'Content-Type': STATIC_TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
}

function serveFile(file, req, res, extraHeaders = {}) {
  fs.stat(file, (err, st) => {
    if (err) return sendJSON(res, 404, { error: 'No encontrado' });
    const type = STATIC_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
    const etag = `"${st.size}-${Math.round(st.mtimeMs)}"`;
    if (req.headers['if-none-match'] === etag) { res.writeHead(304); return res.end(); }
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, ETag: etag, ...extraHeaders });
    fs.createReadStream(file).pipe(res);
  });
}

function cleanPaths(paths) {
  return [...new Set((paths || []).map((x) => path.resolve(String(x).trim())).filter(Boolean))];
}

function validateLibrary(body) {
  if (!body || !body.name || !String(body.name).trim()) return 'Ponle un nombre a la biblioteca';
  if (!TYPE_LABELS[body.type]) return 'Tipo de biblioteca no válido';
  const paths = cleanPaths(body.paths);
  if (!paths.length) return 'Agrega al menos una carpeta';
  for (const dir of paths) {
    try {
      if (!fs.statSync(dir).isDirectory()) return `No es una carpeta: ${dir}`;
    } catch {
      return `No se encuentra la carpeta: ${dir}`;
    }
  }
  return null;
}

function saveLibraries(list) {
  libStore.set('list', list);
  libStore.saveNow();
  library.setLibraries(list);
}

// ?background=1 responde enseguida y escanea en segundo plano (la pantalla consulta el avance).
async function runScan(libId, url, res) {
  const job = library.scan(libId);
  if (url.searchParams.get('background')) {
    job.catch((e) => console.error(e));
    return sendJSON(res, 202, { started: true });
  }
  await job;
  return sendJSON(res, 200, { ok: true, scannedAt: library.scannedAt, total: library.items.size });
}

async function listDirs(dir) {
  if (!dir) {
    // Raíz: en Windows, las unidades (C:, D:, discos SSD...); en Mac/Linux, "/" y la carpeta personal.
    const roots = [];
    if (process.platform === 'win32') {
      for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
        const drive = `${letter}:\\`;
        if (fs.existsSync(drive)) roots.push({ name: `${letter}:`, path: drive });
      }
    } else {
      roots.push({ name: 'Carpeta personal', path: os.homedir() }, { name: '/', path: '/' });
      for (const mnt of ['/Volumes', '/mnt', '/media']) if (fs.existsSync(mnt)) roots.push({ name: mnt, path: mnt });
    }
    return { path: null, parent: null, dirs: roots };
  }
  const full = path.resolve(dir);
  let entries = [];
  try {
    entries = await fs.promises.readdir(full, { withFileTypes: true });
  } catch (err) {
    return { path: full, parent: parentOf(full), dirs: [], error: `No se puede abrir: ${err.code || err.message}` };
  }
  const dirs = entries
    .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !e.name.startsWith('$') && e.name !== 'System Volume Information')
    .map((e) => ({ name: e.name, path: path.join(full, e.name) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'es', { numeric: true, sensitivity: 'base' }));
  return { path: full, parent: parentOf(full), dirs };
}

function parentOf(full) {
  const up = path.dirname(full);
  return up === full ? '' : up; // '' = volver a la lista de unidades
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 1e5) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch { resolve({}); } });
  });
}

// Streaming con soporte de "Range": permite adelantar/retroceder sin descargar todo.
function streamFile(item, req, res) {
  const size = item.size;
  const range = req.headers.range;
  const headers = { 'Content-Type': item.mime, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };

  if (!range) {
    res.writeHead(200, { ...headers, 'Content-Length': size });
    if (req.method === 'HEAD') return res.end();
    return fs.createReadStream(item.file).pipe(res);
  }

  const m = /^bytes=(\d*)-(\d*)$/.exec(range);
  let start = m && m[1] !== '' ? Number(m[1]) : NaN;
  let end = m && m[2] !== '' ? Number(m[2]) : size - 1;
  if (m && m[1] === '' && m[2] !== '') { start = size - Number(m[2]); end = size - 1; } // bytes=-500
  if (!m || Number.isNaN(start) || start < 0 || start >= size || end < start) {
    res.writeHead(416, { 'Content-Range': `bytes */${size}` });
    return res.end();
  }
  end = Math.min(end, size - 1);

  res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
  if (req.method === 'HEAD') return res.end();
  const stream = fs.createReadStream(item.file, { start, end });
  stream.pipe(res);
  req.on('close', () => stream.destroy());
}

// ---------- Rutas ----------
async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  // La voz usa su propio token y los enlaces firmados no llevan contraseña.
  if (await voice.route(req, res, url)) return;
  if (!checkAuth(req, res)) return;
  const p = url.pathname;

  // Reproductores (web, Fire TV, Android) escuchan aquí las órdenes de Siri y Alexa.
  if (p === '/api/remote/events' && req.method === 'GET') return voice.events(req, res, url);

  if (p === '/api/library' && req.method === 'GET') {
    return sendJSON(res, 200, { ...library.toJSON(), ffmpeg: ffmpegAvailable, encoder: caps.encoderLabel,
      optimized: optimizer.all(),
      tagStatus: meta.status, libraryCount: library.libraries.length });
  }
  if (p === '/api/rescan' && req.method === 'POST') {
    return runScan(null, url, res);
  }

  // ----- Bibliotecas (pantalla de administración) -----
  if (p === '/api/libraries' && req.method === 'GET') {
    return sendJSON(res, 200, { libraries: library.summary(), status: library.status, tagStatus: meta.status, types: TYPE_LABELS });
  }
  if (p === '/api/libraries' && req.method === 'POST') {
    const body = await readBody(req);
    const err = validateLibrary(body);
    if (err) return sendJSON(res, 400, { error: err });
    const lib = { id: crypto.randomBytes(6).toString('hex'), name: body.name.trim(), type: body.type, paths: cleanPaths(body.paths) };
    saveLibraries([...libStore.get('list'), lib]);
    library.scan(lib.id).catch((e) => console.error(e)); // se escanea sola al crearla
    return sendJSON(res, 201, lib);
  }
  let m = /^\/api\/libraries\/([a-f0-9]{12})(\/scan)?$/.exec(p);
  if (m) {
    const list = libStore.get('list');
    const lib = list.find((l) => l.id === m[1]);
    if (!lib) return sendJSON(res, 404, { error: 'No existe esa biblioteca' });
    if (m[2] && req.method === 'POST') return runScan(lib.id, url, res);
    if (req.method === 'PUT') {
      const body = await readBody(req);
      const err = validateLibrary(body);
      if (err) return sendJSON(res, 400, { error: err });
      const updated = { ...lib, name: body.name.trim(), type: body.type, paths: cleanPaths(body.paths) };
      saveLibraries(list.map((l) => (l.id === lib.id ? updated : l)));
      library.scan(lib.id).catch((e) => console.error(e));
      return sendJSON(res, 200, updated);
    }
    if (req.method === 'DELETE') {
      saveLibraries(list.filter((l) => l.id !== lib.id));
      return sendJSON(res, 200, { ok: true });
    }
  }

  // ----- Versiones livianas preparadas por adelantado -----
  if (p === '/api/optimize' && req.method === 'POST') {
    if (!ffmpegAvailable) return sendJSON(res, 415, { error: 'Necesita ffmpeg instalado en el servidor' });
    const body = await readBody(req);
    // Acepta ids de películas, episodios o series completas (opcionalmente una temporada).
    const ids = [];
    for (const id of body.ids || []) {
      if (library.shows.has(id)) {
        for (const ep of library.items.values()) {
          if (ep.showId === id && (body.season == null || ep.season === Number(body.season))) ids.push(ep.id);
        }
      } else if (library.items.has(id) && library.items.get(id).kind === 'video') {
        ids.push(id);
      }
    }
    return sendJSON(res, 200, { added: optimizer.add(ids) });
  }
  m = /^\/api\/optimize\/([a-f0-9]{16})$/.exec(p);
  if (m && req.method === 'DELETE') {
    const ids = library.shows.has(m[1])
      ? [...library.items.values()].filter((i) => i.showId === m[1]).map((i) => i.id) : [m[1]];
    ids.forEach((id) => optimizer.remove(id));
    return sendJSON(res, 200, { ok: true });
  }

  // Explorador de carpetas del servidor, para elegir dónde están las películas.
  if (p === '/api/fs' && req.method === 'GET') {
    return sendJSON(res, 200, await listDirs(url.searchParams.get('path')));
  }

  m = /^\/api\/info\/([a-f0-9]{16})$/.exec(p);
  if (m) {
    const item = library.items.get(m[1]);
    if (!item) return sendJSON(res, 404, { error: 'No existe' });
    if (item.duration) return sendJSON(res, 200, { duration: item.duration });
    const info = ffmpegAvailable ? await probe(item.file) : null;
    return sendJSON(res, 200, { duration: info ? info.duration : null });
  }

  // Carátula, póster o miniatura. Para una serie, ?season=N da el póster de la temporada.
  m = /^\/art\/([a-f0-9]{16})$/.exec(p);
  if (m) {
    const target = library.get(m[1]);
    if (!target) return sendJSON(res, 404, { error: 'No existe' });
    let file = null;
    if (target.seasonImages) {
      const season = url.searchParams.get('season');
      if (season != null) file = target.seasonImages[Number(season)] || null;
      if (!file) file = target.imageFile;
      if (!file) {
        // Sin póster: usamos la imagen del primer episodio.
        const first = [...library.items.values()]
          .filter((i) => i.showId === target.id && (season == null || i.season === Number(season)))
          .sort((a, b) => (a.season - b.season) || ((a.episode || 0) - (b.episode || 0)))[0];
        if (first) file = await meta.art(first);
      }
    } else {
      file = await meta.art(target);
      if (!file && target.kind === 'audio') {
        // Esta canción no trae carátula: probamos con otra del mismo álbum.
        const key = meta.artKey(target);
        for (const other of library.items.values()) {
          if (other === target || other.kind !== 'audio' || meta.artKey(other) !== key) continue;
          file = await meta.art(other);
          if (file) break;
        }
      }
    }
    if (!file) return sendJSON(res, 404, { error: 'Sin imagen' });
    return serveFile(file, req, res, { 'Cache-Control': 'private, max-age=86400' });
  }

  m = /^\/api\/subs\/([a-f0-9]{16})\/(\d+)$/.exec(p);
  if (m) {
    const item = library.items.get(m[1]);
    if (!item) return sendJSON(res, 404, { error: 'No existe' });
    const vtt = meta.subtitle(item, Number(m[2]), Math.max(0, Number(url.searchParams.get('offset')) || 0));
    if (vtt == null) return sendJSON(res, 404, { error: 'No existe' });
    res.writeHead(200, { 'Content-Type': 'text/vtt; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(vtt);
  }

  // Minuto donde quedaste, guardado en el servidor para seguir en otro dispositivo.
  if (p === '/api/progress' && req.method === 'GET') return sendJSON(res, 200, meta.progress.all());
  m = /^\/api\/progress\/([a-f0-9]{16})$/.exec(p);
  if (m && req.method === 'POST') {
    if (!library.items.has(m[1])) return sendJSON(res, 404, { error: 'No existe' });
    const body = await readBody(req);
    if (body.reset) meta.progress.delete(m[1]);
    else meta.saveProgress(m[1], Number(body.t), Number(body.duration));
    return sendJSON(res, 200, { ok: true });
  }

  m = /^\/stream\/([a-f0-9]{16})$/.exec(p);
  if (m) {
    const item = library.items.get(m[1]);
    if (!item) return sendJSON(res, 404, { error: 'No existe' });
    return streamItem(item, req, res, url);
  }

  if (req.method === 'GET') return serveStatic(p, res);
  sendJSON(res, 404, { error: 'No encontrado' });
}

function streamItem(item, req, res, url) {
  // ?q=1080|720|480 pide una versión más liviana, convertida al vuelo.
  // ?direct=1 manda el archivo original con Range aunque sea mkv/avi (apps con reproductor
  // propio, como ExoPlayer en Android/Fire TV, lo leen sin convertir).
  if (url.searchParams.get('direct')) return streamFile(item, req, res);
  // ?v=liviana usa la versión 1080p preparada por adelantado (MP4 normal, se adelanta sin convertir).
  if (url.searchParams.get('v') === 'liviana') {
    const file = optimizer.ready(item.id);
    if (!file) return sendJSON(res, 404, { error: 'La versión liviana no está lista' });
    return streamFile({ file, size: fs.statSync(file).size, mime: 'video/mp4' }, req, res);
  }
  const q = url.searchParams.get('q');
  const quality = item.kind === 'video' && QUALITIES[q] ? q : 'original';
  if (item.needsTranscode || quality !== 'original') {
    if (!ffmpegAvailable) return sendJSON(res, 415, { error: 'Esto necesita ffmpeg instalado en el servidor' });
    const t = Math.max(0, Number(url.searchParams.get('t')) || 0);
    return streamTranscoded(item, t, req, res, quality);
  }
  return streamFile(item, req, res);
}

const voice = createVoice({
  library,
  token: config.voiceToken,
  secret: config.voiceToken ? crypto.createHash('sha256').update('firma:' + config.voiceToken).digest('hex') : '',
  publicUrl: config.publicUrl,
  streamItem,
  progressOf: (id) => meta.progress.get(id),
});

// Puerto solo-voz: es lo único que se publica a internet (Tailscale Funnel) para Alexa.
async function handleVoiceOnly(req, res) {
  const url = new URL(req.url, 'http://localhost');
  if (await voice.route(req, res, url)) return;
  sendJSON(res, 404, { error: 'No encontrado' });
}

async function main() {
  ffmpegAvailable = await hasFfmpeg();
  meta.ffmpeg = ffmpegAvailable;
  if (ffmpegAvailable) {
    await detectCapabilities(config.hwaccel);
    optimizer.enabled = true;
    console.log(`ffmpeg encontrado. Conversión con: ${caps.encoderLabel}${caps.tonemap ? ', HDR a SDR disponible' : ''}.`);
  } else {
    console.log('ffmpeg no encontrado: solo se reproducirán formatos nativos (mp4, webm, mp3...) y sin elegir calidad.');
  }
  if (!library.libraries.length) console.log('Aún no hay bibliotecas: créalas desde la pantalla "Bibliotecas" en el navegador.');
  await library.scan();

  http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      console.error(err);
      if (!res.headersSent) sendJSON(res, 500, { error: 'Error interno' });
      else res.end();
    });
  }).listen(config.port, config.host, () => {
    console.log(`TicoVibes listo: abre http://localhost:${config.port} en tu navegador`);
  });

  if (config.voicePort) {
    http.createServer((req, res) => {
      handleVoiceOnly(req, res).catch((err) => {
        console.error(err);
        if (!res.headersSent) sendJSON(res, 500, { error: 'Error interno' });
        else res.end();
      });
    }).listen(config.voicePort, '127.0.0.1', () => {
      console.log(`Voz (Siri/Alexa) en http://127.0.0.1:${config.voicePort} ${config.voiceToken ? '' : '(falta voiceToken: apagada)'}`);
    });
  }
}

function shutdown() {
  optimizer.stop();
  meta.tags.saveNow();
  meta.progress.saveNow();
  optimizer.jobs.saveNow();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

main();
