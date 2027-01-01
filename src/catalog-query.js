// Consultas de pantalla sobre el catálogo YA autorizado por el router.
// No aceptamos identidades del cliente ni guardamos instantáneas antiguas para navegar.
'use strict';
const crypto = require('node:crypto');
const { buildIndex, compare } = require('../public/catalog-index');
const { createMusicGroups, trackOrder, albumOf } = require('./catalog-groups');
const VIEWS = new Set(['movies', 'shows', 'music', 'episodes', 'items', 'detail', 'albums', 'artists', 'tracks', 'home', 'details', 'continue', 'sample']);
const SORTS = new Set(['title', 'recent', 'episode', 'track', 'rating']);
const MAX_PAGE = 120;
const fold = (v) => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const validId = (v) => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(v);
const matches = (q, values) => !q || values.some((v) => fold(v).includes(q));

function parseQuery(url) {
  const p = url.searchParams;
  if (!p.has('view')) return null;
  const allowed = new Set(['view', 'q', 'library', 'id', 'sort', 'limit', 'offset', 'snapshot', 'boot', 'genre', 'ids', 'mine', 'atmos']);
  // token: la sesión también puede venir en la dirección (como en /art o /stream); no es parte de la consulta.
  for (const k of p.keys()) if (k !== 'token' && !allowed.has(k) || p.getAll(k).length !== 1) return false;
  function integer(name, fallback, max) {
    const raw = p.get(name);
    if (raw === null) return fallback;
    if (!/^\d{1,10}$/.test(raw)) return -1;
    const n = Number(raw);
    return n <= max ? n : -1;
  }
  const view = p.get('view'), rawQ = p.get('q') || '', library = p.get('library'), id = p.get('id');
  const sort = p.get('sort') || (view === 'episodes' ? 'episode' : view === 'tracks' ? 'track' : 'title');
  const rawGenre = p.get('genre');
  const ids = p.has('ids') ? p.get('ids').split(',') : null;
  const limit = integer('limit', 60, MAX_PAGE), offset = integer('offset', 0, 2000000);
  const snapshot = p.get('snapshot');
  const boot = p.get('boot'), mine = p.get('mine'), atmos=p.get('atmos');
  if ((atmos!==null && (atmos!=='1'||!['albums','music'].includes(view))) || (mine !== null && (mine !== '1' || !['albums','artists','music','tracks'].includes(view))) || !VIEWS.has(view) || !SORTS.has(sort) || (sort === 'episode' && view !== 'episodes') ||
      (sort === 'track' && view !== 'tracks' && view !== 'music') ||
      (sort === 'rating' && !['movies', 'shows'].includes(view)) ||
      (rawGenre !== null && (!['movies', 'shows', 'music', 'albums'].includes(view) || !rawGenre.trim() || rawGenre.length > 80)) ||
      (view === 'details' ? !ids || ids.length > 60 || ids.some(v => !validId(v)) || new Set(ids).size !== ids.length : ids !== null) ||
      rawQ.length > 160 || (library !== null && !validId(library)) ||
      (['episodes', 'detail', 'tracks'].includes(view) ? !validId(id) : view === 'albums' ? id !== null && !validId(id) : id !== null) ||
      limit < 1 || offset < 0 || (offset > 0 && !snapshot) ||
      (snapshot !== null && !/^[a-zA-Z0-9_-]{43}$/.test(snapshot)) ||
      (boot !== null && (!['detail', 'home'].includes(view) || boot !== '1')) ||
      (['detail', 'home', 'details', 'continue', 'sample'].includes(view) && (p.has('offset') || p.has('q') || p.has('sort') || p.has('limit') || snapshot))) return false;
  return { view, q: fold(rawQ.trim()), genre: rawGenre === null ? null : fold(rawGenre.trim()), library, id, ids, sort, limit, offset, snapshot, boot: boot === '1', mine: mine === '1', atmos:atmos==='1' };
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
        movies: data.items.filter(i => i.category === 'movie'), music: data.items.filter(i => i.kind === 'audio'), homeSummaries: new Map() };
      indexes.set(heavy, entry);
    }
    return entry;
  }
  function groupsOf(index) { return index.groups ??= createMusicGroups(index.music); }
  function libraryMatches(row, library) { return !library || row.libraryId === library; }
  function showSummary(s, index, library) {
    const eps = index.forShow(s.id).filter(e => libraryMatches(e, library));
    return { ...s, mtime: eps.reduce((max, ep) => Math.max(max, ep.mtime || 0), 0), episodeCount: eps.length, seasonCount: new Set(eps.map(e => e.season)).size };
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
    const { view, q, genre, library, id, sort } = spec;
    const grouped = view === 'albums' || view === 'artists';
    const inGenre = x => Array.isArray(x.genres) && x.genres.some(g => fold(g) === genre);
    const source = view === 'movies' ? index.movies : view === 'music' ? index.music :
      view === 'shows' ? heavy.data.shows : view === 'episodes' ? index.forShow(id) :
      grouped ? groupsOf(index).list(view, library, id, genre ? inGenre : null) : view === 'tracks' ? groupsOf(index).tracks(id, library) : heavy.data.items;
    const title = x => x.title || x.name || '';
    const recent = x => view === 'shows' ? index.forShow(x.id).reduce((max, ep) => libraryMatches(ep, library) ? Math.max(max, ep.mtime || 0) : max, 0) : x.mtime || 0;
    const rows = source.filter(x => (grouped || libraryMatches(x, library)) && (!spec.atmos || x.atmos === true) &&
      (!genre || grouped || inGenre(x)) &&
      (matches(q, [title(x), x.year, x.folder, x.artist, x.albumArtist, x.album, x.showName]) ||
        (view === 'shows' && index.forShow(x.id).some(ep => libraryMatches(ep, library) && matches(q, [ep.title])))));
    // Calcular fechas una sola vez por serie, no en cada comparación.
    const dates = sort === 'recent' ? new Map(rows.map(x => [x.id, recent(x)])) : null;
    rows.sort((a, b) => (sort === 'recent' ? dates.get(b.id) - dates.get(a.id) :
      sort === 'episode' ? (a.season - b.season) || ((a.episode ?? 1e9) - (b.episode ?? 1e9)) :
      sort === 'rating' ? (Number(b.rating) || 0) - (Number(a.rating) || 0) :
      sort === 'track' ? compare(albumOf(a), albumOf(b)) || trackOrder(a, b) : 0) ||
      compare(title(a), title(b)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    // No retener consultas gigantes ni permitir que distintos filtros multipliquen la RAM sin límite.
    if (rows.length <= maxRows && maxEntries > 0) {
      cache.set(key, { rows, at: time }); cachedRows += rows.length;
      while (cache.size > maxEntries || cachedRows > maxRows) remove(cache.keys().next().value);
    }
    return rows;
  }
  function cacheKey(heavy, scope, spec) {
    return JSON.stringify([scope, heavy.tag, spec.view, spec.q, spec.genre, spec.library, spec.id, spec.sort, spec.limit, spec.atmos]);
  }
  // Inicio útil y acotado: reutiliza las mismas consultas ordenadas, no entrega catálogo/colas completos.
  function home(heavy, scope, spec) {
    const index = indexOf(heavy);
    // La representación es inmutable mientras vive; máximo 8 resúmenes pequeños por representación.
    const homeKey = JSON.stringify([scope, spec.library]);
    const summaries = index.homeSummaries;
    if (summaries.has(homeKey)) {
      const hit = summaries.get(homeKey); summaries.delete(homeKey); summaries.set(homeKey, hit);
      return hit;
    }
    const queryRows = (view, sort) => {
      const sub = { ...spec, view, sort, limit: 24 };
      return results(heavy, sub, cacheKey(heavy, scope, sub));
    };
    const movies = queryRows('movies', 'recent'), shows = queryRows('shows', 'recent');
    const albums = queryRows('albums', 'recent'), artists = queryRows('artists', 'title');
    const genres = new Map();
    for (const rows of [movies, shows]) for (const row of rows) for (const g of new Set(Array.isArray(row.genres) ? row.genres : [])) {
      if (typeof g !== 'string' || !g.trim()) continue;
      const k = fold(g); const entry = genres.get(k) || { name: g, count: 0 };
      entry.count++; genres.set(k, entry);
    }
    const leaving = (heavy.data.seVaPronto || []).filter(row=>row && (row.kind==='movie'||row.kind==='show') && detailRow(index,row.id,spec.library));
    const summary = { leaving: [...leaving.filter(r=>r.kind==='movie').slice(0,20),...leaving.filter(r=>r.kind==='show').slice(0,20)], movies: movies.slice(0, 24), shows: shows.slice(0, 24).map(s => showSummary(s, index, spec.library)),
      albums: albums.slice(0, 24), artists: artists.slice(0, 24),
      genres: [...genres.values()].sort((a,b) => b.count - a.count || compare(a.name,b.name)).slice(0, 12),
      counts: { movies: movies.length, shows: shows.length, albums: albums.length, artists: artists.length,
        music: index.music.reduce((n, t) => n + Number(libraryMatches(t, spec.library)), 0) } };
    summaries.set(homeKey, summary);
    while (summaries.size > 8) summaries.delete(summaries.keys().next().value);
    return summary;
  }
  function detailRow(index, id, library) {
    const row = index.byId.get(id) || index.versionMain.get(id) || index.shows.get(id);
    if (row && libraryMatches(row, library)) return index.shows.get(id) === row ? showSummary(row, index, library) : row;
    return /^(album|artist)_/.test(id) ? groupsOf(index).detail(id, library) : null;
  }
  function continueRows(heavy, spec, progress) {
    const index = indexOf(heavy), seen = new Set(), movies = [], shows = [], viewed = new Map(), viewedIds=new Set();
    const entries = Object.entries(progress || {}).sort((a,b)=>(b[1].updatedAt||0)-(a[1].updatedAt||0));
    for (const [id,p] of entries) {
      const row = index.byId.get(id) || index.versionMain.get(id);
      if (!row || row.kind !== 'video' || !libraryMatches(row,spec.library)) continue;
      const key=row.showId||row.id;
      if((p.t>0||p.finished) && !viewedIds.has(row.id)) {
        viewedIds.add(row.id);
        const count=viewed.get(key)||{row:row.showId?index.shows.get(row.showId):row,count:0};
        count.count+=1;viewed.set(key,count);
      }
      if (seen.has(key)) continue;
      seen.add(key);
      if (p.hidden) continue;
      const target=row.showId ? shows : movies;
      if (target.length>=20) continue;
      let selected=row;
      if (p.finished) {
        if (!row.showId) continue;
        const eps=index.forShow(row.showId).filter(ep=>libraryMatches(ep,spec.library)).sort((a,b)=>(a.season-b.season)||((a.episode??1e9)-(b.episode??1e9)));
        const pos=eps.findIndex(ep=>ep.id===row.id);
        selected=pos>=0?eps[pos+1]:null;
        if (!selected || (progress[selected.id]||{}).finished) continue;
      }
      target.push({...selected,continueProgressId:id,continueUpdatedAt:p.updatedAt||0});

    }
    const top=[...viewed.values()].filter(x=>x.row).sort((a,b)=>b.count-a.count).slice(0,10)
      .map(x=>x.row.category==='movie'?x.row:showSummary(x.row,index,spec.library));
    return {movies,shows,top};
  }
  function query(heavy, scope, spec, progress) {
    if (spec.view === 'sample') {
      const rows=[];let count=0;
      for(const track of indexOf(heavy).music) {
        if(!libraryMatches(track,spec.library))continue;
        count++;
        if(rows.length<300)rows.push(track);
        else {const position=crypto.randomInt(count);if(position<300)rows[position]=track;}
      }
      for(let i=rows.length-1;i>0;i--){const j=crypto.randomInt(i+1);[rows[i],rows[j]]=[rows[j],rows[i]];}
      return {status:200,body:{rows}};
    }
    if (spec.view === 'continue') return {status:200,body:continueRows(heavy,spec,progress)};
    if (spec.view === 'details') {
      const index = indexOf(heavy);
      const seen = new Set(), rows = [];
      for (const id of spec.ids) {
        const row = detailRow(index, id, spec.library);
        if (row && !seen.has(row.id)) {
          seen.add(row.id);
          rows.push(row.kind === 'audio' ? { ...row, catalogAlbum: groupsOf(index).albumFor(row, spec.library) } : row);
        }
      }
      return { status: 200, body: { rows } };
    }
    if (spec.view === 'home') return { status: 200, body: home(heavy, scope, spec) };
    if (spec.view === 'detail') {
      const row = detailRow(indexOf(heavy), spec.id, spec.library);
      return row ? { status: 200, body: { row } } : { status: 404, body: { error: 'No existe' } };
    }
    // El cursor liga la identidad, permisos, modo de conexión, catálogo y filtro; no es reutilizable entre cuentas.
    const key = cacheKey(heavy, scope, spec);
    const snapshot = crypto.createHmac('sha256', secret).update(key).digest('base64url');
    if (spec.snapshot !== null && spec.snapshot !== snapshot) return { status: 409, body: { error: 'El catálogo cambió; reinicia la consulta' } };
    const rows = results(heavy, spec, key);
    if (spec.offset > rows.length) return { status: 400, body: { error: 'Offset fuera de la consulta' } };
    const slice = rows.slice(spec.offset, spec.offset + spec.limit);
    const end = spec.offset + slice.length;
    // Los recuentos de series se obtienen de los episodios visibles, no de los datos privados.
    const visible = spec.view === 'shows' ? slice.map(s => showSummary(s, indexOf(heavy), spec.library)) : slice;
    return { status: 200, body: { rows: visible, page: { snapshot, limit: spec.limit, offset: spec.offset,
      total: rows.length, nextOffset: end < rows.length ? end : null } } };
  }
  return { query, stats: () => ({ entries: cache.size, rows: cachedRows }) };
}

module.exports = { parseQuery, createCatalogQuery, MAX_PAGE };
