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
// Búsqueda sin importar mayúsculas ni tildes ("cancion" encuentra "Canción").
const fold = (t) => String(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const matches = (q, ...fields) => !q || fields.some((f) => f != null && fold(f).includes(fold(q)));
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

// ---------- Usuarios y temas ----------
const THEMES = [
  ['volcan', 'Volcán al amanecer', ['#0b1e3f', '#f5a623', '#ce1126', '#002b7f']],
  ['carreta', 'La rueda de carreta', ['#c8102e', '#f2a541', '#1d4e9e', '#8b5a2b']],
  ['guaria', 'Guaria Morada', ['#6b2c91', '#c77dff', '#f4eefa', '#2d6a4f']],
  ['yiguirro', 'El yigüirro que canta', ['#8c6239', '#e8d5b5', '#3e5c3a', '#d98e04']],
  ['ola', 'La ola del Pacífico', ['#0fa3b1', '#ff6b6b', '#ffd166', '#073b4c']],
];
// Temas con imágenes realistas (las demás usan los dibujos SVG de public/skins/).
const PHOTO_THEMES = new Set(['volcan', 'carreta', 'guaria', 'yiguirro', 'ola']);
const PHOTO_LOGOS = PHOTO_THEMES;
const themeLogo = (t) => (PHOTO_LOGOS.has(t) ? `/skins/${t}/logo.webp` : `/skins/${t}-logo.svg`);
const themeCard = (t) => (PHOTO_THEMES.has(t) ? `/skins/${t}/tarjeta.webp` : `/skins/${t}-scene.svg`);
function applyTheme(theme) {
  const t = THEMES.some(([id]) => id === theme) ? theme : 'volcan';
  document.documentElement.dataset.theme = t;
  $('#brand-logo').src = themeLogo(t);
  localStorage.setItem('theme', t); // para la pantalla de entrada antes de saber quién es
}
applyTheme(localStorage.getItem('theme'));

function avatar(u, cls = 'avatar') {
  const initial = (u.name || '?').slice(0, 1).toUpperCase();
  if (!u.avatar) return el('div', { class: cls, style: `background:${u.color}` }, initial);
  const box = el('div', { class: `${cls} has-photo`, style: `background:${u.color}` });
  const img = el('img', { src: u.avatar, alt: '' });
  img.addEventListener('error', () => { box.classList.remove('has-photo'); box.replaceChildren(initial); });
  box.append(img);
  return box;
}

// Recorta la foto al centro en un cuadrado de 512 px y la sube en JPG (liviana, y sin datos del GPS).
async function uploadAvatar(file, url) {
  let bmp;
  try { bmp = await createImageBitmap(file); } catch { throw new Error('No se pudo leer esa foto. Prueba con una JPG o PNG.'); }
  const side = Math.min(bmp.width, bmp.height);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 512;
  canvas.getContext('2d').drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, 512, 512);
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.88));
  const res = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: blob });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'No se pudo subir la foto');
  return data;
}
function pickPhoto(onFile) {
  const input = el('input', { type: 'file', accept: 'image/*', hidden: true });
  input.addEventListener('change', () => { if (input.files[0]) onFile(input.files[0]); input.remove(); });
  document.body.append(input);
  input.click();
}

function showUserChip() {
  const me = state.me;
  const chip = $('#user-chip');
  chip.hidden = !me;
  if (me) chip.replaceChildren(avatar(me), el('span', { class: 'tab-label' }, me.name));
  document.querySelector('.tab[data-view="bibliotecas"]').hidden = !(me && me.isAdmin);
}

// Pantalla para elegir quién eres (como los perfiles de una plataforma de streaming).
async function showLogin() {
  const box = $('#login');
  box.hidden = false;
  box.classList.remove('pin-mode');
  box.replaceChildren();
  const setup = await fetch('/api/setup').then((r) => r.json()).catch(() => ({}));
  const brand = el('div', { class: 'brand-big' }, el('img', { src: themeLogo(document.documentElement.dataset.theme), alt: '' }),
    el('h2', {}, 'Tico', el('span', { class: 'vibes', style: 'color:var(--accent)' }, 'Vibes')));
  if (setup.needsSetup) {
    const name = el('input', { type: 'text', placeholder: 'Tu nombre', style: 'letter-spacing:0' });
    const pin = el('input', { type: 'password', inputmode: 'numeric', placeholder: 'PIN o contraseña' });
    const pin2 = el('input', { type: 'password', inputmode: 'numeric', placeholder: 'Repite el PIN' });
    const err = el('p', { class: 'error' });
    const form = el('form', { class: 'login-box' },
      el('strong', {}, '¡Pura vida! Primero crea tu usuario de administrador'),
      el('span', { class: 'card-sub' }, 'El administrador agrega las bibliotecas y crea los usuarios de la familia.'),
      name, pin, pin2, err, el('button', { class: 'primary', type: 'submit' }, 'Crear y entrar'));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (pin.value !== pin2.value) { err.textContent = 'Los PIN no coinciden'; return; }
      const r = await fetch('/api/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.value, pin: pin.value, theme: document.documentElement.dataset.theme }) });
      const body = await r.json();
      if (!r.ok) { err.textContent = body.error; return; }
      box.hidden = true;
      load();
    });
    box.append(brand, form);
    setTimeout(() => name.focus(), 0);
    return;
  }
  const list = await fetch('/api/users').then((r) => r.json());
  const profiles = el('div', { class: 'profiles' });
  const pinArea = el('div');
  for (const u of list) {
    profiles.append(el('button', { class: 'profile', type: 'button', onclick: () => pickUser(u, pinArea) },
      avatar(u), el('span', { class: 'pname' }, u.name), u.hasPin ? el('span', { class: 'lock' }, '🔒 con PIN') : null));
  }
  box.append(brand, el('h2', { style: 'font-size:22px' }, '¿Quién está viendo?'), profiles, pinArea);
  const first = profiles.querySelector('button');
  if (first) first.focus();
}

async function pickUser(u, pinArea) {
  applyTheme(u.theme);
  const enter = async (pin) => {
    const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: u.id, pin, device: navigator.userAgent.slice(0, 60) }) });
    if (!r.ok) return false;
    $('#login').hidden = true;
    load();
    return true;
  };
  if (!u.hasPin) { await enter(''); return; }
  showPinPad(u, enter);
}

// Teclado de PIN (mismo estilo que la app HRE): logo, "Ingrese su clave", círculos y teclado 3x4.
function showPinPad(u, enter) {
  const box = $('#login');
  box.classList.add('pin-mode');
  let code = '';
  let busy = false;
  const dots = el('div', { class: 'pin-dots', 'aria-live': 'polite' });
  const msg = el('p', { class: 'pin-msg' });
  const draw = () => {
    const n = Math.max(6, code.length);
    dots.replaceChildren(...Array.from({ length: n }, (_, i) => el('i', { class: i < code.length ? 'on' : '' })));
    dots.setAttribute('aria-label', `${code.length} dígitos`);
  };
  const close = () => { document.removeEventListener('keydown', onKey); box.classList.remove('pin-mode'); };
  const submit = async () => {
    if (busy || !code) return;
    busy = true;
    const ok = await enter(code);
    busy = false;
    if (ok) { close(); return; }
    code = '';
    draw();
    msg.textContent = 'Clave incorrecta';
    card.classList.remove('shake'); void card.offsetWidth; card.classList.add('shake');
  };
  const press = (k) => {
    if (k === 'ok') return submit();
    msg.textContent = '';
    if (k === 'del') code = code.slice(0, -1);
    else if (code.length < 32) code += k;
    draw();
  };
  const onKey = (e) => {
    if (e.key === 'Enter') { e.preventDefault(); press('ok'); }
    else if (e.key === 'Backspace') { e.preventDefault(); press('del'); }
    else if (e.key === 'Escape') { close(); showLogin(); }
    else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); press(e.key); }
  };
  document.addEventListener('keydown', onKey);
  const key = (k, label, cls = '', aria = label) => el('button', { type: 'button', class: `pin-key ${cls}`, 'aria-label': aria, onclick: () => press(k) }, label);
  const keys = el('div', { class: 'pin-keys' },
    ...['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => key(d, d)),
    key('ok', '✓', 'ok', 'Entrar'), key('0', '0'), key('del', '⌫', '', 'Borrar'));
  const card = el('div', { class: 'pin-card' },
    el('button', { type: 'button', class: 'pin-back', onclick: () => { close(); showLogin(); } }, '‹ Perfiles'),
    el('img', { class: 'pin-logo', src: themeLogo(u.theme), alt: 'TicoVibes' }),
    el('div', { class: 'pin-user' }, avatar(u, 'avatar pin-avatar'), el('span', {}, u.name)),
    el('h2', { class: 'pin-title' }, 'Ingrese su clave'),
    dots, msg, keys,
    el('div', { class: 'pin-foot' }, 'Desarrollado por El Perezoso Digital'));
  box.replaceChildren(card);
  draw();
}

