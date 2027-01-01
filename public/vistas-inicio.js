// Biblioteca, Explorar, Top 100, Películas y Series.
// Se carga antes de app.js y solo declara: usa lo de app.js (state, el, $, playItem…) cuando alguien abre la pantalla.
'use strict';

// ---------- Biblioteca: solo Música, Películas y Series ----------
function renderLibraryHome(main) {
  main.append(el('h2', { class: 'page-title' }, 'Biblioteca'));
  const list = el('div', { class: 'lib-list' });
  const rows = [['musica', 'Música', '♪']];
  if (!state.publicMode) rows.push(['peliculas', 'Películas', '🎬'], ['series', 'Series', '📺']);
  for (const [v, label, icon] of rows) list.append(el('a', { class: 'lib-link', href: `#/${v}` }, el('span', { class: 'side-icon' }, icon), el('span', {}, label), el('span', { class: 'chev' }, '›')));
  main.append(list);
  if (typeof iasvFotosLink === 'function') iasvFotosLink(list); // Fotos familiares (ia-servicios.js)
  // Agregado recientemente: álbumes, películas y series nuevas, todo junto.
  const recent = [];
  if (partialHome) {
    for (const al of partialHome.albums) recent.push({ ...remoteAlbumItem(al), at: al.mtime || 0 });
    if (!state.publicMode) {
      for (const it of partialHome.movies) recent.push({ at: it.mtime || 0, id: it.id, title: it.title, sub: 'Película', open: () => playItem(it, [it]) });
      for (const sh of partialHome.shows) recent.push({ at: sh.mtime || 0, id: sh.id, title: sh.name, sub: 'Serie', open: () => { location.hash = '#/series/' + sh.id; } });
    }
  } else for (const al of musicLibrary()) recent.push({ at: al.added, id: al.key, title: al.title, sub: al.artist, cover: al.cover, square: true,
    open: () => { location.hash = `#/musica/album/${encodeURIComponent(al.key)}`; } });
  if (!state.publicMode && !partialHome) {
    for (const it of state.items) if (it.category === 'movie') recent.push({ at: it.mtime || 0, id: it.id, title: it.title, sub: 'Película', open: () => playItem(it) });
    const shows = new Map();
    for (const i of state.items) if (i.showId) shows.set(i.showId, Math.max(shows.get(i.showId) || 0, i.mtime || 0));
    for (const [id, at] of shows) { const sh = state.showById.get(id); if (sh) recent.push({ at, id, title: sh.name, sub: 'Serie', open: () => { location.hash = `#/series/${id}`; } }); }
  }
  recent.sort((a, b) => b.at - a.at);
  main.append(el('h2', { class: 'row-title' }, 'Agregado recientemente'));
  const grid = el('div', { class: 'grid square' });
  for (const x of recent.slice(0, 30)) {
    grid.append(activate(el('div', { class: 'card album-card' }, thumb(x.cover || `/art/${x.id}`, x.title),
      el('div', { class: 'card-title' }, x.title), el('div', { class: 'card-sub' }, x.sub)), x.open));
  }
  main.append(grid);
}

