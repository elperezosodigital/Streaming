// Reproductor web: películas, series y música, con "Continuar viendo".
'use strict';

const $ = (sel) => document.querySelector(sel);
const video = $('#video');
const audio = $('#audio');

const state = {
  items: [], byId: new Map(), shows: [], showById: new Map(),
  progress: {}, ffmpeg: false, query: '',
  current: null, queue: [], seasonByShow: {},
};

// ---------- Utilidades ----------
function fmtTime(s) {
  s = Math.max(0, Math.floor(s || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}
function fmtDuration(s) {
  if (!s) return '';
  const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
  return h ? `${h} h ${m} min` : `${Math.max(1, m)} min`;
}
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v != null && v !== false) node.setAttribute(k, v === true ? '' : v);
  }
  node.append(...children.filter((c) => c != null && c !== false));
  return node;
}
const cmp = (a, b) => String(a).localeCompare(String(b), 'es', { numeric: true, sensitivity: 'base' });
const matches = (q, ...fields) => !q || fields.some((f) => f && String(f).toLowerCase().includes(q));
const epCode = (it) => (it.episode != null ? `T${it.season}:E${it.episode}${it.episodeEnd ? `-${it.episodeEnd}` : ''}` : `T${it.season}`);

function thumb(src, label, { progress, badge } = {}) {
  const box = el('div', { class: 'thumb' }, el('div', { class: 'ph' }, label));
  const img = el('img', { src, alt: '', loading: 'lazy' });
  img.addEventListener('error', () => img.remove());
  box.append(img);
  if (badge) box.append(el('span', { class: 'badge' }, badge));
  if (progress > 0) box.append(el('div', { class: 'bar' }, el('i', { style: `width:${Math.min(100, progress * 100)}%` })));
  return box;
}
function progressOf(it) {
  const p = state.progress[it.id];
  const d = (p && p.duration) || it.duration;
  return p && !p.finished && p.t > 0 && d ? p.t / d : 0;
}
function activate(node, fn) {
  node.tabIndex = 0;
  node.addEventListener('click', fn);
  node.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(); } });
  return node;
}

// ---------- Datos ----------
async function load() {
  const [lib, progress] = await Promise.all([
    fetch('/api/library').then((r) => r.json()),
    fetch('/api/progress').then((r) => r.json()).catch(() => ({})),
  ]);
  state.items = lib.items;
  state.byId = new Map(lib.items.map((i) => [i.id, i]));
  state.shows = lib.shows.sort((a, b) => cmp(a.name, b.name));
  state.showById = new Map(lib.shows.map((s) => [s.id, s]));
  state.ffmpeg = lib.ffmpeg;
  state.progress = progress;
  state.libraryCount = lib.libraryCount;
  state.optimized = lib.optimized || {};
  state.encoder = lib.encoder;
  // Primera vez, sin bibliotecas: ir directo a crearlas (como el asistente de Jellyfin).
  if (!lib.libraryCount && route().view !== 'bibliotecas') { location.hash = '#/bibliotecas'; return; }
  render();
  // Mientras el servidor lee etiquetas de las canciones, refrescamos cada pocos segundos.
  const t = lib.tagStatus;
  if (t && t.running) {
    $('#status').textContent = `Leyendo información de archivos: ${t.done} de ${t.total}…`;
    setTimeout(load, 4000);
  }
}

function episodesOf(showId) {
  return state.items.filter((i) => i.showId === showId)
    .sort((a, b) => (a.season - b.season) || ((a.episode ?? 1e9) - (b.episode ?? 1e9)) || cmp(a.title, b.title));
}

// Lo que estás viendo: lo más reciente primero; de una serie solo su último episodio.
function continueWatching() {
  const seen = new Set();
  const list = [];
  const entries = Object.entries(state.progress).sort((a, b) => b[1].updatedAt - a[1].updatedAt);
  for (const [id, p] of entries) {
    const it = state.byId.get(id);
    if (!it || it.kind !== 'video') continue;
    const key = it.showId || it.id;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!p.finished) { list.push(it); continue; }
    if (it.showId) { // terminaste un episodio: ofrecer el siguiente
      const eps = episodesOf(it.showId);
      const next = eps[eps.findIndex((e) => e.id === it.id) + 1];
      if (next && !(state.progress[next.id] || {}).finished) list.push(next);
    }
  }
  return list.slice(0, 20);
}