async function logout() {
  await fetch('/api/logout', { method: 'POST' });
  closePlayer();
  state.me = null;
  showUserChip();
  showLogin();
}

// ---------- Datos ----------
async function load() {
  const libRes = await fetch('/api/library');
  if (libRes.status === 401) { state.me = null; showUserChip(); showLogin(); return; }
  const [lib, progress] = await Promise.all([
    libRes.json(),
    fetch('/api/progress').then((r) => r.json()).catch(() => ({})),
  ]);
  state.me = lib.me;
  applyTheme(lib.me.theme);
  showUserChip();
  state.items = lib.items;
  state.byId = new Map(lib.items.map((i) => [i.id, i]));
  state.shows = lib.shows.sort((a, b) => cmp(a.name, b.name));
  state.showById = new Map(lib.shows.map((s) => [s.id, s]));
  state.ffmpeg = lib.ffmpeg;
  state.progress = progress;
  state.libraryCount = lib.libraryCount;
  state.optimized = lib.optimized || {};
  state.encoder = lib.encoder;
  // Por el dominio público (Cloudflare) solo hay música: el video se ve en casa o por Tailscale.
  state.publicMode = !!lib.publicMode;
  for (const v of ['peliculas', 'series']) document.querySelector(`.tab[data-view="${v}"]`).hidden = state.publicMode;
  if (state.publicMode && !['musica', 'radio', 'perfil'].includes(route().view)) { location.hash = '#/musica'; return; }
  state.requestsPending = lib.requestsPending || 0;
  // Primera vez, sin bibliotecas: ir directo a crearlas (como el asistente de Jellyfin).
  if (!lib.libraryCount && lib.me.isAdmin && route().view !== 'bibliotecas') { location.hash = '#/bibliotecas'; return; }
  const y = window.scrollY;
  await render();
  window.scrollTo(0, y);
  lastSig = jobsSignature(lib);
  showJobStatus(lib);
  if (jobsRunning(lib)) schedulePoll();
}

// ---------- Avance de trabajos en segundo plano (escaneo, etiquetas, datos de internet, versiones livianas) ----------
// Antes cada avance volvía a dibujar toda la pantalla: subía al inicio y borraba lo que estabas escribiendo.
// Ahora solo se actualiza el texto del avance, y la pantalla se vuelve a dibujar cuando un trabajo termina
// (y nunca mientras estás escribiendo o tienes una ventana abierta).
let pollTimer = null;
let lastSig = '';
const optJobs = (lib) => Object.values(lib.optimized || {});
function jobsRunning(lib) {
  return !!((lib.scanStatus && lib.scanStatus.scanning) || (lib.tagStatus && lib.tagStatus.running)
    || (lib.onlineStatus && lib.onlineStatus.running) || optJobs(lib).some((j) => j.status === 'running' || j.status === 'queued'));
}
// Lo que cambia la pantalla (no los contadores de avance).
function jobsSignature(lib) {
  return JSON.stringify([lib.libraryCount, lib.items.length, !!(lib.scanStatus && lib.scanStatus.scanning),
    !!(lib.tagStatus && lib.tagStatus.running), !!(lib.onlineStatus && lib.onlineStatus.running),
    Object.entries(lib.optimized || {}).map(([id, j]) => `${id}:${j.status}`).sort()]);
}
function jobStatusText(lib) {
  const s = lib.scanStatus || {};
  const t = lib.tagStatus || {};
  const o = lib.onlineStatus || {};
  if (s.scanning) return `Escaneando ${s.library || ''}…`;
  if (t.running) return `Leyendo información de archivos: ${t.done} de ${t.total}…`;
  if (o.running) return `Descargando datos de internet: ${o.done} de ${o.total}…`;
  return '';
}
function showJobStatus(lib) {
  const text = jobStatusText(lib);
  const inLibs = route().view === 'bibliotecas';
  $('#status').textContent = inLibs ? '' : text;
  const span = document.querySelector('.scan-status');
  if (span) span.textContent = text;
  // Porcentaje de las versiones livianas, en su lugar.
  document.querySelectorAll('.opt-row[data-group]').forEach((row) => {
    const g = optGroups.get(row.dataset.group);
    const st = row.querySelector('.opt-status');
    if (g && st) st.textContent = groupStatus(g, lib.optimized || {}).text;
  });
}
function isInteracting() {
  const a = document.activeElement;
  if (a && a !== document.body && a.matches('input:not([type=checkbox]), select, textarea')) return true;
  return !!document.querySelector('dialog[open], #view .lib-form');
}
function schedulePoll() {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(poll, route().view === 'bibliotecas' ? 2000 : 4000);
}
async function poll() {
  pollTimer = null;
  let lib = null;
  try { const r = await fetch('/api/library'); if (r.ok) lib = await r.json(); } catch { /* sin conexión: reintenta */ }
  if (!lib) { pollTimer = setTimeout(poll, 5000); return; }
  state.items = lib.items;
  state.byId = new Map(lib.items.map((i) => [i.id, i]));
  state.shows = lib.shows.sort((a, b) => cmp(a.name, b.name));
  state.showById = new Map(lib.shows.map((x) => [x.id, x]));
  state.libraryCount = lib.libraryCount;
  state.optimized = lib.optimized || {};
  const sig = jobsSignature(lib);
  if (sig !== lastSig && !isInteracting()) {
    lastSig = sig;
    const y = window.scrollY;
    await render();
    window.scrollTo(0, y);
  }
  showJobStatus(lib);
  // Sigue mientras haya trabajo o quede un cambio sin mostrar (porque estabas escribiendo).
  if (jobsRunning(lib) || sig !== lastSig) schedulePoll();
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
  const [, view = 'peliculas', a, b] = location.hash.split('/');
  // #/series/<id>  ·  #/musica/<sección>/<dato>
  if (view === 'musica') return { view, sub: a, arg: b && decodeURIComponent(b) };
  return { view, arg: a && decodeURIComponent(a) };
}

