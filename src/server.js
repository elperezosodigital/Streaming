// Servidor de streaming: sirve la biblioteca y el reproductor web.
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Library } = require('./library');
const { hasFfmpeg, probe, streamTranscoded } = require('./transcode');

// ---------- Configuración ----------
function loadConfig() {
  const file = process.env.CONFIG || path.join(__dirname, '..', 'config.json');
  let cfg = {};
  if (fs.existsSync(file)) cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  const list = (v) => (v ? v.split(',').map((s) => s.trim()).filter(Boolean) : null);
  return {
    port: Number(process.env.PORT || cfg.port || 8080),
    host: process.env.HOST || cfg.host || '0.0.0.0',
    videoDirs: list(process.env.VIDEO_DIRS) || cfg.videoDirs || [],
    musicDirs: list(process.env.MUSIC_DIRS) || cfg.musicDirs || [],
    password: process.env.PASSWORD || cfg.password || '',
  };
}

const config = loadConfig();
const library = new Library(config);
const PUBLIC = path.join(__dirname, '..', 'public');
let ffmpegAvailable = false;

// ---------- Utilidades ----------
const STATIC_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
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
  res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Streaming", charset="UTF-8"' });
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
  if (!checkAuth(req, res)) return;
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;

  if (p === '/api/library' && req.method === 'GET') {
    return sendJSON(res, 200, { ...library.toJSON(), ffmpeg: ffmpegAvailable });
  }
  if (p === '/api/rescan' && req.method === 'POST') {
    await library.scan();
    return sendJSON(res, 200, { ok: true, scannedAt: library.scannedAt, total: library.items.size });
  }

  let m = /^\/api\/info\/([a-f0-9]{16})$/.exec(p);
  if (m) {
    const item = library.get(m[1]);
    if (!item) return sendJSON(res, 404, { error: 'No existe' });
    const info = ffmpegAvailable ? await probe(item.file) : null;
    return sendJSON(res, 200, { duration: info ? info.duration : null });
  }

  m = /^\/stream\/([a-f0-9]{16})$/.exec(p);
  if (m) {
    const item = library.get(m[1]);
    if (!item) return sendJSON(res, 404, { error: 'No existe' });
    if (item.needsTranscode) {
      if (!ffmpegAvailable) return sendJSON(res, 415, { error: 'Este formato necesita ffmpeg instalado en el servidor' });
      const t = Math.max(0, Number(url.searchParams.get('t')) || 0);
      return streamTranscoded(item, t, req, res);
    }
    return streamFile(item, req, res);
  }

  if (req.method === 'GET') return serveStatic(p, res);
  sendJSON(res, 404, { error: 'No encontrado' });
}

async function main() {
  if (!config.videoDirs.length && !config.musicDirs.length) {
    console.warn('Aviso: no hay carpetas configuradas. Copia config.example.json a config.json y edítalo.');
  }
  ffmpegAvailable = await hasFfmpeg();
  console.log(ffmpegAvailable ? 'ffmpeg encontrado: mkv/avi se convertirán al vuelo.' : 'ffmpeg no encontrado: solo se reproducirán formatos nativos (mp4, webm, mp3...).');
  await library.scan();

  http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      console.error(err);
      if (!res.headersSent) sendJSON(res, 500, { error: 'Error interno' });
      else res.end();
    });
  }).listen(config.port, config.host, () => {
    console.log(`Listo: abre http://localhost:${config.port} en tu navegador`);
  });
}

main();
