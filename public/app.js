// Reproductor web: películas, series y música, con "Continuar viendo".
'use strict';

const $ = (sel) => document.querySelector(sel);
const video = $('#video');
// Música: dos reproductores que se turnan. Mientras uno termina la canción, el otro ya tiene lista la
// siguiente: así las canciones van sin pausa y, con crossfade, una se funde con la otra.
let audio = $('#audio');
const audioEls = [audio, Object.assign(audio.cloneNode(), { id: 'audio2' })];
audio.after(audioEls[1]);
// Los avisos (terminó, pausa, avance…) solo cuentan para el reproductor que suena ahora.
function onAudio(type, fn) {
  for (const a of audioEls) a.addEventListener(type, (e) => { if (e.currentTarget === audio) fn(e); });
}

const state = {
  items: [], catalog: TicoCatalog.buildIndex([]), byId: new Map(), versionMain: new Map(), shows: [], showById: new Map(),
  progress: {}, ffmpeg: false, query: '',
  current: null, queue: [], seasonByShow: {},
  mySongs: new Set(), musicScope: 'todo', explore: null, artBust: new Map(),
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
const cmp = TicoCatalog.compare;
// Búsqueda sin importar mayúsculas ni tildes ("cancion" encuentra "Canción").
const fold = (t) => String(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const matches = (q, ...fields) => !q || fields.some((f) => f != null && fold(f).includes(fold(q)));
const epCode = (it) => (it.episode != null ? `T${it.season}:E${it.episode}${it.episodeEnd ? `-${it.episodeEnd}` : ''}` : `T${it.season}`);

function thumb(src, label, { progress, badge, badges } = {}) {
  const box = el('div', { class: 'thumb' }, el('div', { class: 'ph' }, label));
  if (src) {
    const img = el('img', { src, alt: '', loading: 'lazy' });
    img.addEventListener('error', () => img.remove());
    box.append(img);
  }
  if (badge) box.append(el('span', { class: 'badge' }, badge));
  // Insignias del póster (4K, HDR, Dolby Vision, Atmos, Nuevo): se dibujan encima, la imagen queda igual.
  if (badges && badges.length) box.append(badgeStrip(badges));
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
    const pin = el('input', { type: 'password', inputmode: 'numeric', placeholder: 'PIN (mínimo 6 números)' });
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
  // Ya no hay "¿Quién está viendo?": cada quien entra con su correo y su PIN (nadie ve a los demás usuarios).
  if (setup.loginForm || setup.loginEmail) return showLoginForm(box, brand);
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

// Iniciar sesión con el correo y el PIN, sin mostrar la lista de perfiles ni las fotos.
// Quien todavía no tiene correo puesto entra con su nombre de usuario y al entrar se le pide el correo.
function showLoginForm(box, brand) {
  const name = el('input', { type: 'text', placeholder: 'Correo electrónico', autocomplete: 'username', autocapitalize: 'off', inputmode: 'email', style: 'letter-spacing:0' });
  const pass = el('input', { type: 'password', inputmode: 'numeric', placeholder: 'PIN', autocomplete: 'current-password', style: 'letter-spacing:0' });
  const err = el('p', { class: 'error', role: 'alert' });
  const btn = el('button', { class: 'primary', type: 'submit' }, 'Entrar');
  // Verificación en dos pasos: el campo aparece solo cuando el servidor lo pide (al entrar desde fuera de casa).
  const code = el('input', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', placeholder: 'Código de 6 números', maxlength: 9, style: 'letter-spacing:0' });
  const codeBox = el('label', { hidden: true }, 'Código de tu app autenticadora (o uno de respaldo)', code);
  // Llave de acceso: solo en https (Tailscale o internet) o en la misma compu, y si el navegador las entiende.
  const canPasskey = window.PublicKeyCredential && window.isSecureContext;
  const form = el('form', { class: 'login-box' },
    el('strong', {}, 'Iniciar sesión'),
    el('span', { class: 'card-sub' }, 'Escribe tu correo y tu PIN de TicoVibes. ¿Todavía no tienes correo en TicoVibes? Escribe tu nombre de usuario.'),
    name, pass, codeBox, err, btn,
    canPasskey ? el('button', { type: 'button', onclick: () => loginWithPasskey(err) }, '🔑 Entrar con llave de acceso') : null,
    el('button', { type: 'button', class: 'link-button', onclick: () => { box.replaceChildren(); showForgotForm(box, brand); } }, '¿Olvidaste tu contraseña?'),
    el('button', { type: 'button', class: 'secondary', onclick: () => { box.replaceChildren(); showTvCode(box, brand); } }, '📺 Entrar con un código (en la tele)'));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    btn.disabled = true;
    try {
      const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: name.value.trim(), pin: pass.value, code: codeBox.hidden ? undefined : code.value.trim(), device: navigator.userAgent.slice(0, 60) }) });
      const body = await r.json().catch(() => ({}));
      if (!r.ok && body.needsCode) {
        err.textContent = body.error || 'Escribe el código de tu app autenticadora';
        codeBox.hidden = false; code.value = ''; code.focus();
        return;
      }
      if (!r.ok) { err.textContent = body.error || 'No se pudo entrar'; pass.value = ''; pass.focus(); return; }
      if (body.user && body.user.theme) applyTheme(body.user.theme);
      box.hidden = true;
      load();
    } finally { btn.disabled = false; }
  });
  box.append(brand, form);
  setTimeout(() => name.focus(), 0);
}

// "Olvidé mi contraseña": manda un link al correo de esa persona (si tiene uno puesto).
function showForgotForm(box, brand) {
  const who = el('input', { type: 'text', placeholder: 'Tu usuario o tu correo', autocapitalize: 'off', style: 'letter-spacing:0' });
  const msg = el('p', { class: 'card-sub', role: 'status' });
  const btn = el('button', { class: 'primary', type: 'submit' }, 'Mandarme el link');
  const form = el('form', { class: 'login-box' },
    el('strong', {}, 'Recuperar la contraseña'),
    el('span', { class: 'card-sub' }, 'Te mandamos un link al correo que tienes puesto en tu perfil.'),
    who, msg, btn,
    el('button', { type: 'button', class: 'link-button', onclick: () => showLogin() }, 'Volver'));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!who.value.trim()) return;
    btn.disabled = true;
    try {
      const r = await fetch('/api/password/forgot', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user: who.value.trim() }) });
      const body = await r.json().catch(() => ({}));
      msg.textContent = r.ok ? body.message : (body.error || 'No se pudo mandar');
    } finally { btn.disabled = false; }
  });
  box.append(brand, form);
  setTimeout(() => who.focus(), 0);
}

// Página del link del correo: #/recuperar/<token>. Pone la contraseña nueva (un PIN de números, que sirve en la tele).
async function showResetForm(token) {
  const box = $('#login');
  box.hidden = false;
  box.classList.remove('pin-mode');
  box.replaceChildren();
  const brand = el('div', { class: 'brand-big' }, el('img', { src: themeLogo(document.documentElement.dataset.theme), alt: '' }),
    el('h2', {}, 'Tico', el('span', { class: 'vibes', style: 'color:var(--accent)' }, 'Vibes')));
  const goLogin = () => { history.replaceState(null, '', '#/explorar'); load(); };
  const info = await fetch(`/api/password/reset?token=${encodeURIComponent(token)}`);
  const data = await info.json().catch(() => ({}));
  if (!info.ok) {
    box.append(brand, el('div', { class: 'login-box' }, el('strong', {}, 'Este link ya no sirve'),
      el('span', { class: 'card-sub' }, data.error || 'Pide otro desde «¿Olvidaste tu contraseña?».'),
      el('button', { class: 'primary', onclick: goLogin }, 'Ir a iniciar sesión')));
    return;
  }
  const min = data.isAdmin ? 6 : 4;
  const pin = el('input', { type: 'password', inputmode: 'numeric', autocomplete: 'new-password', placeholder: `Contraseña nueva (PIN de ${min} números o más)` });
  const pin2 = el('input', { type: 'password', inputmode: 'numeric', autocomplete: 'new-password', placeholder: 'Repítela' });
  const err = el('p', { class: 'error', role: 'alert' });
  const form = el('form', { class: 'login-box' },
    el('strong', {}, `Contraseña nueva para ${data.name}`),
    el('span', { class: 'card-sub' }, 'Usa solo números: así también sirve en el teclado de la tele.'),
    pin, pin2, err, el('button', { class: 'primary', type: 'submit' }, 'Guardar'));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!/^\d+$/.test(pin.value) || pin.value.length < min) { err.textContent = `Usa ${min} números o más`; return; }
    if (pin.value !== pin2.value) { err.textContent = 'No coinciden'; return; }
    const r = await fetch('/api/password/reset', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, pin: pin.value }) });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) { err.textContent = body.error || 'No se pudo guardar'; return; }
    box.replaceChildren(brand, el('div', { class: 'login-box' }, el('strong', {}, '¡Listo! Ya tienes contraseña nueva'),
      el('span', { class: 'card-sub' }, 'Por seguridad se cerró tu sesión en los demás aparatos.'),
      el('button', { class: 'primary', onclick: goLogin }, 'Iniciar sesión')));
  });
  box.append(brand, form);
}

async function pickUser(u, pinArea) {
  applyTheme(u.theme);
  const enter = async (pin) => {
    const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: u.id, pin, device: navigator.userAgent.slice(0, 60) }) });
    if (!r.ok) {
      // Fuera de casa, un perfil sin PIN no entra: se avisa en vez de no hacer nada.
      if (r.status === 403 || r.status === 429) {
        const body = await r.json().catch(() => ({}));
        pinArea.replaceChildren(el('p', { class: 'card-sub', role: 'alert' }, body.error || 'No se pudo entrar'));
      }
      return false;
    }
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
  resetPoll();
  await fetch('/api/logout', { method: 'POST' });
  closePlayer();
  cancelCatalogView();
  state.me = null;
  partialMovie = null;
  partialHome = null;
  state.mixes = null;
  installCatalog({ items: [], shows: [] });
  $('#view').replaceChildren();
  showUserChip();
  showLogin();
}

// ---------- Datos ----------
async function load(options = {}) {
  const startingWithoutCatalog = !state.me || !!partialHome || !!partialMovie;
  if (!state.me) state.mixes = null;
  resetPoll();
  const generation = pollGeneration;
  const reset = /^#\/recuperar\/([a-f0-9]{64})$/.exec(location.hash);
  if (reset) return showResetForm(reset[1]);
  const invite = /^#\/invitacion\/([a-f0-9]{48})$/.exec(location.hash);
  if (invite) return showInvitation(invite[1]);
  const requestPage = async (url) => {
    if (generation !== pollGeneration) throw new Error('Sesión modificada');
    const response = await fetch(url, { headers: { 'X-Tico-Catalog-Delta': '1' }, cache: 'no-store' });
    if (generation !== pollGeneration) throw new Error('Sesión modificada');
    if (!response.ok) { const error = new Error('Biblioteca HTTP ' + response.status); error.status = response.status; throw error; }
    return { body: await response.json(), tag: response.headers.get('X-Tico-Catalog-Tag'),
      etag: response.headers.get('ETag'), fullEtag: response.headers.get('X-Tico-Full-ETag') };
  };
  let catalog, partial = null, home = null;
  try {
    // Un enlace directo a una ficha solo necesita ese título (y su configuración autorizada).
    // Para navegación global/colas o servidores antiguos permanece la ruta íntegra.
    const initial = route();
    const startHash = location.hash;
    if (!options.full && startingWithoutCatalog && initial.view === 'peliculas' && /^[a-f0-9]{16}$/.test(initial.arg || '') && TicoCatalogPages.loadForMovie) {
      const boot = await TicoCatalogPages.loadForMovie(requestPage, initial.arg, () => startHash === location.hash);
      catalog = boot.catalog;
      partial = boot.partial;
    }
    if (!options.full && !catalog && startingWithoutCatalog && supportsHomeCatalog(initial) && TicoCatalogPages.loadForHome) {
      const boot = await TicoCatalogPages.loadForHome(requestPage, () => supportsHomeCatalog(route()));
      catalog = boot.catalog; home = boot.home;
    }
    if (!catalog) catalog = await TicoCatalogPages.load(requestPage, 2000);
  }
  catch (error) {
    if (generation !== pollGeneration) return;
    if (error.status === 401) { state.me = null; partialHome = null; partialMovie = null; installCatalog({items:[],shows:[]}); showUserChip(); showLogin(); return; }
    if (startingWithoutCatalog && !options.full) {
      $('#view').replaceChildren(el('p',{class:'card-sub'},'No se pudo cargar el catálogo.'),
        el('button',{class:'secondary',onclick:()=>load()},'Reintentar'));
      return;
    }
    throw error;
  }
  const lib = catalog.body;
  const progress = await fetch('/api/progress').then((r) => r.json()).catch(() => ({}));
  if (generation !== pollGeneration) return;
  if (partial && (route().view !== 'peliculas' || route().arg !== partial)) return load();
  if (home && !supportsHomeCatalog(route())) return load();
  partialMovie = partial;
  partialHome = home;
  pollLib = partial || home ? null : lib;
  pollTag = catalog.tag;
  pollEtag = catalog.etag;
  state.me = lib.me;
  state.cap = (lib.me && lib.me.calidadMaxima) || null;
  applyTheme(lib.me.theme);
  showUserChip();
  // Quien no tiene correo (o PIN) tiene que ponerlo antes de seguir.
  if (lib.me.needsEmail || lib.me.needsPin) openCompleteAccount(lib.me);
  installCatalog(lib);
  state.sagas = null; // se piden al abrir Películas
  state.seVaPronto = home ? home.leaving || [] : lib.seVaPronto || [];
  state.ffmpeg = lib.ffmpeg;
  state.progress = progress;
  state.libraryCount = lib.libraryCount;
  state.optimized = lib.optimized || {};
  state.encoder = lib.encoder;
  // Por el dominio público (Cloudflare) solo hay música: el video se ve en casa o por Tailscale.
  state.publicMode = !!lib.publicMode;
  $('#tab-admin').hidden = !lib.me.isAdmin || state.publicMode;
  // Radio apagada en este servidor (p. ej. el demo para Apple): sin pestaña Radio.
  const [setupInfo, mine, pls] = await Promise.all([
    fetch('/api/setup').then((r) => r.json()).catch(() => ({})),
    (partial || home) ? Promise.resolve({ songs: [] }) : fetch('/api/me/music').then((r) => r.json()).catch(() => ({ songs: [] })),
    (partial || home) ? Promise.resolve({}) : fetch('/api/me/playlists').then((r) => r.json()).catch(() => ({})),
  ]);
  if (generation !== pollGeneration) return;
  state.noRadio = setupInfo.radio === false;
  const radioTab = document.querySelector('.tab[data-view="radio"]');
  if (radioTab) radioTab.hidden = state.noRadio;
  // TV en vivo: apagada en el demo; fuera de casa no (la web la recibe del servidor) ni en perfiles infantiles.
  state.noTv = setupInfo.tv === false || state.publicMode || !!lib.me.kids;
  // La pestaña se llama «En vivo» (TV y radio): solo se esconde si no hay ninguna de las dos.
  if (radioTab) radioTab.hidden = state.noRadio && state.noTv;
  state.mySongs = new Set(mine.songs || []);
  state.playlists = pls.playlists || [];
  state.sharedPlaylists = pls.shared || [];
  if (state.publicMode && !PUBLIC_VIEWS.includes(route().view)) { location.hash = '#/explorar'; return; }
  state.requestsPending = lib.requestsPending || 0;
  // Primera vez, sin bibliotecas: ir directo a crearlas (como el asistente de Jellyfin).
  if (!lib.libraryCount && lib.me.isAdmin && route().view !== 'bibliotecas') { location.hash = '#/bibliotecas'; return; }
  const y = window.scrollY;
  await render();
  if (generation !== pollGeneration) return;
  window.scrollTo(0, y);
  lastSig = jobsSignature(lib) + '|' + (pollTag || '');
  showJobStatus(lib);
  if (generation === pollGeneration && !partial && !home && jobsRunning(lib)) schedulePoll();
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
let pollEtag = null;
let pollTag = null;
let pollLib = null;
let pollGeneration = 0;
let catalogView = null;
let partialMovie = null;
let partialHome = null;
let screenEpoch = 0;
let screenController = null;
let fullCatalogLoading = null;
function cancelCatalogView() {
  if (catalogView) catalogView.cancel(); catalogView = null;
  if (screenController) screenController.abort(); screenController = null;
}
// Pantallas que no necesitan la biblioteca entera: unas no la usan y otras piden sus títulos por id.
// Quedan fuera (admin) Bibliotecas y Estadísticas, que sí recorren todos los archivos.
const LIGHT_VIEWS = new Set(['radio', 'perfil', 'resumen', 'adivina', 'recursos', 'respaldos', 'control', 'envivo-admin', 'trivia', 'clips', 'ia', 'ia-servicios', 'fotos', 'sagas']);
const LIGHT_MUSIC = new Set(['albumremoto', 'artistaremoto', 'album', 'artista', 'genero', 'atmos', 'mezcla', 'inteligente', 'playlists', 'playlist',
  'pedidos', 'podcasts', 'podcast', 'audiolibros', 'audiolibro', 'filas', 'fiesta']);
function supportsHomeCatalog(r) {
  if (LIGHT_VIEWS.has(r.view) || (r.view === 'explorar' && r.arg)) return true;
  if (r.view === 'musica' && LIGHT_MUSIC.has(r.sub)) return true;
  return (r.view === 'peliculas' && !r.arg) || r.view === 'series' || (r.view === 'explorar' && !r.arg) || (r.view === 'biblioteca' && !r.arg) ||
    (r.view === 'musica' && !r.arg && ['artistas','albumes','canciones','recientes',undefined].includes(r.sub));
}
function screenCatalogContext() {
  const generation = pollGeneration, epoch = screenEpoch;
  if (!screenController && typeof AbortController === 'function') screenController = new AbortController();
  const signal = screenController && screenController.signal;
  const active = () => generation === pollGeneration && epoch === screenEpoch && !(signal && signal.aborted);
  const request = async (url) => {
    if (!active()) throw Object.assign(new Error('Consulta cancelada'), { cancelled: true });
    const r = await fetch(url, { cache: 'no-store', ...(signal ? { signal } : {}) });
    if (!r.ok) throw Object.assign(new Error('Catálogo HTTP ' + r.status), { status: r.status });
    const body = await r.json();
    if (!active()) throw Object.assign(new Error('Consulta cancelada'), { cancelled: true });
    return body;
  };
  return {active, request};
}
function screenCatalogError(box, error, ctx, retry) {
  if (!ctx.active() || error.cancelled || error.name === 'AbortError') return;
  if (error.status === 401) {
    resetPoll(); state.me = null; partialHome = null; partialMovie = null; installCatalog({items:[],shows:[]});
    showUserChip(); showLogin(); return;
  }
  box.append(el('p', {class:'card-sub'}, 'No se pudo consultar el catálogo.'), el('button',{class:'secondary',onclick:retry},'Reintentar'));
}
function resetPoll() {
  cancelCatalogView();
  clearTimeout(pollTimer);
  pollTimer = null;
  pollEtag = null;
  pollTag = null;
  pollLib = null;
  pollGeneration++;
}
async function poll() {
  pollTimer = null;
  if (!state.me) return;
  const generation = pollGeneration;
  let lib = null, sameCatalog = false, changedCatalog = false;
  try {
    const headers = { 'X-Tico-Catalog-Delta': '1' };
    if (pollEtag && pollLib) headers['If-None-Match'] = pollEtag;
    if (pollTag && pollLib) headers['X-Tico-Catalog-Tag'] = pollTag;
    const r = await fetch('/api/library', { headers, cache: 'no-store' });
    if (generation !== pollGeneration) return;
    if (r.status === 401) {
      resetPoll();
      state.me = null;
      showUserChip();
      showLogin();
      return;
    }
    if (r.status === 304 && pollLib) { lib = pollLib; sameCatalog = true; }
    else if (r.ok) {
      const incoming = await r.json();
      if (generation !== pollGeneration) return;
      const tag = r.headers.get('X-Tico-Catalog-Tag');
      if (incoming.catalogUnchanged && pollLib && tag === pollTag) {
        const { catalogUnchanged, ...light } = incoming;
        lib = { ...pollLib, ...light };
        sameCatalog = true;
      } else if (incoming.catalogDelta && pollLib && tag && tag !== pollTag) {
        try {
          lib = TicoCatalogSync.apply(pollLib, incoming, pollTag);
          changedCatalog = true;
        } catch { /* base incorrecta: la próxima consulta baja el catálogo completo */ }
      } else if (Array.isArray(incoming.items) && Array.isArray(incoming.shows)) {
        lib = incoming;
        changedCatalog = !!pollTag && tag !== pollTag;
      }
      if (lib) {
        pollLib = lib; pollTag = tag;
        pollEtag = r.headers.get('X-Tico-Full-ETag') || r.headers.get('ETag');
      } else { pollTag = null; pollEtag = null; }
    }
  } catch { /* sin conexión: reintenta */ }
  if (generation !== pollGeneration) return;
  if (!lib) { pollTimer = setTimeout(poll, 5000); return; }
  if (!sameCatalog) installCatalog(lib);
  state.libraryCount = lib.libraryCount;
  state.optimized = lib.optimized || {};
  state.seVaPronto = lib.seVaPronto || [];
  const sig = jobsSignature(lib) + '|' + (pollTag || '');
  if ((sig !== lastSig || changedCatalog) && !isInteracting()) {
    lastSig = sig;
    const y = window.scrollY;
    await render();
    window.scrollTo(0, y);
  }
  if (generation !== pollGeneration) return;
  showJobStatus(lib);
  if (jobsRunning(lib) || sig !== lastSig) schedulePoll();
}

function installCatalog(lib) {
  const index = TicoCatalog.buildIndex(lib.items);
  state.items = lib.items;
  state.catalog = index;
  state.byId = index.byId;
  state.versionMain = index.versionMain;
  state.shows = lib.shows.slice().sort((a, b) => cmp(a.name, b.name));
  state.showById = new Map(state.shows.map((show) => [show.id, show]));
}

function episodesOf(showId) {
  return state.catalog ? state.catalog.episodes(showId) : [];
}

// Lo que estás viendo: lo más reciente primero; de una serie solo su último episodio.
function continueWatching() {
  const seen = new Set();
  const list = [];
  const entries = Object.entries(state.progress).sort((a, b) => b[1].updatedAt - a[1].updatedAt);
  for (const [id, p] of entries) {
    // Otra versión del título (4K, doblada): cuenta como el título.
    const it = state.byId.get(id) || state.versionMain.get(id);
    if (!it || it.kind !== 'video') continue;
    const key = it.showId || it.id;
    if (seen.has(key)) continue;
    seen.add(key);
    if (p.hidden) continue; // «Quitar de Continuar viendo»: el minuto se guarda, pero no sale en la fila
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
// Fuera de casa (dominio público) solo hay música y radio: películas y series no aparecen.
const PUBLIC_VIEWS = ['musica', 'radio', 'perfil', 'explorar', 'biblioteca', 'resumen', 'adivina'];
const LIBRARY_VIEWS = ['biblioteca', 'peliculas', 'series', 'musica', 'sagas'];
function route() {
  const [, view = 'explorar', a, b] = location.hash.split('/');
  // #/series/<id>  ·  #/musica/<sección>/<dato>
  if (view === 'musica') return { view, sub: a, arg: b && decodeURIComponent(b) };
  return { view, arg: a && decodeURIComponent(a) };
}

function render() {
  cancelCatalogView();
  screenEpoch++;
  const { view, arg, sub } = route();
  // Nunca ejecutar búsquedas globales/colas sobre un modelo parcial de ficha.
  if ((partialMovie && (view !== 'peliculas' || arg !== partialMovie)) || (partialHome && !supportsHomeCatalog({view,arg,sub}))) {
    if (!fullCatalogLoading) {
      $('#view').replaceChildren(el('p', { role: 'status' }, 'Cargando biblioteca…'));
      fullCatalogLoading = load({full: !supportsHomeCatalog({view,arg,sub}) && !(view === 'peliculas' && /^[a-f0-9]{16}$/.test(arg || ''))}).catch(() => {
        $('#view').replaceChildren(el('button', { class: 'secondary', onclick: () => render() }, 'Reintentar biblioteca'));
      }).finally(() => { fullCatalogLoading = null; });
    }
    return fullCatalogLoading;
  }
  if (state.publicMode && !PUBLIC_VIEWS.includes(view)) { location.hash = '#/explorar'; return; }
  if (view === 'tv') { location.hash = '#/radio'; return; } // la TV vive ahora dentro de «En vivo»
  if (state.noRadio && state.noTv && view === 'radio') { location.hash = '#/explorar'; return; }
  const tabView = LIBRARY_VIEWS.includes(view) ? 'biblioteca' : view;
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.view === tabView));
  const main = $('#view');
  main.replaceChildren();
  $('#status').textContent = '';
  if (typeof navStack !== 'undefined') updateBack();
  const q = state.query.toLowerCase();
  // No hay pestaña Buscar: cada biblioteca (Música, Películas, Series y Radio) tiene su buscador.
  $('#search').hidden = !['musica', 'peliculas', 'series', 'radio'].includes(view) || ((view === 'series' || view === 'peliculas') && !!arg);
  $('#search').placeholder = view === 'musica' ? (sub === 'artistas' ? 'Buscar artistas' : sub === 'albumes' ? 'Buscar álbumes' : sub === 'canciones' ? 'Buscar canciones' : 'Artistas, álbumes, canciones…') : view === 'radio' ? 'Buscar emisora de radio' : view === 'series' ? 'Buscar series' : 'Buscar películas';
  if (view === 'perfil') renderProfile(main);
  else if (view === 'resumen' && ['semana', 'mes', 'hoy'].includes(arg)) renderPeriodo(main, arg);
  else if (view === 'resumen') renderResumen(main, arg);
  else if (view === 'adivina' && typeof renderAdivina === 'function') renderAdivina(main, arg); // musica-extra.js
  else if (view === 'bibliotecas' && state.me && state.me.isAdmin) return renderLibraries(main);
  else if (view === 'estadisticas' && state.me && state.me.isAdmin) return renderStats(main);
  else if (view === 'recursos' && state.me && state.me.isAdmin) return renderRecursos(main);
  else if (view === 'respaldos' && state.me && state.me.isAdmin) return renderRespaldos(main);
  else if (view === 'control' && state.me && state.me.isAdmin) return renderControl(main);
  // Video y TV en vivo (video-tv.js): ajustes de TV/canales/filas, trivia y el feed de clips.
  else if (view === 'envivo-admin' && state.me && state.me.isAdmin) return renderEnVivoAdmin(main);
  else if (view === 'trivia' && !state.publicMode) return renderTrivia(main, arg);
  else if (view === 'clips' && !state.publicMode) return renderClips(main);
  else if (view === 'ia' && state.me && state.me.isAdmin) return renderIaAdmin(main);
  else if (view === 'ia-servicios' && state.me && state.me.isAdmin) return renderIaServicios(main);
  else if (view === 'fotos') return renderFotos(main);
  else if (view === 'series' && arg) { if (partialHome) return renderRemoteShow(main,arg); renderShow(main,arg); }
  else if (view === 'series') renderShows(main, q);
  else if (view === 'musica') renderMusic(main, q, sub, arg);
  else if (view === 'radio') renderRadio(main, q);
  else if (view === 'peliculas' && arg) renderMovie(main, arg);
  else if (view === 'sagas' && arg) renderSaga(main, arg);
  else if (view === 'peliculas') renderMovies(main, q);
  else if (view === 'biblioteca') renderLibraryHome(main);
  else if (view === 'explorar' && arg) renderChart(main, arg);
  else renderExplore(main);
}

function renderContinue(main, filter, supplied = null) {
  if (partialHome && supplied === null) return renderRemoteContinue(main,filter);
  const list = (supplied || continueWatching()).filter(filter);
  if (!list.length) return;
  main.append(el('h2', { class: 'row-title' }, 'Continuar viendo'));
  const row = el('div', { class: 'row' });
  for (const it of list) {
    const label = it.showId ? `${it.showName} · ${epCode(it)}` : it.title;
    const box = thumb(`/art/${it.id}`, label, { progress: progressOf(it) });
    box.append(el('button', { class: 'cw-remove', type: 'button', title: 'Quitar de Continuar viendo (se guarda dónde quedaste)',
      'aria-label': 'Quitar de Continuar viendo', onclick: (e) => { e.stopPropagation(); hideFromContinue(it); } }, '✕'));
    row.append(activate(el('div', { class: 'card' }, box,
      el('div', { class: 'card-title' }, it.showId ? it.showName : it.title),
      el('div', { class: 'card-sub' }, it.showId ? `${epCode(it)} · ${it.title}` : (it.year || ''))),
    () => partialHome ? playRemoteVideo(it) : playItem(it)));
  }
  main.append(row);
}

// Destacado: una película o serie grande arriba (cambia cada día).
function renderFeatured(main, list, open) {
  const withArt = list.filter((x) => x.backdrop || x.plot);
  const pool = withArt.length ? withArt : list;
  const it = pool[Math.floor(Date.now() / 86400000) % pool.length];
  if (!it) return;
  main.append(el('h2', { class: 'row-title' }, 'Destacado'));
  const box = activate(el('div', { class: 'featured' },
    el('img', { src: `/art/${it.id}?type=backdrop`, alt: '', onerror: (e) => { if (e.target.dataset.fb) { e.target.style.visibility = 'hidden'; return; } e.target.dataset.fb = '1'; e.target.src = `/art/${it.id}`; } }),
    el('div', { class: 'featured-info' },
      el('div', { class: 'featured-title' }, it.title),
      el('div', { class: 'card-sub' }, [it.year, it.age != null ? (it.age ? `${it.age}+` : 'Todo público') : '', (it.genres || []).slice(0, 2).join(', ')].filter(Boolean).join(' · ')),
      it.plot ? el('p', {}, it.plot.length > 220 ? it.plot.slice(0, 217) + '…' : it.plot) : null,
      el('div', { class: 'featured-actions' }, el('button', { class: 'primary', onclick: (e) => { e.stopPropagation(); open(it); } }, '▶ Ver'),
        trailerButton(it), rateButtons(it.id), reportButton(it.id, it.title)))),
  () => open(it));
  main.append(box);
  heroTrailer(box, it);
}

// Agregado recientemente: fila horizontal.
// «Se va pronto»: lo que el administrador marcó en la limpieza, con la fecha en que sale.
function leavingSoon(kind) {
  return (state.seVaPronto || []).filter((l) => l.kind === kind)
    .map((l) => ({ x: kind === 'show' ? state.showById.get(l.id) : state.byId.get(l.id), hasta: l.hasta })).filter((l) => l.x);
}
function fmtLeaving(ms) { return new Date(ms).toLocaleDateString('es-CR', { day: 'numeric', month: 'long' }); }

function renderRecent(main, list, title = 'Agregado recientemente') {
  if (!list.length) return;
  main.append(el('h2', { class: 'row-title' }, title));
  const row = el('div', { class: 'row' });
  for (const x of list) {
    row.append(activate(el('div', { class: 'card' + (x.square ? ' album-card' : '') },
      thumb(x.cover || `/art/${x.id}`, x.title, { badges: x.badges }),
      el('div', { class: 'card-title' }, x.title),
      el('div', { class: 'card-sub' }, x.sub || '')), x.open));
  }
  main.append(row);
}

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
    // ?v= después de "Actualizar álbum", para que el navegador no muestre la portada vieja guardada.
    const bust = state.artBust.get(al.songs[0].id);
    al.cover = `/art/${al.songs[0].id}${bust ? `?v=${bust}` : ''}`;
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

// Mi biblioteca: cada persona agrega los álbumes que quiere ("Agregar a mi biblioteca").
// Artistas, Álbumes y Canciones muestran solo eso; el buscador puede buscar en todo TicoVibes.
function myAlbums(albums) {
  return albums.map((al) => {
    const songs = al.songs.filter((s) => state.mySongs.has(s.id));
    return songs.length ? { ...al, songs } : null;
  }).filter(Boolean);
}
async function changeMyMusic(body) {
  const r = await fetch('/api/me/music', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .then((x) => x.json()).catch(() => null);
  if (r && r.songs) state.mySongs = new Set(r.songs);
  render();
}

const ATMOS_NOTE = 'Música en audio espacial. Suena en espacial en el iPhone/iPad/Mac con AirPods o parlantes compatibles, y en la Fire TV con barra de sonido Atmos.';
function renderMusic(main, q, sub, arg) {
  const all = musicLibrary();
  const mine = myAlbums(all);
  const wrap = el('div', { class: 'music' });
  const side = el('aside', { class: 'music-side' });
  const links = [['recientes', 'Agregado recientemente', '🕒'], ['playlists', 'Playlists', '☰'], ['artistas', 'Artistas', '🎤'], ['albumes', 'Álbumes', '💿'], ['canciones', 'Canciones', '♪']];
  if (partialHome || all.some((a) => a.atmos)) links.push(['atmos', 'Dolby Atmos', '🎧']);
  links.push(['podcasts', 'Podcasts', '🎙'], ['audiolibros', 'Audiolibros', '📚']);
  links.push(['filas', 'Filas anteriores', '⏮'], ['fiesta', 'Fiesta y karaoke', '🎤']);
  links.push(['pedidos', state.requestsPending ? `Hacer un pedido (${state.requestsPending})` : 'Hacer un pedido', '📝']);
  const current = ['album','albumremoto'].includes(sub) ? 'albumes' : ['artista','artistaremoto'].includes(sub) ? 'artistas' : sub === 'playlist' || sub === 'inteligente' ? 'playlists' : sub === 'podcast' ? 'podcasts' : sub === 'audiolibro' ? 'audiolibros' : (sub || 'recientes');
  side.append(el('div', { class: 'side-title' }, 'Música'));
  for (const [k, label, icon] of links) {
    const link = el('a', { class: 'side-link' + (current === k ? ' active' : ''), href: `#/musica/${k}` },
      el('span', { class: 'side-icon' }, icon), label);
    // Tocar Artistas, Álbumes, Canciones... con algo escrito en el buscador lo borra (si no, la búsqueda tapaba la sección).
    link.addEventListener('click', () => { if (state.query) { state.query = ''; $('#search').value = ''; if (location.hash === link.getAttribute('href')) render(); } });
    side.append(link);
  }
  // Juego: Adivina la canción (musica-extra.js).
  side.append(el('a', { class: 'side-link', href: '#/adivina' }, el('span', { class: 'side-icon' }, '🎯'), 'Adivina la canción'));
  const body = el('section', { class: 'music-body' });
  wrap.append(side, body);
  main.append(wrap);

  if (sub === 'albumremoto') return renderRemoteAlbum(body, arg);
  if (sub === 'artistaremoto') return renderRemoteArtist(body, arg);
  if (partialHome && ['playlists','playlist'].includes(sub)) return renderRemotePlaylists(body,q,sub,arg);
  if (partialHome && !arg && ['artistas','albumes','canciones','recientes',undefined].includes(sub)) return renderRemoteMusicListing(body,q,sub);
  if (partialHome && ['album', 'artista'].includes(sub)) return renderRemoteByName(body, sub, arg || '');
  if (partialHome && ['atmos', 'genero', 'mezcla'].includes(sub)) {
    if (q) return renderRemoteMusicListing(body, q);
    if (sub === 'mezcla') return renderMix(body, arg);
    if (sub === 'genero') return renderRemoteAlbumGrid(body, arg, '', { genre: arg });
    return renderRemoteAlbumGrid(body, 'Dolby Atmos', ATMOS_NOTE, { atmos: 1 });
  }
  if (sub === 'pedidos') return renderRequests(body);
  if (sub === 'podcasts') return renderPodcasts(body);
  if (sub === 'podcast') return renderPodcast(body, arg);
  if (sub === 'audiolibros') return renderBooks(body);
  if (sub === 'audiolibro') return renderBook(body, arg);
  if (sub === 'fiesta') return renderFiesta(body);
  if (sub === 'filas') return renderQueues(body);
  if (sub === 'inteligente') return renderSmart(body, arg);
  if (!all.length) {
    body.append(el('p', { class: 'card-sub' }, 'Todavía no hay música en TicoVibes.'));
    return;
  }
  // Un álbum o artista abierto desde el buscador se muestra (antes el buscador lo tapaba y "no pasaba nada").
  // En Artistas, Álbumes y Canciones el buscador busca solo dentro de esa sección (como en el iPhone).
  if (q && !['album', 'artista', 'artistas', 'albumes', 'canciones', 'playlists', 'playlist'].includes(sub)) {
    // Como en Apple Music: elegir dónde buscar.
    const seg = el('div', { class: 'scope' });
    for (const [k, label] of [['todo', 'TicoVibes'], ['mia', 'Mi biblioteca']]) {
      seg.append(el('button', { class: state.musicScope === k ? 'on' : '', onclick: () => { state.musicScope = k; render(); } }, label));
    }
    body.append(seg);
    return renderMusicSearch(body, state.musicScope === 'mia' ? mine : all, q);
  }

  if (sub === 'album') return renderAlbum(body, all.find((a) => a.key === arg));
  if (sub === 'playlists') return renderPlaylists(body, q);
  if (sub === 'playlist') return renderPlaylist(body, arg);
  if (sub === 'mezcla') return renderMix(body, arg);
  if (sub === 'artista') return renderArtist(body, arg, all);
  if (sub === 'genero') {
    body.append(el('h2', { class: 'music-h' }, arg));
    const grid = el('div', { class: 'grid square' });
    appendPaged(grid, all.filter((al) => al.songs.some((s) => (s.genres || []).includes(arg))), (al) => grid.append(albumCard(al)));
    body.append(grid);
    return;
  }
  // Al buscar dentro de una sección: elegir entre todo TicoVibes y Mi biblioteca (empieza en Mi biblioteca).
  let src = mine;
  if (q && ['artistas', 'albumes', 'canciones'].includes(sub)) {
    const scope = state.sectionScope || 'mia';
    const seg = el('div', { class: 'scope' });
    for (const [k, label] of [['todo', 'TicoVibes'], ['mia', 'Mi biblioteca']]) {
      seg.append(el('button', { class: scope === k ? 'on' : '', onclick: () => { state.sectionScope = k; render(); } }, label));
    }
    body.append(seg);
    if (scope === 'todo') src = all;
  }
  const noMatch = () => body.append(el('p', { class: 'card-sub' }, `Nada coincide con “${state.query.trim()}”.`));
  const empty = () => body.append(el('div', { class: 'empty-lib' }, el('h3', {}, 'Su biblioteca está vacía'),
    el('p', { class: 'card-sub' }, 'Busque música en TicoVibes o abra Agregado recientemente, y en cada álbum toque "Agregar a mi biblioteca".'),
    el('a', { class: 'button-link', href: '#/musica/recientes' }, 'Ver lo agregado recientemente')));
  if (sub === 'artistas') {
    body.append(el('h2', { class: 'music-h' }, 'Artistas'));
    if (!src.length) return q ? noMatch() : empty();
    const byArtist = new Map();
    for (const al of src) {
      if (!byArtist.has(al.artist)) byArtist.set(al.artist, []);
      byArtist.get(al.artist).push(al);
    }
    const list = el('div', { class: 'artist-list' });
    const hits = [...byArtist].filter(([name]) => !q || matches(q, name)).sort((a, b) => cmp(a[0], b[0]));
    if (!hits.length) return noMatch();
    appendPaged(list, hits, ([name, als]) => list.append(artistRow(name, als)));
    body.append(list);
    return;
  }
  if (sub === 'canciones') {
    const songs = src.flatMap((a) => a.songs.map((s) => ({ s, a })))
      .filter(({ s }) => !q || matches(q, s.title, s.artist, s.album)).sort((x, y) => cmp(x.s.title, y.s.title));
    if (!songs.length) { body.append(el('h2', { class: 'music-h' }, 'Canciones')); return q ? noMatch() : empty(); }
    body.append(el('div', { class: 'music-head' }, el('h2', { class: 'music-h' }, 'Canciones'),
      el('div', { class: 'music-actions' },
        el('button', { class: 'primary', onclick: () => playItem(songs[0].s, songs.map((x) => x.s)) }, '▶ Reproducir'),
        el('button', { class: 'secondary', onclick: () => shufflePlay(songs.map((x) => x.s)) }, '⤮ Aleatorio'))));
    body.append(songTable(songs.map((x) => x.s), { showAlbum: true }));
    return;
  }
  if (sub === 'atmos') {
    body.append(el('h2', { class: 'music-h' }, 'Dolby Atmos'),
      el('p', { class: 'card-sub' }, ATMOS_NOTE));
    const grid = el('div', { class: 'grid square' });
    appendPaged(grid, all.filter((a) => a.atmos).sort((a, b) => cmp(a.title, b.title)), (al) => grid.append(albumCard(al)));
    body.append(grid);
    return;
  }
  if (sub === 'albumes') {
    body.append(el('div', { class: 'music-head' }, el('h2', { class: 'music-h' }, 'Álbumes'),
      el('div', { class: 'music-actions' }, el('button', { class: 'secondary', title: 'Los álbumes en desorden, cada uno completo y en su orden',
        onclick: () => playAlbumShuffle(src === mine) }, '⤮ Álbumes completos al azar'))));
    if (!src.length) return q ? noMatch() : empty();
    const hits = src.filter((al) => !q || matches(q, al.title, al.artist));
    if (!hits.length) return noMatch();
    const grid = el('div', { class: 'grid square' });
    appendPaged(grid, hits.sort((a, b) => cmp(a.title, b.title)), (al) => grid.append(albumCard(al)));
    body.append(grid);
    return;
  }
  // Lo fijado arriba (hasta 6 playlists, álbumes o artistas) y «Seguir donde ibas en otro aparato».
  renderPinned(body);
  // Agregado recientemente a TicoVibes (todo el servidor), para descubrir y agregar.
  body.append(el('h2', { class: 'music-h' }, 'Agregado recientemente'));
  const grid = el('div', { class: 'grid square' });
  all.sort((a, b) => b.added - a.added).slice(0, 60).forEach((al) => grid.append(albumCard(al)));
  body.append(grid);
}

// ---------- Radio en vivo ----------
// Las emisoras las agrega el administrador; la señal pasa por el servidor (/radio/:id), así suena
// igual en casa, por Tailscale o desde internet.
const asStation = (s) => ({ ...s, kind: 'radio', title: s.name, tagline: (s.tags || []).slice(0, 3).join(' · ') });
async function loadRadio() {
  const data = await fetch('/api/radio').then((r) => r.json()).catch(() => ({ stations: [] }));
  state.radio = (data.stations || []).map(asStation);
  return state.radio;
}
async function loadMyRadio() {
  const r = await fetch('/api/me/radio').then((x) => x.json()).catch(() => ({ favorites: [], recent: [] }));
  state.radioFav = (r.favorites || []).map(asStation);
  state.radioRecent = (r.recent || []).map(asStation);
}
async function toggleFavorite(st) {
  const on = !(state.radioFav || []).some((x) => x.id === st.id);
  const r = await fetch('/api/me/radio/favorite', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: st.id, on }) })
    .then((x) => x.json()).catch(() => null);
  if (r && r.favorites) { state.radioFav = r.favorites.map(asStation); state.radioRecent = r.recent.map(asStation); }
  render();
}