// ---------- Vistas ----------
function route() {
  const [, view = 'peliculas', arg] = location.hash.split('/');
  return { view, arg: arg && decodeURIComponent(arg) };
}

function render() {
  const { view, arg } = route();
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.view === view));
  const main = $('#view');
  main.replaceChildren();
  $('#status').textContent = '';
  const q = state.query.toLowerCase();
  $('#search').hidden = view === 'bibliotecas';
  if (view === 'bibliotecas') renderLibraries(main);
  else if (view === 'series' && arg) renderShow(main, arg);
  else if (view === 'series') renderShows(main, q);
  else if (view === 'musica') renderMusic(main, q);
  else renderMovies(main, q);
}

function renderContinue(main, filter) {
  const list = continueWatching().filter(filter);
  if (!list.length) return;
  main.append(el('h2', { class: 'row-title' }, 'Continuar viendo'));
  const row = el('div', { class: 'row' });
  for (const it of list) {
    const label = it.showId ? `${it.showName} · ${epCode(it)}` : it.title;
    row.append(activate(el('div', { class: 'card' },
      thumb(`/art/${it.id}`, label, { progress: progressOf(it) }),
      el('div', { class: 'card-title' }, it.showId ? it.showName : it.title),
      el('div', { class: 'card-sub' }, it.showId ? `${epCode(it)} · ${it.title}` : (it.year || ''))),
    () => playItem(it)));
  }
  main.append(row);
}

function renderMovies(main, q) {
  const movies = state.items.filter((i) => i.category === 'movie' && matches(q, i.title, i.year, i.folder))
    .sort((a, b) => cmp(a.title, b.title));
  if (!q) renderContinue(main, (i) => i.category === 'movie');
  main.append(el('h2', { class: 'row-title' }, `Películas (${movies.length})`));
  const grid = el('div', { class: 'grid' });
  for (const it of movies) {
    const badge = it.needsTranscode && !state.ffmpeg ? 'necesita ffmpeg' : isReady(it) ? '⚡ 1080p' : resolutionLabel(it) === '4K' ? '4K' : null;
    grid.append(activate(el('div', { class: 'card', title: it.plot || it.title },
      thumb(`/art/${it.id}`, it.title, { progress: progressOf(it), badge }),
      el('div', { class: 'card-title' }, it.title),
      el('div', { class: 'card-sub' }, [it.year, fmtDuration(it.duration)].filter(Boolean).join(' · '))),
    () => playItem(it, movies)));
  }
  main.append(grid);
  if (!movies.length) $('#status').textContent = q ? 'Nada coincide con la búsqueda.' : 'No hay películas. Agrega una biblioteca de Películas en ⚙ Bibliotecas.';
}

function renderShows(main, q) {
  if (!q) renderContinue(main, (i) => i.category === 'show');
  const shows = state.shows.filter((s) => matches(q, s.name, s.year) ||
    (q && state.items.some((i) => i.showId === s.id && matches(q, i.title))));
  main.append(el('h2', { class: 'row-title' }, `Series (${shows.length})`));
  const grid = el('div', { class: 'grid' });
  for (const s of shows) {
    const eps = state.items.filter((i) => i.showId === s.id);
    const seasons = new Set(eps.map((e) => e.season)).size;
    grid.append(activate(el('div', { class: 'card', title: s.plot || s.name },
      thumb(`/art/${s.id}`, s.name),
      el('div', { class: 'card-title' }, s.name),
      el('div', { class: 'card-sub' }, [s.year, `${seasons} temp.`, `${eps.length} ep.`].filter(Boolean).join(' · '))),
    () => { location.hash = `#/series/${s.id}`; }));
  }
  main.append(grid);
  if (!shows.length) $('#status').textContent = q ? 'Nada coincide con la búsqueda.' : 'No hay series. Agrega una biblioteca de Series en ⚙ Bibliotecas.';
}