// ---------- Explorar: lo que invita a salir de la rutina ----------
async function renderExplore(main) {
  const ctx = screenCatalogContext();
  const remote = !!partialHome;
  main.append(el('h2', { class: 'page-title' }, 'Explorar'));
  main.append(resumenBanner());
  let data;
  try { data = await ctx.request('/api/explore'); }
  catch(e) { screenCatalogError(main,e,ctx,render); return; }
  if (!ctx.active() || (route().view !== 'explorar' && route().view !== '')) return;
  if (!data) { main.append(el('p', { class: 'card-sub' }, 'No se pudo cargar Explorar.')); return; }
  await renderMixesRow(main,ctx);
  if (!ctx.active() || (route().view !== 'explorar' && route().view !== '')) return;
  let resolved = null;
  if (remote) {
    try {
      resolved = await TicoCatalogPages.details(ctx.request, [...(data.newest || []), ...(data.topMusic || []),
        ...(data.topVideo || []), ...(data.surprise || []), ...(data.watching || []).map(x => x.id)], ctx.active);
    } catch (e) { screenCatalogError(main, e, ctx, render); return; }
  }
  const get = id => remote ? resolved.get(id) : state.byId.get(id);
  const albums = remote ? [] : musicLibrary();
  const albumOf = new Map();
  for (const al of albums) for (const s of al.songs) albumOf.set(s.id, al);
  const albumFor = it => remote ? it?.catalogAlbum : (it && albumOf.get(it.id));
  const albumsFrom = (ids, lookup = get) => {
    const found = new Map();
    for (const id of ids) {
      const al = albumFor(lookup(id));
      if (al) found.set(remote ? al.id : al.key, al);
    }
    return [...found.values()];
  };
  const albumItem = (al) => remote ? remoteAlbumItem(al) : ({ id: al.key, title: al.title, sub: al.artist, cover: al.cover, square: true,
    open: () => { location.hash = `#/musica/album/${encodeURIComponent(al.key)}`; } });
  const videoItem = (it) => it.showId
    ? { id: it.showId, title: it.showName || it.title, sub: 'Serie', open: () => { location.hash = `#/series/${it.showId}`; } }
    : { id: it.id, title: it.title, sub: it.year || 'Película', open: () => playItem(it, remote ? [it] : undefined) };
  const videos = (ids) => {
    const seen = new Set();
    return ids.map(get).filter((it) => it && it.kind === 'video').map(videoItem).filter((x) => (seen.has(x.id) ? false : seen.add(x.id)));
  };
  // Sorpréndeme: una mezcla de canciones de toda la casa que no están en su biblioteca, parecidas a lo que escucha.
  const surprise = (data.surprise || []).map(get).filter((it) => it && it.kind === 'audio' && !state.mySongs.has(it.id));
  if (surprise.length) {
    const artists = [...new Set(surprise.map((s) => s.albumArtist || s.artist || String(s.folder || '').split(' / ')[0]).filter(Boolean))];
    main.append(el('div', { class: 'explore-hero' },
      el('div', {}, el('div', { class: 'card-sub' }, 'Sal de tu rutina'), el('div', { class: 'featured-title' }, 'Música nueva para usted'),
        el('div', { class: 'card-sub' }, `Canciones que no están en su biblioteca, parecidas a lo que escucha: ${artists.slice(0, 3).join(', ')}${artists.length > 3 ? ' y más' : ''}`)),
      el('button', { class: 'primary', onclick: () => playSurprise(surprise) }, 'Sorpréndeme')));
  }
  renderRecent(main, data.newest.map(get).filter(Boolean).reduce((acc, it) => {
    const al = albumFor(it);
    const x = it.kind === 'audio' ? (al && albumItem(al)) : videoItem(it);
    if (x && !acc.some((y) => y.id === x.id)) acc.push(x);
    return acc;
  }, []).slice(0, 20), 'Lo nuevo en TicoVibes');
  if (!state.publicMode && typeof renderSeasonRows === 'function') { const sr = el('div'); main.append(sr); renderSeasonRows(sr); } // temporada (video-tv.js)
  renderChartRows(main, data.charts || []); // los Top 100 van justo después de lo nuevo (pedido de Hernan)
  if (remote) {
    // Cada fila familiar resuelve sólo sus primeras 20 agrupaciones únicas; no retiene toda la música de amigos.
    const familyRows = data.family.map(f => { const box = el('div'); main.append(box); return {f,box}; });
    (async () => {
      for (const {f,box} of familyRows) {
        if (!ctx.active()) return;
        try {
          const found = new Map();
          for (let i = 0; i < f.songs.length && found.size < 20; i += 60) {
            const rows = await TicoCatalogPages.details(ctx.request, f.songs.slice(i,i+60), ctx.active);
            for (const al of albumsFrom(f.songs.slice(i,i+60), id => rows.get(id))) if (!found.has(al.id)) found.set(al.id, al);
          }
          if (ctx.active()) renderRecent(box, [...found.values()].slice(0,20).map(albumItem), `Lo que escucha ${f.name}`);
        } catch (e) { screenCatalogError(box, e, ctx, render); }
      }
    })();
  } else for (const f of data.family) renderRecent(main, albumsFrom(f.songs).slice(0, 20).map(albumItem), `Lo que escucha ${f.name}`);
  renderRecent(main, albumsFrom(data.topMusic).map(albumItem), 'Lo más escuchado por ti y tus amigos');
  if (!state.publicMode) {
    renderRecent(main, videos(data.topVideo), 'Lo más visto por ti y tus amigos');
    const w = data.watching.map((x) => ({ x, it: get(x.id) })).filter((y) => y.it);
    renderRecent(main, w.map(({ x, it }) => ({ ...videoItem(it), sub: `Lo está viendo ${x.name}` })), 'Lo que están viendo los demás');
  }
  if (data.genres.length) {
    main.append(el('h2', { class: 'row-title' }, 'Géneros por descubrir'));
    const tiles = el('div', { class: 'tiles' });
    for (const g of data.genres) tiles.append(el('a', { class: 'tile', href: '#/musica/genero/' + encodeURIComponent(g) }, g));
    main.append(tiles);
  }
}