function stationCard(st, list) {
  const admin = state.me && state.me.isAdmin && !state.publicMode;
  const fav = (state.radioFav || []).some((x) => x.id === st.id);
  const card = activate(el('div', { class: 'card album-card station', 'data-id': st.id },
    thumb(st.logo, st.title.slice(0, 2).toUpperCase(), { badge: state.current && state.current.id === st.id ? 'EN VIVO' : null }),
    el('div', { class: 'card-title' }, st.title),
    el('div', { class: 'card-sub' }, st.tagline || 'Radio')),
  () => playItem(st, list));
  card.append(el('button', { class: 'station-fav' + (fav ? ' on' : ''), title: fav ? 'Quitar de favoritas' : 'Agregar a favoritas',
    'aria-label': fav ? 'Quitar de favoritas' : 'Agregar a favoritas', onclick: (e) => { e.stopPropagation(); toggleFavorite(st); } }, fav ? '♥' : '♡'));
  if (admin && list === state.radio) {
    card.append(el('button', { class: 'station-remove', title: 'Quitar esta emisora', onclick: async (e) => {
      e.stopPropagation();
      if (!confirm(`¿Quitar ${st.title} de la radio?`)) return;
      await fetch(`/api/radio/${st.id}`, { method: 'DELETE' });
      render();
    } }, '✕'));
  }
  return card;
}

function stationRow(main, title, list, emptyText) {
  main.append(el('h2', { class: 'row-title' }, title));
  if (!list.length) { if (emptyText) main.append(el('p', { class: 'card-sub' }, emptyText)); return; }
  const row = el('div', { class: 'row stations' });
  list.forEach((st) => row.append(stationCard(st, list)));
  main.append(row);
}

// Radio: Favoritas, Escuchadas recientemente, Por país y Destacadas, con su buscador.
let radioFindTimer = null;
async function renderRadio(main, q) {
  const admin = state.me && state.me.isAdmin;
  const [, , country] = location.hash.split('/');
  const head = el('div', { class: 'music-head' }, el('h2', { class: 'music-h' }, country ? '‹ En vivo' : 'En vivo'));
  if (country) head.firstChild.onclick = () => { location.hash = '#/radio'; };
  if (admin && !state.publicMode && !country && !state.noRadio) {
    head.append(el('div', { class: 'music-actions' },
      el('button', { class: 'secondary', onclick: () => openRadioDialog() }, '+ Agregar emisoras')));
  }
  main.append(head);
  // Arriba los canales de TV; abajo la radio de siempre.
  if (!country && !q && !state.noTv) renderTv(main);
  if (state.noRadio) return;
  if (!country && !q && !state.noTv) main.append(el('h2', { class: 'row-title radio-title' }, 'Radio'));
  if (q) {
    clearTimeout(radioFindTimer);
    const grid = el('div', { class: 'grid square stations' });
    main.append(grid);
    radioFindTimer = setTimeout(async () => {
      const r = await fetch('/api/radio/find?q=' + encodeURIComponent(q)).then((x) => x.json()).catch(() => ({ stations: [] }));
      if (route().view !== 'radio' || state.query.toLowerCase() !== q) return;
      const list = (r.stations || []).map(asStation);
      if (!list.length) grid.replaceWith(el('p', { class: 'card-sub' }, 'Ninguna emisora coincide.'));
      list.forEach((st) => grid.append(stationCard(st, list)));
    }, 300);
    return;
  }
  const [countries, featured] = await Promise.all([
    fetch('/api/radio/countries').then((r) => r.json()).catch(() => ({ countries: [] })),
    fetch('/api/radio/featured').then((r) => r.json()).catch(() => ({ stations: [] })),
    loadMyRadio(), loadRadio(),
  ]);
  if (route().view !== 'radio') return;
  if (country) {
    const c = (countries.countries || []).find((x) => x.code === country.toUpperCase());
    main.append(el('h2', { class: 'page-title' }, c ? c.name : country));
    const r = await fetch('/api/radio/country/' + country).then((x) => x.json()).catch(() => ({ stations: [] }));
    if (location.hash.split('/')[2] !== country) return;
    const list = country.toUpperCase() === 'CR' ? state.radio : (r.stations || []).map(asStation);
    if (!list.length) main.append(el('p', { class: 'card-sub' }, 'No se pudieron traer las emisoras de este país.'));
    const grid = el('div', { class: 'grid square stations' });
    list.forEach((st) => grid.append(stationCard(st, list)));
    main.append(grid);
    markPlaying();
    return;
  }
  stationRow(main, 'Favoritas', state.radioFav, 'Toque el corazón de una emisora para tenerla aquí.');
  stationRow(main, 'Escuchadas recientemente', state.radioRecent, 'Aquí aparecen las emisoras que escuche.');
  main.append(el('h2', { class: 'row-title' }, 'Por país'));
  const tiles = el('div', { class: 'tiles' });
  for (const c of countries.countries || []) tiles.append(el('a', { class: 'tile', href: `#/radio/${c.code.toLowerCase()}` }, c.name));
  main.append(tiles);
  stationRow(main, 'Destacadas', (featured.stations || []).map(asStation));
  markPlaying();
}

// ---------- TV en vivo de Costa Rica ----------
// Solo señales oficiales: la que cada canal pone en su página (siempre al aire) o su canal de YouTube
// cuando está transmitiendo. Al tocar un canal se pregunta al servidor qué se puede ver ahora.
// Va arriba en «En vivo» (antes Radio), antes de las emisoras. Pedido de Hernan, 2026-12-12.
async function renderTv(main) {
  const admin = state.me && state.me.isAdmin && !state.publicMode;
  const box = el('section', { class: 'tv-section' });
  main.append(box);
  const r = await fetch('/api/tv').then((x) => x.json()).catch(() => ({ channels: [] }));
  if (route().view !== 'radio') return;
  const list = r.channels || [];
  if (!list.length) { box.remove(); return; }
  main = box;
  const head = el('div', { class: 'music-head' }, el('h2', { class: 'row-title' }, 'TV en vivo'));
  const actions = el('div', { class: 'music-actions' });
  // Guía, ver varios canales y grabaciones (video-tv.js).
  if (typeof tvHeadButtons === 'function') actions.append(...tvHeadButtons(list, r));
  if (admin) actions.append(el('button', { class: 'secondary', onclick: () => openTvDialog() }, '+ Agregar canal'));
  head.append(actions);
  main.append(head);
  const tvCard = (c) => {
    const card = activate(el('div', { class: 'card album-card station tv-channel', 'data-id': c.id },
      thumb(c.logo, c.name.slice(0, 2).toUpperCase(), { badge: c.always ? 'EN VIVO' : null }),
      el('div', { class: 'card-title' }, c.number ? `${c.name} · ${c.number}` : c.name),
      el('div', { class: 'card-sub' }, c.now ? `Ahora: ${c.now.title}` : c.note || (c.always ? (c.region && c.region !== 'Nacional' ? c.region : 'Las 24 horas') : 'Cuando transmite en YouTube')),
      c.next ? el('div', { class: 'card-sub tv-next' }, `Después: ${c.next.title}`) : null),
    () => openTvChannel(c));
    if (admin) {
      card.append(el('button', { class: 'station-remove', title: 'Cambiar este canal', onclick: (e) => { e.stopPropagation(); openTvDialog(c); } }, '✎'));
    }
    return card;
  };
  const always = list.filter((c) => c.always);
  const yt = list.filter((c) => !c.always);
  for (const [title, group] of [['Al aire siempre', always], ['Cuando transmiten', yt]]) {
    if (!group.length) continue;
    main.append(el('h3', { class: 'tv-sub' }, title));
    const row = el('div', { class: 'row stations' });
    group.forEach((c) => row.append(tvCard(c)));
    main.append(row);
  }
  main.append(el('p', { class: 'card-sub tv-note' }, 'Señales oficiales y gratis de cada canal. Teletica y Repretel no transmiten su señal completa por internet: aquí salen cuando están en vivo en YouTube.'));
  if (typeof renderCanalesRow === 'function' && !state.publicMode) renderCanalesRow(box); // canales propios 24/7
}

async function openTvChannel(c) {
  $('#status').textContent = `Buscando la señal de ${c.name}…`;
  const v = await fetch(`/api/tv/${c.id}/live`).then((x) => x.json()).catch(() => ({ live: false, reason: 'No se pudo conectar' }));
  $('#status').textContent = '';
  if (!v.live) {
    const go = v.homepage && confirm(`${v.reason || 'No está en vivo'}.\n\n¿Abrir la página de ${c.name}?`);
    if (go) window.open(v.homepage, '_blank', 'noopener');
    return;
  }
  // La música o la radio se pausan mientras se ve el canal.
  if (typeof audio !== 'undefined' && audio && !audio.paused) audio.pause();
  const close = () => { dlg.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  let media;
  if (v.type === 'youtube') {
    media = el('iframe', { src: v.embed, allow: 'autoplay; fullscreen; picture-in-picture', allowfullscreen: true, title: c.name });
  } else {
    const probe = document.createElement('video');
    // Safari abre la señal HLS directo; los demás navegadores la reciben del servidor como MP4.
    const native = !!probe.canPlayType('application/vnd.apple.mpegurl');
    media = el('video', { src: native ? v.url : v.web, controls: true, autoplay: true, playsinline: true });
    media.addEventListener('error', () => { $('#status').textContent = `${c.name} no responde en este momento.`; });
  }
  const dlg = el('div', { class: 'trailer-dlg', onclick: (e) => { if (e.target === dlg) close(); } },
    el('div', { class: 'trailer-box' }, el('button', { class: 'trailer-close', title: 'Cerrar', onclick: close }, '✕'), media));
  document.body.append(dlg);
  document.addEventListener('keydown', onKey);
}

// Administrador: agregar o corregir un canal (señal .m3u8 de su página y/o canal de YouTube).
async function openTvDialog(c) {
  let full = null;
  if (c) {
    const r = await fetch('/api/tv/admin').then((x) => x.json()).catch(() => ({ channels: [] }));
    full = (r.channels || []).find((x) => x.id === c.id) || null;
  }
  const f = (name, label, value, ph) => el('label', { class: 'field' }, el('span', {}, label), el('input', { name, value: value || '', placeholder: ph || '' }));
  const form = el('form', { class: 'tv-form', method: 'dialog' },
    el('h2', {}, c ? `Cambiar ${c.name}` : 'Agregar canal'),
    f('name', 'Nombre', full && full.name, 'Ej.: Canal 9'),
    f('number', 'Número', full && full.number, 'Ej.: 9'),
    f('region', 'Región', full && full.region, 'Nacional'),
    f('hls', 'Señal de su página (.m3u8, https)', full && full.hls, 'https://…/playlist.m3u8'),
    f('youtube', 'Canal de YouTube (UC… o enlace)', full && full.youtubeChannel, 'https://www.youtube.com/channel/UC…'),
    f('homepage', 'Página del canal', full && full.homepage, 'https://…'),
    f('logoUrl', 'Logo (enlace a imagen)', full && full.logoUrl, 'https://…'),
    el('label', { class: 'check' }, el('input', { type: 'checkbox', name: 'grabable', checked: !!(full && full.permitirGrabar) }),
      ' Permitir grabar este canal (solo si tiene señal propia .m3u8)'),
    el('p', { class: 'card-sub' }, 'Use solo la señal que el canal publica gratis en su propia página o en YouTube.'),
    el('p', { class: 'form-error' }));
  const dlg = el('dialog', { class: 'dialog' }, form);
  const actions = el('div', { class: 'dialog-actions' });
  if (c) actions.append(el('button', { type: 'button', class: 'secondary', onclick: async () => {
    if (!confirm(`¿Quitar ${c.name}?`)) return;
    await fetch(`/api/tv/${c.id}`, { method: 'DELETE' });
    dlg.close(); dlg.remove(); render();
  } }, 'Quitar'));
  actions.append(el('button', { type: 'button', class: 'secondary', onclick: () => { dlg.close(); dlg.remove(); } }, 'Cancelar'),
    el('button', { type: 'submit' }, 'Guardar'));
  form.append(actions);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(form).entries());
    body.grabable = !!form.querySelector('[name=grabable]').checked;
    const res = await fetch(c ? `/api/tv/${c.id}` : '/api/tv', { method: c ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) { form.querySelector('.form-error').textContent = out.error || 'No se pudo guardar'; return; }
    dlg.close(); dlg.remove(); render();
  });
  document.body.append(dlg);
  dlg.showModal();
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
onAudio('playing', () => {
  radioRetries = 0;
  const it = state.current;
  if (it && it.kind === 'audio') $('#mini-artist').textContent = [it.artist, it.album].filter(Boolean).join(' — ') || it.folder || '';
});
onAudio('error', () => {
  const it = state.current;
  if (!it) return;
  if (it.kind === 'radio') return radioRetry();
  if (it.kind === 'audio') songFailed(it);
});

// Una canción que no carga: si el archivo ya no está, se avisa y se pasa a la siguiente;
// si está pero el navegador no entiende su formato (ALAC en Chrome, Vorbis en Safari…),
// se pide la copia AAC estéreo que el servidor prepara con ffmpeg.
async function songFailed(it) {
  const src = audio.currentSrc || audio.src || '';
  if (!src.includes(`/stream/${it.id}`)) return;
  const r = await fetch(`/stream/${it.id}`, { method: 'HEAD' }).catch(() => null);
  if (state.current !== it) return;
  const skip = (msg) => {
    console.warn(`No se pudo reproducir "${it.title}": ${msg}`);
    $('#mini-artist').textContent = msg;
    setTimeout(() => { if (state.current === it) step(1); }, 3000);
  };
  if (r && r.status === 404) return skip('Falta el archivo en el disco. Escanea Música otra vez.');
  if (state.ffmpeg && !src.includes('stereo=1')) {
    $('#mini-artist').textContent = 'Preparando una copia que este navegador pueda tocar…';
    audio.src = `/stream/${it.id}?stereo=1`;
    audio.play().catch(() => {});
    return;
  }
  skip('No se pudo reproducir esta canción.');
}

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

// ---------- Identificar: buscar en internet una canción, película o serie y pedirla ----------
const ID_TYPES = [['cancion', 'Canción', 'Ej.: Debi Nova - Gran Ola'], ['pelicula', 'Película', 'Ej.: Coco'], ['serie', 'Serie', 'Ej.: La Casa de Papel']];
function openIdentifyDialog(type = 'cancion', query = '') {
  const dlg = el('dialog', { class: 'radio-dialog identify-dialog' });
  const tabs = el('div', { class: 'radio-tabs' });
  const input = el('input', { type: 'search', maxlength: 150, autocomplete: 'off' });
  input.value = query;
  const go = el('button', { class: 'primary', type: 'submit' }, 'Buscar');
  const results = el('div', { class: 'radio-results id-results' });
  const help = el('p', { class: 'card-sub' });
  let added = false;
  const close = () => { dlg.close(); dlg.remove(); if (added && route().sub === 'pedidos') render(); };
  const setType = (t) => {
    type = t;
    const [, label, ph] = ID_TYPES.find(([v]) => v === t);
    input.placeholder = ph;
    help.textContent = t === 'cancion'
      ? 'Escribe lo que te acuerdes: el nombre, un pedazo del nombre o «artista - canción». Toca la correcta para pedirla.'
      : `Escribe el nombre de la ${label.toLowerCase()} (en español o en inglés). Toca la correcta para pedirla.`;
    tabs.querySelectorAll('.radio-tab').forEach((b) => b.classList.toggle('active', b.dataset.t === t));
    results.replaceChildren();
    if (input.value.trim().length >= 2) search();
  };
  const ask = async (btn, r, kind) => {
    btn.disabled = true;
    const body = kind === 'album'
      ? { kind, artist: r.artist, title: r.album, year: r.year, image: r.image }
      : { kind, artist: r.artist || '', title: r.title, year: r.year, image: r.image, extId: r.extId };
    const res = await fetch('/api/requests', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const out = await res.json().catch(() => ({}));
    if (res.ok) { btn.textContent = 'Pedido ✓'; btn.className = 'secondary'; added = true; state.requestsPending += state.me && state.me.isAdmin ? 1 : 0; }
    else { btn.disabled = false; alert(out.error || 'No se pudo pedir'); }
  };
  const row = (r) => {
    const sub = r.type === 'cancion'
      ? [r.artist, r.album, r.year].filter(Boolean).join(' · ')
      : [r.year, r.original].filter(Boolean).join(' · ');
    const actions = el('div', { class: 'id-actions' });
    if (r.have) actions.append(el('span', { class: 'req-status agregado' }, 'Ya está'));
    const pedir = el('button', { class: r.have ? 'secondary' : 'primary' }, 'Pedir');
    pedir.addEventListener('click', () => ask(pedir, r, r.type));
    actions.append(pedir);
    if (r.type === 'cancion' && r.album && r.album !== r.title) {
      const alb = el('button', { class: 'secondary', title: `Pedir el álbum «${r.album}» entero` }, 'Pedir álbum');
      alb.addEventListener('click', () => ask(alb, r, 'album'));
      actions.append(alb);
    }
    const img = el('img', { src: r.image || '', alt: '', loading: 'lazy' });
    img.addEventListener('error', () => { img.style.visibility = 'hidden'; });
    return el('div', { class: `radio-row id-row ${r.type}` }, img,
      el('div', { class: 'radio-row-text' }, el('div', { class: 'card-title' }, r.title),
        el('div', { class: 'card-sub' }, sub),
        r.overview ? el('div', { class: 'id-overview' }, r.overview) : null),
      actions);
  };
  let seq = 0;
  const search = async () => {
    const q = input.value.trim();
    if (q.length < 2) return;
    const mine = ++seq;
    results.replaceChildren(el('p', { class: 'card-sub' }, 'Buscando en internet…'));
    const res = await fetch(`/api/identify?type=${type}&q=${encodeURIComponent(q)}`).catch(() => null);
    const out = res ? await res.json().catch(() => ({})) : { error: 'Sin conexión con TicoVibes' };
    if (mine !== seq) return;
    if (!res || !res.ok) { results.replaceChildren(el('p', { class: 'error' }, out.error || 'No se pudo buscar')); return; }
    if (!out.results.length) {
      results.replaceChildren(el('p', { class: 'card-sub' }, 'No encontré nada con eso. Prueba con otras palabras, o pídelo a mano en el formulario de Pedidos.'));
      return;
    }
    results.replaceChildren(...out.results.map(row));
    // La canción es de una banda sonora: se propone la película o serie para pedirla.
    if (out.related && out.related.length) {
      results.append(el('div', { class: 'card-sub id-related' }, '🎬 Esta canción sale en una banda sonora. ¿Buscabas la película o la serie?'),
        ...out.related.map(row));
    }
  };
  for (const [v, label] of ID_TYPES) {
    const b = el('button', { class: 'radio-tab', type: 'button' }, label);
    b.dataset.t = v;
    b.addEventListener('click', () => setType(v));
    tabs.append(b);
  }
  const form = el('form', { class: 'id-search' }, input, go);
  form.addEventListener('submit', (e) => { e.preventDefault(); search(); });
  dlg.append(el('h3', {}, '🔎 Identificar y pedir'), tabs, help, form, results,
    el('div', { class: 'dialog-actions' }, el('button', { class: 'secondary', onclick: close }, 'Listo')));
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  document.body.append(dlg);
  dlg.showModal();
  setType(type);
  input.focus();
}
function identifyButton(type, label) {
  return el('button', { class: 'secondary id-open', onclick: () => openIdentifyDialog(type) }, `🔎 ${label}`);
}

// ---------- Pedidos ----------
const REQ_KINDS = [['album', 'Álbum'], ['cancion', 'Canción'], ['artista', 'Artista'], ['pelicula', 'Película'], ['serie', 'Serie']];
const REQ_STATUS = { pendiente: 'Pendiente', agregado: 'Agregado ✓', rechazado: 'Rechazado' };

// Formulario chico para corregir artista, nombre o año de un pedido. Al guardar, el server lo vuelve a
// comparar con la biblioteca y, si ya está, lo pasa solo a «Agregado».
function requestEditor(x, call) {
  const video = x.kind === 'pelicula' || x.kind === 'serie';
  const fields = [];
  const artist = video ? null : el('input', { type: 'text', value: x.artist || '', maxlength: 120, placeholder: 'Artista' });
  const title = x.kind === 'artista' ? null : el('input', { type: 'text', value: x.title || '', maxlength: 160, placeholder: 'Nombre' });
  const year = video ? el('input', { type: 'text', value: x.year || '', maxlength: 4, inputmode: 'numeric', placeholder: 'Año', class: 'req-year' }) : null;
  if (artist) fields.push(artist);
  if (title) fields.push(title);
  if (year) fields.push(year);
  const form = el('form', { class: 'req-edit', hidden: true },
    el('div', { class: 'card-sub' }, 'Escríbelo igual que en la biblioteca: si coincide, pasa solo a «Agregado».'),
    el('div', { class: 'req-edit-fields' }, ...fields),
    el('div', { class: 'toolbar' }, el('button', { class: 'primary', type: 'submit' }, 'Guardar'),
      el('button', { type: 'button', onclick: () => { form.hidden = true; } }, 'Cancelar')));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const data = {};
    if (artist) data.artist = artist.value;
    if (title) data.title = title.value;
    if (year) data.year = year.value;
    call('PUT', x.id, data);
  });
  return form;
}

