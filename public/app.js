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

// ---------- Radio, canciones y audiolibros: qué hacer según lo que pase con el audio ----------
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


// Podcasts y audiolibros (vistas-escuchar.js): guardar por dónde va.
onAudio('timeupdate', () => { if (state.current && state.current.kind === 'listen' && Date.now() - listenState.lastSave > 15000) saveListen(); });
onAudio('pause', () => { if (state.current && state.current.kind === 'listen') saveListen(); });
