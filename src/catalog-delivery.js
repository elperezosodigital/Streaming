// Extensión optativa de /api/library. Los clientes antiguos siguen recibiendo el JSON completo.
'use strict';
const crypto = require('node:crypto');
const MAX_PAGE = 2000;

function heavyPart(obj) {
  const buf = Buffer.from(JSON.stringify(obj).slice(0, -1));
  const hash = crypto.createHash('sha1').update(buf).digest();
  return { buf, hash, tag: hash.toString('base64url'), data: obj };
}

function pageSpec(url) {
  if (!url.searchParams.has('limit') && !url.searchParams.has('offset') && !url.searchParams.has('showOffset')) return null;
  function integer(name, fallback, min, max) {
    const raw = url.searchParams.get(name);
    if (raw === null) return fallback;
    if (!/^\d+$/.test(raw)) return null;
    const n = Number(raw);
    return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
  }
  const limit = integer('limit', 500, 1, MAX_PAGE);
  const offset = integer('offset', 0, 0, Number.MAX_SAFE_INTEGER);
  const showOffset = integer('showOffset', 0, 0, Number.MAX_SAFE_INTEGER);
  return limit === null || offset === null || showOffset === null ? false : { limit, offset, showOffset };
}
function pageOf(heavy, light, spec) {
  const { items, shows, ...rest } = heavy.data;
  const { limit, offset, showOffset } = spec;
  return {
    ...rest, ...light,
    items: items.slice(offset, offset + limit), shows: shows.slice(showOffset, showOffset + limit),
    page: { limit, offset, showOffset, totalItems: items.length, totalShows: shows.length,
      nextOffset: offset + limit < items.length ? offset + limit : null,
      nextShowOffset: showOffset + limit < shows.length ? showOffset + limit : null,
      catalogTag: heavy.tag },
  };
}
function unchanged(heavy, clientTag) {
  return typeof clientTag === 'string' && clientTag === heavy.tag;
}
module.exports = { heavyPart, pageSpec, pageOf, unchanged };