async function renderRequests(body) {
  const admin = state.me && state.me.isAdmin;
  body.append(el('h2', { class: 'music-h' }, 'Pedidos'),
    el('p', { class: 'card-sub' }, admin
      ? 'Lo que la familia quiere escuchar y ver. Cuando llega a la biblioteca pasa solo a Agregado; si no coincide, corrige el nombre con Editar.'
      : '¿Falta algo? Pide una canción, un álbum, un artista, una película o una serie y aquí verás cuando esté agregado.'),
    el('div', { class: 'toolbar id-toolbar' }, el('button', { class: 'primary', onclick: () => openIdentifyDialog('cancion') }, '🔎 Identificar y pedir'),
      el('span', { class: 'card-sub' }, '¿No sabes el nombre exacto? Búscalo en internet y toca el correcto.')));

  // Formulario para pedir
  const kind = el('select', {}, ...REQ_KINDS.map(([v, l]) => el('option', { value: v }, l)));
  const artist = el('input', { type: 'text', placeholder: 'Ej.: Debi Nova', maxlength: 120 });
  const title = el('input', { type: 'text', placeholder: 'Ej.: Gran Ola', maxlength: 160 });
  const titleLabel = el('label', {}, 'Nombre del álbum');
  const note = el('input', { type: 'text', placeholder: 'Opcional: versión, año, en Dolby Atmos…', maxlength: 500 });
  const err = el('p', { class: 'error' });
  const artistLabel = el('label', {}, 'Artista');
  const syncKind = () => {
    const k = kind.value;
    titleLabel.textContent = { cancion: 'Nombre de la canción', pelicula: 'Nombre de la película', serie: 'Nombre de la serie' }[k] || 'Nombre del álbum';
    title.placeholder = { pelicula: 'Ej.: Coco', serie: 'Ej.: La Casa de Papel' }[k] || 'Ej.: Gran Ola';
    title.hidden = titleLabel.hidden = k === 'artista';
    artist.hidden = artistLabel.hidden = k === 'pelicula' || k === 'serie';
  };
  kind.addEventListener('change', syncKind);
  const form = el('form', { class: 'form req-form' }, el('h3', {}, 'Pedir a mano'),
    el('label', {}, '¿Qué quieres pedir?'), kind, artistLabel, artist, titleLabel, title,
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
      const what = x.kind === 'artista' ? x.artist : [x.title, x.artist].filter(Boolean).join(' — ') + (x.year && (x.kind === 'pelicula' || x.kind === 'serie') ? ` (${x.year})` : '');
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
      // Corregir el nombre: si no coincide con cómo está en la biblioteca, no se marca solo como agregado.
      const editor = x.status === 'pendiente' || admin ? requestEditor(x, call) : null;
      if (editor) actions.append(el('button', { onclick: () => { editor.hidden = !editor.hidden; if (!editor.hidden) editor.querySelector('input').focus(); } }, 'Editar'));
      if (admin || x.status === 'pendiente') actions.append(el('button', { onclick: () => { if (confirm('¿Borrar este pedido?')) call('DELETE', x.id); } }, 'Borrar'));
      const pic = x.image ? el('img', { class: `req-pic ${x.kind}`, src: x.image, alt: '', loading: 'lazy', onerror: (e) => e.target.remove() }) : null;
      box.append(el('div', { class: `req-row ${x.status}` }, pic,
        el('div', { class: 'req-main' },
          el('div', { class: 'req-what' }, what, el('span', { class: `req-status ${x.status}` }, REQ_STATUS[x.status] || x.status)),
          el('div', { class: 'card-sub' }, meta),
          x.note ? el('div', { class: 'req-note' }, `“${x.note}”`) : null,
          x.adminNote ? el('div', { class: 'req-note admin' }, `Respuesta: ${x.adminNote}`) : null,
          editor),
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
      el('a', { class: 'album-artist', href: al.remoteArtistId ? `#/musica/artistaremoto/${encodeURIComponent(al.remoteArtistId)}` : `#/musica/artista/${encodeURIComponent(al.artist)}` }, al.artist),
      el('div', { class: 'card-sub' }, [al.year, `${al.songs.length} canciones`, al.duration ? fmtDuration(al.duration) : ''].filter(Boolean).join(' · ')),
      al.atmos ? el('div', {}, atmosBadge()) : null,
      el('div', { class: 'music-actions' },
        el('button', { class: 'primary', onclick: () => playItem(al.songs[0], al.songs) }, '▶ Reproducir'),
        el('button', { class: 'secondary', onclick: () => shufflePlay(al.songs) }, '⤮ Aleatorio')),
      (() => {
        const ids = al.songs.map((x) => x.id);
        const have = ids.every((id) => state.mySongs.has(id));
        return el('button', { class: 'link-btn', onclick: () => changeMyMusic(have ? { remove: ids } : { add: ids }) },
          have ? '✓ En mi biblioteca (tocar para quitar)' : '+ Agregar a mi biblioteca');
      })(),
      el('button', { class: 'link-btn', onclick: () => openAddToPlaylist(al.songs.map((x) => x.id)) }, '☰ Agregar a una playlist'),
      pinButton({ type: 'album', id: al.key, name: al.title }),
      state.me && state.me.isAdmin && !state.publicMode ? refreshAlbumButton(al) : null));
  body.append(head, songTable(al.songs, { numbered: true }));
}

// Solo el administrador, en la web del servidor: vuelve a leer los archivos, las etiquetas y la portada
// de este álbum y busca otra vez sus datos en internet, sin escanear toda la biblioteca.
function refreshAlbumButton(al) {
  const msg = el('div', { class: 'card-sub refresh-msg', 'aria-live': 'polite' });
  const btn = el('button', { class: 'link-btn', onclick: async () => {
    btn.disabled = true;
    btn.textContent = '↻ Actualizando álbum…';
    msg.textContent = '';
    const r = await fetch('/api/admin/music/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: al.songs.map((x) => x.id) }) })
      .then(async (x) => ({ ok: x.ok, ...(await x.json().catch(() => ({}))) })).catch(() => ({ ok: false, error: 'No hay conexión con el servidor' }));
    if (!r.ok) {
      btn.disabled = false;
      btn.textContent = '↻ Actualizar álbum';
      msg.textContent = r.error || 'No se pudo actualizar el álbum';
      return;
    }
    const v = Date.now();
    for (const id of r.ids) state.artBust.set(id, v);
    const n = (k, one, many) => `${k} ${k === 1 ? one : many}`;
    const parts = [`Álbum actualizado: ${n(r.songs, 'canción', 'canciones')}`];
    if (r.added) parts.push(n(r.added, 'nueva', 'nuevas'));
    if (r.removed) parts.push(n(r.removed, 'quitada', 'quitadas'));
    const note = r.onlineError ? ` Datos de internet: ${r.onlineError}.`
      : r.cover === 'internet' ? ' Portada descargada de internet.' : r.cover === 'local' ? ' Portada leída de los archivos del álbum.' : '';
    state.albumNote = { ids: new Set(r.ids), text: parts.join(', ') + '.' + note };
    if (!r.ids.length) { state.albumNote = null; location.hash = '#/musica/albumes'; await load(); return; }
    // Si cambió el nombre del álbum en las etiquetas, su dirección también cambia.
    await load({full:true});
    const now = musicLibrary().find((x) => x.songs.some((s) => s.id === r.ids[0]));
    if (now && now.key !== al.key) location.hash = `#/musica/album/${encodeURIComponent(now.key)}`;
  } }, '↻ Actualizar álbum');
  const note = state.albumNote;
  if (note && al.songs.some((x) => note.ids.has(x.id))) { msg.textContent = note.text; state.albumNote = null; }
  return el('div', { class: 'refresh-album' }, btn, msg);
}

function renderArtist(body, name, albums) {
  const als = albums.filter((a) => a.artist === name).sort((a, b) => (b.year || 0) - (a.year || 0));
  const songs = als.flatMap((a) => a.songs);
  body.append(el('div', { class: 'music-head' }, el('h2', { class: 'music-h big' }, name),
    el('div', { class: 'music-actions' },
      el('button', { class: 'primary', onclick: () => playItem(songs[0], songs) }, '▶ Reproducir'),
      el('button', { class: 'secondary', onclick: () => shufflePlay(songs) }, '⤮ Aleatorio'),
      pinButton({ type: 'artista', id: name, name }))));
  body.append(el('h3', { class: 'music-h3' }, 'Álbumes'));
  const grid = el('div', { class: 'grid square' });
  als.forEach((al) => grid.append(albumCard(al)));
  body.append(grid);
}

function songTable(songs, { numbered = false, showAlbum = false, onRemove = null, onPlay = null } = {}) {
  const table = el('div', { class: 'songs' + (showAlbum ? ' with-album' : '') });
  appendPaged(table, songs, (s, i) => {
    table.append(activate(el('div', { class: 'song' + (state.current && state.current.id === s.id ? ' playing' : ''), 'data-id': s.id },
      numbered ? el('span', { class: 'n' }, s.track ?? i + 1)
        : el('img', { class: 'song-art', src: `/art/${s.id}`, alt: '', loading: 'lazy', onerror: (e) => { e.target.style.visibility = 'hidden'; } }),
      el('span', { class: 'song-title' }, el('span', {}, s.title, s.atmos ? atmosBadge() : null), !numbered || (s.artist && s.artist !== (s.albumArtist || s.artist))
        ? el('span', { class: 'song-artist' }, s.artist || '') : null),
      showAlbum ? el('span', { class: 'song-album' }, s.album || (s.folder || '').split(' / ').pop()) : null,
      el('span', { class: 'd' }, s.bpm || s.camelot ? el('span', { class: 'song-bpm', title: [s.bpm ? `${s.bpm} BPM` : '', s.key ? `Tono: ${s.key} (Camelot ${s.camelot})` : ''].filter(Boolean).join(' · ') + ' (aproximado)' },
        [s.bpm ? `${s.bpm} BPM` : '', s.camelot || ''].filter(Boolean).join(' · ')) : null, s.duration ? fmtTime(s.duration) : '',
        onRemove ? el('button', { class: 'song-more', title: 'Quitar de la playlist', 'aria-label': 'Quitar de la playlist',
          onclick: (e) => { e.stopPropagation(); onRemove(s); }, onkeydown: (e) => e.stopPropagation() }, '−')
          : el('button', { class: 'song-more', title: 'Agregar a una playlist', 'aria-label': 'Agregar a una playlist',
            onclick: (e) => { e.stopPropagation(); openAddToPlaylist([s.id]); }, onkeydown: (e) => e.stopPropagation() }, '+'),
        soundButton(s))), // radio, parecidas por sonido y camino (ia.js)
    () => onPlay ? onPlay(s) : playItem(s, songs)));
  });
  return table;
}

// ---------- Playlists de cada usuario ----------
// Cada persona arma las suyas; lo que se agrega a una playlist también entra a su biblioteca.
async function playlistCall(method, url, body) {
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    .then(async (x) => ({ ok: x.ok, ...(await x.json().catch(() => ({}))) })).catch(() => ({ ok: false, error: 'No hay conexión con el servidor' }));
  if (!r.ok) { alert(r.error || 'No se pudo guardar la playlist'); return null; }
  const all = await fetch('/api/me/playlists').then((x) => x.json()).catch(() => null);
  if (all && all.playlists) { state.playlists = all.playlists; state.sharedPlaylists = all.shared || []; }
  const mine = await fetch('/api/me/music').then((x) => x.json()).catch(() => null);
  if (mine && mine.songs) state.mySongs = new Set(mine.songs);
  return r;
}
const songById = () => new Map(musicLibrary().flatMap((a) => a.songs).map((s) => [s.id, s]));
const playlistSongs = (pl, byId = songById()) => pl.songs.map((id) => byId.get(id)).filter(Boolean);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function playlistCover(pl, byId) {
  // Como Apple Music: las portadas de las primeras 4 canciones (de álbumes distintos) en cuadrícula.
  const seen = new Set();
  const covers = [];
  for (const s of playlistSongs(pl, byId)) {
    const k = s.album || s.folder;
    if (seen.has(k)) continue;
    seen.add(k);
    covers.push(s.id);
    if (covers.length === 4) break;
  }
  if (covers.length < 4) return thumb(covers[0] || (partialHome && pl.songs[0]) ? `/art/${covers[0] || pl.songs[0]}` : null, '☰');
  return el('div', { class: 'thumb playlist-mosaic' }, ...covers.map((id) => el('img', { src: `/art/${id}`, alt: '', loading: 'lazy' })));
}

function newPlaylist(songs = []) {
  const name = prompt('Nombre de la playlist nueva:', '');
  if (name === null || !name.trim()) return Promise.resolve(null);
  return playlistCall('POST', '/api/me/playlists', { name: name.trim(), songs });
}

async function renderRemotePlaylists(body, q, sub, id) {
  const ctx = screenCatalogContext();
  body.append(el('p', {class:'card-sub'}, 'Cargando playlists…'));
  try {
    const data = await ctx.request('/api/me/playlists');
    if (!ctx.active()) return;
    state.playlists = Array.isArray(data.playlists) ? data.playlists : [];
    state.sharedPlaylists = Array.isArray(data.shared) ? data.shared : [];
    const byId = new Map();
    if (sub === 'playlist') {
      const pl = [...state.playlists, ...state.sharedPlaylists].find((x) => x.id === id);
      const ids = [...new Set(pl?.songs || [])];
      for (const [key, row] of await TicoCatalogPages.details(ctx.request, ids, ctx.active)) if (row.kind === 'audio') byId.set(key, row);
      if (!ctx.active()) return;
      body.replaceChildren();
      renderPlaylist(body, id, byId);
    } else {
      body.replaceChildren();
      renderPlaylists(body, q, byId);
    }
  } catch (error) {
    if (!ctx.active()) return;
    body.replaceChildren();
    screenCatalogError(body, error, ctx, () => { body.replaceChildren(); renderRemotePlaylists(body, q, sub, id); });
  }
}

function renderPlaylists(body, q, byId = songById()) {
  body.append(el('div', { class: 'music-head' }, el('h2', { class: 'music-h' }, 'Playlists'),
    el('div', { class: 'music-actions' }, el('button', { class: 'primary', onclick: async () => {
      const pl = await newPlaylist();
      if (pl) location.hash = `#/musica/playlist/${pl.id}`;
    } }, '+ Nueva playlist'),
    el('button', { class: 'secondary', title: 'Spotify, Apple Music, YouTube Music, Amazon Music, TIDAL, Deezer, SoundCloud, Pandora, Qobuz o Audiomack',
      onclick: openImportPlaylist }, '⇩ Importar playlist'),
    el('button', { class: 'secondary', title: 'Escribe qué quieres oír y se arma la lista, con el porqué de cada canción', onclick: openDescribePlaylist }, '✨ Playlist por descripción'))));
  const list = (state.playlists || []).filter((pl) => !q || matches(q, pl.name));
  const shared = (state.sharedPlaylists || []).filter((pl) => !q || matches(q, pl.name));
  renderSmartRow(body, q); // playlists inteligentes (con reglas, se actualizan solas)
  if (shared.length) {
    // Playlists que otras personas de la casa compartieron: cualquiera les agrega canciones.
    const g = el('div', { class: 'grid square' });
    for (const pl of shared) {
      g.append(activate(el('div', { class: 'card album-card' }, playlistCover(pl, byId),
        el('div', { class: 'card-title' }, '👥 ', pl.name),
        el('div', { class: 'card-sub' }, `De ${pl.ownerName || 'otra persona'} · ${plural(partialHome ? (pl.songs || []).length : playlistSongs(pl, byId).length, 'canción', 'canciones')}`)),
      () => { location.hash = `#/musica/playlist/${pl.id}`; }));
    }
    if (list.length) body.append(el('h3', { class: 'row-title' }, 'Mis playlists'));
    queueMicrotask(() => body.append(el('h3', { class: 'row-title' }, 'Compartidas por tus amigos'), g));
  }
  if (!list.length) {
    body.append(q ? el('p', { class: 'card-sub' }, `Nada coincide con “${state.query.trim()}”.`)
      : el('div', { class: 'empty-lib' }, el('h3', {}, 'Todavía no tiene playlists'),
        el('p', { class: 'card-sub' }, 'Toque "+ Nueva playlist", o el botón + de cualquier canción para agregarla a una.')));
    return;
  }
  const card = (pl) => activate(el('div', { class: 'card album-card' }, playlistCover(pl, byId),
    el('div', { class: 'card-title' }, pl.shared ? '👥 ' : '', pl.name),
    el('div', { class: 'card-sub' }, plural(playlistSongs(pl, byId).length, 'canción', 'canciones'))),
  () => { location.hash = `#/musica/playlist/${pl.id}`; });
  // Carpetas de playlists (como en Apple Music): cada carpeta con las suyas; las demás, sueltas abajo.
  renderPlaylistFolders(body, list, card);
}

function renderPlaylist(body, id, byId = songById()) {
  const own = (state.playlists || []).find((x) => x.id === id);
  const pl = own || (state.sharedPlaylists || []).find((x) => x.id === id);
  if (!pl) { body.append(el('p', {}, 'Playlist no encontrada.')); return; }
  const by = (sid) => { const n = pl.addedByName && pl.addedByName[sid]; return n && n !== (state.me && state.me.name) ? n : null; };
  const songs = playlistSongs(pl, byId);
  const total = songs.reduce((t, s) => t + (s.duration || 0), 0);
  const save = async (change) => { if (await playlistCall('PUT', `/api/me/playlists/${pl.id}`, change)) render(); };
  body.append(el('div', { class: 'album-hero' },
    el('div', { class: 'album-hero-art' }, playlistCover(pl, byId)),
    el('div', { class: 'album-hero-info' },
      el('h2', {}, pl.name),
      el('div', { class: 'card-sub' }, [own ? (pl.shared ? '👥 Compartida con tus amigos' : '') : `👥 Playlist de ${pl.ownerName || 'otra persona'} · sus amigos pueden agregar`,
        plural(songs.length, 'canción', 'canciones'), total ? fmtDuration(total) : ''].filter(Boolean).join(' · ')),
      el('div', { class: 'music-actions' },
        el('button', { class: 'primary', disabled: !songs.length, onclick: () => playItem(songs[0], songs) }, '▶ Reproducir'),
        el('button', { class: 'secondary', disabled: !songs.length, onclick: () => shufflePlay(songs) }, '⤮ Aleatorio')),
      !own ? null : el('div', { class: 'playlist-tools' },
        el('button', { class: 'link-btn', title: 'Como las colaborativas de Spotify: tus amigos la ven y le agregan canciones',
          onclick: () => save({ shared: !pl.shared }) }, pl.shared ? '👥 Dejar de compartir' : '👥 Compartir con mis amigos'),
        pinButton({ type: 'playlist', id: pl.id, name: pl.name }),
        folderButton(pl),
        el('button', { class: 'link-btn', onclick: () => {
          const name = prompt('Nombre de la playlist:', pl.name);
          if (name !== null && name.trim() && name.trim() !== pl.name) save({ name: name.trim() });
        } }, '✎ Cambiar nombre'),
        el('button', { class: 'link-btn danger', onclick: async () => {
          if (!confirm(`¿Borrar la playlist “${pl.name}”? Las canciones siguen en su biblioteca.`)) return;
          if (await playlistCall('DELETE', `/api/me/playlists/${pl.id}`)) location.hash = '#/musica/playlists';
        } }, '🗑 Borrar playlist')))));
  if (pl.pending && pl.pending.length) {
    body.append(el('p', { class: 'card-sub' }, `⏳ ${plural(pl.pending.length, 'canción todavía no está', 'canciones todavía no están')} en TicoVibes`
      + `${pl.importedFrom ? ` (importada de ${pl.importedFrom})` : ''}: se agregan solas a esta playlist cuando lleguen.`));
  }
  if (!songs.length) {
    body.append(el('p', { class: 'card-sub' }, 'Esta playlist está vacía. En cualquier canción toque + o, en un álbum, "Agregar a una playlist".'));
    return;
  }
  body.append(songTable(songs, { showAlbum: true, onRemove: (s) => save({ remove: [s.id] }) }));
  if (pl.shared && pl.addedByName) {
    // Quién agregó cada canción (como en Spotify).
    for (const row of body.querySelectorAll('.song[data-id]')) {
      const u = by(row.dataset.id);
      if (u) row.querySelector('.song-title').append(el('span', { class: 'song-artist' }, `Agregada por ${u}`));
    }
  }
}

// Importar una playlist de otro servicio: se pega el enlace (o la lista de canciones) y el server arma la
// playlist con lo que ya está en TicoVibes; lo que falta va a Pedidos y entra solo cuando llega.
function openImportPlaylist() {
  const dlg = el('dialog', { class: 'radio-dialog playlist-dialog' });
  const close = () => { dlg.close(); dlg.remove(); };
  const url = el('input', { type: 'url', placeholder: 'https://open.spotify.com/playlist/…', style: 'width:100%' });
  const text = el('textarea', { rows: 5, placeholder: 'O pegue la lista: una canción por línea («Artista - Canción») o el CSV exportado', style: 'width:100%' });
  const name = el('input', { type: 'text', placeholder: 'Nombre (opcional: se usa el de la playlist)', maxlength: 100, style: 'width:100%' });
  const pedir = el('input', { type: 'checkbox', checked: true });
  const msg = el('p', { class: 'card-sub', 'aria-live': 'polite' });
  const go = el('button', { class: 'primary' }, 'Importar');
  go.onclick = async () => {
    if (!url.value.trim() && !text.value.trim()) { msg.textContent = 'Pegue el enlace de la playlist o la lista de canciones.'; return; }
    go.disabled = true; msg.textContent = 'Leyendo la playlist y buscando cada canción…';
    const r = await fetch('/api/me/playlists/import', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: url.value.trim(), text: url.value.trim() ? '' : text.value, name: name.value.trim(), pedir: pedir.checked }) })
      .then((x) => x.json()).catch(() => ({ error: 'No hay conexión con el servidor' }));
    go.disabled = false;
    if (r.error) { msg.textContent = r.error; return; }
    await playlistCall('GET', '/api/me/playlists');
    msg.replaceChildren(el('strong', {}, `${r.found} de ${r.total} canciones ya estaban en TicoVibes.`), ' ',
      r.missing ? `${plural(r.missing, 'falta', 'faltan')}${r.requested ? ` (${r.requested} quedaron pedidas)` : ''}; se agregan solas cuando lleguen.` : '¡Están todas!');
    go.textContent = 'Abrir la playlist';
    go.onclick = () => { close(); location.hash = `#/musica/playlist/${r.playlist.id}`; render(); };
  };
  dlg.append(el('h3', {}, 'Importar playlist'),
    el('p', { class: 'card-sub' }, 'Spotify, Apple Music, YouTube Music, Amazon Music, TIDAL, Deezer, SoundCloud, Pandora, Qobuz o Audiomack. La playlist debe ser pública.'),
    url, el('p', { class: 'card-sub' }, 'Si el enlace no funciona, expórtela gratis en tunemymusic.com o soundiiz.com y pegue el texto aquí:'), text, name,
    el('label', { class: 'card-sub' }, pedir, ' Pedir las canciones que falten'), msg,
    el('div', { class: 'dialog-actions' }, el('button', { class: 'secondary', onclick: close }, 'Cerrar'), go));
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  document.body.append(dlg);
  dlg.showModal();
  url.focus();
}

// Elegir a qué playlist agregar una o varias canciones (o crear una nueva con ellas).
function openAddToPlaylist(ids) {
  const dlg = el('dialog', { class: 'radio-dialog playlist-dialog' });
  const close = () => { dlg.close(); dlg.remove(); };
  const msg = el('p', { class: 'card-sub', 'aria-live': 'polite' });
  const list = el('div', { class: 'playlist-pick' });
  const byId = songById();
  const fill = () => {
    list.replaceChildren(activate(el('div', { class: 'playlist-pick-row new' }, el('div', { class: 'thumb' }, '+'), el('strong', {}, 'Nueva playlist…')), async () => {
      const pl = await newPlaylist(ids);
      if (pl) { close(); render(); }
    }));
    if (jam.code) {
      list.append(activate(el('div', { class: 'playlist-pick-row new' }, el('div', { class: 'thumb' }, '👥'), el('strong', {}, 'Agregar a Escuchar juntos')), async () => {
        await jamCall(`/api/jam/${jam.code}/add`, { ids });
        close();
      }));
    }
    for (const pl of [...(state.playlists || []), ...(state.sharedPlaylists || [])]) {
      const has = ids.every((x) => pl.songs.includes(x));
      list.append(activate(el('div', { class: 'playlist-pick-row' }, playlistCover(pl, byId),
        el('span', {}, el('strong', {}, pl.name), el('span', { class: 'card-sub' }, has ? ' · ya está' : ` · ${plural(pl.songs.length, 'canción', 'canciones')}`))),
      async () => {
        if (has) { msg.textContent = `Ya está en “${pl.name}”.`; return; }
        if (await playlistCall('PUT', `/api/me/playlists/${pl.id}`, { add: ids })) { close(); render(); }
      }));
    }
  };
  fill();
  if (partialHome || partialMovie) {
    const generation = pollGeneration;
    fetch('/api/me/playlists',{cache:'no-store'}).then(r=>r.ok?r.json():null).then(data=>{
      if (!data || generation!==pollGeneration || !dlg.isConnected) return;
      state.playlists = data.playlists || [];
      state.sharedPlaylists = data.shared || [];
      fill();
    }).catch(()=>{if(dlg.isConnected)msg.textContent='No se pudieron cargar las playlists.';});
  }
  dlg.append(el('h3', {}, ids.length === 1 ? 'Agregar a una playlist' : `Agregar ${ids.length} canciones a una playlist`), list, msg,
    el('div', { class: 'dialog-actions' }, el('button', { class: 'secondary', onclick: close }, 'Cancelar')));
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  document.body.append(dlg);
  dlg.showModal();
}

// Sorpréndeme: la mezcla ya viene ordenada (sin dos seguidas del mismo artista), así que suena en orden.
function playSurprise(songs) {
  if (!songs.length) return;
  $('#shuffle').checked = false;
  syncMiniButtons();
  playItem(songs[0], songs);
}

function shufflePlay(songs) {
  if (!songs.length) return;
  $('#shuffle').checked = true;
  syncMiniButtons();
  shuffleBag = shuffledOrder(songs);
  playItem(shuffleBag.shift(), songs);
}

