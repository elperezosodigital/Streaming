// La página web y sus archivos (html, css, js, íconos, imágenes de los temas).
// Cada archivo se lee una vez y queda en memoria, ya comprimido (brotli y gzip) si es de texto. Lleva ETag:
// cuando el navegador ya lo tiene, se contesta 304 sin mandarlo otra vez. Si el archivo cambia en el disco
// (una actualización), se nota por su tamaño y fecha y se vuelve a leer.
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { preferredEncoding } = require('./http-media');

const TEXT = new Set(['.html', '.js', '.css', '.svg', '.json', '.txt', '.vtt']);
const MAX_CACHED = 4 * 1024 * 1024; // archivos más grandes se mandan directo del disco
const CACHE_BUDGET = 24 * 1024 * 1024; // límite de bytes originales (las variantes se calculan bajo demanda)

function createStatic({ root, types }) {
  const cache = new Map();
  let cachedBytes = 0;
  function remove(file, entry) {
    if (cache.get(file) !== entry) return;
    cachedBytes -= entry.size;
    cache.delete(file);
  }
  function remember(file, entry) {
    cache.set(file, entry);
    cachedBytes += entry.size;
    while (cachedBytes > CACHE_BUDGET || cache.size > 256) {
      const [key, oldest] = cache.entries().next().value;
      remove(key, oldest);
    }
  }

  function load(file, st) {
    const ext = path.extname(file).toLowerCase();
    const entry = { size: st.size, mtimeMs: st.mtimeMs, etag: `"${st.size.toString(36)}-${Math.round(st.mtimeMs).toString(36)}"`,
      type: types[ext] || 'application/octet-stream', text: TEXT.has(ext), variants: new Map() };
    entry.ready = fs.promises.readFile(file);
    return entry;
  }

  // No se bloquea una petición esperando por una variante que ese cliente ni siquiera usa.
  function compressed(entry, encoding, raw) {
    let pending = entry.variants.get(encoding);
    if (!pending) {
      pending = new Promise((resolve, reject) => {
        const done = (err, out) => err ? reject(err) : resolve(out);
        if (encoding === 'br') zlib.brotliCompress(raw, { params: {
          [zlib.constants.BROTLI_PARAM_QUALITY]: 5,
          [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length,
        } }, done);
        else zlib.gzip(raw, { level: 5 }, done);
      });
      entry.variants.set(encoding, pending);
      pending.catch(() => { if (entry.variants.get(encoding) === pending) entry.variants.delete(encoding); });
    }
    return pending;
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
      if (res.destroyed) return;
      if (err || !st.isFile()) return fail(404, 'No encontrado');
      let entry = cache.get(file);
      if (!entry || entry.size !== st.size || entry.mtimeMs !== st.mtimeMs) {
        if (entry) remove(file, entry);
        if (st.size > MAX_CACHED) return sendFromDisk(file, st, req, res);
        entry = load(file, st);
        remember(file, entry);
      } else {
        cache.delete(file); cache.set(file, entry);
      }
      entry.ready.then((raw) => send(entry, raw, req, res), () => {
        remove(file, entry);
        if (!res.destroyed) fail(404, 'No encontrado');
      }).catch(() => { if (!res.destroyed) res.destroy(); });
    });
  }

  function headersOf(entry) {
    // html, js y css: el navegador pregunta siempre si cambió (304 si no), así una actualización se ve al momento.
    // Imágenes e íconos: una hora sin preguntar.
    return { 'Content-Type': entry.type, ETag: entry.etag, 'Cache-Control': entry.text ? 'no-cache' : 'public, max-age=3600' };
  }

  async function send(entry, raw, req, res) {
    if (res.destroyed) return;
    const headers = headersOf(entry);
    if (entry.text) headers.Vary = 'Accept-Encoding';
    if (req.headers['if-none-match'] === entry.etag) { res.writeHead(304, headers); return res.end(); }
    const encoding = entry.text && raw.length >= 1024
      ? preferredEncoding(req.headers['accept-encoding'], ['br', 'gzip']) : null;
    let body = raw;
    if (encoding) {
      try {
        body = await compressed(entry, encoding, raw);
        headers['Content-Encoding'] = encoding;
      } catch { /* si falla la compresión se envía el original */ }
    }
    if (res.destroyed) return;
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
    res.once('close', () => stream.destroy());
    stream.pipe(res);
  }

  return { serve, cache };
}

module.exports = { createStatic };
