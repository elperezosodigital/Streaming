// En vivo: radio y TV de Costa Rica.
// Se carga antes de app.js y solo declara: usa lo de app.js (state, el, $, playItem…) cuando alguien abre la pantalla.
'use strict';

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