function render() {
  const { view, arg, sub } = route();
  if (state.publicMode && !['musica', 'radio', 'perfil'].includes(view)) { location.hash = '#/musica'; return; }
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.view === view));
  const main = $('#view');
  main.replaceChildren();
  $('#status').textContent = '';
  const q = state.query.toLowerCase();
  $('#search').hidden = view === 'bibliotecas' || view === 'perfil';
  $('#search').placeholder = view === 'musica' ? 'Buscar artistas, álbumes o canciones…' : view === 'radio' ? 'Buscar emisoras…' : 'Buscar…';
  if (view === 'perfil') renderProfile(main);
  else if (view === 'bibliotecas' && state.me && state.me.isAdmin) return renderLibraries(main);
  else if (view === 'series' && arg) renderShow(main, arg);
  else if (view === 'series') renderShows(main, q);
  else if (view === 'musica') renderMusic(main, q, sub, arg);
  else if (view === 'radio') renderRadio(main, q);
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
      el('div', { class: 'card-sub' }, [it.year, fmtDuration(it.duration), it.rating ? `★ ${it.rating}` : ''].filter(Boolean).join(' · '))),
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
  if (show.backdrop) main.append(el('div', { class: 'backdrop', style: `background-image:url('${show.backdrop}')` }));
  const head = el('div', { class: 'show-head' }, thumb(`/art/${show.id}`, show.name),
    el('div', {},
      el('h2', {}, show.name),
      el('div', { class: 'card-sub' }, [show.year, `${seasons.length} temporadas`, `${eps.length} episodios`,
        show.rating ? `★ ${show.rating}` : '', (show.genres || []).slice(0, 3).join(', ')].filter(Boolean).join(' · ')),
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

// ---------- Música (distribución familiar tipo Apple Music, con identidad TicoVibes) ----------
function albumKeyOf(s) {
  const artist = s.albumArtist || s.artist || '';
  return s.album ? `a|${artist}|${s.album}` : `d|${s.folder}`;
}
function musicLibrary() {
  const albums = new Map();
  for (const s of state.items) {
    if (s.kind !== 'audio') continue;
    const key = albumKeyOf(s);
    if (!albums.has(key)) {
      const parts = s.folder.split(' / ');
      albums.set(key, {
        key,
        title: s.album || parts[parts.length - 1],
        artist: s.albumArtist || s.artist || (s.album ? '' : parts.slice(0, -1).join(' / ')) || 'Artista desconocido',
        year: s.year, songs: [], added: 0,
      });
    }
    const al = albums.get(key);
    al.songs.push(s);
    al.added = Math.max(al.added, s.mtime || 0);
    if (!al.year && s.year) al.year = s.year;
  }
  for (const al of albums.values()) {
    al.songs.sort((a, b) => ((a.disc || 1) - (b.disc || 1)) || ((a.track ?? 1e9) - (b.track ?? 1e9)) || cmp(a.title, b.title));
    al.cover = `/art/${al.songs[0].id}`;
    al.duration = al.songs.reduce((n, x) => n + (x.duration || 0), 0);
    al.atmos = al.songs.some((x) => x.atmos);
  }
  return [...albums.values()];
}

// Distintivo "Dolby Atmos" (como el de Apple Music en los álbumes con audio espacial).
const atmosBadge = () => el('span', { class: 'atmos-badge', title: 'Dolby Atmos: audio espacial' }, 'Dolby Atmos');

function albumCard(al) {
  return activate(el('div', { class: 'card album-card' },
    thumb(al.cover, '♪', { badge: al.atmos ? 'ATMOS' : null }),
    el('div', { class: 'card-title' }, al.title),
    el('div', { class: 'card-sub' }, al.artist)),
  () => { location.hash = `#/musica/album/${encodeURIComponent(al.key)}`; });
}

function renderMusic(main, q, sub, arg) {
  const albums = musicLibrary();
  const wrap = el('div', { class: 'music' });
  const side = el('aside', { class: 'music-side' });
  const links = [['recientes', 'Recientes', '🕒'], ['artistas', 'Artistas', '🎤'], ['albumes', 'Álbumes', '💿'], ['canciones', 'Canciones', '♪']];
  if (albums.some((a) => a.atmos)) links.push(['atmos', 'Dolby Atmos', '🎧']);
  links.push(['pedidos', state.requestsPending ? `Pedidos (${state.requestsPending})` : 'Pedidos', '📝']);
  const current = sub === 'album' ? 'albumes' : sub === 'artista' ? 'artistas' : (sub || 'recientes');
  side.append(el('div', { class: 'side-title' }, 'Biblioteca'));
  for (const [k, label, icon] of links) {
    side.append(el('a', { class: 'side-link' + (current === k ? ' active' : ''), href: `#/musica/${k}` },
      el('span', { class: 'side-icon' }, icon), label));
  }
  const body = el('section', { class: 'music-body' });
  wrap.append(side, body);
  main.append(wrap);

  if (sub === 'pedidos') return renderRequests(body);
  if (!albums.length) {
    body.append(el('p', { class: 'card-sub' }, 'No hay música. Agrega una biblioteca de Música en ⚙ Bibliotecas.'));
    return;
  }
  const qs = (x) => matches(q, x.title, x.artist, x.album);
  if (q) return renderMusicSearch(body, albums, q);

  if (sub === 'album') return renderAlbum(body, albums.find((a) => a.key === arg));
  if (sub === 'artista') return renderArtist(body, arg, albums);
  if (sub === 'artistas') {
    body.append(el('h2', { class: 'music-h' }, 'Artistas'));
    const byArtist = new Map();
    for (const al of albums) {
      if (!byArtist.has(al.artist)) byArtist.set(al.artist, []);
      byArtist.get(al.artist).push(al);
    }
    const list = el('div', { class: 'artist-list' });
    for (const [name, als] of [...byArtist].sort((a, b) => cmp(a[0], b[0]))) list.append(artistRow(name, als));
    body.append(list);
    return;
  }
  if (sub === 'canciones') {
    const songs = albums.flatMap((a) => a.songs.map((s) => ({ s, a }))).sort((x, y) => cmp(x.s.title, y.s.title));
    body.append(el('div', { class: 'music-head' }, el('h2', { class: 'music-h' }, 'Canciones'),
      el('div', { class: 'music-actions' },
        el('button', { class: 'primary', onclick: () => playItem(songs[0].s, songs.map((x) => x.s)) }, '▶ Reproducir'),
        el('button', { class: 'secondary', onclick: () => shufflePlay(songs.map((x) => x.s)) }, '⤮ Aleatorio'))));
    body.append(songTable(songs.map((x) => x.s), { showAlbum: true }));
    return;
  }
  if (sub === 'atmos') {
    body.append(el('h2', { class: 'music-h' }, 'Dolby Atmos'),
      el('p', { class: 'card-sub' }, 'Música en audio espacial. Suena en espacial en el iPhone/iPad/Mac con AirPods o parlantes compatibles, y en la Fire TV con barra de sonido Atmos.'));
    const grid = el('div', { class: 'grid square' });
    albums.filter((a) => a.atmos).sort((a, b) => cmp(a.title, b.title)).forEach((al) => grid.append(albumCard(al)));
    body.append(grid);
    return;
  }
  if (sub === 'albumes') {
    body.append(el('h2', { class: 'music-h' }, 'Álbumes'));
    const grid = el('div', { class: 'grid square' });
    albums.sort((a, b) => cmp(a.title, b.title)).forEach((al) => grid.append(albumCard(al)));
    body.append(grid);
    return;
  }
  // Agregados recientemente
  body.append(el('h2', { class: 'music-h' }, 'Agregados recientemente'));
  const grid = el('div', { class: 'grid square' });
  albums.sort((a, b) => b.added - a.added).slice(0, 60).forEach((al) => grid.append(albumCard(al)));
  body.append(grid);
  void qs;
}

// ---------- Radio en vivo ----------
// Las emisoras las agrega el administrador; la señal pasa por el servidor (/radio/:id), así suena
// igual en casa, por Tailscale o desde internet.
async function loadRadio() {
  const data = await fetch('/api/radio').then((r) => r.json()).catch(() => ({ stations: [] }));
  state.radio = (data.stations || []).map((s) => ({ ...s, kind: 'radio', title: s.name,
    tagline: (s.tags || []).slice(0, 3).join(' · ') }));
  return state.radio;
}

function stationCard(st, list) {
  const admin = state.me && state.me.isAdmin;
  const card = activate(el('div', { class: 'card album-card station', 'data-id': st.id },
    thumb(st.logo, st.title.slice(0, 2).toUpperCase(), { badge: state.current && state.current.id === st.id ? 'EN VIVO' : null }),
    el('div', { class: 'card-title' }, st.title),
    el('div', { class: 'card-sub' }, st.tagline || 'Radio')),
  () => playItem(st, list));
  if (admin) {
    card.append(el('button', { class: 'station-remove', title: 'Quitar esta emisora', onclick: async (e) => {
      e.stopPropagation();
      if (!confirm(`¿Quitar ${st.title} de la radio?`)) return;
      await fetch(`/api/radio/${st.id}`, { method: 'DELETE' });
      render();
    } }, '✕'));
  }
  return card;
}

async function renderRadio(main, q) {
  const admin = state.me && state.me.isAdmin;
  const head = el('div', { class: 'music-head' }, el('h2', { class: 'music-h' }, 'Radio en vivo'));
  if (admin && !state.publicMode) {
    head.append(el('div', { class: 'music-actions' },
      el('button', { class: 'primary', onclick: () => openRadioDialog() }, '+ Agregar emisoras')));
  }
  main.append(head);
  const list = await loadRadio();
  if (route().view !== 'radio') return;
  if (!list.length) {
    main.append(el('p', { class: 'card-sub' }, admin ? 'No hay emisoras. Toca "Agregar emisoras" para buscarlas.' : 'Todavía no hay emisoras. Pídele al administrador que las agregue.'));
    return;
  }
  const shown = list.filter((s) => matches(q, s.title, ...(s.tags || [])));
  const grid = el('div', { class: 'grid square stations' });
  shown.forEach((st) => grid.append(stationCard(st, list)));
  main.append(grid);
  markPlaying();
}

// Qué está sonando: muchas emisoras mandan el título de la canción.
let radioNowTimer = null;
function radioNow(it) {
  clearTimeout(radioNowTimer);
  if (!it || it.kind !== 'radio') return;
  const tick = async () => {
    if (!state.current || state.current.id !== it.id) return;
    const r = await fetch(`/api/radio/${it.id}/now`).then((x) => x.json()).catch(() => ({}));
    if (!state.current || state.current.id !== it.id) return;
    $('#mini-artist').textContent = r.title || it.tagline || 'Radio en vivo';
    if (r.title && 'mediaSession' in navigator && navigator.mediaSession.metadata) navigator.mediaSession.metadata.artist = r.title;
    radioNowTimer = setTimeout(tick, 20000);
  };
  radioNowTimer = setTimeout(tick, 1500);
}

let radioRetries = 0;
function radioRetry() {
  const it = state.current;
  if (!it || it.kind !== 'radio' || radioRetries >= 3) { radioRetries = 0; $('#mini-artist').textContent = 'La emisora no responde'; return; }
  radioRetries++;
  setTimeout(() => { if (state.current === it) setSource(it, 0); }, 2000 * radioRetries);
}
audio.addEventListener('playing', () => { radioRetries = 0; });
audio.addEventListener('error', () => { if (state.current && state.current.kind === 'radio') radioRetry(); });

// Panel del administrador: lista de Costa Rica, buscar en el directorio o pegar un enlace.
function openRadioDialog() {
  const dlg = el('dialog', { class: 'radio-dialog' });
  const results = el('div', { class: 'radio-results' });
  const tabs = el('div', { class: 'radio-tabs' });
  const close = () => { dlg.close(); dlg.remove(); render(); };
  const row = (s) => {
    const btn = el('button', { class: s.added ? 'secondary' : 'primary', disabled: s.added }, s.added ? 'Agregada' : 'Agregar');
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      const r = await fetch('/api/radio', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(s) });
      const out = await r.json().catch(() => ({}));
      if (r.ok || r.status === 409) { btn.textContent = 'Agregada'; btn.className = 'secondary'; s.added = true; }
      else { btn.disabled = false; alert(out.error || 'No se pudo agregar'); }
    });
    const img = el('img', { src: s.logoUrl || '/icon-192.png', alt: '', loading: 'lazy' });
    img.addEventListener('error', () => { img.src = '/icon-192.png'; });
    return el('div', { class: 'radio-row' }, img,
      el('div', { class: 'radio-row-text' }, el('div', { class: 'card-title' }, s.name),
        el('div', { class: 'card-sub' }, [(s.tags || []).slice(0, 3).join(' · '), s.codec && `${s.codec}${s.bitrate ? ` ${s.bitrate} kbps` : ''}`].filter(Boolean).join(' · '))),
      btn);
  };
  const showList = (list, empty) => {
    results.replaceChildren(...(list.length ? list.map(row) : [el('p', { class: 'card-sub' }, empty)]));
  };
  const catalog = async () => {
    results.replaceChildren(el('p', { class: 'card-sub' }, 'Cargando…'));
    const data = await fetch('/api/radio/catalog').then((r) => r.json());
    const missing = data.stations.filter((s) => !s.added);
    const all = el('button', { class: 'secondary', disabled: !missing.length }, missing.length ? `Agregar las ${missing.length} que faltan` : 'Ya están todas');
    all.addEventListener('click', async () => {
      all.disabled = true;
      for (const s of missing) await fetch('/api/radio', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(s) });
      catalog();
    });
    showList(data.stations, '');
    results.prepend(el('div', { class: 'radio-hint' }, el('span', { class: 'card-sub' }, 'Emisoras de Costa Rica con el enlace ya revisado.'), all));
  };
  const search = () => {
    const q = el('input', { type: 'search', placeholder: 'Nombre de la emisora (vacío = todas las de Costa Rica)' });
    const country = el('select', {}, ...[['CR', 'Costa Rica'], ['', 'Todos los países'], ['US', 'Estados Unidos'], ['MX', 'México'], ['ES', 'España'], ['CO', 'Colombia'], ['PA', 'Panamá'], ['NI', 'Nicaragua']].map(([v, l]) => el('option', { value: v }, l)));
    const go = async () => {
      results.replaceChildren(el('p', { class: 'card-sub' }, 'Buscando…'));
      const r = await fetch(`/api/radio/search?q=${encodeURIComponent(q.value)}&country=${country.value}`);
      const data = await r.json().catch(() => ({}));
      if (!r.ok) return results.replaceChildren(el('p', { class: 'card-sub' }, data.error || 'No se pudo buscar'));
      showList(data.results, 'No se encontraron emisoras con ese nombre.');
    };
    q.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    results.replaceChildren(el('div', { class: 'radio-search' }, q, country, el('button', { class: 'primary', onclick: go }, 'Buscar')),
      el('p', { class: 'card-sub' }, 'Busca en Radio Browser, un directorio gratis con más de 50 000 emisoras del mundo.'));
    q.focus();
  };
  const manual = () => {
    const name = el('input', { placeholder: 'Nombre (ej. Radio Reloj)' });
    const url = el('input', { placeholder: 'Enlace de la señal (http://… o https://…; también .pls, .m3u o .m3u8)' });
    const logo = el('input', { placeholder: 'Enlace del logo (opcional)' });
    const msg = el('p', { class: 'card-sub' }, 'El enlace de la señal suele estar en el reproductor de la página de la emisora.');
    const save = el('button', { class: 'primary' }, 'Agregar');
    save.addEventListener('click', async () => {
      const r = await fetch('/api/radio', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.value, url: url.value, logoUrl: logo.value, country: 'CR' }) });
      const out = await r.json().catch(() => ({}));
      msg.textContent = r.ok ? `${out.name} agregada.` : (out.error || 'No se pudo agregar');
      if (r.ok) { name.value = ''; url.value = ''; logo.value = ''; }
    });
    results.replaceChildren(el('div', { class: 'radio-manual' }, name, url, logo, save), msg);
  };
  const views = [['Costa Rica', catalog], ['Buscar', search], ['Pegar enlace', manual]];
  for (const [label, fn] of views) {
    tabs.append(el('button', { class: 'radio-tab', onclick: (e) => {
      tabs.querySelectorAll('.radio-tab').forEach((b) => b.classList.remove('active'));
      e.currentTarget.classList.add('active');
      fn();
    } }, label));
  }
  tabs.firstChild.classList.add('active');
  dlg.append(el('h3', {}, 'Agregar emisoras'), tabs, results,
    el('div', { class: 'dialog-actions' }, el('button', { class: 'secondary', onclick: close }, 'Listo')));
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  document.body.append(dlg);
  dlg.showModal();
  catalog();
}