// Aleatorio sin repetir: suena toda la lista mezclada (lo que no se ha escuchado últimamente primero)
// antes de volver a mezclar, y nunca se detiene. Antes se elegía al azar cada vez y se repetían canciones.
let shuffleBag = [];
const HEARD_KEY = 'tv-shuffle-heard';
function heardList() { try { return JSON.parse(localStorage.getItem(HEARD_KEY)) || []; } catch { return []; } }
function markHeard(id) {
  const list = heardList().filter((x) => x !== id);
  list.push(id);
  try { localStorage.setItem(HEARD_KEY, JSON.stringify(list.slice(-2000))); } catch {}
}
function shuffleArr(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
function shuffledOrder(songs) {
  const rank = new Map(heardList().map((id, i) => [id, i]));
  const fresh = shuffleArr(songs.filter((s) => !rank.has(s.id)));
  const heard = songs.filter((s) => rank.has(s.id)).sort((a, b) => rank.get(a.id) - rank.get(b.id));
  const half = Math.floor(heard.length / 2);
  return [...fresh, ...shuffleArr(heard.slice(0, half)), ...shuffleArr(heard.slice(half))];
}
function nextShuffled() {
  const inQueue = new Set(state.queue.map((x) => x.id));
  shuffleBag = shuffleBag.filter((x) => inQueue.has(x.id) && x.id !== state.current.id);
  if (!shuffleBag.length) shuffleBag = shuffledOrder(state.queue.filter((x) => x.id !== state.current.id));
  return shuffleBag.shift();
}

// ---------- Tu año en TicoVibes: resumen anual de lo que escuchó cada persona ----------
// Diseño propio: secciones de pantalla completa con la escena y los colores del tema de cada usuario.
function resumenBanner() {
  const y = new Date().getFullYear();
  return activate(el('div', { class: 'resumen-banner' },
    el('img', { src: themeLogo(state.me && state.me.theme || 'volcan'), alt: '' }),
    el('div', {}, el('strong', {}, `Tu ${y} en TicoVibes`),
      el('span', { class: 'card-sub' }, 'Tus canciones, artistas y momentos del año, hasta hoy.'))),
  () => { location.hash = `#/resumen/${y}`; });
}

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'set', 'oct', 'nov', 'dic'];
const fmtNum = (n) => Number(n || 0).toLocaleString('es-CR');
function fmtFecha(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} de ${['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'setiembre', 'octubre', 'noviembre', 'diciembre'][m - 1]}`;
}
const fmtHora = (h) => `${((h + 11) % 12) + 1}:00 ${h < 12 ? 'a. m.' : 'p. m.'}`;

async function renderResumen(main, arg) {
  const year = Number(arg) || new Date().getFullYear();
  main.append(el('p', { class: 'card-sub' }, 'Armando tu resumen…'));
  const r = await fetch(`/api/me/resumen?year=${year}`).then((x) => (x.ok ? x.json() : null)).catch(() => null);
  if (r) await ensureTitles((r.topSongs || []).map((s) => s.id));
  if (route().view !== 'resumen') return;
  main.replaceChildren();
  if (!r) { main.append(el('p', { class: 'card-sub' }, 'No se pudo cargar tu resumen.')); return; }
  const name = state.me ? state.me.name : '';
  const art = (id) => el('img', { class: 'rs-art', src: `/art/${id}`, alt: '', loading: 'lazy', onerror: (e) => { e.target.style.visibility = 'hidden'; } });
  const wrap = el('div', { class: 'resumen' });
  const sec = (cls, ...kids) => { const s = el('section', { class: `rs ${cls}` }, el('div', { class: 'rs-in' }, ...kids)); wrap.append(s); return s; };
  const kicker = (t) => el('div', { class: 'rs-kicker' }, t);
  const years = el('div', {}, r.years.length > 1 ? el('div', { class: 'rs-years' }, ...r.years.map((y) => el('a', { href: `#/resumen/${y}`, class: y === r.year ? 'on' : '' }, String(y)))) : null,
    resumenTabs('anio'));

  // 1. Portada
  sec('rs-cover', el('img', { class: 'rs-logo', src: themeLogo(state.me && state.me.theme || 'volcan'), alt: '' }),
    kicker(r.complete ? 'Tu año completo' : 'Tu año hasta hoy'),
    el('h1', {}, `${name}, este fue tu ${r.year}`),
    el('p', {}, r.plays ? 'Baja para ver lo que sonó en tu vida.' : 'Todavía no has escuchado música este año en TicoVibes. Dale play y aquí se va armando tu resumen.'),
    years);
  if (!r.plays) { main.append(wrap); return; }

  // 2. Minutos
  const days = r.minutes / 1440;
  sec('rs-big', kicker('Escuchaste'),
    el('div', { class: 'rs-num' }, fmtNum(r.minutes)), el('h2', {}, 'minutos de música'),
    el('p', {}, `${fmtNum(r.plays)} reproducciones de ${fmtNum(r.songs)} canciones, ${fmtNum(r.artists)} artistas y ${fmtNum(r.albums)} álbumes.`
      + (days >= 1 ? ` Eso es como ${days >= 2 ? `${Math.floor(days)} días` : 'un día entero'} sin parar.` : '')),
    r.house && r.house.people > 1 && r.house.listenedMoreThan ? el('p', { class: 'rs-note' }, `Escuchaste más que ${r.house.listenedMoreThan} de tus ${r.house.people - 1} amigos.`) : null);

  // 3. Primera canción del año
  if (r.firstSong) sec('rs-first', kicker('Así arrancó tu año'), art(r.firstSong.id),
    el('h2', {}, r.firstSong.title), el('p', {}, `${r.firstSong.artist} · el ${fmtFecha(new Date(r.firstSong.at).toISOString().slice(0, 10))}`));

  // 4. Artista n.º 1 y top 5
  const a0 = r.topArtists[0];
  if (a0) sec('rs-artist', kicker('Tu artista del año'), a0.cover ? art(a0.cover) : null, el('h2', { class: 'rs-huge' }, a0.name),
    el('p', {}, `${fmtNum(a0.minutes)} minutos · ${fmtNum(a0.plays)} reproducciones · ${a0.songs} ${a0.songs === 1 ? 'canción' : 'canciones'}`),
    r.house && r.house.topFan ? el('p', { class: 'rs-note' }, `Ninguno de tus amigos escuchó a ${a0.name} tanto como tú.`) : null);
  const list = (rows) => el('ol', { class: 'rs-list' }, ...rows.map((x, i) => el('li', {}, el('span', { class: 'rs-pos' }, String(i + 1)),
    x.cover ? art(x.cover) : null, el('div', {}, el('strong', {}, x.title), el('span', { class: 'card-sub' }, x.sub)))));
  if (r.topArtists.length > 1) sec('rs-top', kicker('Tus artistas'), el('h2', {}, 'Los que más sonaron'),
    list(r.topArtists.map((x) => ({ title: x.name, sub: `${fmtNum(x.minutes)} min`, cover: x.cover }))));

  // 5. Canciones (con botón para escucharlas)
  const songs = r.topSongs.map((s) => state.byId.get(s.id)).filter(Boolean);
  sec('rs-top', kicker('Tus canciones'), el('h2', {}, `Tu top ${Math.min(r.topSongs.length, 10)}`),
    list(r.topSongs.slice(0, 10).map((x) => ({ title: x.title, sub: `${x.artist} · ${x.plays} ${x.plays === 1 ? 'vez' : 'veces'}`, cover: x.id }))),
    songs.length ? el('div', { class: 'toolbar' }, el('button', { class: 'primary', onclick: () => playSurprise(songs) }, '▶ Escuchar tu top')) : null);

  // 6. Álbumes y géneros
  if (r.topAlbums.length) sec('rs-top', kicker('Tus álbumes'), el('h2', {}, 'Discos de cabecera'),
    list(r.topAlbums.map((x) => ({ title: x.name, sub: `${x.artist} · ${fmtNum(x.minutes)} min`, cover: x.cover }))));
  if (r.topGenres.length) sec('rs-genres', kicker('Tus géneros'), el('h2', {}, 'Lo tuyo'),
    el('div', { class: 'rs-bars' }, ...r.topGenres.map((g) => el('div', { class: 'rs-bar' },
      el('span', {}, g.name), el('i', { style: `width:${Math.max(6, g.share)}%` }), el('b', {}, `${g.share}%`)))));

  // 7. Momentos: meses, hora favorita, mejor día y racha
  const maxM = Math.max(1, ...r.months);
  const topMonth = r.months.indexOf(Math.max(...r.months));
  sec('rs-moments', kicker('Tus momentos'), el('h2', {}, `Tu mes fue ${['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'setiembre', 'octubre', 'noviembre', 'diciembre'][topMonth]}`),
    el('div', { class: 'rs-months' }, ...r.months.map((m, i) => el('div', { class: 'rs-month' + (i === topMonth ? ' on' : '') },
      el('i', { style: `height:${Math.round((m / maxM) * 100)}%`, title: `${fmtNum(m)} min` }), el('span', {}, MESES[i])))),
    el('div', { class: 'rs-facts' },
      r.favoriteTime ? el('div', {}, el('b', {}, `En la ${r.favoriteTime.part}`), el('span', {}, `sobre todo a las ${fmtHora(r.favoriteTime.hour)}`)) : null,
      r.bestDay ? el('div', {}, el('b', {}, fmtFecha(r.bestDay.date)), el('span', {}, `tu día con más música: ${fmtNum(r.bestDay.minutes)} min`)) : null,
      r.streak > 1 ? el('div', {}, el('b', {}, `${r.streak} días seguidos`), el('span', {}, 'tu racha más larga escuchando')) : null));

  // 8. Radio y películas/series (en casa)
  if (r.station || r.video) sec('rs-extra', kicker('Además'),
    r.station ? el('div', { class: 'rs-fact' }, el('img', { class: 'rs-art small', src: `/api/radio/${r.station.id}/logo`, alt: '', onerror: (e) => { e.target.style.visibility = 'hidden'; } }),
      el('div', {}, el('b', {}, r.station.name), el('span', {}, `tu emisora: la pusiste ${r.station.times} ${r.station.times === 1 ? 'vez' : 'veces'}`))) : null,
    r.video && r.video.movies ? el('div', { class: 'rs-fact' }, el('div', {}, el('b', {}, `${r.video.movies} ${r.video.movies === 1 ? 'película' : 'películas'}`), el('span', {}, 'vistas completas'))) : null,
    r.video && r.video.topShow ? el('div', { class: 'rs-fact' }, el('img', { class: 'rs-art small', src: `/art/${r.video.topShow.showId}`, alt: '', onerror: (e) => { e.target.style.visibility = 'hidden'; } }),
      el('div', {}, el('b', {}, r.video.topShow.name), el('span', {}, `tu serie del año · ${r.video.episodes} ${r.video.episodes === 1 ? 'episodio terminado' : 'episodios terminados'}`))) : null);

  // 9. Tu estilo y tarjeta final
  if (r.style) sec('rs-style', kicker('Tu estilo'), el('h2', { class: 'rs-huge' }, r.style.name), el('p', {}, r.style.text));
  sec('rs-card', el('div', { class: 'rs-final' },
    el('div', { class: 'rs-final-head' }, el('img', { src: themeLogo(state.me && state.me.theme || 'volcan'), alt: '' }),
      el('div', {}, el('strong', {}, `${name} · ${r.year}`), el('span', { class: 'card-sub' }, 'TicoVibes'))),
    el('div', { class: 'rs-final-grid' },
      el('div', {}, el('span', { class: 'card-sub' }, 'Artistas'), el('ol', {}, ...r.topArtists.slice(0, 5).map((x) => el('li', {}, x.name)))),
      el('div', {}, el('span', { class: 'card-sub' }, 'Canciones'), el('ol', {}, ...r.topSongs.slice(0, 5).map((x) => el('li', {}, x.title))))),
    el('div', { class: 'rs-final-grid' },
      el('div', {}, el('span', { class: 'card-sub' }, 'Minutos'), el('b', {}, fmtNum(r.minutes))),
      el('div', {}, el('span', { class: 'card-sub' }, 'Estilo'), el('b', {}, r.style ? r.style.name : '—')))),
    years);
  main.append(wrap);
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
        el('button', { onclick: logout }, 'Cerrar sesión')),
      photoMsg)));
  main.append(resumenBanner());
  main.append(el('h2', { class: 'row-title' }, 'Elige tu tema'));
  setTimeout(() => { if (route().view === 'perfil') main.append(profileExtras()); }, 0);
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
  const pin = el('input', { type: 'password', inputmode: 'numeric', placeholder: me.isAdmin ? 'PIN nuevo (mínimo 6 números)' : 'PIN nuevo, mínimo 4 números (vacío = sin PIN)' });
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
  renderEmailForm(main, me);
  renderFriends(main);
  if (!state.publicMode) renderTvApprove(main);
  renderVideoPrefs(main);
  if (!state.publicMode && typeof renderVideoTvPrefs === 'function') renderVideoTvPrefs(main); // modo cine, diálogos, clips, Trakt
  main.append(el('h2', { class: 'row-title' }, 'Música'));
  main.append(el('div', { class: 'form' }, el('label', {}, 'Volumen parejo: ', levelSelect()),
    el('p', { class: 'card-sub' }, 'Baja un poco las canciones que vienen muy fuertes, para que todas suenen parecido seguidas. «Por álbum» baja todo el disco por igual. Se guarda en este aparato.')));
  renderAlexaLink(main);
  if (typeof renderScrobble === 'function') renderScrobble(main); // Last.fm y ListenBrainz (musica-extra.js)
}

// Correo para recuperar la contraseña si se le olvida.
function renderEmailForm(main, me) {
  main.append(el('h2', { class: 'row-title' }, 'Tu correo'));
  const email = el('input', { type: 'email', placeholder: 'tu@correo.com', value: me.email || '', autocomplete: 'email' });
  const cur = el('input', { type: 'password', inputmode: 'numeric', placeholder: 'Tu PIN actual (para cambiar el correo)' });
  const msg = el('p', { class: 'card-sub' });
  const form = el('form', { class: 'form' },
    el('p', { class: 'card-sub' }, 'Con este correo y tu PIN entras a TicoVibes. Si se te olvida el PIN, te mandamos aquí un link para poner uno nuevo. Solo lo ven tus amigos cuando te agregan.'),
    email, me.hasPin ? cur : null, msg,
    el('div', { class: 'toolbar' }, el('button', { class: 'primary', type: 'submit' }, 'Guardar correo')));
  form.querySelectorAll('input').forEach((i) => { i.style.width = '100%'; i.style.margin = '4px 0'; });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const r = await fetch('/api/me', { method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email.value.trim(), currentPin: cur.value }) });
    const body = await r.json();
    msg.textContent = r.ok ? 'Listo, correo guardado.' : body.error;
    if (r.ok) { state.me = body; cur.value = ''; }
  });
  main.append(form);
}

// Ventana al entrar para quien no tiene correo (o PIN): no se puede cerrar hasta guardarlos.
function openCompleteAccount(me) {
  if (document.querySelector('dialog.complete-dialog')) return;
  const dlg = el('dialog', { class: 'radio-dialog complete-dialog' });
  const email = el('input', { type: 'email', placeholder: 'tu@correo.com', autocomplete: 'email', autocapitalize: 'off' });
  const min = me.isAdmin ? 6 : 4;
  const pin = el('input', { type: 'password', inputmode: 'numeric', autocomplete: 'new-password', placeholder: `PIN nuevo (${min} números o más)` });
  const pin2 = el('input', { type: 'password', inputmode: 'numeric', autocomplete: 'new-password', placeholder: 'Repite el PIN' });
  const err = el('p', { class: 'error', role: 'alert' });
  const btn = el('button', { class: 'primary', type: 'submit' }, 'Guardar');
  const form = el('form', { class: 'complete-form' },
    el('h3', {}, me.needsEmail ? 'Pon tu correo electrónico' : 'Ponle un PIN a tu cuenta'),
    el('p', { class: 'card-sub' }, me.needsEmail
      ? 'Desde ahora se entra a TicoVibes con el correo y el PIN. Escríbelo una vez y queda guardado; también sirve para recuperar el PIN si se te olvida.'
      : 'Desde ahora se entra a TicoVibes con el correo y el PIN.'),
    me.needsEmail ? email : null, me.needsPin ? pin : null, me.needsPin ? pin2 : null, err,
    el('div', { class: 'dialog-actions' }, btn));
  form.querySelectorAll('input').forEach((i) => { i.style.width = '100%'; i.style.margin = '4px 0'; });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    if (me.needsPin) {
      if (!/^\d+$/.test(pin.value) || pin.value.length < min) { err.textContent = `El PIN debe tener ${min} números o más`; return; }
      if (pin.value !== pin2.value) { err.textContent = 'Los PIN no coinciden'; return; }
    }
    btn.disabled = true;
    try {
      const r = await fetch('/api/me/completar', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.value.trim(), pin: pin.value }) });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) { err.textContent = body.error || 'No se pudo guardar'; return; }
      state.me = { ...state.me, email: body.email, hasPin: body.hasPin, needsEmail: false, needsPin: false };
      dlg.close(); dlg.remove();
    } finally { btn.disabled = false; }
  });
  dlg.addEventListener('cancel', (e) => e.preventDefault()); // Escape no la cierra
  dlg.append(form);
  document.body.append(dlg);
  dlg.showModal();
  setTimeout(() => (me.needsEmail ? email : pin).focus(), 0);
}

// Amigos: solo ellos ven tus playlists compartidas, lo que escuchas y lo que ves. Se agregan por correo.
async function renderFriends(main) {
  const box = el('section', { class: 'friends' });
  main.append(box);
  const email = el('input', { type: 'email', placeholder: 'Correo de tu amigo', autocomplete: 'off', autocapitalize: 'off' });
  email.style.width = '100%';
  const msg = el('p', { class: 'card-sub', role: 'status' });
  const list = el('div');
  const api = async (method, url, body) => {
    const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || 'No se pudo');
    return data;
  };
  const row = (who, sub, ...buttons) => el('div', { class: 'friend-row' }, who ? avatar(who) : el('span', { class: 'avatar' }, '✉'),
    el('div', { class: 'friend-text' }, el('strong', {}, who ? who.name : sub), who && sub ? el('div', { class: 'card-sub' }, sub) : null),
    el('div', { class: 'toolbar' }, ...buttons));
  const draw = (d) => {
    list.replaceChildren();
    const act = (label, fn, cls = '') => el('button', { class: cls, onclick: async () => {
      try { draw(await fn()); msg.textContent = ''; } catch (e) { msg.textContent = e.message; }
    } }, label);
    if (d.incoming.length) {
      list.append(el('h3', { class: 'row-title' }, 'Te quieren agregar'));
      for (const r of d.incoming) list.append(row(r.user, 'Quiere ser tu amigo',
        act('Aceptar', () => api('POST', `/api/me/friends/requests/${r.id}/accept`), 'primary'),
        act('Rechazar', () => api('DELETE', `/api/me/friends/requests/${r.id}`))));
    }
    list.append(el('h3', { class: 'row-title' }, d.friends.length ? `Tus amigos (${d.friends.length})` : 'Tus amigos'));
    if (!d.friends.length) list.append(el('p', { class: 'card-sub' }, 'Todavía no tienes amigos en TicoVibes.'));
    for (const f of d.friends) list.append(row(f, '', act('Quitar', async () => {
      if (!confirm(`¿Quitar a ${f.name} de tus amigos? Ya no verán lo del otro.`)) return d;
      return api('DELETE', `/api/me/friends/${f.id}`);
    })));
    if (d.outgoing.length) {
      list.append(el('h3', { class: 'row-title' }, 'Esperando respuesta'));
      for (const r of d.outgoing) list.append(row(null, r.email, act('Cancelar', () => api('DELETE', `/api/me/friends/requests/${r.id}`))));
    }
  };
  const form = el('form', { class: 'form' }, email, el('div', { class: 'toolbar' }, el('button', { class: 'primary', type: 'submit' }, 'Mandar solicitud')));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!email.value.trim()) return;
    try { const d = await api('POST', '/api/me/friends', { email: email.value.trim() }); draw(d); msg.textContent = d.message; email.value = ''; }
    catch (err) { msg.textContent = err.message; }
  });
  box.append(el('h2', { class: 'row-title' }, 'Amigos'),
    el('p', { class: 'card-sub' }, 'Nadie ve lo tuyo (playlists compartidas, lo que escuchas y lo que ves) a menos que sea tu amigo. Agrega a alguien con su correo: cuando acepte, se ven los dos.'),
    form, msg, list);
  try { draw(await api('GET', '/api/me/friends')); } catch (e) { msg.textContent = e.message; }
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
  if (state.me && state.me.isAdmin && !state.publicMode) box.append(...alexaAdminTools());
  main.append(box);
}

// Solo admin: bajar el modelo de Alexa con los nombres de la biblioteca y ver qué ha oído Alexa.
function alexaAdminTools() {
  const idioma = el('select', {}, ...['es-US', 'es-MX', 'es-ES'].map((v) => el('option', { value: v }, v)));
  const bajar = el('button', { onclick: () => { location.href = `/api/admin/alexa-modelo?idioma=${idioma.value}`; } }, 'Bajar modelo de Alexa');
  const list = el('div', { class: 'voz-historial' });
  const ver = el('button', { onclick: async () => {
    const rows = await fetch('/api/admin/voz').then((r) => (r.ok ? r.json() : [])).catch(() => []);
    if (!rows.length) { list.replaceChildren(el('p', { class: 'card-sub' }, 'Todavía no hay nada.')); return; }
    list.replaceChildren(...rows.slice(0, 40).map((x) => el('p', { class: 'card-sub' },
      `${new Date(x.at).toLocaleString('es-CR', { dateStyle: 'short', timeStyle: 'short' })} · `,
      el('strong', {}, x.event === 'fallo' ? 'No pudo sonar' : x.event === 'no entendió' ? 'No entendió la frase' : `«${x.heard || ''}»`),
      ` → ${x.error || x.result || ''}`)));
  } }, 'Lo que oyó Alexa');
  return [
    el('h3', {}, 'Que Alexa entienda mejor (administrador)'),
    el('p', { class: 'card-sub' }, 'El modelo trae los artistas, álbumes y canciones de tu biblioteca. Pégalo en la consola de Alexa ' +
      '(Build → Interaction Model → JSON Editor), toca Save y Build. Repítelo cuando agregues mucha música.'),
    el('div', { class: 'toolbar' }, idioma, bajar, ver), list,
  ];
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
        el('div', { class: 'card-sub' }, [u.isAdmin ? 'Administrador' : u.kids ? KIDS_LABEL[u.kids] : 'Usuario', u.hasPin ? 'con PIN' : 'sin PIN', themeName(u.theme), u.email || 'sin correo'].join(' · '))),
      kidsSelect(u, (k) => call('PUT', `/api/admin/users/${u.id}`, { kids: k })),
      el('button', { onclick: () => pickPhoto(async (f) => { try { await uploadAvatar(f, `/api/admin/users/${u.id}/avatar`); } catch (e) { alert(e.message); } load(); }) }, 'Foto'),
      el('button', { onclick: () => { const v = prompt(`PIN nuevo para ${u.name}${u.isAdmin ? '' : ' (vacío = sin PIN)'}:`); if (v !== null) call('PUT', `/api/admin/users/${u.id}`, { pin: v }); } }, 'PIN'),
      el('button', { onclick: () => { const v = prompt(`Correo de ${u.name} para recuperar la contraseña (vacío = sin correo):`, u.email || ''); if (v !== null) call('PUT', `/api/admin/users/${u.id}`, { email: v.trim() }); } }, 'Correo'),
      el('button', { onclick: () => call('PUT', `/api/admin/users/${u.id}`, { isAdmin: !u.isAdmin }) }, u.isAdmin ? 'Quitar admin' : 'Hacer admin'),
      u.id === state.me.id ? null : el('button', { onclick: () => { if (confirm(`¿Eliminar a ${u.name}? Se borra su progreso.`)) call('DELETE', `/api/admin/users/${u.id}`); } }, 'Eliminar')));
  }
  const name = el('input', { type: 'text', placeholder: 'Nombre' });
  const pin = el('input', { type: 'password', inputmode: 'numeric', placeholder: 'PIN (opcional, mínimo 4 números; 6 si es administrador)' });
  const isAdmin = el('input', { type: 'checkbox' });
  const kids = kidsSelect({ kids: 0 }, () => { if (Number(kids.value)) isAdmin.checked = false; });
  const email = el('input', { type: 'email', placeholder: 'Correo (opcional, para recuperar la contraseña)' });
  email.style.width = '100%';
  const form = el('form', { class: 'form' }, el('h3', {}, 'Agregar usuario'),
    el('label', {}, 'Nombre'), name, el('label', {}, 'PIN'), pin, el('label', {}, 'Correo'), email,
    el('label', { class: 'check' }, isAdmin, ' Administrador'),
    el('label', {}, 'Perfil infantil (solo ve películas y series para esa edad)'), kids,
    el('div', { class: 'toolbar' }, el('button', { class: 'primary', type: 'submit' }, 'Agregar')));
  pin.style.width = '100%';
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    call('POST', '/api/admin/users', { name: name.value, pin: pin.value, isAdmin: isAdmin.checked && !Number(kids.value), email: email.value.trim(), kids: Number(kids.value) });
  });
  section.append(form);
  main.append(section);
}

// ---------- Bibliotecas ----------
const TYPE_OPTIONS = [['movies', 'Películas'], ['shows', 'Series'], ['music', 'Música'], ['audiobooks', 'Audiolibros'], ['photos', 'Fotos familiares']];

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
    data.libraries.some((l) => l.type === 'music') ? el('button', { title: 'FLAC falsos, archivos dañados, calidad por artista, álbumes incompletos y espacio', onclick: () => { location.hash = '#/estadisticas'; } }, 'Análisis y estadísticas de música') : null,
    el('button', { title: 'Procesador, memoria, discos y lo que TicoVibes hace en segundo plano', onclick: () => { location.hash = '#/recursos'; } }, 'Recursos del server'),
    el('button', { title: 'Copia de la configuración, usuarios y progreso cada noche', onclick: () => { location.hash = '#/respaldos'; } }, 'Respaldos'),
    el('button', { title: 'Quién está viendo ahora, reportes de problemas, límites por persona, aparatos, historial y correo semanal', onclick: () => { location.hash = '#/control'; } }, 'Panel de control'),
    el('button', { title: 'Guía de programación, canales 24/7, grabaciones, filas de Inicio y Trakt', onclick: () => { location.hash = '#/envivo-admin'; } }, 'TV, canales y filas de Inicio'),
    el('button', { title: 'Buscar por frases y por significado, subtítulos con IA, canciones parecidas y playlists por descripción', onclick: () => { location.hash = '#/ia'; } }, 'Inteligencia artificial'),
    el('button', { title: 'Proveedor de IA, voz del locutor, caras, fotos, traducir subtítulos, capítulos y mejorar imagen', onclick: () => { location.hash = '#/ia-servicios'; } }, 'Extras con IA'),
    el('span', { class: 'scan-status' }, statusText)));
  if (data.relocation) main.append(relocationNotice(data.relocation));
  if (data.vigilar && data.vigilar.active && data.libraries.length) {
    const last = data.vigilar.lastAuto;
    main.append(el('p', { class: 'card-sub' },
      'Lo nuevo entra solo: cuando copias, borras o renombras algo en estas carpetas, TicoVibes escanea esa biblioteca ',
      'unos minutos después (cuando termina de copiarse). El botón Escanear sigue sirviendo para hacerlo ya.',
      last ? ` Último escaneo automático: ${last.library}, ${new Date(last.at).toLocaleString('es-CR')}.` : ''));
  }

  const grid = el('div', { class: 'libs' });
  for (const lib of data.libraries) {
    const what = lib.type === 'shows' ? `${lib.shows} series · ${lib.count} episodios`
      : lib.type === 'music' ? `${lib.count} canciones` : lib.type === 'audiobooks' ? `${lib.count} audiolibros` : lib.type === 'photos' ? 'Se ven en Biblioteca → Fotos' : `${lib.count} películas`;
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
  renderMailSettings(main, data.mail || {});
  renderAppLogs(main);
  renderApnsSettings(main);
  renderIdentifySettings(main);
  renderChartSettings(main);
  const optimizing = renderOptimize(main);

  // Mientras escanea o convierte, el avance se actualiza solo (ver poll()).
  if ((scanning || optimizing) && !pollTimer) schedulePoll();
}

// ---------- Análisis del audio y estadísticas de la música (solo administrador) ----------
const QUALITY = [
  ['atmos', 'Dolby Atmos', '#8e7cff'], ['hires', 'Hi-Res', '#3fb950'], ['cd', 'Calidad CD', '#58a6ff'],
  ['perdida', 'Con pérdida (MP3/AAC)', '#d29922'], ['falso', 'FLAC falso', '#f85149'], ['desconocida', 'Sin datos', '#6e7681'],
];
function fmtBytes(b) {
  if (b == null) return '—';
  const gb = b / 1e9;
  return gb >= 1000 ? `${(gb / 1000).toFixed(2)} TB` : gb >= 10 ? `${Math.round(gb)} GB` : `${gb.toFixed(1)} GB`;
}
function fmtHours(s) {
  const h = Math.round((s || 0) / 3600);
  return h >= 48 ? `${Math.round(h / 24)} días de música` : `${h} horas de música`;
}
function fmtEta(s) {
  if (s == null) return '';
  if (s < 90) return 'menos de 2 minutos';
  const m = Math.round(s / 60);
  return m < 90 ? `unos ${m} minutos` : `unas ${Math.round(m / 60)} horas`;
}
function fmtDays(d) {
  if (d == null) return '';
  if (d > 730) return 'más de 2 años';
  if (d > 60) return `unos ${Math.round(d / 30)} meses`;
  return `unos ${d} días`;
}
function qualityBar(q, total) {
  const bar = el('div', { class: 'qbar' });
  for (const [k, label, color] of QUALITY) {
    if (!q[k]) continue;
    bar.append(el('i', { style: `width:${(100 * q[k]) / total}%;background:${color}`, title: `${label}: ${q[k]}` }));
  }
  return bar;
}
function qualityText(q) {
  return QUALITY.filter(([k]) => q[k]).map(([k, label]) => `${q[k]} ${label}`).join(' · ');
}
function songIssueList(rows, emptyText) {
  if (!rows.length) return el('p', { class: 'card-sub' }, emptyText);
  const list = el('div', { class: 'issue-list' });
  for (const r of rows.slice(0, 300)) {
    const it = state.byId.get(r.id);
    list.append(el('div', { class: 'issue' },
      el('div', { class: 'issue-main' }, el('strong', {}, r.title), el('span', { class: 'card-sub' }, ` · ${r.artist}${r.album ? ` — ${r.album}` : ''}`),
        el('div', { class: 'card-sub' }, r.why || '')),
      it ? el('button', { title: 'Escuchar', onclick: () => playItem(it, [it]) }, '▶') : null,
      it ? el('button', { title: 'Abrir el álbum', onclick: () => { location.hash = `#/musica/album/${encodeURIComponent(albumKeyOf(it))}`; } }, 'Álbum') : null));
  }
  if (rows.length > 300) list.append(el('p', { class: 'card-sub' }, `…y ${rows.length - 300} más.`));
  return list;
}
function issueGroup(title, rows, emptyText, open = false) {
  return el('details', { class: 'issue-group', open: open && rows.length ? true : null },
    el('summary', {}, el('strong', {}, title), el('span', { class: 'count' + (rows.length ? ' bad' : '') }, String(rows.length))),
    songIssueList(rows, emptyText));
}

// Mientras analiza, el avance se actualiza en su lugar; al terminar se redibuja la pantalla.
let audioWatch = null;
function watchAudioStatus() {
  clearTimeout(audioWatch);
  audioWatch = setTimeout(async () => {
    if (route().view !== 'estadisticas') return;
    const d = await fetch('/api/admin/audio').then((r) => r.json()).catch(() => null);
    const span = document.querySelector('.audio-status');
    if (!d || !span) return watchAudioStatus();
    const s = d.status;
    if (!s.running) { if (!isInteracting()) render(); return; }
    span.textContent = s.waiting ? 'Esperando su turno: sigue solo cuando se pueda.'
      : `Analizando ${s.done + 1} de ${s.total}${s.current ? `: ${s.current}` : ''}${s.etaSeconds ? ` · faltan ${fmtEta(s.etaSeconds)}` : ''}`;
    watchAudioStatus();
  }, 5000);
}