function renderShow(main, showId) {
  const show = state.showById.get(showId);
  if (!show) { main.append(el('p', {}, 'Serie no encontrada.')); return; }
  const eps = episodesOf(showId);
  const seasons = [...new Set(eps.map((e) => e.season))].sort((a, b) => a - b);
  // Temporada inicial: la del episodio que toca ver, o la primera (sin contar especiales).
  const nextUp = nextEpisode(eps);
  let season = state.seasonByShow[showId] ?? (nextUp ? nextUp.season : seasons.find((n) => n > 0) ?? seasons[0]);

  main.append(el('a', { class: 'back', href: '#/series' }, '← Series'));
  const head = el('div', { class: 'show-head' }, thumb(`/art/${show.id}`, show.name),
    el('div', {},
      el('h2', {}, show.name),
      el('div', { class: 'card-sub' }, [show.year, `${seasons.length} temporadas`, `${eps.length} episodios`].filter(Boolean).join(' · ')),
      show.plot ? el('p', {}, show.plot) : null,
      nextUp ? el('button', { class: 'primary', onclick: () => playItem(nextUp, eps) },
        `${state.progress[nextUp.id] && !state.progress[nextUp.id].finished ? 'Continuar' : 'Ver'} ${epCode(nextUp)}`) : null));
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
}

function nextEpisode(eps) {
  let lastIdx = -1;
  let lastTime = 0;
  eps.forEach((e, i) => { const p = state.progress[e.id]; if (p && p.updatedAt > lastTime) { lastTime = p.updatedAt; lastIdx = i; } });
  if (lastIdx === -1) return eps.find((e) => e.season > 0) || eps[0];
  const last = eps[lastIdx];
  return state.progress[last.id].finished ? eps[lastIdx + 1] || null : last;
}

function renderMusic(main, q) {
  const songs = state.items.filter((i) => i.kind === 'audio' &&
    matches(q, i.title, i.artist, i.album, i.folder));
  // Agrupamos por álbum (según etiquetas) o, si no hay, por carpeta.
  const albums = new Map();
  for (const s of songs) {
    const artist = s.albumArtist || s.artist;
    const key = s.album ? `${artist || ''}|${s.album}` : `dir|${s.folder}`;
    if (!albums.has(key)) albums.set(key, { title: s.album || s.folder.split(' / ').pop(), artist: artist || (s.album ? '' : s.folder.split(' / ').slice(0, -1).join(' / ')), year: s.year, songs: [] });
    albums.get(key).songs.push(s);
  }
  const sorted = [...albums.values()].sort((a, b) => cmp(a.artist, b.artist) || cmp(a.year || 0, b.year || 0) || cmp(a.title, b.title));
  for (const al of sorted) {
    al.songs.sort((a, b) => ((a.disc || 1) - (b.disc || 1)) || ((a.track ?? 1e9) - (b.track ?? 1e9)) || cmp(a.title, b.title));
    const first = al.songs[0];
    const block = el('section', { class: 'album' },
      el('div', { class: 'album-head' }, thumb(`/art/${first.id}`, '♪'),
        el('div', {},
          el('div', { class: 't' }, al.title),
          el('div', { class: 's' }, [al.artist, al.year, `${al.songs.length} canciones`].filter(Boolean).join(' · ')),
          el('button', { onclick: () => playItem(al.songs[0], al.songs), style: 'margin-top:6px' }, '▶ Reproducir'))));
    al.songs.forEach((s, i) => {
      const showArtist = s.artist && s.artist !== al.artist;
      block.append(activate(el('div', { class: 'track' + (state.current && state.current.id === s.id ? ' playing' : ''), 'data-id': s.id },
        el('span', { class: 'n' }, s.track ?? i + 1),
        el('span', {}, s.title, showArtist ? el('div', { class: 'a' }, s.artist) : null),
        el('span', { class: 'd' }, s.duration ? fmtTime(s.duration) : s.ext.toUpperCase())),
      () => playItem(s, al.songs)));
    });
    main.append(block);
  }
  if (!songs.length) $('#status').textContent = q ? 'Nada coincide con la búsqueda.' : 'No hay música. Agrega una biblioteca de Música en ⚙ Bibliotecas.';
}

// ---------- Bibliotecas ----------
const TYPE_OPTIONS = [['movies', 'Películas'], ['shows', 'Series'], ['music', 'Música']];
let libPoll = null;