// ---------- Pedidos de música ----------
const REQ_KINDS = [['album', 'Álbum'], ['cancion', 'Canción'], ['artista', 'Artista']];
const REQ_STATUS = { pendiente: 'Pendiente', agregado: 'Agregado ✓', rechazado: 'Rechazado' };

async function renderRequests(body) {
  const admin = state.me && state.me.isAdmin;
  body.append(el('h2', { class: 'music-h' }, 'Pedidos'),
    el('p', { class: 'card-sub' }, admin
      ? 'Lo que la familia quiere escuchar. Cuando agregues la música a la biblioteca, márcalo como agregado.'
      : '¿Falta algo? Pide un álbum, una canción o un artista y aquí verás cuando esté agregado.'));

  // Formulario para pedir
  const kind = el('select', {}, ...REQ_KINDS.map(([v, l]) => el('option', { value: v }, l)));
  const artist = el('input', { type: 'text', placeholder: 'Ej.: Debi Nova', maxlength: 120 });
  const title = el('input', { type: 'text', placeholder: 'Ej.: Gran Ola', maxlength: 160 });
  const titleLabel = el('label', {}, 'Nombre del álbum');
  const note = el('input', { type: 'text', placeholder: 'Opcional: versión, año, en Dolby Atmos…', maxlength: 500 });
  const err = el('p', { class: 'error' });
  const syncKind = () => {
    titleLabel.textContent = kind.value === 'cancion' ? 'Nombre de la canción' : 'Nombre del álbum';
    title.hidden = titleLabel.hidden = kind.value === 'artista';
  };
  kind.addEventListener('change', syncKind);
  const form = el('form', { class: 'form req-form' }, el('h3', {}, 'Hacer un pedido'),
    el('label', {}, '¿Qué quieres pedir?'), kind, el('label', {}, 'Artista'), artist, titleLabel, title,
    el('label', {}, 'Nota'), note, err,
    el('div', { class: 'toolbar' }, el('button', { class: 'primary', type: 'submit' }, 'Enviar pedido')));
  form.querySelectorAll('input, select').forEach((i) => { i.style.width = '100%'; });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const r = await fetch('/api/requests', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: kind.value, artist: artist.value, title: title.value, note: note.value }) });
    const data = await r.json();
    if (!r.ok) { err.textContent = data.error; return; }
    location.hash = '#/musica/pedidos';
    render();
  });
  body.append(form);
  syncKind();

  const list = await fetch('/api/requests').then((r) => r.json()).catch(() => []);
  if (route().sub !== 'pedidos') return;
  const call = async (method, id, data) => {
    const r = await fetch(`/api/requests/${id}`, { method, headers: { 'Content-Type': 'application/json' }, body: data ? JSON.stringify(data) : undefined });
    if (!r.ok) alert((await r.json()).error || 'No se pudo');
    if (admin) load(); else render();
  };
  const sections = admin
    ? [['Pendientes', list.filter((x) => x.status === 'pendiente')], ['Atendidos', list.filter((x) => x.status !== 'pendiente')]]
    : [['Mis pedidos', list]];
  for (const [label, rows] of sections) {
    body.append(el('h3', { class: 'music-h3' }, `${label} (${rows.length})`));
    if (!rows.length) { body.append(el('p', { class: 'card-sub' }, admin && label === 'Pendientes' ? 'No hay pedidos pendientes. ¡Pura vida!' : 'Todavía no hay pedidos.')); continue; }
    const box = el('div', { class: 'req-list' });
    for (const x of rows) {
      const what = x.kind === 'artista' ? x.artist : [x.title, x.artist].filter(Boolean).join(' — ');
      const kindLabel = (REQ_KINDS.find(([v]) => v === x.kind) || [, ''])[1];
      const meta = [kindLabel, admin ? `pedido por ${x.userName}` : null, new Date(x.createdAt).toLocaleDateString('es-CR')].filter(Boolean).join(' · ');
      const actions = el('div', { class: 'req-actions' });
      if (admin) {
        if (x.status !== 'agregado') actions.append(el('button', { class: 'primary', onclick: () => call('PUT', x.id, { status: 'agregado' }) }, 'Agregado'));
        if (x.status !== 'rechazado') actions.append(el('button', { onclick: () => {
          const why = prompt('¿Por qué no se puede agregar? (opcional, lo verá el usuario)', x.adminNote || '');
          if (why !== null) call('PUT', x.id, { status: 'rechazado', adminNote: why });
        } }, 'Rechazar'));
        if (x.status !== 'pendiente') actions.append(el('button', { onclick: () => call('PUT', x.id, { status: 'pendiente' }) }, 'Volver a pendiente'));
      }
      if (admin || x.status === 'pendiente') actions.append(el('button', { onclick: () => { if (confirm('¿Borrar este pedido?')) call('DELETE', x.id); } }, 'Borrar'));
      box.append(el('div', { class: `req-row ${x.status}` },
        el('div', { class: 'req-main' },
          el('div', { class: 'req-what' }, what, el('span', { class: `req-status ${x.status}` }, REQ_STATUS[x.status] || x.status)),
          el('div', { class: 'card-sub' }, meta),
          x.note ? el('div', { class: 'req-note' }, `“${x.note}”`) : null,
          x.adminNote ? el('div', { class: 'req-note admin' }, `Respuesta: ${x.adminNote}`) : null),
        actions));
    }
    body.append(box);
  }
}