// ---------- Recursos del server (solo admin) ----------
// Se actualiza en su lugar cada 5 segundos mientras la pantalla está abierta (sin redibujar todo).
let recursosTimer = null;
function meter(pct, warn = 80) {
  const v = Math.max(0, Math.min(100, Math.round(pct || 0)));
  return el('div', { class: 'meter' + (v >= warn ? ' hot' : '') }, el('div', { class: 'meter-fill', style: `width:${v}%` }));
}
function recursosBody(d) {
  const frag = document.createDocumentFragment();
  const usedMem = d.memory.total - d.memory.free;
  const cpuNow = d.cpu.now == null ? 'midiendo…' : `${d.cpu.now} %`;
  const avg = d.cpu.history.length ? Math.round(d.cpu.history.reduce((a, b) => a + b, 0) / d.cpu.history.length) : null;
  const hours = Math.floor(d.uptime / 3600);
  frag.append(el('div', { class: 'res-grid' },
    el('div', { class: 'lib' }, el('h3', {}, 'Procesador'), el('div', { class: 'card-sub' }, d.cpu.model.trim(), ` · ${d.cpu.threads} hilos`),
      meter(d.cpu.now), el('div', { class: 'res-num' }, cpuNow, avg != null ? el('span', { class: 'card-sub' }, ` · promedio de los últimos minutos ${avg} %`) : null)),
    el('div', { class: 'lib' }, el('h3', {}, 'Memoria'), el('div', { class: 'card-sub' }, `${fmtBytes(d.memory.total)} en total · TicoVibes usa ${Math.round(d.memory.ticovibes / 1e6)} MB`),
      meter((usedMem / d.memory.total) * 100, 90), el('div', { class: 'res-num' }, `${fmtBytes(usedMem)} en uso · ${fmtBytes(d.memory.free)} libres`)),
    el('div', { class: 'lib' }, el('h3', {}, 'Ahora mismo'),
      el('div', { class: 'card-sub' }, `Encendido hace ${hours >= 1 ? `${hours} h` : `${Math.round(d.uptime / 60)} min`}${d.now.encoder ? ` · convierte con ${d.now.encoder}` : ''}`),
      el('div', { class: 'res-num' }, d.now.converting ? `Convirtiendo ${d.now.converting} video${d.now.converting > 1 ? 's' : ''} en vivo`
        : d.now.watching ? 'Alguien está viendo video' : d.now.streams ? `${d.now.streams} reproducción${d.now.streams > 1 ? 'es' : ''} abierta${d.now.streams > 1 ? 's' : ''}` : 'Nadie está viendo nada'))));

  frag.append(el('h3', { class: 'row-title' }, 'Discos'));
  frag.append(el('div', { class: 'res-grid' }, ...d.disks.map((k) => el('div', { class: 'lib' + (k.lowSpace ? ' res-warn' : '') },
    el('h3', {}, k.label), el('div', { class: 'card-sub' }, k.uses.join(' · ')),
    meter(((k.total - k.free) / k.total) * 100, 95),
    el('div', { class: 'res-num' }, `${fmtBytes(k.free)} libres de ${fmtBytes(k.total)}`),
    k.lowSpace ? el('div', { class: 'error' }, 'Casi lleno: un SSD casi lleno se pone más lento y las descargas pueden fallar.') : null))));
  frag.append(saludBody(d.salud));

  const f = d.fondo;
  const why = f.paused ? 'En pausa: no se hace nada de fondo hasta que lo reanudes.'
    : f.holder ? null
    : f.waiting ? `Esperando: ${f.waiting}. Sigue solo cuando termine.`
    : d.jobs.some((j) => !j.urgent && j.pending) ? 'Libre: lo pendiente sigue en unos segundos.' : 'Nada pendiente.';
  frag.append(el('h3', { class: 'row-title' }, 'Trabajos de fondo'));
  frag.append(el('p', { class: 'card-sub' }, 'Lo que nadie está esperando va de uno en uno, con prioridad baja, y se detiene mientras alguien ve una película o se convierte un video. ',
    'Lo que alguien pidió (karaoke, versiones livianas, descargas) no espera turno.'));
  frag.append(el('div', { class: 'toolbar' },
    el('button', { onclick: async () => {
      await fetch('/api/admin/recursos', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ paused: !f.paused }) });
      refreshRecursos(true);
    } }, f.paused ? 'Reanudar trabajos de fondo' : 'Pausar trabajos de fondo'),
    why ? el('span', { class: 'card-sub' }, why) : null));
  const rows = el('div', { class: 'res-jobs' });
  for (const j of d.jobs) {
    const active = j.current && (j.urgent || f.holder === j.key);
    const state = active ? `Ahora: ${j.current}${j.sheet ? ` (hoja ${j.sheet})` : ''}` : j.pending ? `${j.pending} en espera` : 'Al día';
    rows.append(el('div', { class: 'res-job' + (active ? ' on' : '') }, el('strong', {}, j.name), el('span', { class: 'card-sub' }, state)));
  }
  frag.append(rows);
  return frag;
}
// Salud de los discos (src/discos.js). Nunca dice «sano»: dice lo que el disco o Windows reportan, o que no se sabe.
function saludBody(s) {
  const box = document.createDocumentFragment();
  box.append(el('h3', { class: 'row-title' }, 'Salud de los discos'));
  if (!s) return box;
  const when = s.at ? `Revisado ${new Date(s.at).toLocaleString('es-CR', { hour: 'numeric', minute: '2-digit', day: 'numeric', month: 'short' })}` : 'Todavía no se ha revisado.';
  const mailTxt = !s.mail.configured ? 'Avisos por correo apagados: falta configurar el correo (Resend) en ⚙ Bibliotecas.'
    : !s.mail.recipients ? 'Avisos por correo: ningún administrador tiene correo en su perfil.'
    : `Si un disco se llena o reporta fallas, se avisa por correo a ${s.mail.recipients === 1 ? 'el administrador' : `${s.mail.recipients} administradores`}.`;
  box.append(el('p', { class: 'card-sub' }, 'TicoVibes solo lee el estado que reportan los discos y Windows; no escribe ni toca nada en ellos. Revisa cada hora. ', mailTxt));
  const btn = el('button', { onclick: async () => {
    btn.disabled = true; btn.textContent = 'Revisando…';
    await fetch('/api/admin/discos/revisar', { method: 'POST' }).catch(() => null);
    refreshRecursos(true);
  } }, 'Revisar ahora');
  box.append(el('div', { class: 'toolbar' }, btn, el('span', { class: 'card-sub' }, when)));
  if (s.problems.length) {
    box.append(el('div', { class: 'lib res-warn salud-alertas' }, ...s.problems.map((p) => el('div', { class: p.level === 'falla' ? 'error' : 'salud-aviso' },
      `${p.level === 'falla' ? '🔴' : '🟡'} ${p.disk} · ${p.text}`))));
  }
  if (s.unsupported) { box.append(el('p', { class: 'card-sub' }, 'La salud SMART solo se puede leer cuando TicoVibes corre en Windows.')); return box; }
  if (s.error) box.append(el('p', { class: 'error' }, s.error));
  if (!s.disks.length) return box;
  const fmtH = (h) => (h >= 24 * 365 ? `${(h / (24 * 365)).toFixed(1).replace('.', ',')} años encendido` : `${Math.round(h / 24)} días encendido`);
  box.append(el('div', { class: 'res-grid' }, ...s.disks.map((k) => {
    const sm = k.smart || {};
    const bad = k.problems.some((p) => p.level === 'falla');
    const where = k.letters.length ? k.letters.join(' ') : k.guess ? `Probablemente ${k.guess} (por el tamaño; Windows no le da letra, así salen los discos que lee Hashido)` : 'Sin letra en Windows (así salen los discos que lee Hashido, como el SSD Mac)';
    const facts = [];
    if (k.windows.health) facts.push(`Windows: ${({ Healthy: 'sin problemas reportados', Warning: 'advertencia', Unhealthy: 'dañado' })[k.windows.health] || k.windows.health}`);
    if (sm.passed === true) facts.push('SMART: el disco no reporta fallas');
    if (sm.passed === false) facts.push('SMART: el disco avisa que puede fallar');
    const temp = sm.temp ?? k.temp; if (temp) facts.push(`${temp} °C`);
    const wear = sm.wear ?? k.wear; if (wear != null) facts.push(`gastado ${wear} %`);
    const hours = sm.hours ?? k.hours; if (hours) facts.push(fmtH(hours));
    const state = k.problems.length ? null
      : sm.standby ? 'Estaba dormido: no se despertó para leerlo. Se lee en la próxima revisión en que esté activo.'
      : !k.known ? `Windows no da la salud de este disco${/usb/i.test(k.bus) ? ' (pasa mucho con discos por USB)' : ''}. No se sabe si tiene fallas.${s.smartctl ? '' : ' Con smartmontools instalado se puede leer más (ver docs/salud-discos.md).'}`
      : !(sm.passed != null || temp || wear != null || k.readErr != null) ? `Windows no reporta problemas, pero solo ve lo básico de este disco${/usb/i.test(k.bus) ? ' (va por USB)' : ''}: no se puede saber de verdad si tiene fallas.${s.smartctl ? '' : ' Con smartmontools instalado se lee SMART completo (ver docs/salud-discos.md).'}`
      : 'Sin fallas reportadas. Esto no garantiza que el disco no pueda fallar: ten copia de lo importante.';
    return el('div', { class: 'lib' + (bad ? ' res-warn' : '') },
      el('h3', {}, k.name), el('div', { class: 'card-sub' }, [where, k.bus, k.media, k.size ? fmtBytes(k.size) : ''].filter(Boolean).join(' · ')),
      facts.length ? el('div', { class: 'res-num' }, facts.join(' · ')) : null,
      ...k.problems.map((p) => el('div', { class: p.level === 'falla' ? 'error' : 'salud-aviso' }, p.text)),
      state ? el('div', { class: 'card-sub' }, state) : null);
  })));
  return box;
}
async function refreshRecursos(force = false) {
  clearTimeout(recursosTimer);
  if (route().view !== 'recursos') return;
  const d = await fetch('/api/admin/recursos').then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const box = document.querySelector('.recursos');
  if (!box || route().view !== 'recursos') return;
  if (d && (force || !isInteracting())) box.replaceChildren(recursosBody(d));
  else if (!d && force) box.replaceChildren(el('p', { class: 'error' }, 'No pude leer los recursos del server.'));
  recursosTimer = setTimeout(refreshRecursos, 5000);
}
function renderRecursos(main) {
  main.append(el('h2', { class: 'row-title' }, 'Recursos del server'), el('div', { class: 'recursos' }, el('p', { class: 'card-sub' }, 'Cargando…')));
  refreshRecursos(true);
}

// ---------- Respaldos (solo admin) ----------
// Un .zip por noche con la configuración, los usuarios, el progreso y las playlists (src/respaldo.js).
const fmtSmall = (b) => (b < 1e6 ? `${Math.max(1, Math.round(b / 1024))} KB` : b < 1e9 ? `${(b / 1e6).toFixed(1)} MB` : fmtBytes(b));
function respaldosBody(d, box) {
  const frag = document.createDocumentFragment();
  const s = d.settings;
  const when = (t) => new Date(t).toLocaleString('es-CR', { dateStyle: 'medium', timeStyle: 'short' });
  const last = d.last;
  const msg = el('span', { class: 'card-sub' });
  const reload = async (r) => {
    const j = await r.json().catch(() => ({}));
    if (j.settings) box.replaceChildren(respaldosBody(j, box));
    if (j.error) box.prepend(el('p', { class: 'error' }, j.error));
  };
  frag.append(el('div', { class: 'res-grid' },
    el('div', { class: 'lib' + (last && !last.ok ? ' res-warn' : '') }, el('h3', {}, 'Último respaldo'),
      ...(!last ? [el('div', { class: 'res-num' }, 'Todavía no hay ninguno')]
        : last.ok ? [el('div', { class: 'res-num' }, when(last.at)), el('div', { class: 'card-sub' }, `${last.count} archivos · ${fmtSmall(last.size)}`)]
        : [el('div', { class: 'res-num' }, `Falló el ${when(last.at)}`), el('div', { class: 'error' }, last.error),
          d.lastOk ? el('div', { class: 'card-sub' }, `El último bueno es del ${when(d.lastOk.at)}.`) : null])),
    el('div', { class: 'lib' }, el('h3', {}, 'Cuándo'),
      el('div', { class: 'res-num' }, s.enabled ? `Todas las noches a las ${s.hour}:00` : 'Apagado'),
      el('div', { class: 'card-sub' }, `Guarda los últimos ${s.keep}. Si el server estaba apagado a esa hora, lo hace al encender.`))));
  frag.append(el('div', { class: 'toolbar' },
    el('button', { class: 'primary', disabled: d.running, onclick: async (e) => {
      e.target.disabled = true; msg.textContent = 'Respaldando…';
      await reload(await fetch('/api/admin/respaldos/ahora', { method: 'POST' }));
    } }, d.running ? 'Respaldando…' : 'Respaldar ahora'), msg));

  frag.append(el('h3', { class: 'row-title' }, 'Respaldos guardados'));
  if (!d.files.length) frag.append(el('p', { class: 'card-sub' }, `No hay respaldos en ${s.folder}.`));
  else frag.append(el('div', { class: 'res-jobs' }, ...d.files.map((f) => el('div', { class: 'res-job' },
    el('strong', {}, f.day), el('span', { class: 'card-sub' }, fmtSmall(f.size), ' · ',
      el('a', { href: `/api/admin/respaldos/${f.name}`, download: f.name }, 'Bajar'))))));

  const folder = el('input', { type: 'text', value: s.folder, style: 'width:100%' });
  const keep = el('input', { type: 'number', min: 1, max: 365, value: s.keep, style: 'width:6em' });
  const hour = el('input', { type: 'number', min: 0, max: 23, value: s.hour, style: 'width:5em' });
  const on = el('input', { type: 'checkbox' }); on.checked = s.enabled;
  frag.append(el('h3', { class: 'row-title' }, 'Ajustes'),
    el('div', { class: 'lib' },
      el('label', {}, 'Carpeta donde se guardan', folder),
      el('div', { class: 'toolbar' },
        el('label', {}, 'Guardar los últimos ', keep, ' días'),
        el('label', {}, 'Hora ', hour, ' (0 a 23)'),
        el('label', {}, on, ' Respaldar cada noche'),
        el('button', { onclick: async () => {
          await reload(await fetch('/api/admin/respaldos', { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ folder: folder.value, keep: Number(keep.value), hour: Number(hour.value), enabled: on.checked }) }));
        } }, 'Guardar'))));

  frag.append(el('h3', { class: 'row-title' }, 'Subirlos a Google Drive'),
    el('p', { class: 'card-sub' }, 'En el server, abre Google Drive para computadoras → ⚙ Preferencias → Mi computadora → Agregar carpeta, ',
      'elige ', el('strong', {}, s.folder), ' y marca «Sincronizar con Google Drive». Cada respaldo nuevo se sube solo, y los viejos que se borran aquí se van a la papelera de Drive. ',
      'Los respaldos llevan las claves que pusiste en TicoVibes (TMDB, correo, Shazam): no compartas esa carpeta.'),
    el('h3', { class: 'row-title' }, 'Cómo restaurar'),
    el('p', { class: 'card-sub' }, 'En el server, PowerShell como administrador: ',
      el('code', {}, 'irm https://raw.githubusercontent.com/elperezosodigital/Streaming/main/scripts/windows/restaurar-respaldo.ps1 | iex'),
      '. Detiene TicoVibes, guarda lo de ahora en una carpeta aparte, pone el respaldo más nuevo y vuelve a arrancar. ',
      'Las carátulas, miniaturas y demás se rehacen solas.'));
  return frag;
}
async function renderRespaldos(main) {
  const box = el('div', { class: 'recursos' }, el('p', { class: 'card-sub' }, 'Cargando…'));
  main.append(el('h2', { class: 'row-title' }, 'Respaldos'), box);
  const r = await fetch('/api/admin/respaldos').catch(() => null);
  if (route().view !== 'respaldos') return;
  const d = r && r.ok ? await r.json() : null;
  box.replaceChildren(d ? respaldosBody(d, box) : el('p', { class: 'error' }, 'No pude leer los respaldos.'));
}

async function renderStats(main) {
  const get = (u) => fetch(u).then(async (r) => (r.ok ? r.json() : { error: (await r.json().catch(() => ({}))).error || `Error ${r.status}` })).catch(() => ({ error: 'Sin conexión' }));
  main.append(el('h2', { class: 'row-title' }, 'Análisis y estadísticas de la música'), el('p', { class: 'card-sub' }, 'Cargando…'));
  const [audioData, stats, listasData] = await Promise.all([get('/api/admin/audio'), get('/api/admin/music/stats'), get('/api/admin/listas/stats')]);
  if (route().view !== 'estadisticas') return;
  main.replaceChildren(el('h2', { class: 'row-title' }, 'Análisis y estadísticas de la música'));
  if (audioData.error) { main.append(el('p', { class: 'error' }, audioData.error)); return; }

  // ----- Análisis del audio -----
  const st = audioData.status; const rep = audioData.report;
  const statusText = !audioData.ffmpeg ? 'Necesita ffmpeg instalado en el servidor.'
    : st.paused ? `En pausa. Analizadas ${rep.analyzed} de ${rep.songs} canciones.`
    : st.waiting ? `Esperando su turno (se está viendo o convirtiendo un video, u otro trabajo de fondo va primero). Sigue solo (${rep.analyzed} de ${rep.songs}).`
    : st.running ? `Analizando ${st.done + 1} de ${st.total}${st.current ? `: ${st.current}` : ''}${st.etaSeconds ? ` · faltan ${fmtEta(st.etaSeconds)}` : ''}`
    : rep.analyzed === rep.songs ? `Listo: las ${rep.songs} canciones están analizadas.` : `Analizadas ${rep.analyzed} de ${rep.songs} canciones.`;
  main.append(el('p', { class: 'card-sub' },
    'TicoVibes escucha cada canción en segundo plano, una a la vez y con prioridad baja, y se detiene mientras convierte un video o alguien ve una película. ',
    'Revisa si los FLAC son de verdad, si hay archivos dañados, mide el volumen para igualarlo, y calcula BPM y tono (aproximados).'));
  main.append(el('div', { class: 'toolbar' },
    audioData.ffmpeg ? el('button', { onclick: async () => {
      await fetch('/api/admin/audio/pause', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ paused: !st.paused }) });
      render();
    } }, st.paused ? 'Seguir analizando' : 'Pausar') : null,
    audioData.ffmpeg ? el('button', { title: 'Por ejemplo, después de reemplazar muchos archivos', onclick: async (e) => {
      if (e.target.dataset.sure !== '1') { e.target.dataset.sure = '1'; e.target.textContent = '¿Seguro? Toca otra vez'; return; }
      await fetch('/api/admin/audio/reanalyze', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ all: true }) });
      render();
    } }, 'Volver a analizar todo') : null,
    el('span', { class: 'scan-status audio-status' }, statusText)));
  if (st.running && !st.paused) watchAudioStatus(rep.analyzed);
  if (st.acoustidError) main.append(el('p', { class: 'error' }, `AcoustID: ${st.acoustidError}`));

  main.append(issueGroup('FLAC falsos', rep.fakes, 'Ninguno. Todos los FLAC analizados llegan a las frecuencias altas.', true));
  main.append(issueGroup('FLAC sospechosos', rep.suspects, 'Ninguno.'));
  main.append(el('p', { class: 'card-sub hint' }, 'Un FLAC falso es un MP3 o AAC convertido a FLAC: pesa como FLAC pero suena como MP3, y se nota porque el sonido se corta de golpe arriba de los 16-20 kHz. ',
    '"Sospechoso" puede ser un MP3 de 320 kbps o una grabación vieja: conviene escucharlo o buscar otra copia.'));
  main.append(issueGroup('Archivos dañados', rep.damaged, 'Ninguno: todo se decodifica completo y sin errores.', true));
  main.append(issueGroup('Silencios a mitad de la canción', rep.gaps, 'Ninguno.'));
  if (rep.acoustidChecked || audioData.acoustid.enabled) {
    main.append(issueGroup('No coincide con AcoustID', rep.acoustid, `Todo coincide (${rep.acoustidChecked} canciones confirmadas).`, true));
  }
  main.append(el('p', { class: 'card-sub hint' },
    `Igualar volumen: cada canción se mide (EBU R128) y el reproductor baja las que suenan muy fuerte hasta ${rep.targetLufs} LUFS, para que todas suenen parecido seguidas. `,
    'Cada quien lo apaga o prende en su perfil. BPM y tono salen en las listas de canciones (el número tipo 8A es el código Camelot: tonos con el mismo número o vecinos mezclan bien).'));
  main.append(acoustidForm(audioData.acoustid));

  // ----- Biblioteca -----
  if (stats.error) { main.append(el('p', { class: 'error' }, stats.error)); return; }
  const t = stats.totals;
  main.append(el('h2', { class: 'row-title' }, 'Tu biblioteca de música'));
  main.append(el('div', { class: 'libs' },
    el('div', { class: 'lib' }, el('h3', {}, `${t.songs.toLocaleString('es-CR')} canciones`), el('div', { class: 'card-sub' }, `${fmtBytes(t.bytes)} · ${fmtHours(t.seconds)}`)),
    el('div', { class: 'lib' }, el('h3', {}, `${stats.artists.length.toLocaleString('es-CR')} artistas`), el('div', { class: 'card-sub' }, `${stats.incomplete.length} álbumes incompletos`)),
    el('div', { class: 'lib' }, el('h3', {}, 'Calidad'), qualityBar(t.quality, t.songs || 1), el('div', { class: 'card-sub' }, qualityText(t.quality)))));
  if (rep.analyzed < rep.songs) main.append(el('p', { class: 'card-sub hint' }, 'Hi-Res y FLAC falsos se conocen a medida que avanza el análisis.'));

  // Por artista, con buscador y orden.
  main.append(el('h2', { class: 'row-title' }, 'Por artista'));
  const filter = el('input', { type: 'search', placeholder: 'Buscar artista', class: 'stats-filter' });
  const sortSel = el('select', {}, el('option', { value: 'songs' }, 'Más canciones'), el('option', { value: 'bytes' }, 'Más GB'),
    el('option', { value: 'name' }, 'Nombre'), el('option', { value: 'lossy' }, 'Más MP3 o falsos'), el('option', { value: 'incomplete' }, 'Álbumes incompletos'));
  const table = el('div', { class: 'artist-table' });
  const draw = () => {
    const q = filter.value.trim().toLowerCase();
    const bad = (a) => (a.quality.perdida || 0) + (a.quality.falso || 0);
    const rows = stats.artists.filter((a) => !q || a.name.toLowerCase().includes(q)).sort((a, b) => (
      sortSel.value === 'bytes' ? b.bytes - a.bytes : sortSel.value === 'name' ? a.name.localeCompare(b.name, 'es')
        : sortSel.value === 'lossy' ? bad(b) - bad(a) : sortSel.value === 'incomplete' ? b.incomplete - a.incomplete : b.songs - a.songs));
    table.replaceChildren(el('div', { class: 'artist-row head' }, el('span', {}, 'Artista'), el('span', {}, 'Canciones'), el('span', {}, 'Tamaño'), el('span', {}, 'Calidad')),
      ...rows.slice(0, 400).map((a) => el('div', { class: 'artist-row' },
        el('span', { class: 'name' }, el('a', { href: `#/musica/artista/${encodeURIComponent(a.name)}` }, a.name),
          a.incomplete ? el('span', { class: 'card-sub' }, ` · ${a.incomplete} incompleto${a.incomplete === 1 ? '' : 's'}`) : null),
        el('span', {}, String(a.songs)), el('span', {}, fmtBytes(a.bytes)),
        el('span', { title: qualityText(a.quality) }, qualityBar(a.quality, a.songs)))));
    if (rows.length > 400) table.append(el('p', { class: 'card-sub' }, `…y ${rows.length - 400} más. Usa el buscador.`));
  };
  filter.addEventListener('input', draw); sortSel.addEventListener('change', draw);
  main.append(el('div', { class: 'toolbar' }, filter, sortSel), table);
  draw();

  // Álbumes incompletos.
  main.append(el('h2', { class: 'row-title' }, `Álbumes incompletos (${stats.incomplete.length})`));
  if (!stats.incomplete.length) main.append(el('p', { class: 'card-sub' }, 'Ninguno: no faltan pistas según los números y las etiquetas.'));
  else {
    const list = el('div', { class: 'issue-list' });
    for (const al of stats.incomplete.slice(0, 300)) {
      const it = state.byId.get(al.ids[0]);
      const miss = al.missingCount ? `faltan ${al.missingCount === 1 ? 'la pista' : 'las pistas'} ${al.missing.join(', ')}${al.missingCount > al.missing.length ? '…' : ''}` : '';
      list.append(el('div', { class: 'issue' },
        el('div', { class: 'issue-main' }, el('strong', {}, al.album), el('span', { class: 'card-sub' }, ` · ${al.artist}`),
          el('div', { class: 'card-sub' }, `Tiene ${al.have} de ${al.expected}${miss ? `: ${miss}` : ''}${al.missingDiscs ? ` · faltan ${al.missingDiscs} disco${al.missingDiscs === 1 ? '' : 's'}` : ''}`)),
        it ? el('button', { onclick: () => { location.hash = `#/musica/album/${encodeURIComponent(albumKeyOf(it))}`; } }, 'Álbum') : null));
    }
    main.append(list);
  }
  main.append(el('p', { class: 'card-sub hint' }, 'Se sabe por el número de cada pista (si hay 1, 2 y 4, falta la 3) y por el total que traen las etiquetas (como "3/12"). Las pistas que faltan al final solo se ven si la etiqueta trae el total.'));

  // Espacio.
  main.append(el('h2', { class: 'row-title' }, 'Espacio en los discos'));
  const disks = el('div', { class: 'libs' });
  for (const v of stats.space.volumes) {
    const pct = v.total ? Math.round((100 * v.used) / v.total) : 0;
    const what = [['music', 'música'], ['movies', 'películas'], ['shows', 'series']].filter(([k]) => v.bytes[k]).map(([k, l]) => `${fmtBytes(v.bytes[k])} de ${l}`).join(' · ');
    const rate = v.measuredDays < 2 ? 'El ritmo de llenado se calcula con una medición por día: vuelve en unos días.'
      : v.perDay > 1e8 ? `Se llena unos ${fmtBytes(v.perDay * 7)} por semana: se llena en ${fmtDays(v.daysLeft)}.`
      : v.perDay < -1e8 ? `Se está liberando espacio (${fmtBytes(-v.perDay * 7)} por semana).` : 'Casi no ha cambiado en las últimas semanas.';
    disks.append(el('div', { class: 'lib' }, el('h3', {}, v.label),
      el('div', { class: 'meter' }, el('i', { style: `width:${pct}%`, class: pct >= 90 ? 'full' : '' })),
      el('div', { class: 'card-sub' }, `Quedan ${fmtBytes(v.free)} libres de ${fmtBytes(v.total)} (${pct}% usado)`),
      what ? el('div', { class: 'card-sub' }, `TicoVibes: ${what}`) : null,
      el('div', { class: 'card-sub' }, rate)));
  }
  main.append(disks);
  const m = stats.space.music;
  if (m.measuredDays >= 2 && m.perDay) main.append(el('p', { class: 'card-sub' }, `La música crece unos ${fmtBytes(Math.max(0, m.perDay) * 30)} por mes.`));

  // TicoVibes Listas.
  main.append(el('h2', { class: 'row-title' }, 'Listas y redes (TicoVibes Listas)'));
  if (listasData.error) main.append(el('p', { class: 'card-sub' }, listasData.error));
  else renderListasStats(main, listasData);
}

function renderListasStats(main, d) {
  const lists = el('div', { class: 'issue-list' });
  for (const l of d.listas || []) {
    const pct = l.total ? Math.round((100 * l.tiene) / l.total) : 0;
    lists.append(el('div', { class: 'issue' }, el('div', { class: 'issue-main' }, el('strong', {}, l.nombre),
      el('div', { class: 'card-sub' }, `Ya tiene ${l.tiene} de ${l.total} (${pct}%)${l.falta ? ` · faltan ${l.falta}` : ''}`),
      el('div', { class: 'meter' }, el('i', { style: `width:${pct}%` })))));
  }
  if (!(d.listas || []).length) lists.append(el('p', { class: 'card-sub' }, 'No hay listas todavía.'));
  main.append(lists);
  main.append(el('h3', {}, 'Qué red trae más canciones'));
  const redes = d.redes || [];
  const max = Math.max(1, ...redes.map((r) => r.canciones));
  if (!redes.length) main.append(el('p', { class: 'card-sub' }, 'Todavía no hay canciones ordenadas desde Listas.'));
  for (const r of redes) {
    main.append(el('div', { class: 'net-row' }, el('span', { class: 'name' }, r.red),
      el('div', { class: 'meter' }, el('i', { style: `width:${(100 * r.canciones) / max}%` })),
      el('span', { class: 'card-sub' }, `${r.canciones} ${r.canciones === 1 ? "canción" : "canciones"} · ${fmtBytes(r.bytes)}${r.ultimos30 ? ` · ${r.ultimos30} este mes` : ''}`)));
  }
  main.append(el('p', { class: 'card-sub hint' }, 'Cuenta las canciones que entraron a la biblioteca con "Ordenar" en TicoVibes Listas, según la carpeta de donde salieron (Soulseek, DC++, torrents, eMule).'));
}

function acoustidForm(a) {
  const key = el('input', { type: 'password', autocomplete: 'off', placeholder: a.keySaved ? 'Clave guardada ✓ (escribe otra para cambiarla)' : 'Pega aquí la clave de tu aplicación de AcoustID' });
  const on = el('input', { type: 'checkbox', checked: a.enabled || !a.keySaved });
  const msg = el('p', { class: 'card-sub' });
  const form = el('form', { class: 'form' },
    el('h3', {}, 'Confirmar que es la canción correcta (AcoustID)'),
    el('p', { class: 'card-sub' }, 'TicoVibes saca la "huella" del sonido de cada canción y la busca en AcoustID: si suena como otra canción, u otra versión (por ejemplo, en vivo), te avisa arriba.'),
    a.tool ? el('p', { class: 'card-sub' }, `Huellas: listo (${a.tool === 'fpcalc' ? 'fpcalc' : 'ffmpeg'}).`)
      : el('p', { class: 'error' }, 'Falta fpcalc en el servidor. La actualización lo instala sola en C:\\TicoVibes\\data\\bin; si no, descárgalo de acoustid.org/chromaprint y pon fpcalc.exe ahí.'),
    el('label', {}, 'Clave de AcoustID (gratis)'), key,
    el('p', { class: 'card-sub' }, 'Cómo obtenerla: entra a ', el('a', { href: 'https://acoustid.org/new-application', target: '_blank', rel: 'noopener' }, 'acoustid.org/new-application'),
      ' (con tu cuenta de MusicBrainz o Google), ponle de nombre TicoVibes y copia la "API key". Pégala solo aquí.'),
    el('label', { class: 'check' }, on, ' Revisar las canciones con AcoustID'),
    msg,
    el('div', { class: 'toolbar' }, el('button', { class: 'primary', type: 'submit' }, 'Guardar')));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = { enabled: on.checked };
    if (key.value.trim()) body.key = key.value.trim();
    const r = await fetch('/api/admin/audio/acoustid', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    msg.textContent = r.ok ? 'Guardado. Las canciones se revisan en segundo plano.' : 'No se pudo guardar.';
    key.value = '';
  });
  return form;
}