async function renderLibraries(main) {
  const data = await fetch('/api/libraries').then((r) => r.json());
  if (route().view !== 'bibliotecas') return;
  main.replaceChildren();
  main.append(el('h2', { class: 'row-title' }, 'Bibliotecas'));

  if (!data.libraries.length) {
    main.append(el('div', { class: 'welcome' },
      el('div', { class: 'brand-big' }, el('img', { src: '/logo.svg', alt: '' }),
        el('h3', {}, '¡Pura vida! Bienvenido a TicoVibes')),
      el('p', {}, 'Para empezar, crea una biblioteca: ponle un nombre, elige si son películas, series o música, ',
        'y selecciona las carpetas de tus discos. Puedes poner varias carpetas (por ejemplo, de varios SSD) en una misma biblioteca.')));
  }

  const scanning = data.status.scanning || (data.tagStatus && data.tagStatus.running);
  const statusText = data.status.scanning
    ? `Escaneando ${data.status.library || ''}…`
    : data.tagStatus && data.tagStatus.running ? `Leyendo información de archivos: ${data.tagStatus.done} de ${data.tagStatus.total}…` : '';
  main.append(el('div', { class: 'toolbar' },
    el('button', { class: 'primary', onclick: () => main.append(libraryForm()) }, '+ Agregar biblioteca'),
    data.libraries.length ? el('button', { onclick: () => startScan(null) }, 'Escanear todas') : null,
    el('span', { class: 'scan-status' }, statusText)));

  const grid = el('div', { class: 'libs' });
  for (const lib of data.libraries) {
    const what = lib.type === 'shows' ? `${lib.shows} series · ${lib.count} episodios`
      : lib.type === 'music' ? `${lib.count} canciones` : `${lib.count} películas`;
    grid.append(el('div', { class: 'lib' },
      el('h3', {}, lib.name),
      el('div', { class: 'card-sub' }, `${lib.typeLabel} · ${what}`),
      el('ul', { class: 'paths' }, ...lib.paths.map((x) => el('li', {}, x))),
      el('div', { class: 'actions' },
        el('button', { onclick: () => startScan(lib.id) }, 'Escanear'),
        el('button', { onclick: () => main.append(libraryForm(lib)) }, 'Editar'),
        el('button', { onclick: () => removeLibrary(lib) }, 'Eliminar'))));
  }
  main.append(grid);
  const optimizing = renderOptimize(main);

  // Mientras escanea o convierte, refrescamos la pantalla para ver el avance.
  clearTimeout(libPoll);
  if (scanning || optimizing) libPoll = setTimeout(() => { if (route().view === 'bibliotecas') { load(); } }, 2000);
}