function artistRow(name, als) {
  return activate(el('div', { class: 'artist-row' },
    el('div', { class: 'artist-avatar' }, el('img', { src: als[0].cover, alt: '', loading: 'lazy', onerror: (e) => e.target.remove() }),
      el('span', {}, name.slice(0, 1).toUpperCase())),
    el('div', {}, el('div', { class: 'card-title' }, name), el('div', { class: 'card-sub' }, `${als.length} ${als.length === 1 ? 'álbum' : 'álbumes'}`))),
  () => { location.hash = `#/musica/artista/${encodeURIComponent(name)}`; });
}

// Resultados como en Apple Music: Artistas, Álbumes y Canciones.
function renderMusicSearch(body, albums, q) {
  const ql = q.toLowerCase();
  const byArtist = new Map();
  for (const al of albums) if (matches(ql, al.artist)) (byArtist.get(al.artist) || byArtist.set(al.artist, []).get(al.artist)).push(al);
  const hitArtists = [...byArtist].sort((a, b) => cmp(a[0], b[0]));
  const hitAlbums = albums.filter((a) => matches(ql, a.title, a.artist));
  const hitSongs = albums.flatMap((a) => a.songs).filter((s) => matches(ql, s.title, s.artist, s.album));
  body.append(el('h2', { class: 'music-h' }, `Resultados para “${q}”`));
  if (hitArtists.length) {
    body.append(el('h3', { class: 'music-h3' }, 'Artistas'));
    const list = el('div', { class: 'artist-list' });
    hitArtists.slice(0, 12).forEach(([name, als]) => list.append(artistRow(name, als)));
    body.append(list);
  }
  if (hitAlbums.length) {
    body.append(el('h3', { class: 'music-h3' }, 'Álbumes'));
    const grid = el('div', { class: 'grid square' });
    hitAlbums.slice(0, 24).forEach((al) => grid.append(albumCard(al)));
    body.append(grid);
  }
  if (hitSongs.length) {
    body.append(el('h3', { class: 'music-h3' }, 'Canciones'));
    body.append(songTable(hitSongs.slice(0, 100), { showAlbum: true }));
  }
  if (!hitAlbums.length && !hitSongs.length) body.append(el('p', { class: 'card-sub' }, 'Nada coincide con la búsqueda.'));
}

function renderAlbum(body, al) {
  if (!al) { body.append(el('p', {}, 'Álbum no encontrado.')); return; }
  const head = el('div', { class: 'album-hero' },
    el('div', { class: 'album-hero-art' }, thumb(al.cover, '♪')),
    el('div', { class: 'album-hero-info' },
      el('h2', {}, al.title),
      el('a', { class: 'album-artist', href: `#/musica/artista/${encodeURIComponent(al.artist)}` }, al.artist),
      el('div', { class: 'card-sub' }, [al.year, `${al.songs.length} canciones`, al.duration ? fmtDuration(al.duration) : ''].filter(Boolean).join(' · ')),
      al.atmos ? el('div', {}, atmosBadge()) : null,
      el('div', { class: 'music-actions' },
        el('button', { class: 'primary', onclick: () => playItem(al.songs[0], al.songs) }, '▶ Reproducir'),
        el('button', { class: 'secondary', onclick: () => shufflePlay(al.songs) }, '⤮ Aleatorio'))));
  body.append(head, songTable(al.songs, { numbered: true }));
}

function renderArtist(body, name, albums) {
  const als = albums.filter((a) => a.artist === name).sort((a, b) => (b.year || 0) - (a.year || 0));
  const songs = als.flatMap((a) => a.songs);
  body.append(el('div', { class: 'music-head' }, el('h2', { class: 'music-h big' }, name),
    el('div', { class: 'music-actions' },
      el('button', { class: 'primary', onclick: () => playItem(songs[0], songs) }, '▶ Reproducir'),
      el('button', { class: 'secondary', onclick: () => shufflePlay(songs) }, '⤮ Aleatorio'))));
  body.append(el('h3', { class: 'music-h3' }, 'Álbumes'));
  const grid = el('div', { class: 'grid square' });
  als.forEach((al) => grid.append(albumCard(al)));
  body.append(grid);
}

function songTable(songs, { numbered = false, showAlbum = false } = {}) {
  const table = el('div', { class: 'songs' + (showAlbum ? ' with-album' : '') });
  songs.forEach((s, i) => {
    table.append(activate(el('div', { class: 'song' + (state.current && state.current.id === s.id ? ' playing' : ''), 'data-id': s.id },
      numbered ? el('span', { class: 'n' }, s.track ?? i + 1)
        : el('img', { class: 'song-art', src: `/art/${s.id}`, alt: '', loading: 'lazy', onerror: (e) => { e.target.style.visibility = 'hidden'; } }),
      el('span', { class: 'song-title' }, el('span', {}, s.title, s.atmos ? atmosBadge() : null), !numbered || (s.artist && s.artist !== (s.albumArtist || s.artist))
        ? el('span', { class: 'song-artist' }, s.artist || '') : null),
      showAlbum ? el('span', { class: 'song-album' }, s.album || s.folder.split(' / ').pop()) : null,
      el('span', { class: 'd' }, s.duration ? fmtTime(s.duration) : '')),
    () => playItem(s, songs)));
  });
  return table;
}

function shufflePlay(songs) {
  if (!songs.length) return;
  $('#shuffle').checked = true;
  syncMiniButtons();
  playItem(songs[Math.floor(Math.random() * songs.length)], songs);
}