// ----- Versiones livianas (1080p preparadas por adelantado) -----
// ----- Metadatos de internet -----
async function refreshMetadata(libraryId, force) {
  await fetch('/api/metadata/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ libraryId, force }) });
  clearTimeout(pollTimer);
  pollTimer = setTimeout(poll, 500);
}

const deeplMsg = (t) => (t.ok ? `✓ DeepL funciona: «Free your mind» → «${t.text}»` : `⚠ ${t.error}`);

function renderMetadataSettings(main, md) {
  main.append(el('h2', { class: 'row-title' }, 'Datos de internet'));
  const key = el('input', { type: 'password', autocomplete: 'off',
    placeholder: md.tmdbConfigured ? 'Clave guardada ✓ (escribe otra para cambiarla)' : 'Pega aquí tu clave de TMDB' });
  const deepl = el('input', { type: 'password', autocomplete: 'off',
    placeholder: md.deeplConfigured ? 'Clave guardada ✓ (escribe otra para cambiarla)' : 'Opcional: pega aquí tu clave de DeepL' });
  const lang = el('select', {}, ...[['es-MX', 'Español (Latinoamérica)'], ['es-ES', 'Español (España)'], ['en-US', 'Inglés']]
    .map(([v, l]) => el('option', { value: v, selected: md.language === v }, l)));
  const music = el('input', { type: 'checkbox', checked: md.musicMetadata });
  // Traducción de letras de canciones: DeepL (la misma clave de arriba) o un LibreTranslate propio.
  const trans = el('select', {}, ...[['auto', 'Automático (DeepL si hay clave; si no, LibreTranslate)'], ['deepl', 'DeepL'], ['libre', 'LibreTranslate'], ['off', 'Apagado']]
    .map(([v, l]) => el('option', { value: v, selected: (md.lyricsTranslatorSetting || 'auto') === v }, l)));
  const libreUrl = el('input', { type: 'url', placeholder: 'Ej.: http://192.168.1.20:5000', value: md.libreUrl || '' });
  const libreKey = el('input', { type: 'password', autocomplete: 'off', placeholder: md.libreKeyConfigured ? 'Clave guardada ✓ (opcional)' : 'Opcional: clave de LibreTranslate' });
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
    el('label', {}, 'Clave de DeepL, para traducir lemas que solo están en inglés (opcional, gratis)'), deepl,
    el('p', { class: 'card-sub' }, 'Cómo obtenerla: crea una cuenta ',
      el('a', { href: 'https://www.deepl.com/pro-api', target: '_blank', rel: 'noopener' }, 'DeepL API Free'),
      ' (500.000 letras al mes sin costo) y copia la clave de la sección "Claves de API". Pégala solo aquí.'),
    el('div', { class: 'toolbar' }, el('button', { type: 'button', onclick: async () => {
      msg.textContent = 'Probando DeepL…';
      const r = await fetch('/api/metadata/deepl-test', { method: 'POST' });
      msg.textContent = deeplMsg(r.ok ? await r.json() : { ok: false, error: 'No se pudo probar' });
    } }, 'Probar DeepL')),
    el('label', {}, 'Traducir letras de canciones con'), trans,
    el('p', { class: 'card-sub' }, `Ahora: ${md.lyricsTranslator === 'deepl' ? 'DeepL' : md.lyricsTranslator === 'libre' ? 'LibreTranslate' : 'apagado'}. Cada letra se traduce una sola vez y queda guardada en el server. `,
      'LibreTranslate es gratis y se puede instalar en la misma compu (', el('a', { href: 'https://github.com/LibreTranslate/LibreTranslate', target: '_blank', rel: 'noopener' }, 'cómo instalarlo'), ').'),
    el('label', {}, 'Dirección de LibreTranslate (opcional)'), libreUrl, libreKey,
    el('label', {}, 'Idioma de los datos'), lang,
    el('label', { class: 'check' }, music, ' Bajar portadas de álbumes de MusicBrainz (no necesita clave)'),
    msg,
    el('div', { class: 'toolbar' },
      el('button', { class: 'primary', type: 'submit' }, 'Guardar y descargar'),
      el('button', { type: 'button', onclick: () => refreshMetadata(null, true) }, 'Volver a descargar todo')));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = { language: lang.value, musicMetadata: music.checked, lyricsTranslator: trans.value, libreUrl: libreUrl.value.trim() };
    if (libreKey.value.trim()) body.libreKey = libreKey.value.trim();
    if (key.value.trim()) body.tmdbKey = key.value.trim();
    if (deepl.value.trim()) body.deeplKey = deepl.value.trim();
    const r = await fetch('/api/metadata', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const saved = r.ok ? await r.json() : {};
    key.value = ''; deepl.value = ''; libreKey.value = '';
    msg.textContent = saved.deeplTest ? deeplMsg(saved.deeplTest) : (r.ok ? '✓ Guardado. Descargando datos…' : '⚠ No se pudo guardar');
    if (saved.deeplConfigured) deepl.placeholder = 'Clave guardada ✓ (escribe otra para cambiarla)';
    refreshMetadata(null, false);
  });
  main.append(form);
}

// Registro de fallas que mandan las apps (Perfil → «Enviar registro» en la tele o el celular).
async function renderAppLogs(main) {
  const box = el('div', {});
  main.append(el('h2', { class: 'row-title' }, 'Registro de fallas de las apps'), box);
  const r = await fetch('/api/admin/applogs');
  const { logs = [] } = r.ok ? await r.json() : {};
  if (!logs.length) { box.append(el('p', { class: 'card-sub' }, 'Todavía ninguna app mandó su registro. En la app: Perfil → «Registro de fallas» → «Enviar al servidor».')); return; }
  for (const l of logs) {
    const pre = el('textarea', { readonly: true, rows: 12, style: 'width:100%;font-family:monospace;font-size:12px' });
    pre.value = l.text;
    box.append(el('p', { class: 'card-sub' }, `${l.name} · ${new Date(l.at).toLocaleString()}`), pre,
      el('div', { class: 'toolbar' }, el('button', { type: 'button', onclick: () => { pre.select(); navigator.clipboard?.writeText(l.text); } }, 'Copiar')));
  }
}

// Correo con Resend: para mandar el link de "olvidé mi contraseña".
function renderMailSettings(main, ms) {
  main.append(el('h2', { class: 'row-title' }, 'Correo (recuperar contraseñas)'));
  const key = el('input', { type: 'password', autocomplete: 'off',
    placeholder: ms.keySaved ? 'Clave guardada ✓ (escribe otra para cambiarla)' : 'Pega aquí tu clave de Resend (empieza con re_)' });
  const from = el('input', { type: 'text', value: ms.from || '', placeholder: 'TicoVibes <no-responder@hernanshic.com>' });
  const msg = el('p', { class: 'card-sub' }, ms.configured ? '✓ Listo para mandar correos.' : 'Todavía no manda correos.');
  const form = el('form', { class: 'form' },
    el('p', { class: 'card-sub' }, 'Con esto, quien olvide su contraseña recibe un link en el correo de su perfil. ',
      'Se usa ', el('a', { href: 'https://resend.com', target: '_blank', rel: 'noopener' }, 'Resend'),
      ' (gratis hasta 3.000 correos al mes) con tu dominio verificado.'),
    el('label', {}, 'Clave de API de Resend'), key,
    el('label', {}, 'Remitente'), from,
    msg,
    el('div', { class: 'toolbar' },
      el('button', { class: 'primary', type: 'submit' }, 'Guardar'),
      el('button', { type: 'button', onclick: async () => {
        msg.textContent = 'Mandando…';
        const r = await fetch('/api/admin/mail/test', { method: 'POST' });
        const body = await r.json().catch(() => ({}));
        msg.textContent = r.ok ? `✓ Mandé una prueba a ${body.to}. Revisa tu correo.` : `⚠ ${body.error || 'No se pudo mandar'}`;
      } }, 'Mandarme una prueba')));
  [key, from].forEach((i) => { i.style.width = '100%'; });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = { from: from.value.trim() };
    if (key.value.trim()) body.resendKey = key.value.trim();
    const r = await fetch('/api/admin/mail', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await r.json().catch(() => ({}));
    key.value = '';
    msg.textContent = r.ok ? (data.configured ? '✓ Guardado. Listo para mandar correos.' : 'Guardado. Falta la clave o el remitente.') : `⚠ ${data.error}`;
  });
  main.append(form);
}

// Avisos al iPhone: la llave .p8 de Apple (Push Notifications). Android no necesita nada: pregunta solo.
function renderApnsSettings(main) {
  main.append(el('h2', { class: 'row-title' }, 'Avisos al celular'));
  const box = el('div', { class: 'form' }, el('p', { class: 'card-sub' }, 'Revisando…'));
  main.append(box);
  fetch('/api/admin/apns').then((r) => r.json()).then((d) => {
    const keyId = el('input', { type: 'text', value: d.keyId || '', placeholder: 'Key ID (10 letras y números)', maxlength: 10 });
    const teamId = el('input', { type: 'text', value: d.teamId || '', placeholder: 'Team ID (10 letras y números)', maxlength: 10 });
    const topic = el('input', { type: 'text', value: d.topic || 'com.elperezosodigital.ticovibes.app', placeholder: 'com.elperezosodigital.ticovibes.app' });
    const key = el('textarea', { rows: 4, placeholder: d.keySaved ? 'Llave guardada ✓ (pega otra para cambiarla)' : '-----BEGIN PRIVATE KEY-----…' });
    const status = () => d.configured
      ? `✓ Listo. ${d.iphones} iPhone${d.iphones === 1 ? '' : 's'} registrado${d.iphones === 1 ? '' : 's'}.${d.lastError ? ` Último error de Apple: ${d.lastError.reason}.` : ''}`
      : 'Los iPhone todavía no reciben avisos. Android ya los recibe (pregunta cada 15 minutos).';
    const msg = el('p', { class: 'card-sub' }, status());
    const form = el('form', { class: 'form' },
      el('p', { class: 'card-sub' }, 'Cada persona recibe en su celular cuando llega algo que pidió o sale un episodio nuevo de una serie que ve. ',
        'Para el iPhone hace falta una llave de Apple con «Apple Push Notifications service (APNs)»: ',
        el('a', { href: 'https://developer.apple.com/account/resources/authkeys/list', target: '_blank', rel: 'noopener' }, 'Certificates, IDs & Profiles → Keys'), '.'),
      el('label', {}, 'Key ID'), keyId, el('label', {}, 'Team ID'), teamId,
      el('label', {}, 'Identificador de la app (bundle id)'), topic,
      el('label', {}, 'Llave .p8 (ábrela con un editor de texto y pega todo)'), key,
      msg,
      el('div', { class: 'toolbar' },
        el('button', { class: 'primary', type: 'submit' }, 'Guardar'),
        el('button', { type: 'button', onclick: async () => {
          msg.textContent = 'Mandando…';
          const r = await fetch('/api/me/avisos/prueba', { method: 'POST' });
          msg.textContent = r.ok ? '✓ Mandé un aviso de prueba a tus aparatos.' : '⚠ No se pudo mandar';
        } }, 'Mandarme un aviso de prueba')));
    [keyId, teamId, topic, key].forEach((i) => { i.style.width = '100%'; });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = { keyId: keyId.value, teamId: teamId.value, topic: topic.value, key: key.value };
      const r = await fetch('/api/admin/apns', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = await r.json().catch(() => ({}));
      key.value = '';
      if (r.ok) { d = data; msg.textContent = status(); } else msg.textContent = `⚠ ${data.error}`;
    });
    box.replaceWith(form);
  }).catch(() => { box.textContent = 'No se pudo revisar los avisos.'; });
}

// Identificar por audio: estado de Whisper (diálogos) y la llave de ShazamKit para Android.
function renderIdentifySettings(main) {
  main.append(el('h2', { class: 'row-title' }, 'Identificar por audio'));
  const box = el('div', { class: 'form' }, el('p', { class: 'card-sub' }, 'Revisando…'));
  main.append(box);
  fetch('/api/admin/identify').then((r) => r.json()).then((d) => {
    const w = d.dialogue || {};
    const keyId = el('input', { type: 'text', value: (d.shazam && d.shazam.keyId) || '', placeholder: 'Key ID (10 letras y números)', maxlength: 10 });
    const teamId = el('input', { type: 'text', value: (d.shazam && d.shazam.teamId) || '', placeholder: 'Team ID (10 letras y números)', maxlength: 10 });
    const key = el('textarea', { rows: 4, placeholder: d.shazam && d.shazam.configured ? 'Llave guardada ✓ (pega otra para cambiarla)' : '-----BEGIN PRIVATE KEY-----…' });
    const msg = el('p', { class: 'card-sub' }, d.shazam && d.shazam.configured ? '✓ Las apps de Android ya pueden reconocer canciones con Shazam.' : 'Todavía no hay llave: en Android no sale «Escuchar canción».');
    [keyId, teamId, key].forEach((i) => { i.style.width = '100%'; });
    const form = el('form', {},
      el('p', { class: 'card-sub' }, w.ready
        ? `✓ Diálogos de películas y series: Whisper listo (${w.model}).`
        : `⚠ Diálogos de películas y series: falta ${w.tool ? 'el modelo de Whisper' : 'Whisper'} en el server. Ver docs/identificar-audio.md.`),
      el('h3', {}, 'ShazamKit para Android'),
      el('p', { class: 'card-sub' }, 'El iPhone no necesita nada. Para Android, crea en developer.apple.com una llave con «Media Services (MusicKit, ShazamKit)» y pega aquí sus datos. La llave se queda en el server.'),
      el('label', {}, 'Key ID'), keyId, el('label', {}, 'Team ID'), teamId, el('label', {}, 'Contenido del archivo .p8'), key, msg,
      el('div', { class: 'toolbar' }, el('button', { class: 'primary', type: 'submit' }, 'Guardar')));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = { keyId: keyId.value, teamId: teamId.value };
      if (key.value.trim()) body.key = key.value;
      const r = await fetch('/api/admin/identify/shazam', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const out = await r.json().catch(() => ({}));
      key.value = '';
      msg.textContent = r.ok ? '✓ Guardado. Las apps de Android ya pueden reconocer canciones con Shazam.' : `⚠ ${out.error || 'No se pudo guardar'}`;
    });
    box.replaceChildren(form);
  }).catch(() => box.replaceChildren(el('p', { class: 'card-sub' }, 'No se pudo revisar.')));
}

// Top 100 de Apple Music y Spotify: qué listas hay, cuándo se revisaron y qué se manda a Pedidos.
function renderChartSettings(main) {
  main.append(el('h2', { class: 'row-title' }, 'Top 100 en Explorar'));
  const box = el('div', { class: 'form' }, el('p', { class: 'card-sub' }, 'Revisando…'));
  main.append(box);
  const draw = (d) => {
    const check = (k, text) => { const i = el('input', { type: 'checkbox' }); i.checked = !!d[k]; i.dataset.k = k; return el('label', { class: 'check' }, i, ' ', text); };
    const msg = el('p', { class: 'card-sub' }, d.running ? 'Revisando las listas…'
      : d.lastRun ? `Última revisión: ${new Date(d.lastRun).toLocaleString('es-CR', { dateStyle: 'medium', timeStyle: 'short' })} · ${d.lists.length} listas.` : 'Todavía no se han revisado.');
    const form = el('form', {},
      el('p', { class: 'card-sub' }, 'Cada mañana después de las 6 se bajan el Top 100 Global y de Costa Rica de Apple Music y Spotify, el Top de cada género de Apple Music en Costa Rica y una playlist oficial de Spotify por género (si una se rompe, se usa otra del mismo género). Lo que no está en la biblioteca va a Pedidos (a nombre de «Top 100») y de ahí a la lista «Top 100» de TicoVibes Listas.'),
      d.appleKey ? el('p', { class: 'card-sub' }, '✓ Con la llave de Media Services: también Apple Music Global y por género.')
        : el('p', { class: 'card-sub' }, '⚠ Sin llave de Media Services (arriba, en ShazamKit) solo sale Apple Music Costa Rica. Con la llave salen también Global y los géneros (la llave necesita MusicKit).'),
      check('enabled', 'Revisar las listas todos los días'),
      check('sendToRequests', 'Mandar a Pedidos las canciones que no están'),
      check('genresToRequests', 'Incluir las listas por género en Pedidos'),
      d.lastError ? el('p', { class: 'card-sub' }, `⚠ ${d.lastError}`) : null, msg,
      el('div', { class: 'toolbar' }, el('button', { class: 'primary', type: 'submit' }, 'Guardar'),
        el('button', { class: 'secondary', type: 'button', disabled: d.running, onclick: async () => {
          await fetch('/api/admin/charts/refresh', { method: 'POST' });
          msg.textContent = 'Revisando las listas… (tarda uno o dos minutos)';
          setTimeout(() => fetch('/api/admin/charts').then((r) => r.json()).then(draw).catch(() => {}), 90000);
        } }, 'Revisar ahora')));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = {};
      form.querySelectorAll('input[type=checkbox]').forEach((i) => { body[i.dataset.k] = i.checked; });
      const r = await fetch('/api/admin/charts', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (r.ok) draw(await r.json()); else msg.textContent = '⚠ No se pudo guardar';
    });
    box.replaceChildren(form);
  };
  fetch('/api/admin/charts').then((r) => r.json()).then(draw).catch(() => box.replaceChildren(el('p', { class: 'card-sub' }, 'No se pudo revisar.')));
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
    const eps = state.catalog.forShow(sh.id).filter(big);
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
// Fuera de casa el administrador puede poner una calidad máxima por persona (state.cap, viene del servidor).
function capped(it, q) {
  const cap = state.cap;
  if (!cap || it.kind !== 'video') return q;
  const order = ['480', '720', '1080', '2160'];
  if (q === 'liviana' || q === 'mejorada') return order.indexOf(cap) >= 2 ? q : cap;
  if (q === 'original') return !it.width || it.width > { 480: 854, 720: 1280, 1080: 1920, 2160: 3840 }[cap] ? cap : q;
  return order.indexOf(q) > order.indexOf(cap) ? cap : q;
}
function startQuality(it) { return capped(it, startQualityFree(it)); }
function startQualityFree(it) {
  const pref = localStorage.getItem('quality') || 'auto';
  if (pref === 'liviana' && !isReady(it)) return 'original';
  if (pref === 'mejorada') return typeof iasvMejorada === 'function' && iasvMejorada(it) ? 'mejorada' : 'original';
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
  const autoLabel = activeQuality === 'original' ? res || 'original' : activeQuality === 'liviana' ? '1080p ⚡' : activeQuality === 'mejorada' ? 'mejorada' : `${activeQuality}p`;
  const opts = [['auto', `Auto${pref === 'auto' ? ` (${autoLabel})` : ''}`],
    ['original', `Original${res ? ` (${res}${it.hdr ? ' HDR' : ''})` : ''}`],
    ...(isReady(it) ? [['liviana', '1080p preparada ⚡']] : []),
    ...(typeof iasvMejorada === 'function' && iasvMejorada(it) ? [['mejorada', 'Mejorada con IA ✨']] : []),
    ...availableQualities(it).map(([k, , label]) => [k, label])];
  sel.replaceChildren(...opts.map(([v, l]) => el('option', { value: v, selected: v === pref }, l)));
}

$('#quality').addEventListener('change', (e) => {
  localStorage.setItem('quality', e.target.value);
  if (e.target.value === 'auto') localStorage.removeItem('autoQuality');
  activeQuality = e.target.value === 'auto' ? startQuality(state.current) : capped(state.current, e.target.value);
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
  const from = activeQuality === 'liviana' || activeQuality === 'mejorada' ? '1080' : activeQuality;
  const next = options[options.indexOf(from) + 1];
  if (!next) return;
  stalls = [];
  activeQuality = next;
  localStorage.setItem('autoQuality', next);
  $('#now-sub').textContent = `Bajando a ${next}p para que no se trabe…`;
  setSource(it, position());
});

// ¿Este navegador puede reproducir el audio tal cual? (Safari sí lee E-AC-3/Atmos; Chrome y Firefox no.)
const SPECIAL_AUDIO = { eac3: 'audio/mp4; codecs="ec-3"', ac3: 'audio/mp4; codecs="ac-3"', alac: 'audio/mp4; codecs="alac"', truehd: null, mlp: null, dts: null };
function needsStereo(it) {
  if (it.kind !== 'audio' || !(it.audioCodec in SPECIAL_AUDIO)) return false;
  const type = SPECIAL_AUDIO[it.audioCodec];
  return !type || !audio.canPlayType(type);
}

// Volumen parejo (EBU R128, como ReplayGain): el servidor mide cada canción y dice cuánto bajarla (gainDb), y
// también cuánto bajar todo su álbum junto (albumGainDb). Se elige en Sonido: apagado, por canción o por álbum
// (por álbum respeta que una canción suave del disco siga siendo suave). Se guarda en este aparato.
function levelMode() {
  const m = localStorage.getItem('levelMode');
  if (['apagado', 'cancion', 'album'].includes(m)) return m;
  return localStorage.getItem('levelVolume') === '0' ? 'apagado' : 'cancion'; // lo que se guardaba antes
}
function setLevelMode(m) { localStorage.setItem('levelMode', m); applyVolume(); }
function levelOn() { return levelMode() !== 'apagado'; }
function levelGainDb(it) {
  if (!it || it.kind !== 'audio' || !levelOn()) return 0;
  return (levelMode() === 'album' && it.albumGainDb != null ? it.albumGainDb : it.gainDb) || 0;
}
function levelSelect() {
  return el('select', { 'aria-label': 'Volumen parejo', onchange: (e) => setLevelMode(e.target.value) },
    ...[['apagado', 'Apagado'], ['cancion', 'Por canción'], ['album', 'Por álbum']].map(([v, l]) => el('option', { value: v, selected: levelMode() === v }, l)));
}
function applyVolume() {
  const base = Number(localStorage.getItem('volume') || 1);
  const it = state.current;
  const g = Math.pow(10, levelGainDb(it) / 20);
  audio._lv = g; // para que en el crossfade la que se apaga siga con su propio nivel
  setElVolume(audio, Math.max(0, Math.min(1, base * g)) * (audio._fade == null ? 1 : audio._fade));
}

function setSource(it, start) {
  if (it.kind === 'audio' && !start && usePreloaded(it)) return;
  if (it.kind === 'audio') dropPreload();
  if (it.kind === 'radio') { applyVolume(); $('#seek-wrap').hidden = true; audio.src = it.stream; audio.play().catch(() => {}); return; }
  // Podcast o audiolibro: a la velocidad elegida y desde donde quedó.
  for (const a of audioEls) { const r = it.kind === 'listen' ? listenState.speed : 1; a.defaultPlaybackRate = r; a.playbackRate = r; }
  if (it.kind === 'listen') {
    applyVolume(); $('#seek-wrap').hidden = true; audio.src = it.stream;
    if (it.start > 5) audio.addEventListener('loadedmetadata', () => { audio.currentTime = it.start; }, { once: true });
    audio.play().catch(() => {});
    return;
  }
  const m = it.kind === 'audio' ? audio : video;
  if (it.kind === 'audio') applyVolume();
  m.querySelectorAll('track').forEach((t) => t.remove());
  const q = it.kind === 'video' && state.ffmpeg ? activeQuality : 'original';
  const prepared = q === 'liviana' || q === 'mejorada';
  const a = it.kind === 'video' && state.ffmpeg ? audioPick : 0; // otro idioma del audio (ver.js)
  // Realce de diálogos y volumen parejo (video-tv.js): el server rearma el audio, así que va convertido.
  const voz = it.kind === 'video' && state.ffmpeg && typeof dialogOn === 'function' && dialogOn();
  transcoding = (!prepared || voz) && (it.needsTranscode || q !== 'original' || a > 0 || voz);
  $('#seek-wrap').hidden = !transcoding;
  stalls = [];
  if (transcoding) {
    seekOffset = start;
    const params = new URLSearchParams();
    if (q !== 'original' && q !== 'liviana') params.set('q', q);
    if (a > 0) params.set('a', a);
    if (voz) params.set('voz', '1');
    if (start) params.set('t', Math.floor(start));
    m.src = `/stream/${it.id}${params.toString() ? `?${params}` : ''}`;
  } else {
    seekOffset = 0;
    // Música en Atmos: va tal cual (passthrough). Solo si el navegador no la puede leer, se pide una copia estéreo.
    const stereo = needsStereo(it);
    m.src = `/stream/${it.id}${prepared ? `?v=${q}` : stereo ? '?stereo=1' : ''}`;
    if (start) m.addEventListener('loadedmetadata', () => { m.currentTime = start; }, { once: true });
  }
  (it.subtitles || []).forEach((s, i) => {
    m.append(el('track', { kind: 'subtitles', label: s.label, srclang: s.lang || 'und', src: subtitleSrc(it, i) }));
  });
  if (it.kind === 'video') pickSubtitles(it);
  fillQualityMenu(it);
  m.play().catch(() => {});
}

