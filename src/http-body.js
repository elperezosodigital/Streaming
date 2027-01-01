// JSON acotado; rechazar sin permitir que un cuerpo inválido siga hasta el handler.
'use strict';
const BODY_MAX = 1e5;
const BODY_IDLE_MS = 20000;
const DRAIN_MAX = 8 * 1024 * 1024;
const DRAIN_MS = 1500;

function rejectBody(req, res, status, error) {
  let finished = false, timer = null, drained = 0;
  function cleanup() {
    clearTimeout(timer);
    req.removeListener('data', count);
    req.removeListener('end', finish);
    req.removeListener('close', closed);
    if (res) res.removeListener('close', closed);
  }
  function closed() { finished = true; cleanup(); }
  function finish() {
    if (finished) return;
    finished = true; cleanup();
    if (!res || res.headersSent || res.destroyed) { req.destroy(); return; }
    const text = JSON.stringify({ error });
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(text), 'Cache-Control': 'no-store', Connection: 'close' });
    // Si se pudo consumir el cuerpo, Node cierra normalmente sin resetear el TCP antes
    // de que el cliente lea el 413. Una entrada incompleta se corta tras responder.
    if (req.complete || req.readableEnded) res.end(text);
    else res.end(text, () => req.destroy());
  }
  function count(chunk) { drained += chunk.length; if (drained >= DRAIN_MAX) finish(); }
  const length = Number(req.headers['content-length']);
  if (status !== 413 || req.complete || req.readableEnded || length > DRAIN_MAX) { finish(); return; }
  // Descartar sin almacenar y con límites estrictos de bytes/tiempo. Un cliente HTTP
  // que todavía escribe unos MB recibe así 413 en vez de ECONNRESET por cierre abrupto.
  req.on('data', count);
  req.once('end', finish);
  req.once('close', closed);
  if (res) res.once('close', closed);
  timer = setTimeout(finish, DRAIN_MS);
  req.resume();
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0, done = false;
    const stop = (status, error) => {
      if (done) return;
      done = true;
      clearTimeout(idle);
      chunks.length = 0;
      rejectBody(req, req.res, status, error);
      // No se resuelve: quien esperaba el cuerpo no sigue con un pedido ya rechazado.
    };
    let idle = setTimeout(() => stop(408, 'El pedido llegó incompleto'), BODY_IDLE_MS);
    if (Number(req.headers['content-length']) > BODY_MAX) return stop(413, 'El pedido es demasiado grande');
    req.on('data', (c) => {
      if (done) return;
      size += c.length;
      if (size > BODY_MAX) return stop(413, 'El pedido es demasiado grande');
      chunks.push(c);
      clearTimeout(idle);
      idle = setTimeout(() => stop(408, 'El pedido llegó incompleto'), BODY_IDLE_MS);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      clearTimeout(idle);
      try { const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); resolve(v && typeof v === 'object' ? v : {}); } catch { resolve({}); }
    });
    req.on('close', () => { clearTimeout(idle); });
  });
}
module.exports = { readBody, rejectBody, BODY_MAX, DRAIN_MAX, DRAIN_MS };