// ---------- Mi perfil: tema y PIN ----------
function renderProfile(main) {
  const me = state.me;
  if (!me) return;
  const photoMsg = el('p', { class: 'error' });
  const savePhoto = async (action) => {
    try {
      state.me = await action();
      showUserChip();
      render();
    } catch (e) { photoMsg.textContent = e.message; }
  };
  main.append(el('div', { class: 'show-head' }, avatar(me, 'avatar big-avatar'),
    el('div', {}, el('h2', {}, me.name), el('div', { class: 'card-sub' }, me.isAdmin ? 'Administrador' : 'Usuario'),
      el('div', { class: 'toolbar' },
        el('button', { onclick: () => pickPhoto((f) => savePhoto(() => uploadAvatar(f, '/api/me/avatar'))) }, me.avatar ? 'Cambiar foto' : 'Poner foto'),
        me.avatar ? el('button', { onclick: () => savePhoto(async () => (await fetch('/api/me/avatar', { method: 'DELETE' })).json()) }, 'Quitar foto') : null,
        el('button', { onclick: logout }, 'Cambiar de usuario')),
      photoMsg)));
  main.append(el('h2', { class: 'row-title' }, 'Elige tu tema'));
  const grid = el('div', { class: 'themes' });
  for (const [id, label, colors] of THEMES) {
    grid.append(activate(el('div', { class: 'theme-card' + (me.theme === id ? ' on' : ''), 'data-id': id },
      el('div', { class: 'tc-scene', style: `background-image:url('${themeCard(id)}')` }, el('img', { src: themeLogo(id), alt: '' })),
      el('div', { class: 'tc-body' }, el('strong', {}, label), me.theme === id ? el('span', { class: 'card-sub' }, ' · el tuyo') : null,
        el('div', { class: 'tc-sw' }, ...colors.map((c) => el('i', { style: `background:${c}` }))))),
    async () => {
      const r = await fetch('/api/me', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ theme: id }) });
      if (r.ok) { state.me = await r.json(); applyTheme(state.me.theme); render(); }
    }));
  }
  main.append(grid);

  main.append(el('h2', { class: 'row-title' }, me.hasPin ? 'Cambiar PIN' : 'Poner PIN'));
  const cur = el('input', { type: 'password', inputmode: 'numeric', placeholder: 'PIN actual' });
  const pin = el('input', { type: 'password', inputmode: 'numeric', placeholder: me.isAdmin ? 'PIN nuevo' : 'PIN nuevo (vacío = sin PIN)' });
  const msg = el('p', { class: 'card-sub' });
  const form = el('form', { class: 'form' }, me.hasPin ? cur : null, pin, msg,
    el('div', { class: 'toolbar' }, el('button', { class: 'primary', type: 'submit' }, 'Guardar PIN')));
  form.querySelectorAll('input').forEach((i) => { i.style.width = '100%'; i.style.margin = '4px 0'; i.className = 'pin-input'; });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const r = await fetch('/api/me', { method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: pin.value, currentPin: cur.value }) });
    const body = await r.json();
    msg.textContent = r.ok ? 'Listo, PIN guardado.' : body.error;
    if (r.ok) { state.me = body; cur.value = ''; pin.value = ''; }
  });
  main.append(form);
  renderAlexaLink(main);
}

// Alexa: cada persona une su Echo a su perfil diciéndole un código de 4 números.
async function renderAlexaLink(main) {
  const info = await fetch('/api/me/alexa').then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (!info || !info.enabled) return;
  const box = el('section', { class: 'alexa-link' });
  const status = el('p', { class: 'card-sub' });
  const codeArea = el('div');
  const showStatus = (n) => {
    status.textContent = n ? `Tienes ${n === 1 ? 'un dispositivo Alexa vinculado' : `${n} dispositivos Alexa vinculados`} a tu perfil.`
      : 'Ningún dispositivo Alexa usa tu perfil todavía.';
    unlink.hidden = !n;
  };
  const unlink = el('button', { onclick: async () => {
    if (!confirm('¿Desvincular tus dispositivos Alexa?')) return;
    const r = await fetch('/api/me/alexa', { method: 'DELETE' });
    if (r.ok) showStatus(0);
  } }, 'Desvincular');
  const getCode = el('button', { class: 'primary', onclick: async () => {
    const r = await fetch('/api/me/alexa', { method: 'POST' });
    if (!r.ok) return;
    const { code } = await r.json();
    codeArea.replaceChildren(
      el('div', { class: 'alexa-code' }, code.split('').join(' ')),
      el('p', {}, 'Dile a tu Echo: ', el('strong', {}, `"Alexa, pídele a tico vibes vincular el código ${code}"`)),
      el('p', { class: 'card-sub' }, 'El código sirve 10 minutos y una sola vez.'));
  } }, 'Vincular Alexa');
  showStatus(info.linked);
  box.append(el('h2', { class: 'row-title' }, 'Alexa'),
    el('p', { class: 'card-sub' }, 'Vincula tu Echo para que use tu perfil: al pedirle una serie, sigue donde tú ibas.'),
    status, el('div', { class: 'toolbar' }, getCode, unlink), codeArea);
  main.append(box);
}

// ---------- Usuarios (solo administrador) ----------
async function renderUsersAdmin(main) {
  const list = await fetch('/api/admin/users').then((r) => r.json());
  const section = el('section', { class: 'users-admin' });
  section.append(el('h2', { class: 'row-title' }, `Usuarios (${list.length})`),
    el('p', { class: 'card-sub' }, 'Cada persona tiene su propio "Continuar viendo" y su tema. El PIN es opcional, menos para administradores.'));
  const themeName = (id) => (THEMES.find(([t]) => t === id) || [, id])[1];
  const call = async (method, path, body) => {
    const r = await fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    if (!r.ok) alert((await r.json()).error || 'No se pudo');
    load();
  };
  for (const u of list) {
    section.append(el('div', { class: 'urow' }, avatar(u),
      el('div', { class: 'uname' }, el('strong', {}, u.name),
        el('div', { class: 'card-sub' }, [u.isAdmin ? 'Administrador' : 'Usuario', u.hasPin ? 'con PIN' : 'sin PIN', themeName(u.theme)].join(' · '))),
      el('button', { onclick: () => pickPhoto(async (f) => { try { await uploadAvatar(f, `/api/admin/users/${u.id}/avatar`); } catch (e) { alert(e.message); } load(); }) }, 'Foto'),
      el('button', { onclick: () => { const v = prompt(`PIN nuevo para ${u.name}${u.isAdmin ? '' : ' (vacío = sin PIN)'}:`); if (v !== null) call('PUT', `/api/admin/users/${u.id}`, { pin: v }); } }, 'PIN'),
      el('button', { onclick: () => call('PUT', `/api/admin/users/${u.id}`, { isAdmin: !u.isAdmin }) }, u.isAdmin ? 'Quitar admin' : 'Hacer admin'),
      u.id === state.me.id ? null : el('button', { onclick: () => { if (confirm(`¿Eliminar a ${u.name}? Se borra su progreso.`)) call('DELETE', `/api/admin/users/${u.id}`); } }, 'Eliminar')));
  }
  const name = el('input', { type: 'text', placeholder: 'Nombre' });
  const pin = el('input', { type: 'password', inputmode: 'numeric', placeholder: 'PIN (opcional)' });
  const isAdmin = el('input', { type: 'checkbox' });
  const form = el('form', { class: 'form' }, el('h3', {}, 'Agregar usuario'),
    el('label', {}, 'Nombre'), name, el('label', {}, 'PIN'), pin,
    el('label', { class: 'check' }, isAdmin, ' Administrador'),
    el('div', { class: 'toolbar' }, el('button', { class: 'primary', type: 'submit' }, 'Agregar')));
  pin.style.width = '100%';
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    call('POST', '/api/admin/users', { name: name.value, pin: pin.value, isAdmin: isAdmin.checked });
  });
  section.append(form);
  main.append(section);
}

// ---------- Bibliotecas ----------
const TYPE_OPTIONS = [['movies', 'Películas'], ['shows', 'Series'], ['music', 'Música']];

