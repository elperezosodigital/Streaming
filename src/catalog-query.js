// Consultas de pantalla sobre el catálogo YA autorizado por el router.
// No aceptamos identidades del cliente ni guardamos instantáneas antiguas para navegar.
'use strict';
const crypto = require('node:crypto');
const { buildIndex, compare } = require('../public/catalog-index');
const VIEWS = new Set(['movies', 'shows', 'music', 'episodes', 'items', 'detail']);
const SORTS = new Set(['title', 'recent', 'episode']);
const MAX_PAGE = 120;
const fold = (v) => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const validId = (v) => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(v);
const matches = (q, values) => !q || values.some((v) => fold(v).includes(q));

function parseQuery(url) {
  const p = url.searchParams;
  if (!p.has('view')) return null;
  const allowed = new Set(['view', 'q', 'library', 'id', 'sort', 'limit', 'offset', 'snapshot', 'boot']);
  for (const k of p.keys()) if (!allowed.has(k) || p.getAll(k).length !== 1) return false;
  function integer(name, fallback, max) {
    const raw = p.get(name);
    if (raw === null) return fallback;
    if (!/^\d{1,10}$/.test(raw)) return -1;
    const n = Number(raw);
    return n <= max ? n : -1;
  }
  const view = p.get('view'), rawQ = p.get('q') || '', library = p.get('library'), id = p.get('id');
  const sort = p.get('sort') || (view === 'episodes' ? 'episode' : 'title');
  const limit = integer('limit', 60, MAX_PAGE), offset = integer('offset', 0, 2000000);
  const snapshot = p.get('snapshot');
  const boot = p.get('boot');
  if (!VIEWS.has(view) || !SORTS.has(sort) || (sort === 'episode' && view !== 'episodes') ||
      rawQ.length > 160 || (library !== null && !validId(library)) ||
      (['episodes', 'detail'].includes(view) ? !validId(id) : id !== null) ||
      limit < 1 || offset < 0 || (offset > 0 && !snapshot) ||
      (snapshot !== null && !/^[a-zA-Z0-9_-]{43}$/.test(snapshot)) ||
      (boot !== null && (view !== 'detail' || boot !== '1')) ||
      (view === 'detail' && (offset || rawQ || p.has('sort') || p.has('limit') || snapshot))) return false;
  return { view, q: fold(rawQ.trim()), library, id, sort, limit, offset, snapshot, boot: boot === '1' };
}

function createCatalogQuery({ maxEntries = 12, maxRows = 500000, ttl = 30000, now = Date.now } = {}) {
  const secret = crypto.randomBytes(32);
  // Índices de la instantánea actual: se liberan cuando el memo del router deja de referenciarla.
  const indexes = new WeakMap();
  const cache = new Map();
  let cachedRows = 0;
  function indexOf(heavy) {
    let entry = indexes.get(heavy);
    if (!entry) {
      const data = heavy.data;
      entry = { ...buildIndex(data.items), shows: new Map(data.shows.map(s => [s.id, s])),
        movies: data.items.filter(i => i.category === 'movie'), music: data.items.filter(i => i.kind === 'audio') };
      indexes.set(heavy, entry);
    }
    return entry;
  }
  function remove(key) { cachedRows -= cache.get(key).rows.length; cache.delete(key); }
  function results(heavy, spec, key) {
    const time = now();
    for (const [k, e] of cache) if (time - e.at >= ttl) remove(k);
    if (cache.has(key)) {
      const entry = cache.get(key); cache.delete(key); cache.set(key, entry);
      return entry.rows;
    }
    const index = indexOf(heavy);
    const { view, q, library, id, sort } = spec;
    const source = view === 'movies' ? index.movies : view === 'music' ? index.music :
      view === 'shows' ? heavy.data.shows : view === 'episodes' ? index.forShow(id) : heavy.data.items;
    const title = x => x.title || x.name || '';
    const recent = x => view === 'shows' ? index.forShow(x.id).reduce((max, ep) => Math.max(max, ep.mtime || 0), 0) : x.mtime || 0;
    const rows = source.filter(x => (!library || x.libraryId === library) &&
      (matches(q, [title(x), x.year, x.folder, x.artist, x.albumArtist, x.album, x.showName]) ||
        (view === 'shows' && index.forShow(x.id).some(ep => matches(q, [ep.title])))));
    // Calcular fechas una sola vez por serie, no en cada comparación.
    const dates = sort === 'recent' ? new Map(rows.map(x => [x.id, recent(x)])) : null;
    rows.sort((a, b) => (sort === 'recent' ? dates.get(b.id) - dates.get(a.id) :
      sort === 'episode' ? (a.season - b.season) || ((a.episode ?? 1e9) - (b.episode ?? 1e9)) : 0) ||
      compare(title(a), title(b)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    // No retener consultas gigantes ni permitir que distintos filtros multipliquen la RAM sin límite.
    if (rows.length <= maxRows && maxEntries > 0) {
      cache.set(key, { rows, at: time }); cachedRows += rows.length;
      while (cache.size > maxEntries || cachedRows > maxRows) remove(cache.keys().next().value);
    }
    return rows;
  }
  function query(heavy, scope, spec) {
    if (spec.view === 'detail') {
      const idx = indexOf(heavy);
      const row = idx.byId.get(spec.id) || idx.versionMain.get(spec.id) || idx.shows.get(spec.id);
      return row && (!spec.library || row.libraryId === spec.library) ? { status: 200, body: { row } } : { status: 404, body: { error: 'No existe' } };
    }
    // El cursor liga la identidad, permisos, modo de conexión, catálogo y filtro; no es reutilizable entre cuentas.
    const key = JSON.stringify([scope, heavy.tag, spec.view, spec.q, spec.library, spec.id, spec.sort, spec.limit]);
    const snapshot = crypto.createHmac('sha256', secret).update(key).digest('base64url');
    if (spec.snapshot !== null && spec.snapshot !== snapshot) return { status: 409, body: { error: 'El catálogo cambió; reinicia la consulta' } };
    const rows = results(heavy, spec, key);
    if (spec.offset > rows.length) return { status: 400, body: { error: 'Offset fuera de la consulta' } };
    const slice = rows.slice(spec.offset, spec.offset + spec.limit);
    const end = spec.offset + slice.length;
    // Los recuentos de series se obtienen de los episodios visibles, no de los datos privados.
    const visible = spec.view === 'shows' ? slice.map(s => {
      const eps = indexOf(heavy).forShow(s.id);
      return { ...s, episodeCount: eps.length, seasonCount: new Set(eps.map(e => e.season)).size };
    }) : slice;
    return { status: 200, body: { rows: visible, page: { snapshot, limit: spec.limit, offset: spec.offset,
      total: rows.length, nextOffset: end < rows.length ? end : null } } };
  }
  return { query, stats: () => ({ entries: cache.size, rows: cachedRows }) };
}

module.exports = { parseQuery, createCatalogQuery, MAX_PAGE };