// ----- Versiones livianas (1080p preparadas por adelantado) -----
const optChecked = new Set(); // se conserva al refrescar la pantalla cada pocos segundos
function renderOptimize(main) {
  if (!state.ffmpeg) return false;
  const big = (it) => it.kind === 'video' && it.width > 1920 * 1.05;
  const jobOf = (it) => state.optimized[it.id];
  const groups = [];
  for (const m of state.items.filter((i) => i.category === 'movie' && big(i)).sort((a, b) => cmp(a.title, b.title))) {
    groups.push({ id: m.id, title: m.title, sub: [m.year, resolutionLabel(m), m.hdr ? 'HDR' : ''].filter(Boolean).join(' · '), items: [m] });
  }
  for (const sh of state.shows) {
    const eps = state.items.filter((i) => i.showId === sh.id && big(i));
    if (eps.length) groups.push({ id: sh.id, title: sh.name, sub: `Serie · ${eps.length} episodios en 4K`, items: eps });
  }
  main.append(el('h2', { class: 'row-title' }, 'Versiones livianas (1080p)'));
  main.append(el('p', { class: 'card-sub' },
    'Marca las películas o series en 4K que quieras preparar. Se convierten de a una, con prioridad baja, ',
    `usando: ${state.encoder || 'el procesador'}. Ocupan unos 4 a 8 GB por película, en la carpeta de datos de TicoVibes. `,
    'Si la lista está vacía, espera a que termine de leer la información de los archivos.'));
  const box = el('div', { class: 'opt-list' });
  const checks = [];
  let running = false;
  for (const g of groups) {
    const jobs = g.items.map(jobOf).filter(Boolean);
    const done = jobs.filter((j) => j.status === 'done').length;
    const run = jobs.find((j) => j.status === 'running');
    const queued = jobs.filter((j) => j.status === 'queued').length;
    const errors = jobs.filter((j) => j.status === 'error');
    if (run || queued) running = true;
    const gb = jobs.reduce((n, j) => n + (j.size || 0), 0) / 1e9;
    let status = '';
    if (run) status = `Convirtiendo… ${Math.round((run.progress || 0) * 100)}%`;
    else if (queued) status = 'En cola';
    else if (errors.length) status = `Error: ${errors[0].error || 'no se pudo convertir'}`;
    if (done) status = [status, `${done}/${g.items.length} lista${g.items.length > 1 ? 's' : ''} (${gb.toFixed(1)} GB)`].filter(Boolean).join(' · ');
    const all = done === g.items.length;
    const cb = el('input', { type: 'checkbox', disabled: all || !!run || !!queued, checked: optChecked.has(g.id),
      onchange: (e) => { if (e.target.checked) optChecked.add(g.id); else optChecked.delete(g.id); } });
    if (!cb.disabled) checks.push({ cb, id: g.id });
    box.append(el('label', { class: 'opt-row' }, cb,
      el('span', { class: 'opt-title' }, g.title, el('div', { class: 'card-sub' }, g.sub)),
      el('span', { class: 'opt-status' + (errors.length && !done ? ' error' : '') }, status),
      jobs.length ? el('button', { type: 'button', onclick: async (e) => {
        e.preventDefault();
        await fetch(`/api/optimize/${g.id}`, { method: 'DELETE' });
        load();
      } }, run || queued ? 'Cancelar' : 'Quitar') : null));
  }
  if (!groups.length) box.append(el('p', { class: 'card-sub' }, 'No hay videos de más de 1080p.'));
  main.append(box);
  if (checks.length) {
    main.append(el('div', { class: 'toolbar' }, el('button', { class: 'primary', onclick: async () => {
      const ids = checks.filter((c) => c.cb.checked).map((c) => c.id);
      if (!ids.length) return;
      optChecked.clear();
      await fetch('/api/optimize', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) });
      load();
    } }, 'Preparar las marcadas')));
  }
  return running;
}

async function startScan(id) {
  await fetch(id ? `/api/libraries/${id}/scan?background=1` : '/api/rescan?background=1', { method: 'POST' });
  setTimeout(load, 300);
}

async function removeLibrary(lib) {
  if (!confirm(`¿Eliminar la biblioteca "${lib.name}"? Tus archivos no se borran, solo se quitan de la lista.`)) return;
  await fetch(`/api/libraries/${lib.id}`, { method: 'DELETE' });
  load();
}

function libraryForm(lib) {
  document.querySelectorAll('.form').forEach((f) => f.remove());
  const paths = lib ? [...lib.paths] : [];
  const name = el('input', { type: 'text', value: lib ? lib.name : '', placeholder: 'Ej.: Películas, Series, Música' });
  const type = el('select', {}, ...TYPE_OPTIONS.map(([v, l]) => el('option', { value: v, selected: lib && lib.type === v }, l)));
  const folders = el('div');
  const error = el('p', { class: 'error' });
  const drawFolders = () => {
    folders.replaceChildren(...paths.map((x, i) => el('div', { class: 'folder' }, el('span', {}, x),
      el('button', { type: 'button', onclick: () => { paths.splice(i, 1); drawFolders(); } }, 'Quitar'))));
    if (!paths.length) folders.append(el('div', { class: 'card-sub' }, 'Todavía no hay carpetas.'));
  };
  drawFolders();
  const form = el('form', { class: 'form' },
    el('h3', {}, lib ? `Editar "${lib.name}"` : 'Nueva biblioteca'),
    el('label', {}, 'Nombre'), name,
    el('label', {}, 'Tipo de contenido'), type,
    el('label', {}, 'Carpetas'), folders,
    el('button', { type: 'button', onclick: async () => {
      const dir = await pickFolder();
      if (dir && !paths.includes(dir)) { paths.push(dir); drawFolders(); }
    } }, '+ Agregar carpeta'),
    error,
    el('div', { class: 'toolbar' },
      el('button', { class: 'primary', type: 'submit' }, lib ? 'Guardar y escanear' : 'Crear y escanear'),
      el('button', { type: 'button', onclick: () => form.remove() }, 'Cancelar')));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!name.value.trim() && !lib) name.value = TYPE_OPTIONS.find(([v]) => v === type.value)[1];
    const res = await fetch(lib ? `/api/libraries/${lib.id}` : '/api/libraries', {
      method: lib ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name.value, type: type.value, paths }),
    });
    const body = await res.json();
    if (!res.ok) { error.textContent = body.error || 'No se pudo guardar'; return; }
    form.remove();
    load();
  });
  setTimeout(() => { form.scrollIntoView({ behavior: 'smooth' }); name.focus(); }, 0);
  return form;
}