async function renderLibraries(main) {
  const data = await fetch('/api/libraries').then((r) => r.json());
  if (route().view !== 'bibliotecas') return;
  main.replaceChildren();
  main.append(el('h2', { class: 'row-title' }, 'Bibliotecas'));

  if (!data.libraries.length) {
    main.append(el('div', { class: 'welcome' },
      el('div', { class: 'brand-big' }, el('img', { src: themeLogo(document.documentElement.dataset.theme), alt: '' }),
        el('h3', {}, '¡Pura vida! Bienvenido a TicoVibes')),
      el('p', {}, 'Para empezar, crea una biblioteca: ponle un nombre, elige si son películas, series o música, ',
        'y selecciona las carpetas de tus discos. Puedes poner varias carpetas (por ejemplo, de varios SSD) en una misma biblioteca.')));
  }

  const scanning = data.status.scanning || (data.tagStatus && data.tagStatus.running) || data.metadata.status.running;
  const statusText = data.status.scanning
    ? `Escaneando ${data.status.library || ''}…`
    : data.tagStatus && data.tagStatus.running ? `Leyendo información de archivos: ${data.tagStatus.done} de ${data.tagStatus.total}…`
    : data.metadata.status.running ? `Descargando datos de internet: ${data.metadata.status.done} de ${data.metadata.status.total}…` : '';
  main.append(el('div', { class: 'toolbar' },
    el('button', { class: 'primary', onclick: () => main.append(libraryForm()) }, '+ Agregar biblioteca'),
    data.libraries.length ? el('button', { onclick: () => startScan(null) }, 'Escanear todas') : null,
    data.libraries.length ? el('button', { title: 'Por ejemplo, si un disco cambió de letra', onclick: () => main.append(relocateForm(data)) }, 'Cambiar ruta de un disco') : null,
    el('span', { class: 'scan-status' }, statusText)));
  if (data.relocation) main.append(relocationNotice(data.relocation));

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
        el('button', { title: 'Volver a descargar pósters y datos de internet', onclick: () => refreshMetadata(lib.id, true) }, 'Actualizar datos'),
        el('button', { onclick: () => main.append(libraryForm(lib)) }, 'Editar'),
        el('button', { onclick: () => removeLibrary(lib) }, 'Eliminar'))));
  }
  main.append(grid);
  await renderUsersAdmin(main);
  renderMetadataSettings(main, data.metadata);
  const optimizing = renderOptimize(main);

  // Mientras escanea o convierte, el avance se actualiza solo (ver poll()).
  if ((scanning || optimizing) && !pollTimer) schedulePoll();
}

// ----- Versiones livianas (1080p preparadas por adelantado) -----
// ----- Metadatos de internet -----
async function refreshMetadata(libraryId, force) {
  await fetch('/api/metadata/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ libraryId, force }) });
  clearTimeout(pollTimer);
  pollTimer = setTimeout(poll, 500);
}

function renderMetadataSettings(main, md) {
  main.append(el('h2', { class: 'row-title' }, 'Datos de internet'));
  const key = el('input', { type: 'password', autocomplete: 'off',
    placeholder: md.tmdbConfigured ? 'Clave guardada ✓ (escribe otra para cambiarla)' : 'Pega aquí tu clave de TMDB' });
  const lang = el('select', {}, ...[['es-MX', 'Español (Latinoamérica)'], ['es-ES', 'Español (España)'], ['en-US', 'Inglés']]
    .map(([v, l]) => el('option', { value: v, selected: md.language === v }, l)));
  const music = el('input', { type: 'checkbox', checked: md.musicMetadata });
  const msg = el('p', { class: 'card-sub' }, md.status.error ? `⚠ ${md.status.error}` : '');
  const form = el('form', { class: 'form' },
    el('p', { class: 'card-sub' },
      'Como en Jellyfin, TicoVibes puede bajar de internet los pósters, fondos, sinopsis, géneros y nombres de episodios. ',
      'Lo que ya tengas en tus carpetas (poster.jpg, .nfo) se respeta.'),
    el('label', {}, 'Clave de TMDB, para películas y series (gratis)'), key,
    el('p', { class: 'card-sub' }, 'Cómo obtenerla: crea una cuenta en ',
      el('a', { href: 'https://www.themoviedb.org/signup', target: '_blank', rel: 'noopener' }, 'themoviedb.org'),
      ', entra a ', el('a', { href: 'https://www.themoviedb.org/settings/api', target: '_blank', rel: 'noopener' }, 'Ajustes → API'),
      ', pide una clave para uso personal y copia la "Clave de API" o el "Token de acceso de lectura". Pégala solo aquí.'),
    el('label', {}, 'Idioma de los datos'), lang,
    el('label', { class: 'check' }, music, ' Bajar portadas de álbumes de MusicBrainz (no necesita clave)'),
    msg,
    el('div', { class: 'toolbar' },
      el('button', { class: 'primary', type: 'submit' }, 'Guardar y descargar'),
      el('button', { type: 'button', onclick: () => refreshMetadata(null, true) }, 'Volver a descargar todo')));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = { language: lang.value, musicMetadata: music.checked };
    if (key.value.trim()) body.tmdbKey = key.value.trim();
    await fetch('/api/metadata', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    key.value = '';
    refreshMetadata(null, false);
  });
  main.append(form);
}

const optChecked = new Set(); // se conserva al refrescar la pantalla cada pocos segundos
const optGroups = new Map();
function groupStatus(g, optimized) {
  const jobs = g.items.map((it) => optimized[it.id]).filter(Boolean);
  const done = jobs.filter((j) => j.status === 'done').length;
  const run = jobs.find((j) => j.status === 'running');
  const queued = jobs.filter((j) => j.status === 'queued').length;
  const errors = jobs.filter((j) => j.status === 'error');
  const gb = jobs.reduce((n, j) => n + (j.size || 0), 0) / 1e9;
  let text = '';
  if (run) text = `Convirtiendo… ${Math.round((run.progress || 0) * 100)}%`;
  else if (queued) text = 'En cola';
  else if (errors.length) text = `Error: ${errors[0].error || 'no se pudo convertir'}`;
  if (done) text = [text, `${done}/${g.items.length} lista${g.items.length > 1 ? 's' : ''} (${gb.toFixed(1)} GB)`].filter(Boolean).join(' · ');
  return { jobs, done, run, queued, errors, text };
}

function renderOptimize(main) {
  if (!state.ffmpeg) return false;
  const big = (it) => it.kind === 'video' && it.width > 1920 * 1.05;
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
  optGroups.clear();
  for (const g of groups) {
    optGroups.set(g.id, g);
    const { jobs, done, run, queued, errors, text: status } = groupStatus(g, state.optimized);
    if (run || queued) running = true;
    const all = done === g.items.length;
    const cb = el('input', { type: 'checkbox', disabled: all || !!run || !!queued, checked: optChecked.has(g.id),
      onchange: (e) => { if (e.target.checked) optChecked.add(g.id); else optChecked.delete(g.id); } });
    if (!cb.disabled) checks.push({ cb, id: g.id });
    box.append(el('label', { class: 'opt-row', 'data-group': g.id }, cb,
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

// ----- Cambiar la ruta de un disco (p. ej. C:\SSD-Mac -> T:\) sin perder progreso ni datos -----
function relocationNotice(r) {
  let text;
  if (r.running) text = `Cambiando ${r.from} por ${r.to}: escaneando y pasando el progreso…`;
  else if (r.error) text = `⚠ No se pudo terminar el cambio de ${r.from} a ${r.to}: ${r.error}`;
  else if (!r.files) text = `⚠ Se cambió ${r.from} por ${r.to}, pero no se encontró ningún archivo en la ruta nueva. Revisa que el disco esté conectado y que la ruta sea la correcta.`;
  else {
    text = `✓ Listo: ${r.from} ahora es ${r.to}. ${r.files} archivos revisados; ${r.matched} tenían datos guardados ` +
      `(${r.progress} avances de usuarios, ${r.optimized} versiones livianas) y ya los tienen con la ruta nueva.`;
    if (!r.matched) text += ' Ojo: ninguno tenía datos guardados. ¿La ruta vieja está escrita igual que antes?';
  }
  return el('div', { class: 'welcome' }, el('p', {}, text));
}

function relocateForm(data) {
  document.querySelectorAll('.lib-form').forEach((f) => f.remove());
  const all = [...new Set(data.libraries.flatMap((l) => l.paths))].sort();
  const from = el('input', { type: 'text', list: 'reloc-paths', placeholder: 'Ej.: C:\\SSD-Mac' });
  const to = el('input', { type: 'text', placeholder: 'Ej.: T:\\' });
  const error = el('p', { class: 'error' });
  const form = el('form', { class: 'form lib-form' },
    el('h3', {}, 'Cambiar ruta de un disco'),
    el('p', { class: 'card-sub' },
      'Úsalo cuando un disco cambia de letra o de carpeta (por ejemplo, el SSD Mac pasa de C:\\SSD-Mac a T:\\). ',
      'Se cambia en todas las bibliotecas y se conserva el progreso de cada usuario, los datos de internet y las versiones livianas. ',
      'No uses "Editar" para esto: así se pierde el progreso.'),
    el('label', {}, 'Ruta vieja (como aparece hoy en tus bibliotecas)'), from,
    el('datalist', { id: 'reloc-paths' }, ...all.map((x) => el('option', { value: x }))),
    el('label', {}, 'Ruta nueva'), to,
    el('button', { type: 'button', onclick: async () => { const dir = await pickFolder(); if (dir) to.value = dir; } }, 'Buscar carpeta nueva…'),
    error,
    el('div', { class: 'toolbar' },
      el('button', { class: 'primary', type: 'submit' }, 'Cambiar y escanear'),
      el('button', { type: 'button', onclick: () => form.remove() }, 'Cancelar')));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.textContent = '';
    const res = await fetch('/api/libraries/relocate', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: from.value, to: to.value }) });
    const body = await res.json();
    if (!res.ok) { error.textContent = body.error || 'No se pudo cambiar'; return; }
    form.remove();
    // Esperar a que termine y recargar todo (el progreso ya viene con los id nuevos).
    const wait = async () => {
      const d = await fetch('/api/libraries').then((r) => r.json()).catch(() => null);
      if (d && d.relocation && d.relocation.running) { setTimeout(wait, 2000); return; }
      load();
    };
    load();
    setTimeout(wait, 1000);
  });
  setTimeout(() => { form.scrollIntoView({ behavior: 'smooth' }); from.focus(); }, 0);
  return form;
}

