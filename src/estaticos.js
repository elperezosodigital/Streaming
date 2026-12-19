// La página web y sus archivos (html, css, js, íconos, imágenes de los temas).
// Cada archivo se lee una vez y queda en memoria, ya comprimido (brotli y gzip) si es de texto. Lleva ETag:
// cuando el navegador ya lo tiene, se contesta 304 sin mandarlo otra vez. Si el archivo cambia en el disco
// (una actualización), se nota por su tamaño y fecha y se vuelve a leer.
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const TEXT = new Set(['.html', '.js', '.css', '.svg', '.json', '.txt', '.vtt']);
const MAX_CACHED = 4 * 1024 * 1024; // archivos más grandes se mandan directo del disco

function createStatic({ root, types }) {
  const cache = new Map(); // archivo -> { size, mtimeMs, etag, type, raw, gz, br }

  function load(file, st) {
    const ext = path.extname(file).toLowerCase();
    const entry = { size: st.size, mtimeMs: st.mtimeMs, etag: `"${st.size.toString(36)}-${Math.round(st.mtimeMs).toString(36)}"`,
      type: types[ext] || 'application/octet-stream', text: TEXT.has(ext), raw: null, gz: null, br: null };
    entry.ready = fs.promises.readFile(file).then((raw) => {
      entry.raw = raw;
      if (!entry.text || raw.length < 1024) return entry;
      // Se comprime una sola vez, con la mejor compresión (no hay prisa: después sale de memoria).
      return Promise.all([
        new Promise((resolve) => zlib.gzip(raw, { level: 9 }, (err, out) => { if (!err) entry.gz = out; resolve(); })),
        new Promise((resolve) => zlib.brotliCompress(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length } },
          (err, out) => { if (!err) entry.br = out; resolve(); })),
      ]).then(() => entry);
    });
    return entry;
  }

  function serve(urlPath, req, res, fail) {
    // /tele/ (app de tele: Samsung, LG, Vega) y cualquier carpeta sirven su index.html.
    let rel;
    try { rel = decodeURIComponent(urlPath); } catch { return fail(400, 'Dirección mal escrita'); }
    if (rel.includes('\0')) return fail(400, 'Dirección mal escrita');
    rel = rel === '/' ? 'index.html' : rel.endsWith('/') ? `${rel.slice(1)}index.html` : rel.slice(1);
    const file = path.normalize(path.join(root, rel));
    if (!file.startsWith(root + path.sep)) return fail(404, 'No encontrado');
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) return fail(404, 'No encontrado');
      let entry = cache.get(file);
      if (!entry || entry.size !== st.size || entry.mtimeMs !== st.mtimeMs) {
        if (st.size > MAX_CACHED) return sendFromDisk(file, st, req, res);
        entry = load(file, st);
        cache.set(file, entry);
      }
      entry.ready.then(() => send(entry, req, res), () => { cache.delete(file); fail(404, 'No encontrado'); });
    });
  }

  function headersOf(entry) {
    // html, js y css: el navegador pregunta siempre si cambió (304 si no), así una actualización se ve al momento.
    // Imágenes e íconos: una hora sin preguntar.
    return { 'Content-Type': entry.type, ETag: entry.etag, 'Cache-Control': entry.text ? 'no-cache' : 'public, max-age=3600' };
  }

  function send(entry, req, res) {
    const headers = headersOf(entry);
    if (entry.gz || entry.br) headers.Vary = 'Accept-Encoding';
    if (req.headers['if-none-match'] === entry.etag) { res.writeHead(304, headers); return res.end(); }
    const accept = String(req.headers['accept-encoding'] || '');
    let body = entry.raw;
    if (entry.br && /\bbr\b/.test(accept)) { body = entry.br; headers['Content-Encoding'] = 'br'; }
    else if (entry.gz && /\bgzip\b/.test(accept)) { body = entry.gz; headers['Content-Encoding'] = 'gzip'; }
    headers['Content-Length'] = body.length;
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  function sendFromDisk(file, st, req, res) {
    const ext = path.extname(file).toLowerCase();
    const headers = headersOf({ type: types[ext] || 'application/octet-stream', text: false, etag: `"${st.size.toString(36)}-${Math.round(st.mtimeMs).toString(36)}"` });
    if (req.headers['if-none-match'] === headers.ETag) { res.writeHead(304, headers); return res.end(); }
    res.writeHead(200, { ...headers, 'Content-Length': st.size });
    if (req.method === 'HEAD') return res.end();
    const stream = fs.createReadStream(file);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  }

  return { serve, cache };
}

module.exports = { createStatic };