// opts.start: segundo donde empezar (por ejemplo, la escena de una frase buscada).
async function playItem(it, queue, opts = {}) {
  // Varias versiones (4K, 1080p, doblada): la que la persona eligió la última vez para ese título (fichas.js).
  if (it && it.kind === 'video') it = preferredVersion(it);
  // Para Explorar (lo más escuchado) y para Escuchadas recientemente en la radio.
  if (it.kind === 'audio') { fetch(`/api/played/${it.id}`, { method: 'POST' }).catch(() => {}); markHeard(it.id); }
  if (it.kind === 'radio') fetch('/api/me/radio/played', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: it.id }) }).catch(() => {});
  if (state.current && state.current.kind === 'video') saveProgress(true);
  // App de computadora: el video se abre en mpv con el archivo original (ver.js).
  if (it.kind === 'video' && typeof desktop !== 'undefined' && desktop) {
    if (state.current && state.current.kind !== 'video') { audio.pause(); }
    if (queue) state.queue = queue;
    return desktopPlay(it);
  }
  endUpkeep();
  if (!(preloaded && preloaded.item === it)) cancelFade();
  if (it.kind === 'audio') rememberPlayed(it.id);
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
  if (it.kind === 'listen') {
    $('#mini-artist').textContent = it.sub || '';
    $('#mini-art').style.visibility = 'visible';
    $('#mini-art').src = it.art || '/icon-192.png';
    $('#mini-art').onerror = () => { $('#mini-art').src = '/icon-192.png'; };
    $('#now-sub').textContent = it.sub || '';
    setSource(it, 0);
    if ('mediaSession' in navigator) navigator.mediaSession.metadata = new MediaMetadata({ title: it.title, artist: it.sub || '', artwork: it.art ? [{ src: it.art }] : [] });
    return markPlaying();
  }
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
  // Canal 24/7 (video-tv.js): entra en el minuto que toca según la hora.
  const forced = isVideo && typeof takeForcedStart === 'function' ? takeForcedStart(it) : null;
  const start = opts.start != null ? opts.start : forced != null ? forced : p && !p.finished && p.t > 5 ? p.t : 0;
  $('#restart').hidden = !start;
  activeQuality = isVideo ? startQuality(it) : 'original';
  audioPick = isVideo ? startAudioFor(it) : 0;
  videoStarted(it);
  if (typeof iaVideoStarted === 'function') iaVideoStarted(it); // ia.js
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
  if (!it || it.kind !== 'video' || upkeep) return;
  const t = position();
  if (!force && Math.abs(t - lastSaved) < 10) return;
  lastSaved = t;
  const duration = totalDuration();
  const finished = duration > 0 && t > duration - Math.max(30, duration * 0.05);
  const entry = finished ? { t: 0, duration, finished: true, updatedAt: Date.now() } : { t, duration, updatedAt: Date.now() };
  // Las versiones de un mismo título comparten el progreso.
  for (const id of versionIds(it)) state.progress[id] = entry;
  // paused: para las señales de la casa inteligente (pausa / sigue).
  fetch(`/api/progress/${it.id}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ t, duration, paused: video.paused && !video.ended }), keepalive: true,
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
  } else if (state.current.kind === 'audio' && dir > 0) {
    // Lo que sigue ya puede estar cargado en el otro reproductor; al acabarse la fila, el autoplay sigue con música parecida.
    if (sleepTimer && sleepTimer.endOfSong) { finishSleep(); return; }
    const n = nextAudioItem();
    peek = null;
    if (n) return playItem(n);
    return autoplayMore(true);
  } else if (state.current.kind === 'audio' && $('#shuffle').checked && state.queue.length > 1) {
    return playItem(nextShuffled());
  } else {
    i = state.queue.findIndex((it) => it.id === state.current.id) + dir;
    if (state.current.kind === 'audio' && repeat === 'all') i = (i + state.queue.length) % state.queue.length;
  }
  if (i >= 0 && i < state.queue.length) playItem(state.queue[i]);
}

// ---------- Actualización del servidor sin cortar ----------
// Mientras se ve un video, se pregunta al servidor cada 5 s si se va a actualizar (/api/ping). Si sí: se pausa,
// se guarda el punto y se muestra un aviso; cuando el servidor vuelve, el video sigue solo donde quedó.
let upkeep = null; // { it, t } mientras el servidor se actualiza
let pingTimer = null;
async function serverPing() {
  try {
    const r = await fetch('/api/ping', { cache: 'no-store' });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}
function pauseForUpdate(it) {
  const t = position();
  saveProgress(true);
  upkeep = { it, t }; // desde aquí saveProgress no guarda (el video queda vacío hasta volver)
  $('#video-box').style.minHeight = `${video.offsetHeight}px`; // sin video el cuadro no se encoge
  video.pause();
  video.removeAttribute('src'); // suelta la conexión para que el servidor pueda reiniciar
  video.load();
  $('#upkeep').hidden = false;
}
function endUpkeep() {
  upkeep = null;
  $('#upkeep').hidden = true;
  $('#video-box').style.minHeight = '';
}
function resumeAfterUpdate() {
  const { it, t } = upkeep;
  endUpkeep();
  if (state.current === it) setSource(it, t);
}
function watchServer() {
  clearTimeout(pingTimer);
  pingTimer = setTimeout(async () => {
    if (upkeep) {
      const r = await serverPing();
      if (!upkeep) return watchServer();
      if (r && !r.maintenance) resumeAfterUpdate();
    } else {
      const it = state.current;
      if (it && it.kind === 'video' && !video.paused) {
        const r = await serverPing();
        if (r && r.maintenance && state.current === it && !upkeep) pauseForUpdate(it);
      }
    }
    watchServer();
  }, upkeep ? 3000 : 5000);
}
watchServer();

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
$('#m-vol').addEventListener('input', (e) => { localStorage.setItem('volume', e.target.value); applyVolume(); });
$('#m-seek').addEventListener('input', (e) => { audio.currentTime = Number(e.target.value); });
onAudio('play', () => { $('#m-play').textContent = '⏸'; });
onAudio('pause', () => { $('#m-play').textContent = '▶'; });
onAudio('loadedmetadata', () => { $('#m-seek').max = Math.floor(audio.duration || 0); $('#m-dur').textContent = fmtTime(audio.duration); });
onAudio('timeupdate', () => {
  if (!$('#m-seek').matches(':active')) $('#m-seek').value = Math.floor(audio.currentTime);
  $('#m-cur').textContent = fmtTime(audio.currentTime);
});
applyVolume();
$('#m-vol').value = Number(localStorage.getItem('volume') || 1);
syncMiniButtons();

// ---------- Sin pausa, crossfade y autoplay ----------
// Unos segundos antes de que termine la canción, la siguiente se carga en el otro reproductor. Al terminar
// se cambia al instante (sin pausa) o, con crossfade, una baja mientras la otra sube.
let peek = null;        // { from, item }: lo que sigue después de la que suena (ya elegido, también en aleatorio)
let preloaded = null;   // { item, el }: la siguiente, ya cargando en el otro reproductor
let fadingFrom = null;  // el reproductor que se está apagando en un crossfade
let fadeTimer = null;
let autoplayAsked = null;
const recentPlayed = [];
function crossfadeSecs() { return Math.max(0, Math.min(12, Number(localStorage.getItem('crossfade') || 0))); }
function autoplayOn() { return localStorage.getItem('autoplay') !== '0'; }
// Modo DJ: el autoplay sigue con canciones de tono y tempo compatibles, y el cruce dura 16 tiempos y empieza
// donde la canción que sale baja de volumen (lo mide el server al analizar). La misma cuenta que src/dj.js.
function djOn() { return localStorage.getItem('dj') === '1'; }
function djTransition(a, b, fallback) {
  const tempo = a.bpm && b.bpm ? (a.bpm + b.bpm) / 2 : (a.bpm || b.bpm || 0);
  let seconds = Math.min(12, Math.max(4, tempo ? 960 / tempo : fallback));
  const dur = a.duration;
  let startAt = dur - seconds;
  if (a.fadeAt != null) {
    const tail = dur - a.fadeAt;
    if (tail >= 2 && tail <= 40) { seconds = Math.max(2, Math.min(seconds, tail)); startAt = a.fadeAt; }
  }
  return { seconds, startAt };
}
function rememberPlayed(id) {
  const i = recentPlayed.indexOf(id);
  if (i >= 0) recentPlayed.splice(i, 1);
  recentPlayed.unshift(id);
  recentPlayed.length = Math.min(recentPlayed.length, 5);
}
function setElVolume(el, v) {
  if (el._gain) { el._gain.gain.value = v * (el._gainPre || 1); el.volume = 1; } else el.volume = v;
}
function nextAudioItem() {
  const cur = state.current;
  if (!cur || cur.kind !== 'audio') return null;
  if (peek && peek.from === cur) return peek.item;
  let item = null;
  if ($('#shuffle').checked && state.queue.length > 1) item = nextShuffled();
  else {
    let i = state.queue.findIndex((x) => x.id === cur.id) + 1;
    if (repeat === 'all') i %= state.queue.length;
    item = state.queue[i] || null;
  }
  peek = { from: cur, item };
  return item;
}
function otherAudio() { return audioEls.find((a) => a !== audio); }
function audioSrc(it) { return `/stream/${it.id}${needsStereo(it) ? '?stereo=1' : ''}`; }
function preloadNext() {
  const n = nextAudioItem();
  if (!n || n.needsTranscode || (preloaded && preloaded.item === n)) return;
  const el = otherAudio();
  if (el === fadingFrom) return;
  el._fade = 1;
  el.src = audioSrc(n);
  el.preload = 'auto';
  el.load();
  preloaded = { item: n, el };
}
function dropPreload() {
  if (!preloaded) return;
  const el = preloaded.el;
  preloaded = null;
  if (el !== audio && el !== fadingFrom) { el.removeAttribute('src'); el.load(); }
}
function usePreloaded(it) {
  if (!preloaded || preloaded.item !== it) return false;
  if (preloaded.el.error) { dropPreload(); return false; } // no cargó: se abre de la forma normal
  const old = audio;
  audio = preloaded.el;
  preloaded = null;
  if (old !== fadingFrom) { old.pause(); old.removeAttribute('src'); old.load(); }
  if (audio._fade == null) audio._fade = 1;
  applyVolume();
  $('#m-seek').max = Math.floor(audio.duration || 0);
  $('#m-dur').textContent = fmtTime(audio.duration);
  resumeAudioGraph();
  audio.play().catch(() => {});
  return true;
}
function cancelFade() {
  clearInterval(fadeTimer);
  fadeTimer = null;
  if (fadingFrom) { const f = fadingFrom; fadingFrom = null; f.pause(); f.removeAttribute('src'); f.load(); }
  if (audio) { audio._fade = 1; applyVolume(); }
}
// Una baja y la otra sube en `secs` segundos (curva de igual potencia: no se siente el hueco en el medio).
function startCrossfade(secs) {
  const old = audio;
  fadingFrom = old;
  const next = preloaded.el;
  next._fade = 0;
  const t0 = performance.now();
  step(1); // cambia `audio` al que tiene la siguiente (ya suena, en 0)
  clearInterval(fadeTimer);
  fadeTimer = setInterval(() => {
    const x = Math.min(1, (performance.now() - t0) / (secs * 1000));
    next._fade = Math.sin(x * Math.PI / 2);
    old._fade = Math.cos(x * Math.PI / 2);
    const base = Number(localStorage.getItem('volume') || 1);
    if (audio === next) applyVolume();
    setElVolume(old, Math.max(0, Math.min(1, base * (old._lv || 1))) * old._fade);
    if (x >= 1) { clearInterval(fadeTimer); fadeTimer = null; if (fadingFrom === old) { fadingFrom = null; old.pause(); old.removeAttribute('src'); old.load(); } old._fade = 1; }
  }, 50);
}
// Autoplay: canciones parecidas a las últimas que sonaron. `now`: la fila ya se acabó, poner a sonar ya.
async function autoplayMore(now) {
  const cur = state.current;
  if (!cur || cur.kind !== 'audio' || !autoplayOn() || repeat !== 'off' || (jamMusicOn() && state.me && jam.view && jam.view.hostId !== state.me.id) || (window.ticoEnGrupo && window.ticoEnGrupo())) { if (now) { audio.pause(); audio.currentTime = 0; } return; }
  if (autoplayAsked === cur && !now) return;
  autoplayAsked = cur;
  const exclude = state.queue.slice(-300).map((x) => x.id);
  const generation = pollGeneration;
  const active = () => generation === pollGeneration && state.current === cur;
  const r = await fetch(`/api/me/autoplay?seed=${recentPlayed.join(',')}&exclude=${exclude.join(',')}${djOn() ? '&dj=1' : ''}`).then((x) => x.json()).catch(() => null);
  if (!active()) return;
  const ids = (r && r.songs) || [];
  let resolved = new Map();
  if (partialHome || partialMovie) {
    try {
      resolved = await TicoCatalogPages.details(async url => {
        const response = await fetch(url, {cache:'no-store'});
        if (!response.ok) throw new Error('Catálogo HTTP ' + response.status);
        return response.json();
      }, ids, active);
    } catch (_) { /* mantener las canciones ya conocidas */ }
  }
  if (!active()) return;
  const songs = ids.map(id => resolved.get(id) || state.byId.get(id)).filter(x => x && x.kind === 'audio');
  if (!songs.length) { if (now) { audio.pause(); audio.currentTime = 0; } return; }
  for (const s of songs) s.autoplay = true;
  // Sigue desde la que suena: lo anterior queda atrás y el aleatorio no mezcla lo nuevo con lo viejo.
  const i = state.queue.findIndex((x) => x.id === cur.id);
  state.queue = [...state.queue.slice(Math.max(0, i - 50), i + 1), ...songs];
  shuffleBag = [];
  if ($('#shuffle').checked) { $('#shuffle').checked = false; syncMiniButtons(); }
  peek = null;
  if (now) playItem(songs[0]);
  else if (jamMusicOn()) jamPush(); // los demás también necesitan la fila nueva
}
onAudio('timeupdate', () => {
  const it = state.current;
  if (!it || it.kind !== 'audio' || it.needsTranscode || repeat === 'one' || !isFinite(audio.duration)) return;
  if (window.ticoEnGrupo && window.ticoEnGrupo()) return; // en un grupo de varios cuartos manda el grupo (musica-extra.js)
  const left = audio.duration - audio.currentTime;
  if (left < 30 && !nextAudioItem() && !(sleepTimer && sleepTimer.endOfSong)) autoplayMore(false);
  if (sleepTimer && sleepTimer.endOfSong) return;
  const xf = jamMusicOn() ? 0 : crossfadeSecs();
  const n = nextAudioItem();
  const mix = !jamMusicOn() && djOn() && n && n.kind === 'audio' ? djTransition({ ...it, duration: audio.duration }, n, xf || 6) : null;
  if (left <= (mix ? audio.duration - mix.startAt : xf) + 15) preloadNext();
  const ready = preloaded && preloaded.item === n && !fadingFrom && preloaded.el.readyState >= 3 && left > 0.3;
  if (mix) { if (ready && audio.currentTime >= mix.startAt) startCrossfade(Math.min(mix.seconds, left)); }
  else if (xf > 0 && left <= xf && ready) startCrossfade(left);
});
onAudio('playing', () => { if (state.current && state.current.autoplay) $('#mini-artist').textContent = `Autoplay · ${$('#mini-artist').textContent.replace(/^Autoplay · /, '')}`; });

// ---------- Ecualizador ----------
// 10 bandas con Web Audio. Se arma solo la primera vez que se mueve (si nunca se usa, la música va directa).
const EQ_BANDS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const EQ_PRESETS = {
  Plano: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  'Más graves': [6, 5, 4, 2, 0, 0, 0, 0, 0, 0],
  'Menos graves': [-6, -5, -4, -2, 0, 0, 0, 0, 0, 0],
  'Más agudos': [0, 0, 0, 0, 0, 1, 2, 4, 5, 6],
  Voces: [-2, -2, -1, 1, 3, 4, 3, 1, 0, -1],
  Acústico: [4, 3, 2, 1, 1, 1, 2, 3, 3, 2],
  Clásica: [4, 3, 2, 1, -1, -1, 0, 2, 3, 4],
  Dance: [5, 6, 4, 0, 1, 2, 4, 4, 3, 0],
  Electrónica: [4, 4, 1, 0, -2, 2, 1, 1, 4, 5],
  'Hip-hop': [5, 4, 1, 3, -1, -1, 1, -1, 2, 3],
  Jazz: [4, 3, 1, 2, -2, -2, 0, 1, 3, 4],
  Latino: [4, 3, 0, 0, -1, -1, -1, 0, 3, 4],
  Pop: [-1, -1, 0, 2, 4, 4, 2, 0, -1, -2],
  Rock: [5, 4, 3, 1, -1, -1, 1, 3, 4, 5],
  'Noche (volumen bajo)': [5, 4, 3, 1, 0, 0, 1, 2, 3, 4],
};
// Guarda el ajuste (y lo recuerda para la salida de audio actual: audífonos, parlante…, ver musica-extra.js).
function setEqGains(g) {
  localStorage.setItem('eq', JSON.stringify(g));
  if (typeof eqRememberForOutput === 'function') eqRememberForOutput(g);
  applyEq();
}
function eqGains() { try { const g = JSON.parse(localStorage.getItem('eq')); if (Array.isArray(g) && g.length === 10) return g.map(Number); } catch {} return EQ_PRESETS.Plano.slice(); }
let audioCtx = null;
let eqFilters = [];
function buildAudioGraph() {
  if (audioCtx) return;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return;
  audioCtx = new Ctx();
  eqFilters = EQ_BANDS.map((f, i) => {
    const b = audioCtx.createBiquadFilter();
    b.type = i === 0 ? 'lowshelf' : i === EQ_BANDS.length - 1 ? 'highshelf' : 'peaking';
    b.frequency.value = f;
    b.Q.value = 1.1;
    return b;
  });
  for (let i = 0; i < eqFilters.length - 1; i++) eqFilters[i].connect(eqFilters[i + 1]);
  eqFilters[eqFilters.length - 1].connect(audioCtx.destination);
  for (const a of audioEls) {
    a._gain = audioCtx.createGain();
    audioCtx.createMediaElementSource(a).connect(a._gain);
    a._gain.connect(eqFilters[0]);
  }
  applyVolume();
}
function resumeAudioGraph() { if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {}); }
function applyEq() {
  const g = eqGains();
  if (!audioCtx && g.every((x) => !x)) return;
  buildAudioGraph();
  if (!audioCtx) return;
  resumeAudioGraph();
  // Con mucho refuerzo se baja un poco todo para que no sature.
  const pre = Math.pow(10, -Math.max(0, ...g) / 2 / 20);
  eqFilters.forEach((b, i) => { b.gain.value = g[i]; });
  for (const a of audioEls) if (a._gain) a._gainPre = pre;
  applyVolume();
}
onAudio('play', resumeAudioGraph);

// ---------- Temporizador para dormir ----------
let sleepTimer = null; // { until } o { endOfSong: true }
let sleepTick = null;
function setSleep(minutes) {
  clearInterval(sleepTick);
  // 'chapter': audiolibro de un solo archivo con capítulos adentro: se detiene donde empieza el siguiente.
  const ch = minutes === 'chapter' ? chapterEnd() : null;
  sleepTimer = ch ? { until: Date.now() + Math.max(0, ((ch - audio.currentTime) / (audio.playbackRate || 1)) * 1000 - 10000), chapter: true } // 10 s antes: lo que dura en apagarse
    : minutes === 'song' || minutes === 'chapter' ? { endOfSong: true } : minutes ? { until: Date.now() + minutes * 60000 } : null;
  if (sleepTimer && sleepTimer.until) sleepTick = setInterval(() => { if (Date.now() >= sleepTimer.until) finishSleep(); else syncSleepButton(); }, 1000);
  if (sleepTimer) dropPreload();
  syncSleepButton();
}
// Baja el volumen poco a poco (10 s) y pausa, como Apple Music.
function finishSleep() {
  clearInterval(sleepTick);
  sleepTimer = null;
  syncSleepButton();
  const el = audio;
  if (el.paused) { video.pause(); return; }
  let f = 1;
  const t = setInterval(() => {
    f -= 0.05;
    el._fade = Math.max(0, f);
    applyVolume();
    if (f <= 0) { clearInterval(t); el.pause(); video.pause(); el._fade = 1; applyVolume(); }
  }, 500);
}
function syncSleepButton() {
  const b = $('#m-sleep');
  if (!b) return;
  b.classList.toggle('on', !!sleepTimer);
  const what = state.current && state.current.kind === 'listen' ? 'el capítulo' : 'la canción';
  b.title = !sleepTimer ? 'Temporizador para dormir' : sleepTimer.endOfSong || sleepTimer.chapter ? `Se detiene al terminar ${what}`
    : `Se detiene en ${fmtTime((sleepTimer.until - Date.now()) / 1000)}`;
}
function openSleepDialog() {
  const dlg = el('dialog', { class: 'radio-dialog sleep-dialog' });
  const close = () => { dlg.close(); dlg.remove(); };
  const opt = (label, v) => el('button', { class: 'secondary', onclick: () => { setSleep(v); close(); } }, label);
  dlg.append(el('h3', {}, 'Temporizador para dormir'),
    el('p', { class: 'card-sub' }, sleepTimer ? (sleepTimer.endOfSong ? `Se detiene al terminar ${state.current && state.current.kind === 'listen' ? 'el capítulo' : 'la canción'}.` : `La música se detiene en ${fmtTime((sleepTimer.until - Date.now()) / 1000)}.`) : 'La música baja poco a poco y se detiene sola.'),
    el('div', { class: 'sleep-options' }, opt('5 minutos', 5), opt('15 minutos', 15), opt('30 minutos', 30), opt('45 minutos', 45), opt('1 hora', 60),
      opt(state.current && state.current.kind === 'listen' ? 'Al terminar el capítulo' : 'Al terminar la canción', state.current && state.current.kind === 'listen' && chapterEnd() ? 'chapter' : 'song'),
      sleepTimer ? opt('Apagar el temporizador', 0) : null),
    el('div', { class: 'dialog-actions' }, el('button', { class: 'secondary', onclick: close }, 'Cerrar')));
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  document.body.append(dlg);
  dlg.showModal();
}

// ---------- Sonido: crossfade, autoplay y ecualizador ----------
function openSoundDialog() {
  const dlg = el('dialog', { class: 'radio-dialog sound-dialog' });
  const close = () => { dlg.close(); dlg.remove(); };
  const xfLabel = el('span', {});
  const showXf = (v) => { xfLabel.textContent = Number(v) ? `${v} s` : 'Sin pausa'; };
  const xf = el('input', { type: 'range', min: 0, max: 12, step: 1, value: crossfadeSecs(), 'aria-label': 'Crossfade',
    oninput: (e) => { localStorage.setItem('crossfade', e.target.value); showXf(e.target.value); } });
  showXf(crossfadeSecs());
  const ap = el('input', { type: 'checkbox', checked: autoplayOn(), onchange: (e) => localStorage.setItem('autoplay', e.target.checked ? '1' : '0') });
  const djBox = el('input', { type: 'checkbox', checked: djOn(), onchange: (e) => localStorage.setItem('dj', e.target.checked ? '1' : '0') });
  const out = typeof eqOutputName === 'function' ? eqOutputName() : '';
  const sliders = el('div', { class: 'eq-bands' });
  const preset = el('select', { 'aria-label': 'Ajuste del ecualizador' });
  const fill = () => {
    const g = eqGains();
    const name = Object.keys(EQ_PRESETS).find((k) => EQ_PRESETS[k].every((x, i) => x === g[i])) || 'Personalizado';
    preset.replaceChildren(...[...Object.keys(EQ_PRESETS), ...(name === 'Personalizado' ? ['Personalizado'] : [])].map((k) => el('option', { value: k, selected: k === name }, k)));
    sliders.replaceChildren(...EQ_BANDS.map((f, i) => el('label', { class: 'eq-band' },
      el('input', { type: 'range', min: -12, max: 12, step: 1, value: g[i], orient: 'vertical', 'aria-label': `${f} Hz`,
        oninput: (e) => { const x = eqGains(); x[i] = Number(e.target.value); setEqGains(x); },
        onchange: fill }),
      el('span', {}, f >= 1000 ? `${f / 1000}k` : String(f)))));
  };
  preset.addEventListener('change', () => { if (EQ_PRESETS[preset.value]) { setEqGains(EQ_PRESETS[preset.value]); fill(); } });
  fill();
  dlg.append(el('h3', {}, 'Sonido'),
    el('label', { class: 'sound-row' }, el('strong', {}, 'Crossfade'), xf, xfLabel),
    el('p', { class: 'card-sub' }, 'Funde el final de una canción con el principio de la siguiente. En 0, las canciones van seguidas, sin pausa.'),
    el('label', { class: 'sound-row' }, ap, el('strong', {}, 'Autoplay')),
    el('p', { class: 'card-sub' }, 'Al terminar un álbum o una playlist, sigue sonando música parecida.'),
    el('label', { class: 'sound-row' }, el('strong', {}, 'Volumen parejo'), levelSelect()),
    el('p', { class: 'card-sub' }, 'Que todas las canciones suenen igual de fuerte (EBU R128). «Por álbum» baja todo el disco por igual y respeta las canciones suaves.'),
    el('label', { class: 'sound-row' }, djBox, el('strong', {}, 'Modo DJ')),
    el('p', { class: 'card-sub' }, 'Como un DJ: lo que sigue en el autoplay pega en tono y ritmo con lo que suena, y el cruce dura 4 compases y empieza cuando la canción baja de volumen.'),
    el('div', { class: 'sound-row' }, el('strong', {}, 'Ecualizador'), preset), sliders,
    el('p', { class: 'card-sub' }, out ? `Salida: ${out}. El ajuste se guarda para esta salida (audífonos, parlante…) y se pone solo al conectarla. Con el ecualizador, el Dolby Atmos suena en estéreo.`
      : 'El ecualizador se guarda en este aparato. Con el ecualizador, el Dolby Atmos suena en estéreo.'),
    el('div', { class: 'dialog-actions' }, el('button', { class: 'secondary', onclick: close }, 'Listo')));
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  document.body.append(dlg);
  dlg.showModal();
}

// ---------- Enviar a otro aparato (Chromecast en Chrome, AirPlay en Safari) ----------
function castAvailable() { return !!(audio.remote || audio.webkitShowPlaybackTargetPicker); }
function castPrompt() {
  if (audio.webkitShowPlaybackTargetPicker) return audio.webkitShowPlaybackTargetPicker();
  if (audio.remote) audio.remote.prompt().catch(() => {});
}
{
  const right = $('.mini-right');
  const btn = (id, title, text, fn) => el('button', { class: 'icon', id, title, onclick: fn }, text);
  right.prepend(btn('m-sleep', 'Temporizador para dormir', '☾', openSleepDialog), btn('m-sound', 'Sonido: crossfade, autoplay y ecualizador', '🎚', openSoundDialog));
  if (castAvailable()) $('#m-close').before(btn('m-cast', 'Enviar a otro aparato (Chromecast o AirPlay)', '📡', castPrompt));
  applyEq();
}

function closePlayer() {
  saveProgress(true);
  endUpkeep();
  radioNow(null);
  $('#mini').classList.remove('live');
  $('.mini-live').hidden = true;
  cancelFade();
  dropPreload();
  for (const m of [video, ...audioEls]) { m.pause(); m.removeAttribute('src'); m.load(); }
  state.current = null;
  $('#player').hidden = true;
  $('#mini').hidden = true;
  document.body.classList.remove('has-mini');
  document.title = 'TicoVibes';
  render();
}

onAudio('ended', () => {
  if (state.current && state.current.kind === 'listen') saveListen(true);
  // Temporizador «al terminar el capítulo» en un libro de un archivo por capítulo: no sigue con el próximo.
  if (state.current && state.current.kind === 'listen' && sleepTimer && sleepTimer.endOfSong) { finishSleep(); return; }
  // Radio: si la emisora corta la señal, se vuelve a sintonizar.
  if (state.current && state.current.kind === 'radio') return radioRetry();
  if (repeat === 'one') { audio.currentTime = 0; audio.play(); } else step(1);
});
video.addEventListener('ended', () => {
  saveProgress(true);
  // Series: pasa solo al siguiente episodio (si la persona lo tiene así en su perfil).
  if (state.current && state.current.showId && videoPrefs().autoNext) step(1);
});
video.addEventListener('pause', () => saveProgress(true));
video.addEventListener('play', () => saveProgress(true));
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
// Botón Atrás (en todas las pantallas): vuelve a la pantalla anterior de TicoVibes. Si se entró
// directo a una pantalla interna (sin historial propio), sube un nivel: #/musica/album/x → #/musica.
const curHash = () => location.hash || '#/explorar';
var navStack = [curHash()];
window.addEventListener('hashchange', () => {
  // Recuerda el camino dentro de TicoVibes (también si se usa el botón Atrás del navegador).
  const now = curHash();
  if (navStack.length > 1 && navStack[navStack.length - 2] === now) navStack.pop();
  else if (navStack[navStack.length - 1] !== now) navStack.push(now);
  render(); window.scrollTo(0, 0);
});
function parentHash() {
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  if (parts[0] === 'musica' && parts[1] === 'playlist') return '#/musica/playlists';
  if (parts.length > 1) return '#/' + parts.slice(0, parts[0] === 'musica' && parts.length > 2 ? 1 : -1).join('/');
  if (LIBRARY_VIEWS.includes(parts[0]) && parts[0] !== 'biblioteca') return '#/biblioteca';
  return parts[0] && parts[0] !== 'explorar' ? '#/explorar' : null;
}
function updateBack() { $('#back').disabled = navStack.length < 2 && !parentHash(); }
$('#back').addEventListener('click', () => {
  if (navStack.length > 1) { history.back(); return; }
  const up = parentHash();
  if (!up) return;
  // Sube un nivel sin agregar historial (si no, el siguiente Atrás volvería a la pantalla de antes).
  history.replaceState(null, '', up);
  navStack[navStack.length - 1] = up;
  render(); window.scrollTo(0, 0);
});
let searchTimer;
$('#search').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { state.query = e.target.value.trim(); render(); }, 150);
});

if (!location.hash) history.replaceState(null, '', '#/explorar');
load();

// ---------- Para ti: mezclas que se arman solas (como Apple Music y Spotify) ----------
// Diarias (una por cada gusto), Descubrimiento semanal, En repetición, Favoritas olvidadas y Nuevo para ti.
async function loadMixes(force) {
  if (!force && state.mixes && Date.now() - state.mixesAt < 10 * 60000) return state.mixes;
  const generation = pollGeneration;
  const r = await fetch('/api/me/mixes').then((x) => x.json()).catch(() => null);
  if (generation !== pollGeneration) return [];
  state.mixes = (r && r.mixes) || [];
  state.mixesAt = Date.now();
  return state.mixes;
}
function mixCover(mix) {
  const ids = (mix.cover || []).filter((id) => partialHome || state.byId.has(id));
  if (ids.length < 4) return thumb(ids[0] ? `/art/${ids[0]}` : null, '♪');
  return el('div', { class: 'thumb playlist-mosaic' }, ...ids.slice(0, 4).map((id) => el('img', { src: `/art/${id}`, alt: '', loading: 'lazy' })));
}
async function renderMixesRow(main, ctx = null) {
  const mixes = await loadMixes();
  if (!mixes.length || (ctx && !ctx.active())) return;
  main.append(el('h2', { class: 'row-title' }, 'Para ti'));
  const row = el('div', { class: 'grid square' });
  for (const m of mixes) {
    row.append(activate(el('div', { class: 'card album-card mix-card' }, mixCover(m),
      el('div', { class: 'card-title' }, m.name), el('div', { class: 'card-sub' }, m.subtitle || '')),
    () => { location.hash = `#/musica/mezcla/${m.id}`; }));
  }
  main.append(row);
}
async function renderMix(body, id) {
  const mixes = await loadMixes();
  const m = mixes.find((x) => x.id === id);
  if (!m) { body.append(el('p', {}, 'Esta mezcla ya cambió. Vuelva a Explorar para ver las de hoy.')); return; }
  await ensureTitles(m.songs);
  if (!body.isConnected) return;
  const songs = m.songs.map((x) => state.byId.get(x)).filter((x) => x && x.kind === 'audio');
  const total = songs.reduce((t, s) => t + (s.duration || 0), 0);
  body.append(el('div', { class: 'album-hero' },
    el('div', { class: 'album-hero-art' }, mixCover(m)),
    el('div', { class: 'album-hero-info' },
      el('div', { class: 'card-sub' }, 'Para ti'),
      el('h2', {}, m.name),
      el('div', { class: 'card-sub' }, [m.subtitle, plural(songs.length, 'canción', 'canciones'), total ? fmtDuration(total) : ''].filter(Boolean).join(' · ')),
      el('div', { class: 'music-actions' },
        el('button', { class: 'primary', disabled: !songs.length, onclick: () => { $('#shuffle').checked = false; syncMiniButtons(); playItem(songs[0], songs); } }, '▶ Reproducir'),
        el('button', { class: 'secondary', disabled: !songs.length, onclick: () => shufflePlay(songs) }, '⤮ Aleatorio'),
        el('button', { class: 'secondary', disabled: !songs.length, onclick: async () => {
          const pl = await newPlaylist(songs.map((s) => s.id));
          if (pl) location.hash = `#/musica/playlist/${pl.id}`;
        } }, '+ Guardar como playlist')))));
  body.append(songTable(songs, { showAlbum: true }));
}

// ---------- Escuchar juntos (como Jam de Spotify o SharePlay) ----------
// Cada aparato toca la música por su cuenta y sigue lo que dice el servidor: la misma canción, en el mismo
// segundo, en pausa o sonando. Cualquiera pone pausa, salta, elige otra canción o agrega a la fila.
// También Ver juntos (kind 'video'): la misma película o episodio, cada quien en su pantalla.
const jam = { code: null, view: null, version: -1, applying: 0, loop: 0, kind: 'music', receivedAt: 0, settleUntil: 0, corrected: 0,
  drift: null, lead: 0.1, learnLead: false, jumpedAt: 0, jumps: 0, nudging: false, ownSeek: null, pushing: false, dur: null, open: [] };
// El título principal de cualquier versión (4K, 1080p, doblada…): dos versiones cuentan como la misma película.
const jamMain = (id) => { const m = id && state.versionMain.get(id); return m ? m.id : id; };
const jamSameTitle = (a, b) => !!a && !!b && jamMain(a) === jamMain(b);
// Por dónde va la sesión ahora: lo que dijo el servidor más lo que ha corrido desde que llegó (con el reloj de aquí).
// En música, con el reloj del server ya medido (musica-extra.js), que no depende de lo que tardó en llegar.
const jamNow = (v) => (!v.playing ? v.position : v.kind !== 'video' && v.serverTime && jamClock()
  ? v.position + (serverNow() - v.serverTime) / 1000 : v.position + (Date.now() - jam.receivedAt) / 1000);