// Explorador de carpetas del servidor (unidades C:, D:... en Windows).
function pickFolder() {
  const dlg = $('#picker');
  let current = null;
  const open = async (dir) => {
    const data = await fetch(`/api/fs${dir ? `?path=${encodeURIComponent(dir)}` : ''}`).then((r) => r.json());
    current = data.path;
    $('#picker-path').textContent = data.path || 'Elige una unidad o carpeta';
    $('#picker-error').textContent = data.error || '';
    $('#picker-ok').disabled = !data.path;
    const list = $('#picker-list');
    list.replaceChildren();
    if (data.path) list.append(activate(el('li', {}, '⬆ Subir'), () => open(data.parent)));
    for (const d of data.dirs) list.append(activate(el('li', {}, `📁 ${d.name}`), () => open(d.path)));
    if (data.path && !data.dirs.length && !data.error) list.append(el('li', { class: 'card-sub' }, '(sin subcarpetas)'));
  };
  return new Promise((resolve) => {
    dlg.onclose = () => resolve(dlg.returnValue === 'ok' ? current : null);
    dlg.returnValue = '';
    open(null);
    dlg.showModal();
  });
}

// ---------- Reproducción ----------
let seekOffset = 0; // videos convertidos: segundo en el que empezó el stream
let lastSaved = 0;

function media() { return state.current && state.current.kind === 'audio' ? audio : video; }
function position() { return state.current ? seekOffset + media().currentTime : 0; }
function totalDuration() {
  const it = state.current;
  if (!it) return 0;
  if (transcoding) return it.duration || 0;
  return it.duration || media().duration || 0;
}

// ---------- Calidad de imagen ----------
// "auto" empieza con el original (lo más liviano para el servidor) y baja si el video se traba.
const QUALITIES = [['2160', 3840, '4K'], ['1080', 1920, '1080p'], ['720', 1280, '720p'], ['480', 854, '480p']];
let transcoding = false; // ¿el stream actual lo está convirtiendo ffmpeg?
let activeQuality = 'original';
let stalls = [];

function resolutionLabel(it) {
  if (!it.width) return '';
  const q = QUALITIES.find(([, w]) => it.width >= w * 0.9);
  return q ? q[2] : `${it.height}p`;
}
function availableQualities(it) {
  // Solo calidades menores que el original.
  return QUALITIES.filter(([, w]) => !it.width || it.width > w * 1.05);
}
const isReady = (it) => (state.optimized[it.id] || {}).status === 'done';
function startQuality(it) {
  const pref = localStorage.getItem('quality') || 'auto';
  if (pref === 'liviana' && !isReady(it)) return 'original';
  if (pref !== 'auto') return pref;
  // Si hay versión liviana preparada de un video 4K, es lo más fluido.
  if (isReady(it)) return 'liviana';
  const remembered = localStorage.getItem('autoQuality');
  if (remembered && availableQualities(it).some(([k]) => k === remembered)) return remembered;
  // Un mkv 4K que no es H.264 habría que convertirlo entero en 4K: muy pesado. Mejor 1080p.
  if (it.needsTranscode && it.videoCodec !== 'h264' && it.width > 1920 * 1.05) return '1080';
  return 'original';
}
function fillQualityMenu(it) {
  const sel = $('#quality');
  sel.hidden = it.kind !== 'video' || !state.ffmpeg;
  if (sel.hidden) return;
  const pref = localStorage.getItem('quality') || 'auto';
  const res = resolutionLabel(it);
  const autoLabel = activeQuality === 'original' ? res || 'original' : activeQuality === 'liviana' ? '1080p ⚡' : `${activeQuality}p`;
  const opts = [['auto', `Auto${pref === 'auto' ? ` (${autoLabel})` : ''}`],
    ['original', `Original${res ? ` (${res}${it.hdr ? ' HDR' : ''})` : ''}`],
    ...(isReady(it) ? [['liviana', '1080p preparada ⚡']] : []),
    ...availableQualities(it).map(([k, , label]) => [k, label])];
  sel.replaceChildren(...opts.map(([v, l]) => el('option', { value: v, selected: v === pref }, l)));
}

