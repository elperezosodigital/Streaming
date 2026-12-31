// Negociación HTTP y rangos: funciones puras para poder probar entradas hostiles sin abrir un puerto.
'use strict';

function encodingQuality(header, encoding) {
  let exact, wildcard;
  for (const token of String(header || '').split(',')) {
    const [name, ...params] = token.trim().toLowerCase().split(';');
    let q = 1;
    for (const param of params) {
      const match = /^\s*q\s*=\s*(.*)$/.exec(param);
      if (!match) continue;
      const value = match[1].trim();
      q = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(value) ? Number(value) : 0;
    }
    if (name.trim() === encoding) exact = Math.max(exact ?? 0, q);
    else if (name.trim() === '*') wildcard = Math.max(wildcard ?? 0, q);
  }
  return exact ?? wildcard ?? 0;
}

function preferredEncoding(header, available) {
  let best = null, quality = 0;
  for (const encoding of available) {
    const q = encodingQuality(header, encoding);
    if (q > quality) { best = encoding; quality = q; }
  }
  return best;
}

// Un solo intervalo de bytes, como antes. null = no se puede satisfacer (416).
function parseRange(range, size) {
  if (!Number.isSafeInteger(size) || size <= 0 || typeof range !== 'string') return null;
  const m = /^bytes=(\d*)-(\d*)$/i.exec(range);
  if (!m || (!m[1] && !m[2])) return null;
  if (!m[1]) {
    const suffix = Number(m[2]);
    if (suffix <= 0) return null;
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(m[1]);
  const end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (!Number.isSafeInteger(start) || start >= size || end < start) return null;
  return { start, end };
}

module.exports = { encodingQuality, preferredEncoding, parseRange };