const jamClock = () => typeof xtra !== 'undefined' && xtra.clockAt > 0;
// En una sesión de música no hay crossfade, DJ ni locutor: cada aparato cambiaría de canción a distinta hora.
const jamMusicOn = () => !!jam.code && jam.kind === 'music';
const watchingVideo = () => !!(state.current && state.current.kind === 'video');
async function jamCall(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) })
    .then(async (x) => ({ ok: x.ok, ...(await x.json().catch(() => ({}))) })).catch(() => ({ ok: false, error: 'No hay conexión con el servidor' }));
  if (!r.ok) { alert(r.error || 'No se pudo'); return null; }
  if (r.code && !r.ended) jamFollow(r);
  return r;
}
function jamState() {
  if (jam.kind === 'video') {
    const cur = watchingVideo() ? state.current : null;
    return { queue: cur ? [cur.id] : [], index: 0, position: cur ? position() : 0, playing: cur ? !video.paused : false, kind: 'video' };
  }
  let songs = state.queue.filter((x) => x.kind === 'audio');
  const cur = state.current && state.current.kind === 'audio' ? state.current : null;
  // El server guarda hasta 500 canciones: se manda el tramo alrededor de la que suena.
  songs = songs.slice(Math.max(0, songs.findIndex((x) => cur && x.id === cur.id) - 50)).slice(0, 500);
  let at = cur ? audio.currentTime : 0;
  // La canción terminó sola y siguió la próxima: arranca justo donde terminó la anterior, igual para todos.
  const v = jam.view;
  if (jam.code && cur && v && v.playing && !audio.paused && cur.id !== v.current && jam.dur && jam.dur.id === v.current && v.queue[(v.index + 1) % v.queue.length] === cur.id) {
    const over = jamNow(v) - jam.dur.secs;
    if (over > -3 && over < 4) at = Math.max(0, over);
  }
  return { queue: songs.map((x) => x.id), index: cur ? Math.max(0, songs.findIndex((x) => x.id === cur.id)) : 0,
    position: at, playing: cur ? !audio.paused : false, ...(jamClock() ? { at: serverNow() } : {}) };
}
function jamStart() { jam.kind = watchingVideo() ? 'video' : 'music'; return jamCall('/api/jam', jamState()); }
function jamJoin(code) { return jamCall(`/api/jam/${code}/join`); }
// all: «Terminar para todos» (quien la empezó). Si no, sale solo este aparato y los demás siguen.
async function jamLeave(all = false) {
  const code = jam.code;
  jamStop();
  if (code) await fetch(`/api/jam/${code}/leave`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ all }) }).catch(() => {});
}
function jamStop() { jamRate(1); if (jam.kind === 'music') audio.playbackRate = audio.defaultPlaybackRate || 1; jam.drift = null; jam.code = null; jam.view = null; jam.loop++; jam.kind = 'music'; syncJamButton(); }
function jamFollow(v) {
  const first = jam.code !== v.code;
  jam.code = v.code;
  jam.kind = v.kind === 'video' ? 'video' : 'music';
  if (first) { jam.view = null; jam.jumps = 0; if (jam.kind === 'music' && typeof syncClock === 'function') syncClock(); }
  jamApply(v);
  if (first) jamListen(++jam.loop);
  syncJamButton();
}
async function jamListen(loop) {
  while (jam.code && jam.loop === loop) {
    const v = await fetch(`/api/jam/${jam.code}?v=${jam.version}`).then((r) => r.json()).catch(() => null);
    if (jam.loop !== loop) return;
    if (!v) { await new Promise((r) => setTimeout(r, 3000)); continue; }
    if (v.ended) { const vid = jam.kind === 'video'; jamStop(); if (!vid) $('#mini-artist').textContent = 'Terminó la sesión de Escuchar juntos'; return; }
    jamApply(v);
  }
}
// Pone este aparato igual que la sesión.
function jamApply(v) {
  // Sin novedades (la espera larga contestó igual): solo se refresca por dónde va; de corregir se encarga jamCorrect.
  if (v.kind !== 'video' && jam.view && jam.view.code === v.code && jam.view.version === v.version && jam.view !== v) { jam.view = v; jam.receivedAt = Date.now(); return; }
  jam.version = v.version;
  if (jam.view !== v) jam.receivedAt = Date.now(); // si es un reintento, la hora en que llegó no cambia
  jam.view = v;
  syncJamButton();
  // Con el inicio liviano, lo de la sesión se pide por id antes de ponerlo.
  if ((partialHome || partialMovie) && !v.titlesReady) {
    ensureTitles([v.current, ...(v.queue || [])]).then((ok) => {
      if (jam.view !== v) return;
      if (ok) { v.titlesReady = true; jamApply(v); } else setTimeout(() => { if (jam.view === v) jamApply(v); }, 2000);
    });
    return;
  }
  const cur = v.current && (state.byId.get(v.current) || (v.kind === 'video' && state.versionMain.get(v.current)));
  // La biblioteca todavía no llegó (recién abierta la página): se intenta otra vez en un momento.
  if (!cur) { if (v.current && !state.byId.size) setTimeout(() => { if (jam.view === v) jamApply(v); }, 1000); return; }
  jam.applying = Date.now();
  if (v.kind === 'video') return videoJamApply(v, cur);
  const seek = () => {
    const pos = jamNow(v) + (v.playing ? jam.lead : 0);
    if (Math.abs(audio.currentTime - pos) > (v.playing ? 0.5 : 0.1)) jamSeek(pos);
  };
  if (!state.current || state.current.id !== cur.id) {
    const songs = v.queue.map((x) => state.byId.get(x)).filter((x) => x && x.kind === 'audio');
    $('#shuffle').checked = false;
    syncMiniButtons();
    playItem(cur, songs);
    audio.addEventListener('loadedmetadata', () => { jam.applying = Date.now(); seek(); if (!v.playing) audio.pause(); }, { once: true });
  } else {
    state.queue = v.queue.map((x) => state.byId.get(x)).filter((x) => x && x.kind === 'audio');
    peek = null;
    seek();
  }
  if (v.playing && audio.paused) audio.play().catch(() => {});
  if (!v.playing && !audio.paused) audio.pause();
}
// Lo que hace la persona en este aparato se manda a los demás (lo que llega de la sesión no se reenvía).
let jamPushTimer = null;
function jamPush() {
  if (!jam.code || Date.now() - jam.applying < 1500) return;
  // Un salto que pidió la sesión todavía cargando (en videos convertidos tarda): no es algo que hizo la persona.
  if (jam.kind === 'video' && Date.now() < jam.settleUntil) return;
  clearTimeout(jamPushTimer);
  jam.pushing = true; // mientras no llegue al server, jamCorrect no lo deshace
  jamPushTimer = setTimeout(() => {
    fetch(`/api/jam/${jam.code}/state`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(jamState()) })
      .then((r) => r.json()).then((v) => { if (v && v.version) { jam.version = v.version; jam.view = v; jam.receivedAt = Date.now(); syncJamButton(); } }).catch(() => {}).finally(() => { jam.pushing = false; });
  }, 300);
}
for (const ev of ['play', 'pause', 'seeked']) onAudio(ev, () => {
  if (ev === 'seeked' && jam.ownSeek != null) {
    const mine = Math.abs(audio.currentTime - jam.ownSeek) < 0.3; // lo movió jamCorrect, no la persona
    jam.ownSeek = null;
    if (mine) return;
  }
  if (ev === 'pause' && audio.ended) return; // terminó la canción: sigue la próxima
  if (jam.kind === 'music') jamPush();
});
function jamSeek(sec) {
  jam.ownSeek = Math.max(0, sec);
  jam.jumpedAt = Date.now();
  jam.learnLead = true;
  audio.currentTime = Math.max(0, sec);
}
// Escuchar juntos, dos veces por segundo: compara el segundo de aquí con el de la sesión y lo acomoda sin mover a los
// demás. Poca diferencia: un poquito más rápido o más lento (no se nota). Más de medio segundo: un salto.
// La misma cuenta que el iPhone (Core/Jam.swift) y Android (Jam.kt).
function jamCorrect() {
  const v = jam.view;
  if (!jamMusicOn() || !v || !state.current || state.current.kind !== 'audio') { jam.drift = null; return; }
  if (state.current.id === v.current && isFinite(audio.duration)) jam.dur = { id: v.current, secs: audio.duration };
  if (jam.pushing || (window.ticoEnGrupo && window.ticoEnGrupo())) return; // se está mandando algo de aquí, o manda el grupo de cuartos
  if (typeof syncClock === 'function' && Date.now() - xtra.clockAt > 60000 && !jam.clocking) { jam.clocking = true; syncClock().finally(() => { jam.clocking = false; }); }
  const rate = (x) => { if (Math.abs(audio.playbackRate - x) > 0.001) audio.playbackRate = x; };
  if (!v.playing) { jam.drift = null; jam.nudging = false; rate(1); return; }
  if (state.current.id !== v.current || audio.paused || audio.seeking || audio.readyState < 3) return;
  const target = jamNow(v) + (typeof xtra !== 'undefined' ? (xtra.delayMs || 0) / 1000 : 0);
  if (audio.duration && target > audio.duration - 1) { jam.nudging = false; rate(1); return; } // ya se acaba: la siguiente entra sola
  const d = audio.currentTime - target;
  jam.drift = d;
  if (jam.learnLead) { jam.learnLead = false; if (Math.abs(d) < 5) jam.lead = Math.min(3, Math.max(0, jam.lead - d)); }
  if (Math.abs(d) > 0.5 && Date.now() - jam.jumpedAt > Math.min(30000, 2000 * 2 ** jam.jumps)) {
    jam.jumps++; jam.nudging = false; rate(1); jamSeek(target + jam.lead); return;
  }
  if (Math.abs(d) < 0.15) jam.jumps = 0;
  if (Math.abs(d) > 0.06) jam.nudging = true; else if (Math.abs(d) < 0.02) jam.nudging = false;
  const step = Math.abs(d) > 0.2 ? 0.05 : 0.02;
  rate(!jam.nudging ? 1 : d < 0 ? 1 + step : 1 - step);
}
setInterval(() => { jamCorrect(); const n = $('#jam-drift'); if (n) n.textContent = jamDriftText(); }, 500);
const jamDriftText = () => (jam.drift == null ? '' : Math.abs(jam.drift) < 0.15 ? 'En sincronía con los demás.'
  : `Este aparato va ${Math.abs(jam.drift).toFixed(1).replace('.', ',')} s ${jam.drift > 0 ? 'adelante' : 'atrás'}; se está acomodando solo.`);
// Ver juntos: la película sigue a la sesión; pausar o adelantar aquí les llega a los demás.
function videoJamApply(v, cur) {
  const sync = () => {
    jam.applying = Date.now();
    const pos = jamNow(v);
    if (Math.abs(position() - pos) > 30 && state.current && jamSameTitle(state.current.id, v.current)) jamNote(`sigue a ${v.by || 'la sesión'}: de ${jamHms(position())} a ${jamHms(pos)}`);
    if (Math.abs(position() - pos) > 2) { jam.settleUntil = Date.now() + 15000; seekTo(Math.max(0, pos)); }
    if (v.playing && video.paused) video.play().catch(() => {});
    if (!v.playing && !video.paused) video.pause();
  };
  // Otra versión del mismo título (4K aquí, 1080p allá): se sigue con la de este aparato.
  if (!state.current || !jamSameTitle(state.current.id, v.current)) {
    playItem(cur, [cur]);
    video.addEventListener('loadedmetadata', sync, { once: true });
  } else sync();
}
for (const ev of ['play', 'pause', 'seeked']) video.addEventListener(ev, () => { if (jam.kind === 'video' && watchingVideo()) jamPush(); });
video.addEventListener('playing', () => {
  if (jam.settleUntil > Date.now()) jam.settleUntil = Date.now() + 500; // ya cargó el salto que pidió la sesión
  if (jam.kind === 'video' && jam.view && watchingVideo() && !jamSameTitle(state.current.id, jam.view.current)) jamPush();
});
// Cada segundo: si este aparato se quedó atrás o adelante (se trabó cargando), se pone solo en el segundo de la
// sesión sin avisar a los demás. Antes no se corregía y al primer toque de alguien los demás brincaban.
// Ver juntos: un poquito más rápido o más lento (1,05 / 0,95) para alcanzar a los demás sin brincar.
function jamRate(f) {
  const base = video.defaultPlaybackRate || 1;
  if (Math.abs(video.playbackRate - base * f) > 0.001) video.playbackRate = base * f;
}
setInterval(() => {
  const v = jam.view;
  if (!jam.code || jam.kind !== 'video' || !v || !v.playing || !watchingVideo() || video.paused || video.readyState < 3) { jamRate(1); return; }
  const now = Date.now();
  if (now - jam.applying < 2500 || now < jam.settleUntil || !jamSameTitle(state.current.id, v.current)) return;
  const target = jamNow(v);
  const drift = position() - target; // + = este aparato va adelantado
  if (Math.abs(drift) <= 3) {
    if (drift < -0.4) jamRate(1.05); else if (drift > 0.4) jamRate(0.95); else if (Math.abs(drift) < 0.15) jamRate(1);
    if (video.playbackRate === (video.defaultPlaybackRate || 1)) { jam.nudgeSince = 0; return; }
    if (!jam.nudgeSince) jam.nudgeSince = now;
    // Respaldo: si en 12 s no lo logró, se brinca al segundo de la sesión.
    if (Math.abs(drift) < 1 || now - jam.nudgeSince < 12000) return;
  }
  {
    jamRate(1);
    jam.nudgeSince = 0;
    if (now - jam.corrected < 8000) return;
    jam.corrected = now;
    // Más de 30 s: antes de brincar se pregunta al servidor por dónde va de verdad (lo guardado aquí puede ser viejo).
    if (Math.abs(drift) > 30) { jamRecheck(jam.code, position()); return; }
    jam.applying = now;
    jam.settleUntil = now + 15000;
    seekTo(Math.max(0, target));
  }
}, 1000);
function jamHms(sec) {
  const t = Math.max(0, Math.floor(sec || 0));
  const p = (n) => String(n).padStart(2, '0');
  return t >= 3600 ? `${Math.floor(t / 3600)}:${p(Math.floor(t / 60) % 60)}:${p(t % 60)}` : `${Math.floor(t / 60)}:${p(t % 60)}`;
}
// Anota en el registro de Ver juntos del servidor algo que este aparato hizo por su cuenta (brincos para alcanzar).
function jamNote(text) {
  if (!jam.code) return;
  fetch(`/api/jam/${jam.code}/note`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) }).catch(() => {});
}
async function jamRecheck(code, mine) {
  const v = await fetch(`/api/jam/${code}`).then((r) => r.json()).catch(() => null);
  if (!v || v.ended || jam.code !== code) return;
  if (Math.abs(mine - v.position) > 30) jamNote(`iba en ${jamHms(mine)} y la sesión en ${jamHms(v.position)}: brinca para alcanzarla`);
  jamApply(v);
}
onAudio('playing', () => { if (jam.code && jam.view && state.current && state.current.id !== jam.view.current) jamPush(); });
function syncJamButton() {
  const vb = $('#v-jam');
  if (vb) {
    vb.classList.toggle('on', !!jam.code && jam.kind === 'video');
    vb.title = jam.code && jam.kind === 'video' ? `Viendo juntos (código ${jam.code})` : 'Ver juntos';
  }
  if ($('#jam-friend')) syncJamFriend();
  const b = $('#m-jam');
  if (!b) return;
  b.classList.toggle('on', !!jam.code && jam.kind === 'music');
  b.title = jam.code ? `Escuchando juntos (código ${jam.code}): ${(jam.view && jam.view.members || []).map((m) => m.name).join(', ')}` : 'Escuchar juntos';
}
async function openJamDialog(forVideo) {
  forVideo = forVideo === true;
  const name = forVideo ? 'Ver juntos' : 'Escuchar juntos';
  const dlg = el('dialog', { class: 'radio-dialog jam-dialog' });
  const close = () => { dlg.close(); dlg.remove(); };
  const box = el('div', {});
  const fill = async () => {
    const r = await fetch('/api/jam').then((x) => x.json()).catch(() => ({ mine: null, open: [] }));
    if (r.mine && !jam.code) jamFollow(r.mine);
    const v = jam.code ? (jam.view || r.mine) : null;
    if (v) {
      const host = state.me && v.hostId === state.me.id;
      box.replaceChildren(
        el('p', { class: 'card-sub' }, 'Código para que se unan desde otro aparato:'),
        el('div', { class: 'jam-code' }, v.code),
        el('p', {}, el('strong', {}, v.kind === 'video' ? 'Viendo: ' : 'Escuchando: '), v.members.map((m) => m.name).join(', ')),
        v.kind === 'video' ? null : el('p', { class: 'card-sub', id: 'jam-drift' }, jamDriftText()),
        el('p', { class: 'card-sub' }, v.kind === 'video' ? 'Todos pueden poner pausa o adelantar; a los demás les pasa igual.' : 'Todos pueden poner pausa, saltar, elegir otra canción o agregar a la fila (botón + de cada canción).'),
        el('button', { class: 'secondary', onclick: async () => { await jamLeave(host); close(); } }, host ? 'Terminar para todos' : 'Salir'));
      return;
    }
    const code = el('input', { type: 'text', inputmode: 'numeric', maxlength: 4, placeholder: '1234', 'aria-label': 'Código', class: 'jam-input' });
    const playing = state.current && state.current.kind === (forVideo ? 'video' : 'audio');
    box.replaceChildren(
      el('p', { class: 'card-sub' }, forVideo ? 'Vean la misma película o serie al mismo tiempo, cada quien en su pantalla (aunque estén lejos).' : 'Escuchen la misma música al mismo tiempo, cada quien en su aparato (aunque estén lejos).'),
      el('button', { class: 'primary', disabled: !playing, onclick: async () => { if (await jamStart()) fill(); } }, forVideo ? 'Empezar con lo que estoy viendo' : 'Empezar con lo que suena'),
      playing ? null : el('p', { class: 'card-sub' }, forVideo ? 'Ponga una película o un episodio primero.' : 'Ponga a sonar algo primero.'),
      ...(r.open || []).filter((j) => (j.kind === 'video') === forVideo).map((j) => el('button', { class: 'secondary jam-open', onclick: async () => { if (await jamJoin(j.code)) fill(); } },
        `Unirse a ${j.hostName} (${j.members.length === 1 ? '1 persona' : `${j.members.length} personas`})`)),
      el('div', { class: 'sound-row' }, code, el('button', { class: 'secondary', onclick: async () => { if (/^\d{4}$/.test(code.value) && await jamJoin(code.value)) fill(); } }, 'Unirse con código')));
  };
  dlg.append(el('h3', {}, name), box, el('div', { class: 'dialog-actions' }, el('button', { class: 'secondary', onclick: close }, 'Cerrar')));
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  document.body.append(dlg);
  dlg.showModal();
  fill();
}
$('#m-sleep').before(el('button', { class: 'icon', id: 'm-jam', title: 'Escuchar juntos', onclick: () => openJamDialog(false) }, '👥'));
$('#close').before(el('button', { id: 'v-jam', title: 'Ver juntos', onclick: () => openJamDialog(true) }, '👥'));
$('#close').addEventListener('click', () => { if (jam.code && jam.kind === 'video') jamLeave(); });
// Un amigo está escuchando música en una sesión: sale un botón junto a la foto para unirse con un toque.
$('#user-chip').before(el('button', { id: 'jam-friend', class: 'jam-friend', hidden: true, onclick: () => openJamDialog(false) }, '👥 Escuchar juntos'));
function syncJamFriend() {
  const s = jam.open[0];
  const b = $('#jam-friend');
  b.hidden = !s && !jamMusicOn();
  b.classList.toggle('on', jamMusicOn());
  b.title = jamMusicOn() ? 'Estás escuchando juntos' : s ? `${s.hostName} está escuchando música: toca para unirte` : '';
}
async function pollJamFriends() {
  if (document.hidden || !state.me) return;
  const r = await fetch('/api/jam').then((x) => (x.ok ? x.json() : null)).catch(() => null);
  if (r) { jam.open = (r.open || []).filter((j) => j.kind !== 'video'); syncJamFriend(); }
}
setInterval(pollJamFriends, 20000);
setTimeout(pollJamFriends, 3000);
document.addEventListener('visibilitychange', pollJamFriends);
// Si este usuario ya estaba en una sesión (otra pestaña, recargó la página), sigue en ella.
fetch('/api/jam').then((r) => (r.ok ? r.json() : null)).then((r) => { if (r && r.mine && !jam.code) jamFollow(r.mine); }).catch(() => {});


// ---------- Podcasts y audiolibros ----------
// Se tocan en el mismo reproductor de música (kind 'listen'), a la velocidad de cada quien, y el server guarda
// dónde quedó cada episodio o libro (también lo ven el iPhone y Android).
const listenState = { speed: 1, progress: {}, lastSave: 0 };
const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2];
async function loadListen() {
  const r = await fetch('/api/me/escuchar').then((x) => x.json()).catch(() => null);
  if (r) { listenState.speed = r.speed || 1; listenState.progress = r.progress || {}; }
}
function saveListen(done = false) {
  const it = state.current;
  if (!it || it.kind !== 'listen') return;
  const body = { key: it.key, pos: done ? it.dur || audio.duration || 0 : audio.currentTime, dur: (isFinite(audio.duration) && audio.duration) || it.dur || 0, done, track: it.track };
  listenState.progress[it.key] = { ...body, at: Date.now() };
  listenState.lastSave = Date.now();
  fetch('/api/me/escuchar', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {});
}
onAudio('timeupdate', () => { if (state.current && state.current.kind === 'listen' && Date.now() - listenState.lastSave > 15000) saveListen(); });
onAudio('pause', () => { if (state.current && state.current.kind === 'listen') saveListen(); });
function setSpeed(v) {
  listenState.speed = v;
  if (state.current && state.current.kind === 'listen') for (const a of audioEls) { a.defaultPlaybackRate = v; a.playbackRate = v; }
  fetch('/api/me/escuchar', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ speed: v }) }).catch(() => {});
}
function speedPicker() {
  const sel = el('select', { title: 'Velocidad', onchange: (e) => setSpeed(Number(e.target.value)) },
    ...SPEEDS.map((v) => el('option', { value: v, selected: v === listenState.speed }, `${v}×`)));
  return el('label', { class: 'card-sub' }, 'Velocidad ', sel);
}
const leftText = (p, dur) => (p && p.done ? '✓ Escuchado' : p && p.pos > 5 && dur ? `Quedan ${fmtDuration(Math.max(60, dur - p.pos))}` : dur ? fmtDuration(dur) : '');

async function renderPodcasts(body) {
  await loadListen();
  const q = el('input', { type: 'search', placeholder: 'Buscar podcasts (o pegar el enlace RSS)', style: 'flex:1' });
  const found = el('div', { class: 'grid square' });
  const msg = el('p', { class: 'card-sub', 'aria-live': 'polite' });
  const subscribe = async (feedUrl) => {
    msg.textContent = 'Suscribiendo…';
    const r = await fetch('/api/me/podcasts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ feedUrl }) })
      .then((x) => x.json()).catch(() => ({ error: 'No hay conexión con el servidor' }));
    if (r.error) { msg.textContent = r.error; return; }
    location.hash = `#/musica/podcast/${r.id}`;
  };
  const search = async () => {
    const v = q.value.trim();
    if (!v) return;
    if (/^(https?|feed|itpc|pcast):\/\//i.test(v)) return subscribe(v);
    msg.textContent = 'Buscando…';
    const r = await fetch(`/api/podcasts/buscar?q=${encodeURIComponent(v)}`).then((x) => x.json()).catch(() => ({ error: 'No hay conexión con el servidor' }));
    msg.textContent = r.error || (r.results.length ? '' : 'No encontré podcasts con ese nombre.');
    found.replaceChildren(...(r.results || []).map((x) => activate(el('div', { class: 'card album-card' },
      el('img', { class: 'thumb', src: x.image || '/icon-192.png', alt: '', loading: 'lazy' }),
      el('div', { class: 'card-title' }, x.title), el('div', { class: 'card-sub' }, x.author || '')), () => subscribe(x.feedUrl))));
  };
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter') search(); });
  body.append(el('div', { class: 'music-head' }, el('h2', { class: 'music-h' }, 'Podcasts')),
    el('div', { class: 'music-actions' }, q, el('button', { class: 'primary', onclick: search }, 'Buscar')), msg, found);
  const r = await fetch('/api/me/podcasts').then((x) => x.json()).catch(() => ({ podcasts: [] }));
  const mine = r.podcasts || [];
  renderListenGoal(body);
  if (!mine.length) { body.append(el('p', { class: 'card-sub' }, 'Todavía no sigue ningún podcast. Búsquelo arriba y tóquelo para suscribirse.')); return; }
  // Lo nuevo sin escuchar de todos los que sigue.
  const fresh = mine.flatMap((f) => f.episodes.slice(0, 5).map((e) => ({ f, e }))).filter(({ f, e }) => !(listenState.progress[`e:${f.id}:${e.id}`] || {}).done)
    .sort((a, b) => (b.e.date || 0) - (a.e.date || 0)).slice(0, 10);
  if (fresh.length) {
    body.append(el('h3', { class: 'row-title' }, 'Episodios nuevos'));
    body.append(episodeList(fresh));
  }
  body.append(el('h3', { class: 'row-title' }, 'Mis podcasts'));
  const grid = el('div', { class: 'grid square' });
  for (const f of mine) grid.append(activate(el('div', { class: 'card album-card' }, el('img', { class: 'thumb', src: f.image || '/icon-192.png', alt: '', loading: 'lazy' }),
    el('div', { class: 'card-title' }, f.title), el('div', { class: 'card-sub' }, f.author || '')), () => { location.hash = `#/musica/podcast/${f.id}`; }));
  body.append(grid);
}
function episodeItem(f, e) {
  const key = `e:${f.id}:${e.id}`;
  const p = listenState.progress[key];
  return { id: `ep:${f.id}:${e.id}`, kind: 'listen', key, title: e.title, sub: f.title, art: e.image || f.image, stream: `/podcast/${f.id}/${e.id}`,
    dur: e.duration, start: p && !p.done ? p.pos : 0 };
}
function episodeList(rows) {
  const list = el('div', { class: 'song-table' });
  const queue = rows.map(({ f, e }) => episodeItem(f, e));
  rows.forEach(({ f, e }, i) => {
    const p = listenState.progress[`e:${f.id}:${e.id}`];
    list.append(activate(el('div', { class: 'playlist-pick-row' }, el('img', { class: 'thumb', src: e.image || f.image || '/icon-192.png', alt: '', loading: 'lazy' }),
      el('span', {}, el('strong', {}, e.title), el('span', { class: 'card-sub' }, ' · ', [e.date ? new Date(e.date).toLocaleDateString('es-CR') : '', leftText(p, e.duration)].filter(Boolean).join(' · ')))),
    () => playItem(queue[i], queue)));
  });
  return list;
}
async function renderPodcast(body, id) {
  await loadListen();
  const f = await fetch(`/api/podcasts/${id}`).then((x) => x.json()).catch(() => null);
  if (!f || f.error && !f.episodes) { body.append(el('p', {}, 'Ese podcast no existe.')); return; }
  body.append(el('div', { class: 'album-hero' }, el('div', { class: 'album-hero-art' }, el('img', { src: f.image || '/icon-192.png', alt: '' })),
    el('div', { class: 'album-hero-info' }, el('h2', {}, f.title), el('div', { class: 'card-sub' }, f.author || ''),
      f.description ? el('p', { class: 'card-sub' }, f.description) : null, speedPicker(),
      el('div', { class: 'playlist-tools' }, podcastAutoButton(f.id), el('button', { class: 'link-btn danger', onclick: async () => {
        await fetch(`/api/me/podcasts/${f.id}`, { method: 'DELETE' }).catch(() => {});
        location.hash = '#/musica/podcasts';
      } }, 'Dejar de seguir')))));
  body.append(episodeList(f.episodes.map((e) => ({ f, e }))));
  renderBookmarkList(body, null, (bm) => {
    const e = f.episodes.find((x) => `e:${f.id}:${x.id}` === bm.key);
    if (e) { const it = { ...episodeItem(f, e), start: bm.t }; playItem(it, [it]); }
  }, (bm) => bm.key.startsWith(`e:${f.id}:`));
}

async function renderBooks(body) {
  await loadListen();
  const r = await fetch('/api/audiolibros').then((x) => x.json()).catch(() => ({ books: [] }));
  body.append(el('div', { class: 'music-head' }, el('h2', { class: 'music-h' }, 'Audiolibros')));
  renderListenGoal(body);
  if (!r.books.length) {
    body.append(el('p', { class: 'card-sub' }, state.me && state.me.admin ? 'Todavía no hay audiolibros. En ⚙ Bibliotecas cree una biblioteca de tipo «Audiolibros» con la carpeta donde los tiene (una carpeta por libro).'
      : 'Todavía no hay audiolibros en TicoVibes.'));
    return;
  }
  const started = r.books.filter((b) => { const p = listenState.progress[`b:${b.id}`]; return p && !p.done; });
  const card = (b) => {
    const p = listenState.progress[`b:${b.id}`];
    return activate(el('div', { class: 'card album-card' }, el('img', { class: 'thumb', src: b.cover ? `/api/audiolibros/${b.id}/portada` : '/icon-192.png', alt: '', loading: 'lazy' }),
      el('div', { class: 'card-title' }, b.title), el('div', { class: 'card-sub' }, [b.author, p && p.done ? '✓ Terminado' : ''].filter(Boolean).join(' · '))),
    () => { location.hash = `#/musica/audiolibro/${b.id}`; });
  };
  if (started.length) { body.append(el('h3', { class: 'row-title' }, 'Seguir escuchando')); const g = el('div', { class: 'grid square' }); started.forEach((b) => g.append(card(b))); body.append(g); }
  body.append(el('h3', { class: 'row-title' }, 'Todos'));
  const g = el('div', { class: 'grid square' });
  r.books.forEach((b) => g.append(card(b)));
  body.append(g);
}
function bookQueue(b, from = 0, start = 0) {
  const art = b.cover ? `/api/audiolibros/${b.id}/portada` : null;
  return b.tracks.slice(from).map((t, i) => ({ id: `bk:${b.id}:${t.n}`, kind: 'listen', key: `b:${b.id}`, track: t.n, title: t.title, sub: [b.title, b.author].filter(Boolean).join(' · '),
    art, stream: `/audiolibro/${b.id}/${t.n}`, dur: t.duration, start: i === 0 ? start : 0, chapters: t.chapters || null }));
}
async function renderBook(body, id) {
  await loadListen();
  const r = await fetch('/api/audiolibros').then((x) => x.json()).catch(() => ({ books: [] }));
  const b = r.books.find((x) => x.id === id);
  if (!b) { body.append(el('p', {}, 'Ese audiolibro ya no está.')); return; }
  const p = listenState.progress[`b:${b.id}`];
  const resume = p && !p.done ? Math.min(p.track || 0, b.tracks.length - 1) : 0;
  body.append(el('div', { class: 'album-hero' }, el('div', { class: 'album-hero-art' }, el('img', { src: b.cover ? `/api/audiolibros/${b.id}/portada` : '/icon-192.png', alt: '' })),
    el('div', { class: 'album-hero-info' }, el('h2', {}, b.title), el('div', { class: 'card-sub' }, [b.author, b.duration ? fmtDuration(b.duration) : '', `${b.tracks.length} capítulos`].filter(Boolean).join(' · ')),
      el('div', { class: 'music-actions' }, el('button', { class: 'primary', onclick: () => { const q = bookQueue(b, resume, p && !p.done ? p.pos : 0); playItem(q[0], q); } },
        p && !p.done && (p.pos > 5 || resume > 0) ? `▶ Seguir (capítulo ${resume + 1})` : '▶ Escuchar')), speedPicker())));
  renderListenGoal(body);
  renderBookmarkList(body, `b:${b.id}`, (bm) => { const q = bookQueue(b, Math.min(bm.track || 0, b.tracks.length - 1), bm.t); playItem(q[0], q); });
  const list = el('div', { class: 'song-table' });
  b.tracks.forEach((t, i) => list.append(activate(el('div', { class: 'playlist-pick-row' },
    el('span', {}, el('strong', {}, `${i + 1}. ${t.title}`), el('span', { class: 'card-sub' }, t.duration ? ` · ${fmtDuration(t.duration)}` : '', p && !p.done && resume === i ? ' · aquí va' : ''))),
  () => { const q = bookQueue(b, i); playItem(q[0], q); })));
  body.append(list);
}