$('#quality').addEventListener('change', (e) => {
  localStorage.setItem('quality', e.target.value);
  if (e.target.value === 'auto') localStorage.removeItem('autoQuality');
  activeQuality = e.target.value === 'auto' ? startQuality(state.current) : e.target.value;
  setSource(state.current, position());
});

// Si el video se traba 3 veces en 30 segundos en modo Auto, bajamos un escalón.
video.addEventListener('waiting', () => {
  const it = state.current;
  if (!it || (localStorage.getItem('quality') || 'auto') !== 'auto' || video.currentTime < 2) return;
  const now = Date.now();
  stalls = stalls.filter((t) => now - t < 30000).concat(now);
  if (stalls.length < 3) return;
  const options = ['original', ...availableQualities(it).map(([k]) => k)];
  const from = activeQuality === 'liviana' ? '1080' : activeQuality;
  const next = options[options.indexOf(from) + 1];
  if (!next) return;
  stalls = [];
  activeQuality = next;
  localStorage.setItem('autoQuality', next);
  $('#now-sub').textContent = `Bajando a ${next}p para que no se trabe…`;
  setSource(it, position());
});

function setSource(it, start) {
  const m = it.kind === 'audio' ? audio : video;
  m.querySelectorAll('track').forEach((t) => t.remove());
  const q = it.kind === 'video' && state.ffmpeg ? activeQuality : 'original';
  const prepared = q === 'liviana';
  transcoding = !prepared && (it.needsTranscode || q !== 'original');
  $('#seek-wrap').hidden = !transcoding;
  stalls = [];
  if (transcoding) {
    seekOffset = start;
    const params = new URLSearchParams();
    if (q !== 'original') params.set('q', q);
    if (start) params.set('t', Math.floor(start));
    m.src = `/stream/${it.id}${params.toString() ? `?${params}` : ''}`;
  } else {
    seekOffset = 0;
    m.src = `/stream/${it.id}${prepared ? '?v=liviana' : ''}`;
    if (start) m.addEventListener('loadedmetadata', () => { m.currentTime = start; }, { once: true });
  }
  (it.subtitles || []).forEach((s, i) => {
    m.append(el('track', { kind: 'subtitles', label: s.label, srclang: s.lang || 'und',
      src: `/api/subs/${it.id}/${i}${seekOffset ? `?offset=${Math.floor(seekOffset)}` : ''}` }));
  });
  fillQualityMenu(it);
  m.play().catch(() => {});
}