async function startScan(id) {
  await fetch(id ? `/api/libraries/${id}/scan?background=1` : '/api/rescan?background=1', { method: 'POST' });
  clearTimeout(pollTimer);
  pollTimer = setTimeout(poll, 300);
}

async function removeLibrary(lib) {
  if (!confirm(`¿Eliminar la biblioteca "${lib.name}"? Tus archivos no se borran, solo se quitan de la lista.`)) return;
  await fetch(`/api/libraries/${lib.id}`, { method: 'DELETE' });
  load();
}

function libraryForm(lib) {
  document.querySelectorAll('.lib-form').forEach((f) => f.remove());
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
  const form = el('form', { class: 'form lib-form' },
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

// ¿Este navegador puede reproducir el audio tal cual? (Safari sí lee E-AC-3/Atmos; Chrome y Firefox no.)
const SPECIAL_AUDIO = { eac3: 'audio/mp4; codecs="ec-3"', ac3: 'audio/mp4; codecs="ac-3"', truehd: null, mlp: null, dts: null };
function needsStereo(it) {
  if (it.kind !== 'audio' || !(it.audioCodec in SPECIAL_AUDIO)) return false;
  const type = SPECIAL_AUDIO[it.audioCodec];
  return !type || !audio.canPlayType(type);
}

function setSource(it, start) {
  if (it.kind === 'radio') { $('#seek-wrap').hidden = true; audio.src = it.stream; audio.play().catch(() => {}); return; }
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
    // Música en Atmos: va tal cual (passthrough). Solo si el navegador no la puede leer, se pide una copia estéreo.
    const stereo = needsStereo(it);
    m.src = `/stream/${it.id}${prepared ? '?v=liviana' : stereo ? '?stereo=1' : ''}`;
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

  $('#player').hidden = !isVideo;
  $('#mini').hidden = isVideo;
  document.body.classList.toggle('has-mini', !isVideo);
  video.hidden = !isVideo;
  const isRadio = it.kind === 'radio';
  $('#mini').classList.toggle('live', isRadio);
  $('.mini-live').hidden = !isRadio;
  radioNow(it);
  if (isRadio) {
    $('#mini-title').replaceChildren(it.title);
    $('#mini-artist').textContent = it.tagline || 'Radio en vivo';
    $('#mini-art').style.visibility = 'visible';
    $('#mini-art').src = it.logo || '/icon-192.png';
    $('#mini-art').onerror = () => { $('#mini-art').src = '/icon-192.png'; };
  } else if (!isVideo) {
    $('#mini-title').replaceChildren(it.title);
    if (it.atmos) {
      const b = atmosBadge();
      if (needsStereo(it)) { b.classList.add('off'); b.textContent = 'Dolby Atmos · en estéreo aquí'; b.title = 'Esta canción es Dolby Atmos, pero este navegador la toca en estéreo. En Safari, el iPhone o la Fire TV suena en espacial.'; }
      $('#mini-title').append(b);
    }
    $('#mini-artist').textContent = [it.artist, it.album].filter(Boolean).join(' — ') || it.folder;
    $('#mini-art').style.visibility = 'visible';
    $('#mini-art').src = `/art/${it.id}`;
    $('#mini-art').onerror = () => { $('#mini-art').style.visibility = 'hidden'; };
  }
  $('#now-title').textContent = it.showId ? `${it.showName} · ${epCode(it)} · ${it.title}` : it.title;
  $('#now-sub').textContent = isVideo
    ? [it.year, fmtDuration(it.duration), resolutionLabel(it), (it.genres || []).slice(0, 3).join(', ')].filter(Boolean).join(' · ')
    : [it.artist, it.album].filter(Boolean).join(' · ') || it.folder;
  $('#now-plot').textContent = it.plot || '';
  $('#now-plot').hidden = !it.plot;
  document.title = `${it.title} · TicoVibes`;
  if (isRadio) {
    setSource(it, 0);
    if ('mediaSession' in navigator) navigator.mediaSession.metadata = new MediaMetadata({ title: it.title, artist: 'Radio en vivo', artwork: it.logo ? [{ src: it.logo }] : [] });
    return markPlaying();
  }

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
  document.querySelectorAll('.song, .ep, .station').forEach((n) => n.classList.remove('playing'));
  if (state.current) document.querySelectorAll(`.station[data-id="${state.current.id}"]`).forEach((n) => n.classList.add('playing'));
  if (state.current) {
    document.querySelectorAll(`.song[data-id="${state.current.id}"]`).forEach((n) => n.classList.add('playing'));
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

let repeat = 'off'; // off | all | one
function step(dir) {
  if (!state.current || !state.queue.length) return;
  // "Anterior" a mitad de canción vuelve al inicio, como en los reproductores de música.
  if (dir < 0 && state.current.kind === 'audio' && audio.currentTime > 3) { audio.currentTime = 0; return; }
  let i;
  if (state.current.kind === 'radio') {
    i = (state.queue.findIndex((it) => it.id === state.current.id) + dir + state.queue.length) % state.queue.length;
  } else if (state.current.kind === 'audio' && $('#shuffle').checked && state.queue.length > 1) {
    do { i = Math.floor(Math.random() * state.queue.length); } while (state.queue[i].id === state.current.id);
  } else {
    i = state.queue.findIndex((it) => it.id === state.current.id) + dir;
    if (state.current.kind === 'audio' && repeat === 'all') i = (i + state.queue.length) % state.queue.length;
  }
  if (i >= 0 && i < state.queue.length) playItem(state.queue[i]);
}

// ---------- Mini reproductor ----------
function syncMiniButtons() {
  $('#m-shuffle').classList.toggle('on', $('#shuffle').checked);
  $('#m-repeat').classList.toggle('on', repeat !== 'off');
  $('#m-repeat').textContent = repeat === 'one' ? '↻1' : '↻';
}
$('#m-play').addEventListener('click', () => (audio.paused ? audio.play() : audio.pause()));
$('#m-prev').addEventListener('click', () => step(-1));
$('#m-next').addEventListener('click', () => step(1));
$('#m-shuffle').addEventListener('click', () => { $('#shuffle').checked = !$('#shuffle').checked; syncMiniButtons(); });
$('#m-repeat').addEventListener('click', () => { repeat = { off: 'all', all: 'one', one: 'off' }[repeat]; syncMiniButtons(); });
$('#m-close').addEventListener('click', () => closePlayer());
$('#m-vol').addEventListener('input', (e) => { audio.volume = Number(e.target.value); localStorage.setItem('volume', e.target.value); });
$('#m-seek').addEventListener('input', (e) => { audio.currentTime = Number(e.target.value); });
audio.addEventListener('play', () => { $('#m-play').textContent = '⏸'; });
audio.addEventListener('pause', () => { $('#m-play').textContent = '▶'; });
audio.addEventListener('loadedmetadata', () => { $('#m-seek').max = Math.floor(audio.duration || 0); $('#m-dur').textContent = fmtTime(audio.duration); });
audio.addEventListener('timeupdate', () => {
  if (!$('#m-seek').matches(':active')) $('#m-seek').value = Math.floor(audio.currentTime);
  $('#m-cur').textContent = fmtTime(audio.currentTime);
});
audio.volume = Number(localStorage.getItem('volume') || 1);
$('#m-vol').value = audio.volume;
syncMiniButtons();

function closePlayer() {
  saveProgress(true);
  radioNow(null);
  $('#mini').classList.remove('live');
  $('.mini-live').hidden = true;
  for (const m of [video, audio]) { m.pause(); m.removeAttribute('src'); m.load(); }
  state.current = null;
  $('#player').hidden = true;
  $('#mini').hidden = true;
  document.body.classList.remove('has-mini');
  document.title = 'TicoVibes';
  render();
}

audio.addEventListener('ended', () => {
  // Radio: si la emisora corta la señal, se vuelve a sintonizar.
  if (state.current && state.current.kind === 'radio') return radioRetry();
  if (repeat === 'one') { audio.currentTime = 0; audio.play(); } else step(1);
});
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
