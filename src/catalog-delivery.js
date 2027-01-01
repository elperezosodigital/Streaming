// Extensión optativa de /api/library. Los clientes antiguos siguen recibiendo el JSON completo.
'use strict';
const crypto = require('node:crypto');
const MAX_PAGE = 2000;
const { parseQuery, createCatalogQuery } = require('./catalog-query');
const { diff } = require('../public/catalog-sync');
// Guardamos solo instantáneas serializadas y autorizadas; nunca mezclamos perfiles o ámbitos.
class CatalogHistory {
  constructor({ maxBytes = 32 * 1024 * 1024, maxEntries = 12, ttl = 120000 } = {}) {
    this.maxBytes = maxBytes; this.maxEntries = maxEntries; this.ttl = ttl;
    this.entries = new Map(); this.bytes = 0;
  }
  key(scope, tag) { return JSON.stringify([scope, tag]); }
  remove(k) { const e = this.entries.get(k); if (e) { this.bytes -= e.buf.length; this.entries.delete(k); } }
  prune(now) { for (const [k, e] of this.entries) if (now - e.at >= this.ttl) this.remove(k); }
  remember(scope, heavy, now = Date.now()) {
    this.prune(now);
    if (heavy.buf.length > this.maxBytes) return;
    const key = this.key(scope, heavy.tag);
    this.remove(key);
    this.entries.set(key, { buf: heavy.buf, at: now });
    this.bytes += heavy.buf.length;
    while (this.bytes > this.maxBytes || this.entries.size > this.maxEntries) this.remove(this.entries.keys().next().value);
  }
  delta(scope, tag, heavy, now = Date.now()) {
    this.prune(now);
    if (typeof tag !== 'string' || tag === heavy.tag) return null;
    const previous = this.entries.get(this.key(scope, tag));
    if (!previous || heavy.buf.length > this.maxBytes) return null;
    try {
      const old = JSON.parse(previous.buf.toString() + '}');
      const current = JSON.parse(heavy.buf.toString() + '}');
      const { items, shows, ...meta } = current;
      const patch = { ...meta, catalogDelta: { base: tag, ...diff(old, current) } };
      // Si casi todo cambió, sale más barato devolver la representación completa.
      return Buffer.byteLength(JSON.stringify(patch)) < heavy.buf.length * 0.7 ? patch : null;
    } catch { return null; }
  }
}
function pageMatches(url, tag) {
  const expected = url.searchParams.get('snapshot');
  return expected === null || expected === tag;
}

function heavyPart(obj) {
  const buf = Buffer.from(JSON.stringify(obj).slice(0, -1));
  let snapshot;
  const hash = crypto.createHash('sha1').update(buf).digest();
  return { buf, hash, tag: hash.toString('base64url'),
    get data() { return snapshot ??= JSON.parse(buf.toString() + '}'); } };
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
// Separación del protocolo HTTP del gran router, con dependencias explícitas para pruebas.
function createCatalogResponder({ sendJSON, sendBigJSON, sendBigBuffer, etagOf, history = new CatalogHistory(), queries = createCatalogQuery() }) {
  // Una sola proyección personal por representación autorizada: no copiar los metadatos de cada pista.
  const personalViews = new WeakMap();
  return function sendLibrary(req, res, heavy, light, scope, personalSongs, progressForUser) {
    const url = new URL(req.url, 'http://localhost');
    const query = parseQuery(url);
    if (query === false) return sendJSON(res, 400, { error: 'Consulta de catálogo inválida' });
    if (query) {
      if (query.mine) {
        if (typeof personalSongs !== 'function') return sendJSON(res, 400, {error:'Biblioteca personal no disponible'});
        const ids = personalSongs();
        const fingerprint = crypto.createHash('sha256').update(JSON.stringify([...new Set(ids)].sort())).digest('hex');
        let saved = personalViews.get(heavy);
        if (!saved || saved.fingerprint !== fingerprint || saved.scope !== scope) {
          const visible = new Set(ids);
          saved = {fingerprint, scope, heavy:{tag:heavy.tag + ':' + fingerprint,
            data:{items:heavy.data.items.filter(row=>row.kind === 'audio' && visible.has(row.id)),shows:[]}}};
          personalViews.set(heavy,saved);
        }
        heavy = saved.heavy;
        scope = JSON.stringify([scope,'mine']);
      }
      const result = queries.query(heavy, scope, query, query.view === 'continue' && typeof progressForUser === 'function' ? progressForUser() : undefined);
      return result.status === 200 ? sendBigJSON(req, res, query.boot ? { ...result.body, context: light } : result.body) : sendJSON(res, result.status, result.body);
    }
    const page = pageSpec(url);
    res.setHeader('X-Tico-Catalog-Tag', heavy.tag);
    if (page === false) return sendJSON(res, 400, { error: 'Paginación inválida (limit: 1–2000, offset: entero positivo o cero)' });
    const fullTail = Buffer.from(',' + JSON.stringify(light).slice(1));
    const etag = etagOf(heavy.hash, fullTail);
    const wantsDelta = req.method === 'GET' && req.headers['x-tico-catalog-delta'] === '1';
    if (page) {
      if (!pageMatches(url, heavy.tag)) return sendJSON(res, 409, { error: 'El catálogo cambió; reinicia la paginación' });
      // La primera página identifica la representación completa y permite continuar con delta en el futuro.
      if (wantsDelta && page.offset === 0 && page.showOffset === 0) history.remember(scope, heavy);
      res.setHeader('X-Tico-Full-ETag', etag);
      return sendBigJSON(req, res, pageOf(heavy, light, page));
    }
    let patch = null;
    if (wantsDelta) {
      patch = history.delta(scope, req.headers['x-tico-catalog-tag'], heavy);
      history.remember(scope, heavy);
    }
    if (req.headers['if-none-match'] === etag) return sendBigBuffer(req, res, fullTail, etag);
    if (req.method === 'GET' && unchanged(heavy, req.headers['x-tico-catalog-tag'])) {
      res.setHeader('X-Tico-Full-ETag', etag);
      return sendJSON(res, 200, { ...light, catalogUnchanged: true });
    }
    if (patch) {
      res.setHeader('X-Tico-Full-ETag', etag);
      return sendJSON(res, 200, { ...patch, ...light });
    }
    return sendBigBuffer(req, res, heavy.buf, etag, fullTail);
  };
}
module.exports = { heavyPart, pageSpec, pageOf, unchanged, CatalogHistory, pageMatches, createCatalogResponder };