// ---------- Top 100 de Apple Music y Spotify (el server las revisa cada mañana) ----------
const CHART_SOURCE = { apple: 'Apple Music', spotify: 'Spotify' };
function chartCard(c) {
  return activate(el('div', { class: 'card album-card chart-card' },
    el('div', { class: 'thumb chart-thumb ' + c.source },
      c.cover ? el('img', { src: c.cover, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', onerror: (e) => e.target.remove() }) : null,
      el('span', { class: 'chart-label' }, el('small', {}, CHART_SOURCE[c.source] || ''), c.genre || c.title.replace('Top 100 ', ''))),
    el('div', { class: 'card-title' }, c.genre ? `Top ${c.count}: ${c.genre}` : c.title),
    el('div', { class: 'card-sub' }, `${c.inLibrary} de ${c.count} ya están en TicoVibes`)),
  () => { location.hash = `#/explorar/${encodeURIComponent(c.id)}`; });
}
function renderChartRows(main, charts) {
  const rows = [['Top 100', charts.filter((c) => !c.genre)], ['Top 100 por género', charts.filter((c) => c.genre)]];
  for (const [title, list] of rows) {
    if (!list.length) continue;
    main.append(el('h2', { class: 'row-title' }, title));
    const row = el('div', { class: 'row' });
    list.forEach((c) => row.append(chartCard(c)));
    main.append(row);
  }
}
async function renderChart(main, id) {
  const c = await fetch(`/api/charts/${encodeURIComponent(id)}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (route().view !== 'explorar' || route().arg !== id) return;
  if (!c) { main.append(el('p', { class: 'card-sub' }, 'Esa lista no existe todavía.')); return; }
  await ensureTitles(c.songs.map((s) => s.id));
  if (route().view !== 'explorar' || route().arg !== id) return;
  const here = c.songs.map((s) => s.id && state.byId.get(s.id)).filter(Boolean);
  const missing = c.songs.filter((s) => !s.id).length;
  const updated = new Date(c.updatedAt).toLocaleDateString('es-CR', { day: 'numeric', month: 'long' });
  main.append(el('div', { class: 'music-head' },
    el('div', {}, el('div', { class: 'card-sub' }, `${CHART_SOURCE[c.source] || ''}${c.genre && c.source === 'apple' ? ' · Costa Rica' : ''}`),
      el('h2', { class: 'music-h big' }, c.genre ? `Top ${c.songs.length}: ${c.genre}` : c.title),
      el('div', { class: 'card-sub' }, `Actualizada el ${updated} · ${here.length} en TicoVibes${missing ? ` · ${missing} en pedidos o por pedir` : ''}`)),
    el('div', { class: 'music-actions' },
      el('button', { class: 'primary', disabled: !here.length, onclick: () => playSurprise(here) }, '▶ Reproducir'),
      el('button', { class: 'secondary', disabled: !here.length, onclick: () => shufflePlay(here) }, '⤮ Aleatorio'))));
  const table = el('div', { class: 'songs chart-songs' });
  for (const s of c.songs) {
    const it = s.id && state.byId.get(s.id);
    const row = el('div', { class: 'song' + (it ? '' : ' missing') + (it && state.current && state.current.id === it.id ? ' playing' : ''), 'data-id': s.id || '' },
      el('span', { class: 'n' }, s.rank),
      el('span', { class: 'song-title chart-title' },
        el('img', { class: 'song-art', src: it ? `/art/${it.id}` : (s.art || ''), alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', onerror: (e) => { e.target.style.visibility = 'hidden'; } }),
        el('span', {}, el('span', {}, s.title), el('span', { class: 'song-artist' }, s.artist))),
      el('span', { class: 'd' }, it ? (it.duration ? fmtTime(it.duration) : '') : el('span', { class: 'chart-state' }, s.requested ? 'En pedidos' : 'No está')));
    table.append(it ? activate(row, () => playItem(it, here)) : row);
  }
  main.append(table);
}

// Evita crear miles de nodos DOM al abrir una biblioteca. El filtro y la cola conservan todos los títulos.
function appendPaged(container, values, appendRow, size = 120) {
  let offset = 0;
  const more = el('button', { class: 'secondary', style: 'grid-column:1/-1', onclick: () => add() });
  function add() {
    more.remove();
    const end = Math.min(offset + size, values.length);
    for (; offset < end; offset++) appendRow(values[offset], offset);
    if (offset < values.length) {
      more.textContent = `Mostrar más (${offset} de ${values.length})`;
      container.append(more);
    }
  }
  add();
}
// Paginación de la cuadrícula: solo se dibuja y se conserva la página visible.
// Las filas destacadas y las colas aún usan el catálogo completo (compatibilidad).
function renderCatalogGrid(main, heading, grid, view, q, fallback, appendRow, empty, extra = {}, onPage = null) {
  const generation = pollGeneration;
  const connected = () => generation === pollGeneration && document.contains(grid);
  const nav = el('div', { class: 'row-head' });
  const prev = el('button', { class: 'secondary', disabled: true }, '← Anterior');
  const next = el('button', { class: 'secondary', disabled: true }, 'Siguiente →');
  const label = el('span', { class: 'card-sub', role: 'status' });
  nav.append(prev, label, next);
  main.append(grid, nav);
  if (!TicoCatalogPages.querySession) { nav.remove(); fallback(); return; }
  const session = TicoCatalogPages.querySession(async (url, signal) => {
    const r = await fetch(url, { cache: 'no-store', ...(signal ? { signal } : {}) });
    if (!r.ok) { const error = new Error('Catálogo HTTP ' + r.status); error.status = r.status; throw error; }
    return r.json();
  }, { view, q, limit: 60, ...extra });
  catalogView = session;
  let current = null;
  async function show(offset) {
    prev.disabled = next.disabled = true;
    label.textContent = 'Cargando…';
    try {
      const result = await session.go(offset);
      if (!connected() || catalogView !== session) return;
      current = result.page;
      grid.replaceChildren();
      if (onPage) onPage(result.rows); else result.rows.forEach(appendRow);
      if (q) heading.textContent = (view === 'movies' ? 'Películas' : view === 'shows' ? 'Series' : 'Resultados') + ' (' + current.total + ')';
      prev.disabled = current.offset === 0;
      next.disabled = current.nextOffset === null;
      label.textContent = current.total ? (current.offset + 1) + '–' + (current.offset + result.rows.length) + ' de ' + current.total : '';
      if (!current.total) empty();
    } catch (err) {
      if (!connected() || catalogView !== session || err.cancelled || err.name === 'AbortError') return;
      if (err.legacy) { nav.remove(); grid.replaceChildren(); fallback(); return; }
      if (err.status === 401) { resetPoll(); state.me = null; showUserChip(); showLogin(); grid.replaceChildren(); nav.remove(); return; }
      grid.replaceChildren();
      label.textContent = 'No se pudo cargar el catálogo.';
      next.disabled = false;
      next.textContent = 'Reintentar';
      next.onclick = () => { next.textContent = 'Siguiente →'; next.onclick = advance; show(offset); };
    }
  }
  const advance = () => { if (current && current.nextOffset !== null) show(current.nextOffset); };
  prev.onclick = () => { if (current) show(Math.max(0, current.offset - current.limit)); };
  next.onclick = advance;
  show(0);
}

function renderMovies(main, q) {
  const localMovies = () => state.items.filter((i) => i.category === 'movie' && matches(q, i.title, i.year, i.folder))
    .sort((a, b) => cmp(a.title, b.title));
  const movies = q ? [] : localMovies();
  if (!q && movies.length) {
    renderFeatured(main, movies, (it) => playItem(it, movies));
    const fixedRows = (box) => {
      renderContinue(box, (i) => i.category === 'movie');
      const recs = el('div'); box.append(recs); renderRecsRows(recs, 'movie');
      const sagas = el('div'); box.append(sagas); renderSagasRow(sagas);
      renderRecent(box, [...movies].sort((a, b) => (b.mtime || 0) - (a.mtime || 0)).slice(0, 20).map((it) => ({
        id: it.id, title: it.title, sub: it.year || '', badges: it.badges, open: () => openMovie(it) })));
      if (partialHome) renderRemoteLeaving(box,'movie');
      else renderRecent(box, leavingSoon('movie').map(({ x, hasta }) => ({ id: x.id, title: x.title, sub: `Se va el ${fmtLeaving(hasta)}`,
        open: () => playItem(x, movies) })), 'Se va pronto');
    };
    // Filas de Inicio en el orden que puso el administrador (temporada, canales, escenas…). Ver video-tv.js.
    const rows = el('div'); main.append(rows);
    if (typeof renderHomeRows === 'function') renderHomeRows(rows, movies, fixedRows); else fixedRows(rows);
  }
  const heading = el('h2', { class: 'row-title' }, q ? 'Películas' : 'Todas las películas');
  main.append(el('div', { class: 'row-head' }, heading, identifyButton('pelicula', 'Pedir una película')));
  const grid = el('div', { class: 'grid' });
  const appendRow = (it) => {
    const badge = it.needsTranscode && !state.ffmpeg ? 'necesita ffmpeg' : isReady(it) ? '⚡ 1080p' : resolutionLabel(it) === '4K' ? '4K' : null;
    grid.append(activate(el('div', { class: 'card', title: it.plot || it.title },
      thumb(`/art/${it.id}`, it.title, { progress: progressOf(it), badge: badge === '4K' && (it.badges || []).includes('4K') ? null : badge, badges: it.badges }),
      el('div', { class: 'card-title' }, it.title),
      el('div', { class: 'card-sub' }, [it.year, fmtDuration(it.duration), ratingsText(it)].filter(Boolean).join(' · '))),
    () => { openMovie(it); if (!partialHome && !state.byId.has(it.id)) load(); }));
  };
  const empty = () => {
    $('#status').textContent = q ? 'Nada coincide con la búsqueda.' : 'No hay películas. Agrega una biblioteca de Películas en ⚙ Bibliotecas.';
    if (q) grid.append(el('button', { class: 'primary', onclick: () => openIdentifyDialog('pelicula', q) }, `🔎 Pedir «${q}»`));
  };
  renderCatalogGrid(main, heading, grid, 'movies', q, () => {
    const rows = q ? localMovies() : movies;
    if (q) heading.textContent = `Películas (${rows.length})`;
    appendPaged(grid, rows, appendRow);
    if (!rows.length) empty();
  }, appendRow, empty);
  if (q) iaSearch(main, q, 'movie'); // por lo que trata y por frases de diálogo (ia.js)
}

function renderShows(main, q) {
  const localShows = () => state.shows.filter((s) => matches(q, s.name, s.year) ||
    (q && state.catalog.forShow(s.id).some((i) => matches(q, i.title))));
  const shows = q ? [] : localShows();
  if (!q && shows.length) {
    renderFeatured(main, shows.map((s) => ({ ...s, title: s.name })), (s) => { location.hash = `#/series/${s.id}`; });
    renderContinue(main, (i) => i.category === 'show');
    const recs = el('div'); main.append(recs); renderRecsRows(recs, 'show');
    const newest = new Map(shows.map(sh=>[sh.id,sh.mtime||0]));
    for (const i of state.items) if (i.showId) newest.set(i.showId, Math.max(newest.get(i.showId) || 0, i.mtime || 0));
    renderRecent(main, [...shows].sort((a, b) => (newest.get(b.id) || 0) - (newest.get(a.id) || 0)).slice(0, 20).map((s) => ({
      id: s.id, title: s.name, sub: s.year || '', badges: s.badges, open: () => { location.hash = `#/series/${s.id}`; } })));
    if (partialHome) renderRemoteLeaving(main,'show');
    else renderRecent(main, leavingSoon('show').map(({ x, hasta }) => ({ id: x.id, title: x.name, sub: `Se va el ${fmtLeaving(hasta)}`,
      open: () => { location.hash = `#/series/${x.id}`; } })), 'Se va pronto');
  }
  const heading = el('h2', { class: 'row-title' }, q ? 'Series' : 'Todas las series');
  main.append(el('div', { class: 'row-head' }, heading, identifyButton('serie', 'Pedir una serie')));
  const grid = el('div', { class: 'grid' });
  const appendRow = (s) => {
    const eps = state.catalog.forShow(s.id);
    const seasons = s.seasonCount ?? new Set(eps.map((e) => e.season)).size;
    const episodes = s.episodeCount ?? eps.length;
    grid.append(activate(el('div', { class: 'card', title: s.plot || s.name },
      thumb(`/art/${s.id}`, s.name, { badges: s.badges }),
      el('div', { class: 'card-title' }, s.name),
      el('div', { class: 'card-sub' }, [s.year, `${seasons} temp.`, `${episodes} ep.`, ratingsText(s)].filter(Boolean).join(' · '))),
    () => { location.hash = `#/series/${s.id}`; if (!partialHome && (!state.showById.has(s.id) || eps.length !== episodes)) load(); }));
  };
  const empty = () => {
    $('#status').textContent = q ? 'Nada coincide con la búsqueda.' : 'No hay series. Agrega una biblioteca de Series en ⚙ Bibliotecas.';
    if (q) grid.append(el('button', { class: 'primary', onclick: () => openIdentifyDialog('serie', q) }, `🔎 Pedir «${q}»`));
  };
  renderCatalogGrid(main, heading, grid, 'shows', q, () => {
    const rows = q ? localShows() : shows;
    if (q) heading.textContent = `Series (${rows.length})`;
    appendPaged(grid, rows, appendRow);
    if (!rows.length) empty();
  }, appendRow, empty);
  if (q) iaSearch(main, q, 'show'); // por lo que trata y por frases de diálogo (ia.js)
}

function renderShow(main, showId, selectedShow = null, selectedEpisodes = null) {
  const show = selectedShow || state.showById.get(showId);
  if (!show) { main.append(el('p', {}, 'Serie no encontrada.')); return; }
  const eps = selectedEpisodes || episodesOf(showId);
  const seasons = [...new Set(eps.map((e) => e.season))].sort((a, b) => a - b);
  // Temporada inicial: la del episodio que toca ver, o la primera (sin contar especiales).
  const nextUp = nextEpisode(eps);
  let season = state.seasonByShow[showId] ?? (nextUp ? nextUp.season : seasons.find((n) => n > 0) ?? seasons[0]);

  main.append(el('a', { class: 'back', href: '#/series' }, '← Series'));
  if (show.backdrop) main.append(el('div', { class: 'backdrop', style: `background-image:url('${show.backdrop}')` }));
  const head = el('div', { class: 'show-head' }, thumb(`/art/${show.id}`, show.name),
    el('div', {},
      el('h2', {}, show.name),
      el('div', { class: 'card-sub' }, [show.year, `${seasons.length} temporadas`, `${eps.length} episodios`,
        ratingsText(show), (show.genres || []).slice(0, 3).join(', ')].filter(Boolean).join(' · ')),
      show.badges && show.badges.length ? badgeStrip(show.badges, 'inline') : null,
      versionPicker(show.id, eps),
      show.plot ? el('p', {}, show.plot) : null,
      el('div', { class: 'featured-actions' },
        nextUp ? el('button', { class: 'primary', onclick: () => playItem(nextUp, eps) },
          `${state.progress[nextUp.id] && !state.progress[nextUp.id].finished ? 'Continuar' : 'Ver'} ${epCode(nextUp)}`) : null,
        trailerButton({ ...show, title: show.name }), rateButtons(show.id), reportButton(show.id, show.name),
        typeof iasvResumenBoton === 'function' ? iasvResumenBoton(show, eps) : null),
      show.cast && show.cast.length ? el('div', { class: 'card-sub' }, `Con ${show.cast.slice(0, 4).join(', ')}`) : null));
  main.append(head);

  const tabs = el('div', { class: 'seasons' });
  const list = el('div');
  const drawSeason = () => {
    tabs.querySelectorAll('button').forEach((b) => b.classList.toggle('active', Number(b.dataset.s) === season));
    list.replaceChildren();
    for (const it of eps.filter((e) => e.season === season)) {
      const p = state.progress[it.id];
      list.append(activate(el('div', { class: 'ep' + (state.current && state.current.id === it.id ? ' playing' : '') },
        thumb(`/art/${it.id}`, epCode(it), { progress: progressOf(it), badge: p && p.finished ? '✓ visto' : null }),
        el('div', { class: 'info' },
          el('div', { class: 'card-title' }, `${it.episode != null ? it.episode + '. ' : ''}${it.title}`),
          el('div', { class: 'card-sub' }, fmtDuration(it.duration)),
          it.plot ? el('div', { class: 'plot' }, it.plot) : null)),
      () => playItem(it, eps)));
    }
  };
  for (const n of seasons) {
    tabs.append(el('button', { 'data-s': n, onclick: () => { season = n; state.seasonByShow[showId] = n; drawSeason(); } },
      n === 0 ? 'Especiales' : `Temporada ${n}`));
  }
  if (seasons.length > 1) main.append(tabs);
  main.append(list);
  drawSeason();
  // Extras de la serie (detrás de cámaras, entrevistas…), si hay.
  if (show.extras && show.extras.length) main.append(extrasSection(show.extras));
  const more = el('div'); main.append(more); moreLikeThis(more, show.id); // ia.js
}

function nextEpisode(eps) {
  let lastIdx = -1;
  let lastTime = 0;
  eps.forEach((e, i) => { const p = state.progress[e.id]; if (p && p.updatedAt > lastTime) { lastTime = p.updatedAt; lastIdx = i; } });
  if (lastIdx === -1) return eps.find((e) => e.season > 0) || eps[0];
  const last = eps[lastIdx];
  return state.progress[last.id].finished ? eps[lastIdx + 1] || null : last;
}