async function playItem(it, queue) {
  if (state.current && state.current.kind === 'video') saveProgress(true);
  state.current = it;
  if (queue) state.queue = queue;
  const isVideo = it.kind === 'video';
  const other = isVideo ? audio : video;
  other.pause();
  other.removeAttribute('src'); // corta el stream anterior (y ffmpeg si estaba convirtiendo)
  other.load();

  $('#player').hidden = false;
  $('#player').classList.toggle('audio-only', !isVideo);
  video.hidden = !isVideo;
  audio.hidden = isVideo;
  $('#shuffle-wrap').hidden = isVideo;
  $('#now-art').hidden = isVideo;
  if (!isVideo) $('#now-art').src = `/art/${it.id}`;
  $('#now-art').onerror = () => { $('#now-art').hidden = true; };
  $('#now-title').textContent = it.showId ? `${it.showName} · ${epCode(it)} · ${it.title}` : it.title;
  $('#now-sub').textContent = isVideo
    ? [it.year, fmtDuration(it.duration), resolutionLabel(it)].filter(Boolean).join(' · ')
    : [it.artist, it.album].filter(Boolean).join(' · ') || it.folder;
  $('#now-plot').textContent = it.plot || '';
  $('#now-plot').hidden = !it.plot;
  document.title = `${it.title} · TicoVibes`;

  if (isVideo && !it.duration) {
    const info = await fetch(`/api/info/${it.id}`).then((r) => r.json()).catch(() => ({}));
    it.duration = info.duration ? Math.round(info.duration) : null;
  }
  $('#seek').max = Math.floor(it.duration || 0);

  // Retomar donde quedaste (solo videos).
  const p = isVideo ? state.progress[it.id] : null;
  const start = p && !p.finished && p.t > 5 ? p.t : 0;
  $('#restart').hidden = !start;
  activeQuality = isVideo ? startQuality(it) : 'original';
  setSource(it, start);
  if (isVideo) window.scrollTo({ top: 0, behavior: 'smooth' });

  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: it.title, artist: it.artist || it.showName || '', album: it.album || '',
      artwork: [{ src: `/art/${it.showId || it.id}` }],
    });
  }
  markPlaying();
}

function markPlaying() {
  document.querySelectorAll('.track, .ep').forEach((n) => n.classList.remove('playing'));
  if (state.current) {
    const node = document.querySelector(`.track[data-id="${state.current.id}"]`);
    if (node) node.classList.add('playing');
  }
}

function saveProgress(force) {
  const it = state.current;
  if (!it || it.kind !== 'video') return;
  const t = position();
  if (!force && Math.abs(t - lastSaved) < 10) return;
  lastSaved = t;
  const duration = totalDuration();
  const finished = duration > 0 && t > duration - Math.max(30, duration * 0.05);
  state.progress[it.id] = finished ? { t: 0, duration, finished: true, updatedAt: Date.now() } : { t, duration, updatedAt: Date.now() };
  fetch(`/api/progress/${it.id}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ t, duration }), keepalive: true,
  }).catch(() => {});
}

function step(dir) {
  if (!state.current || !state.queue.length) return;
  let i;
  if (state.current.kind === 'audio' && $('#shuffle').checked) i = Math.floor(Math.random() * state.queue.length);
  else i = state.queue.findIndex((it) => it.id === state.current.id) + dir;
  if (i >= 0 && i < state.queue.length) playItem(state.queue[i]);
}

function closePlayer() {
  saveProgress(true);
  for (const m of [video, audio]) { m.pause(); m.removeAttribute('src'); m.load(); }
  state.current = null;
  $('#player').hidden = true;
  document.title = 'TicoVibes';
  render();
}

audio.addEventListener('ended', () => step(1));
video.addEventListener('ended', () => {
  saveProgress(true);
  // Series: pasa solo al siguiente episodio.
  if (state.current && state.current.showId) step(1);
});
video.addEventListener('pause', () => saveProgress(true));
video.addEventListener('timeupdate', () => {
  saveProgress(false);
  const it = state.current;
  if (!it || !transcoding) return;
  const t = position();
  if (!$('#seek').matches(':active')) $('#seek').value = Math.floor(t);
  $('#seek-time').textContent = `${fmtTime(t)} / ${fmtTime(it.duration)}`;
});
$('#seek').addEventListener('change', (e) => setSource(state.current, Number(e.target.value)));
$('#restart').addEventListener('click', () => { $('#restart').hidden = true; setSource(state.current, 0); });
$('#next').addEventListener('click', () => step(1));
$('#prev').addEventListener('click', () => step(-1));
$('#close').addEventListener('click', closePlayer);
window.addEventListener('pagehide', () => saveProgress(true));
if ('mediaSession' in navigator) {
  navigator.mediaSession.setActionHandler('nexttrack', () => step(1));
  navigator.mediaSession.setActionHandler('previoustrack', () => step(-1));
}

// ---------- Controles ----------
window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });
let searchTimer;
$('#search').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { state.query = e.target.value.trim(); render(); }, 150);
});

if (!location.hash) history.replaceState(null, '', '#/peliculas');
load();
