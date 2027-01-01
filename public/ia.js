// Inteligencia artificial en la web (docs/inteligencia-artificial.md). Todo funciona sin modelos instalados:
//  - Buscar por frase de diálogo y por significado (en Películas y Series, al escribir en el buscador).
//  - «Más como esto» (series y en el reproductor), «Lo que pasó antes» y el reparto al pausar.
//  - Ajustar subtítulos desfasados automáticamente (y generar subtítulos con IA, solo el administrador).
//  - Canciones parecidas por sonido, radio de una canción, camino entre dos canciones y playlists por descripción.
//  - ⚙ Inteligencia artificial (administrador): proveedor de IA, Whisper, estado y cómo instalarlos.
// Usa las ayudas de app.js (el, $, state, playItem, renderRecent, activate, fmtTime…).
'use strict';

const iaGet = (u) => fetch(u).then((r) => (r.ok ? r.json() : null)).catch(() => null);
async function iaSend(method, u, body) {
  const r = await fetch(u, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'No se pudo');
  return d;
}
const iaToast = (t) => (typeof showToast === 'function' ? showToast(t) : alert(t));
const minLabel = (t) => { const s = Math.max(0, Math.round(t)); const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(s % 60).padStart(2, '0')}`; };

// ---------- Buscar por frase y por significado ----------
// type: 'movie' o 'show'. Se agrega debajo de los resultados de Películas o Series.
function iaSearch(main, q, type) {
  if (!q || q.trim().length < 3 || state.publicMode) return;
  const slot = el('div', { class: 'ia-search' });
  main.append(slot);
  const query = q.trim();
  const ctx=screenCatalogContext();
  const fresh = () => ctx.active() && slot.isConnected && state.query.toLowerCase() === q;
  iaGet(`/api/significado?q=${encodeURIComponent(query)}`).then(async (d) => {
    if (!d || !fresh()) return;
    const results=d.results.filter(t=>t.type===type).slice(0,12);
    let resolved=null;
    if(partialHome) {try{resolved=await TicoCatalogPages.details(ctx.request,results.map(t=>t.id),ctx.active);}catch(_){return;}}
    if(!fresh())return;
    const list = results.map((t) => {
      if (t.type === 'show') return { id: t.id, title: t.title, sub: t.year || '', open: () => { location.hash = `#/series/${t.id}`; } };
      const it = resolved?resolved.get(t.id):state.byId.get(t.id);
      return it && { id: it.id, title: it.title, sub: it.year || '', open: () => playItem(it, null) };
    }).filter(Boolean).slice(0, 12);
    if (!list.length) return;
    const box = el('div');
    renderRecent(box, list, d.mode === 'ia' ? 'Por lo que trata (con IA)' : 'Por lo que trata');
    slot.prepend(box);
    if (/Nada coincide/.test($('#status').textContent)) $('#status').textContent = '';
  });
  iaGet(`/api/frases?q=${encodeURIComponent(query)}`).then(async (d) => {
    if (!d || !fresh()) return;
    const hits = d.results.filter((h) => (type === 'show' ? !!h.showId : !h.showId));
    if (!hits.length) return;
    let resolved=null;
    if(partialHome) {try{resolved=await TicoCatalogPages.details(ctx.request,hits.slice(0,12).map(t=>t.id),ctx.active);}catch(_){return;}}
    if(!fresh())return;
    const list = el('div', { class: 'ia-lines' });
    for (const h of hits.slice(0, 12)) {
      const it = resolved?resolved.get(h.id):state.byId.get(h.id);
      if (!it) continue;
      list.append(activate(el('div', { class: 'ia-line' },
        el('img', { src: `/art/${h.id}`, alt: '', loading: 'lazy', onerror: (e) => { e.target.style.visibility = 'hidden'; } }),
        el('div', {}, el('div', { class: 'card-title' }, h.title, h.sub ? el('span', { class: 'card-sub' }, ` · ${h.sub}`) : null),
          el('div', { class: 'ia-quote' }, `«${h.line}»`),
          el('div', { class: 'card-sub' }, `Minuto ${minLabel(h.t)} · tocar para ver esa escena`))),
      () => partialHome ? playRemoteVideo(it,{start:Math.max(0,h.t-3)}) : playItem(it,null,{start:Math.max(0,h.t-3)})));
    }
    slot.append(el('h2', { class: 'row-title' }, 'Frases dichas'), list);
    if (/Nada coincide/.test($('#status').textContent)) $('#status').textContent = '';
  });
}

// ---------- Más como esto ----------
async function moreLikeThis(slot, id, title = 'Más como esto') {
  const ctx=screenCatalogContext();
  const d = await iaGet(`/api/parecidos/${id}`);
  if (!d || !slot.isConnected || !ctx.active()) return;
  let resolved=null;
  if(partialHome||partialMovie) {try{resolved=await TicoCatalogPages.details(ctx.request,d.results.slice(0,20).map(t=>t.id),ctx.active);}catch(_){return;}}
  if(!ctx.active())return;
  const movies = state.items.filter((i) => i.category === 'movie');
  const list = d.results.slice(0,20).map((t) => {
    if (t.type === 'show') { const s = resolved?resolved.get(t.id):state.showById.get(t.id); return s && { id: s.id, title: s.name, sub: s.year || '', open: () => { location.hash = `#/series/${s.id}`; } }; }
    const it = resolved?resolved.get(t.id):state.byId.get(t.id);
    return it && { id: it.id, title: it.title, sub: it.year || '', open: () => playItem(it, resolved?[it]:movies) };
  }).filter(Boolean);
  if (list.length) renderRecent(slot, list, title);
}

// ---------- Reproductor: lo que pasó antes, reparto al pausar, ajustar y generar subtítulos ----------
const iaExtras = el('div', { id: 'ia-extras', hidden: true });
const iaMore = el('div', { id: 'ia-more' });
$('#now-plot').after(iaExtras, iaMore);
const beforeBtn = el('button', { id: 'before-btn', class: 'over-btn ia-before', hidden: true }, 'Lo que pasó antes');
const xray = el('div', { id: 'xray', hidden: true });
$('#video-box').append(beforeBtn, xray);
let castCache = new Map();
let xrayTimer = null;

async function showBefore(it) {
  const d = await iaGet(`/api/antes/${it.id}`);
  const close = () => dlg.remove();
  const body = !d || !d.episodes.length
    ? [el('p', {}, d && d.first ? 'Es el primer episodio: no hay nada antes.' : 'No hay resumen de los episodios anteriores.')]
    : d.episodes.map((e) => el('div', { class: 'ia-prev' }, el('img', { src: `/art/${e.id}`, alt: '', onerror: (ev) => { ev.target.remove(); } }),
      el('div', {}, el('strong', {}, `${e.code} · ${e.title}`), el('p', {}, e.plot || 'Sin resumen.'))));
  const dlg = el('dialog', { class: 'ia-dialog' }, el('h3', {}, 'Lo que pasó antes'), ...body,
    el('div', { class: 'dialog-actions' }, el('button', { class: 'primary', onclick: close }, 'Seguir viendo')));
  document.body.append(dlg);
  dlg.showModal();
}
beforeBtn.addEventListener('click', () => { beforeBtn.hidden = true; if (state.current) showBefore(state.current); });

async function castOf(it) {
  if (!castCache.has(it.id)) castCache.set(it.id, iaGet(`/api/reparto/${it.id}`));
  const d = await castCache.get(it.id);
  return (d && d.cast) || [];
}
video.addEventListener('pause', () => {
  clearTimeout(xrayTimer);
  const it = state.current;
  if (!it || it.kind !== 'video' || video.ended || state.publicMode) return;
  xrayTimer = setTimeout(async () => {
    if (!video.paused || state.current !== it) return;
    const cast = await castOf(it);
    if (!cast.length || !video.paused || state.current !== it) return;
    xray.replaceChildren(el('div', { class: 'xray-head' }, it.showId ? 'En este episodio' : 'En esta película'),
      el('div', { class: 'xray-list' }, ...cast.slice(0, 10).map((c) => el('div', { class: 'xray-person' },
        c.photo ? el('img', { src: c.photo, alt: '' }) : el('span', { class: 'xray-none' }, c.name.split(' ').map((w) => w[0]).slice(0, 2).join('')),
        el('div', {}, el('strong', {}, c.name), c.character ? el('span', {}, c.character) : null)))));
    xray.hidden = false;
  }, 900);
});
video.addEventListener('play', () => { clearTimeout(xrayTimer); xray.hidden = true; });
video.addEventListener('timeupdate', () => { if (!beforeBtn.hidden && position() > 40) beforeBtn.hidden = true; });

// Pista de subtítulos que se ve ahora (el mismo número que /api/subs/:id/:n), o -1.
function showingTrack() { return [...video.textTracks].findIndex((t) => t.mode === 'showing'); }
function reloadTrack(it, n) {
  const old = video.querySelectorAll('track')[n];
  if (!old) return;
  const fresh = el('track', { kind: 'subtitles', label: old.label, srclang: old.srclang, src: `${old.getAttribute('src').split('#')[0]}${old.getAttribute('src').includes('?') ? '&' : '?'}v=${Date.now()}` });
  old.replaceWith(fresh);
  setTimeout(() => { [...video.textTracks].forEach((t, i) => { t.mode = i === n ? 'showing' : 'disabled'; }); }, 50);
}
async function adjustSubs(it, btn) {
  const n = showingTrack();
  if (n < 0) { alert('Primero elige los subtítulos que se ven desfasados (en el botón de subtítulos del video).'); return; }
  btn.disabled = true;
  btn.textContent = 'Escuchando el audio…';
  try {
    let d = await iaSend('POST', `/api/subs/${it.id}/${n}/ajustar`);
    for (let i = 0; i < 600 && (d.state === 'esperando' || d.state === 'trabajando'); i++) {
      await new Promise((r) => setTimeout(r, 2000));
      if (state.current !== it) return;
      d = await iaGet(`/api/subs/${it.id}/${n}/ajustar`) || d;
    }
    if (d.state === 'error') throw new Error(d.error);
    if (d.state !== 'listo') throw new Error('Tardó demasiado. Prueba de nuevo en un rato.');
    reloadTrack(it, n);
    iaToast(d.changed ? `Listo: subtítulos corridos ${d.offset > 0 ? '+' : ''}${d.offset} s${d.scale !== 1 ? ' y con otra velocidad' : ''} (coinciden ${d.after} % con la voz).` : 'Los subtítulos ya estaban bien sincronizados.');
  } catch (err) { alert(err.message); }
  finally { btn.disabled = false; btn.textContent = 'Ajustar subtítulos automáticamente'; }
}

async function iaVideoStarted(it) {
  clearTimeout(xrayTimer); xray.hidden = true; beforeBtn.hidden = true;
  iaExtras.replaceChildren(); iaMore.replaceChildren();
  iaExtras.hidden = !it || it.kind !== 'video' || state.publicMode;
  if (iaExtras.hidden) return;
  const buttons = [];
  if (it.showId) {
    buttons.push(el('button', { onclick: () => showBefore(it) }, 'Lo que pasó antes'));
    const p = state.progress[it.id];
    if (!(p && !p.finished && p.t > 5)) iaGet(`/api/antes/${it.id}`).then((d) => { if (d && d.episodes.length && state.current === it) beforeBtn.hidden = false; });
  }
  if ((it.subtitles || []).length) {
    const b = el('button', { title: 'Escucha el audio y corre los subtítulos hasta que coincidan con la voz (tarda unos minutos)' }, 'Ajustar subtítulos automáticamente');
    b.addEventListener('click', () => adjustSubs(it, b));
    buttons.push(b);
  }
  if (state.me && state.me.isAdmin && !(it.subtitles || []).some((s) => (s.lang || '').startsWith('es'))) {
    buttons.push(el('button', { title: 'Con Whisper, en el server, como trabajo de fondo', onclick: async () => {
      try { await iaSend('POST', `/api/admin/subs-ia/${it.id}`); iaToast('Listo: se generan como trabajo de fondo (cuando nadie esté viendo video). Ver ⚙ Inteligencia artificial.'); }
      catch (err) { alert(err.message); }
    } }, 'Generar subtítulos con IA'));
  }
  iaExtras.append(...buttons);
  iaExtras.hidden = !buttons.length;
  moreLikeThis(iaMore, it.showId || it.id, it.showId ? 'Series parecidas' : 'Más como esto');
}

// ---------- Música: parecidas por sonido, radio y camino ----------
const MODE_TEXT = { sonido: 'por cómo suenan', audiomuse: 'por cómo suenan (AudioMuse-AI)', etiquetas: 'por artista, género y ritmo (todavía sin analizar el sonido)' };
async function playSongs(list, label) {
  await ensureTitles(list.map((s) => s.id));
  const items = list.map((s) => state.byId.get(s.id)).filter(Boolean);
  if (!items.length) { alert('No encontré esas canciones en esta biblioteca.'); return; }
  playItem(items[0], items);
  if (label) iaToast(label);
}
async function songRadio(s) {
  const d = await iaGet(`/api/sonido/radio/${s.id}`);
  if (!d || !d.songs.length) { alert('No pude armar la radio de esa canción.'); return; }
  playSongs(d.songs, `Radio de «${s.title}»: ${d.songs.length} canciones ${MODE_TEXT[d.mode] || ''}.`);
}
function songListDialog(title, sub, songs, extra) {
  const close = () => dlg.remove();
  const rows = el('div', { class: 'ia-songs' }, ...songs.map((x, i) => activate(el('div', { class: 'song' },
    el('img', { class: 'song-art', src: `/art/${x.id}`, alt: '', loading: 'lazy', onerror: (e) => { e.target.style.visibility = 'hidden'; } }),
    el('span', { class: 'song-title' }, el('span', {}, x.title), el('span', { class: 'song-artist' }, x.artist || ''), x.why ? el('span', { class: 'ia-why' }, x.why) : null),
    el('span', { class: 'd' }, x.bpm ? `${x.bpm} BPM` : '')), () => { close(); playSongs(songs.slice(i)); })));
  const dlg = el('dialog', { class: 'ia-dialog wide' }, el('h3', {}, title), sub ? el('p', { class: 'card-sub' }, sub) : null, rows,
    el('div', { class: 'dialog-actions' }, ...(extra ? extra(close) : []), el('button', { onclick: close }, 'Cerrar'),
      el('button', { class: 'primary', onclick: () => { close(); playSongs(songs); } }, '▶ Reproducir todo')));
  document.body.append(dlg);
  dlg.showModal();
}
async function similarSongs(s) {
  const d = await iaGet(`/api/sonido/parecidas/${s.id}`);
  if (!d || !d.songs.length) { alert('No encontré canciones parecidas.'); return; }
  songListDialog(`Parecidas a «${s.title}»`, `${d.note || ''} Elegidas ${MODE_TEXT[d.mode] || ''}.`.trim(), d.songs);
}
// Elegir otra canción escribiendo su nombre.
function pickSong(title, onPick) {
  const input = el('input', { type: 'search', placeholder: 'Nombre de la canción o del artista', autocomplete: 'off' });
  const list = el('div', { class: 'ia-songs' });
  const close = () => dlg.remove();
  let turn = 0;
  const draw = async () => {
    const q = input.value.trim(), mine = ++turn;
    if (q.length > 1 && (partialHome || partialMovie)) await new Promise((r) => setTimeout(r, 250));
    if (mine !== turn) return;
    const hits = q.length < 2 ? [] : await findSongs(q, 30).catch(() => []);
    if (mine !== turn) return;
    list.replaceChildren(...hits.map((x) => activate(el('div', { class: 'song' }, el('span', { class: 'song-title' }, el('span', {}, x.title), el('span', { class: 'song-artist' }, x.artist || ''))),
      () => { close(); onPick(x); })));
  };
  input.addEventListener('input', draw);
  const dlg = el('dialog', { class: 'ia-dialog' }, el('h3', {}, title), input, list,
    el('div', { class: 'dialog-actions' }, el('button', { onclick: close }, 'Cancelar')));
  document.body.append(dlg);
  dlg.showModal();
  input.focus();
}
function songPath(from) {
  pickSong(`Camino desde «${from.title}» hasta…`, async (to) => {
    const d = await iaGet(`/api/sonido/camino?de=${from.id}&a=${to.id}&n=12`);
    if (!d || !d.songs.length) { alert('No pude armar el camino.'); return; }
    songListDialog(`De «${from.title}» a «${to.title}»`, `${d.note || ''} Cada canción se parece un poco más a la última (${MODE_TEXT[d.mode] || ''}).`.trim(), d.songs);
  });
}
// Menú de una canción: radio, parecidas y camino.
function songSoundMenu(s) {
  const close = () => dlg.remove();
  const act = (label, fn) => el('button', { onclick: () => { close(); fn(s); } }, label);
  const dlg = el('dialog', { class: 'ia-dialog' }, el('h3', {}, s.title), el('p', { class: 'card-sub' }, s.artist || ''),
    el('div', { class: 'ia-menu' }, act('📻 Radio de esta canción', songRadio), act('≈ Canciones que suenan parecido', similarSongs), act('↝ Camino hasta otra canción…', songPath)),
    el('div', { class: 'dialog-actions' }, el('button', { onclick: close }, 'Cancelar')));
  document.body.append(dlg);
  dlg.showModal();
}
function soundButton(s) {
  return el('button', { class: 'song-more', title: 'Radio, parecidas por sonido y camino', 'aria-label': 'Radio y parecidas por sonido',
    onclick: (e) => { e.stopPropagation(); songSoundMenu(s); }, onkeydown: (e) => e.stopPropagation() }, '≈');
}
// En el mini reproductor: radio de la que suena.
const miniRadio = el('button', { class: 'icon', id: 'm-radio', title: 'Radio, parecidas por sonido y camino' }, '≈');
miniRadio.addEventListener('click', () => { if (state.current && state.current.kind === 'audio') songSoundMenu(state.current); });
$('#m-close').before(miniRadio);

// ---------- Playlist por descripción ----------
function openDescribePlaylist() {
  const input = el('input', { type: 'text', maxlength: 300, placeholder: 'Ej.: música para cocinar un domingo' });
  const msg = el('p', { class: 'card-sub' }, 'Describe el momento, el ánimo o el estilo. Cada canción viene con el porqué.');
  const go = el('button', { class: 'primary' }, 'Armar');
  const close = () => dlg.remove();
  const run = async () => {
    go.disabled = true; msg.textContent = 'Armando la lista…';
    try {
      const d = await iaSend('POST', '/api/me/playlist-ia', { text: input.value });
      close();
      songListDialog(d.name, `${d.mode === 'ia' ? 'Armada con IA.' : 'Armada con géneros, ritmo y energía.'}${d.note ? ` ${d.note}` : ''}`, d.songs, (closeList) => [
        el('button', { onclick: async () => {
          const r = await playlistCall('POST', '/api/me/playlists', { name: d.name, songs: d.songs.map((x) => x.id) });
          if (r) { closeList(); location.hash = `#/musica/playlist/${r.id}`; }
        } }, 'Guardar como playlist')]);
    } catch (err) { msg.textContent = err.message; go.disabled = false; }
  };
  go.addEventListener('click', run);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') run(); });
  const dlg = el('dialog', { class: 'ia-dialog' }, el('h3', {}, 'Playlist por descripción'), input, msg,
    el('div', { class: 'dialog-actions' }, el('button', { onclick: close }, 'Cancelar'), go));
  document.body.append(dlg);
  dlg.showModal();
  input.focus();
}

// Al cambiar de pantalla se cierran las ventanas de IA que quedaron abiertas.
window.addEventListener('hashchange', () => document.querySelectorAll('dialog.ia-dialog').forEach((d) => d.remove()));

// ---------- ⚙ Inteligencia artificial (administrador) ----------
async function renderIaAdmin(main) {
  const d = await iaGet('/api/admin/ia');
  if (route().view !== 'ia') return;
  main.replaceChildren(el('a', { class: 'back', href: '#/bibliotecas' }, '← Bibliotecas'), el('h2', { class: 'row-title' }, 'Inteligencia artificial'));
  if (!d) { main.append(el('p', {}, 'No se pudo leer el estado.')); return; }
  const s = d.settings;
  const sec = (title, ...kids) => el('section', { class: 'ia-admin' }, el('h3', {}, title), ...kids);
  const field = (label, input) => el('label', { class: 'field' }, el('span', {}, label), input);
  const input = (v, ph, type = 'text') => el('input', { type, value: v || '', placeholder: ph || '' });
  const typeSel = (v) => el('select', {}, ...[['auto', 'Detectar solo'], ['ollama', 'Ollama'], ['openai', 'Compatible con OpenAI']].map(([k, l]) => el('option', { value: k, selected: v === k }, l)));
  main.append(el('p', { class: 'card-sub' }, 'Todo funciona sin instalar nada: lo que no tenga IA usa métodos propios más sencillos. ',
    'Lo pesado (subtítulos con Whisper y los vectores para buscar por significado) va de noche, como trabajo de fondo, y nunca mientras alguien ve video.'));

  const fr = d.frases;
  const sg = d.significado;
  main.append(sec('Cómo va', el('ul', { class: 'ia-status' },
    el('li', {}, `Buscar por frase: ${fr.indexed} videos con subtítulos en el índice${fr.pending ? ` (faltan ${fr.pending})` : ''}.`),
    el('li', {}, `Buscar por significado: ${sg.withVector && s.embedReady ? `${sg.withVector} de ${sg.titles} títulos con vector de IA` : `sin IA (palabras y sinónimos) para ${sg.titles} títulos`}${sg.keywords ? ` · ${sg.keywords} con palabras clave de TMDB` : ''}${sg.error ? ` · ⚠ ${sg.error}` : ''}.`),
    el('li', {}, `Subtítulos generados: ${d.subgen.whisper.ready ? `Whisper listo (${d.subgen.whisper.model})` : '⚠ falta instalar Whisper'} · ${d.subgen.done} hechos · ${d.subgen.pending} videos sin subtítulos${d.subgen.current ? ` · ahora: ${d.subgen.current.title} (${d.subgen.current.done} de ${d.subgen.current.total} pedazos)` : ''}${d.subgen.waiting && d.subgen.whisper.ready ? ` · ${d.subgen.waiting}` : ''}.`),
    el('li', {}, `Subtítulos ajustados automáticamente: ${d.ajustes}.${d.ffmpeg ? '' : ' ⚠ Falta ffmpeg.'}`),
    el('li', {}, `Canciones parecidas por sonido: ${d.sonido.withPrint} de ${d.sonido.songs} canciones con su huella de sonido${d.sonido.audiomuse ? ' · AudioMuse-AI conectado' : ''}.`))));

  // Subtítulos generados (Whisper).
  const sgOn = el('input', { type: 'checkbox', checked: d.subgen.on });
  const hours = Array.from({ length: 24 }, (_, h) => h);
  const from = el('select', {}, ...hours.map((h) => el('option', { value: h, selected: h === d.subgen.from }, `${h}:00`)));
  const to = el('select', {}, ...hours.map((h) => el('option', { value: h, selected: h === d.subgen.to }, `${h}:00`)));
  const lang = el('select', {}, ...[['es', 'Español'], ['en', 'Inglés'], ['pt', 'Portugués']].map(([k, l]) => el('option', { value: k, selected: d.subgen.lang === k }, l)));
  main.append(sec('Subtítulos generados con IA (Whisper)',
    el('p', { class: 'card-sub' }, 'Para los videos que no traen subtítulos ni en el idioma preferido ni en el idioma que se habla. Whisper escribe lo que se dice ',
      '(no traduce). Aparecen como «Generados (IA)». ', d.subgen.whisper.ready ? '' : 'Para instalarlo, en el server corre scripts\\windows\\instalar-whisper.ps1 (lo mismo que «Identificar por audio»).'),
    el('label', { class: 'ctl-check' }, sgOn, ' Generar solos de noche'),
    el('div', { class: 'toolbar' }, field('Desde', from), field('Hasta', to), field('Idioma preferido', lang))));

  // Proveedor de IA.
  const eUrl = input(s.embedUrl, 'http://127.0.0.1:11434'); const eModel = input(s.embedModel, 'nomic-embed-text'); const eType = typeSel(s.embedType);
  const eKey = input('', s.embedKey ? '(guardada; escribe otra para cambiarla)' : 'Opcional', 'password');
  const cUrl = input(s.chatUrl, 'http://127.0.0.1:11434'); const cModel = input(s.chatModel, 'llama3.2:3b'); const cType = typeSel(s.chatType);
  const cKey = input('', s.chatKey ? '(guardada; escribe otra para cambiarla)' : 'Opcional', 'password');
  const amUrl = input(s.audiomuseUrl, 'http://127.0.0.1:8000');
  const out = el('p', { class: 'card-sub' });
  const probe = (which) => el('button', { onclick: async () => {
    await save(false);
    const r = await iaSend('POST', '/api/admin/ia/probar', { which }).catch((e) => ({ ok: false, error: e.message }));
    out.textContent = r.ok ? (which === 'chat' ? `✓ El modelo contestó: «${r.text}»` : `✓ Embeddings listos (${r.dims} números por texto)`) : `⚠ ${r.error}`;
  } }, 'Probar');
  const save = async (redraw = true) => {
    const body = { embedUrl: eUrl.value, embedModel: eModel.value, embedType: eType.value, chatUrl: cUrl.value, chatModel: cModel.value, chatType: cType.value,
      audiomuseUrl: amUrl.value, subgen: { on: sgOn.checked, from: Number(from.value), to: Number(to.value), lang: lang.value } };
    if (eKey.value) body.embedKey = eKey.value;
    if (cKey.value) body.chatKey = cKey.value;
    try { await iaSend('PUT', '/api/admin/ia', body); if (redraw) { iaToast('Guardado'); renderIaAdmin(main); } }
    catch (err) { alert(err.message); }
  };
  main.append(sec('Servidor de embeddings (buscar por significado y «Más como esto»)',
    el('p', { class: 'card-sub' }, 'Recomendado: Ollama en esta misma PC con el modelo nomic-embed-text (pequeño, sin tarjeta gráfica). ',
      'Instálalo con scripts\\windows\\instalar-ollama.ps1 y pon http://127.0.0.1:11434. También sirve cualquier servicio compatible con OpenAI (/v1/embeddings).'),
    el('div', { class: 'ia-form' }, field('Dirección', eUrl), field('Modelo', eModel), field('Tipo', eType), field('Clave', eKey)), probe('embed')));
  main.append(sec('Modelo de lenguaje (playlists por descripción)',
    el('p', { class: 'card-sub' }, 'Opcional. Con Ollama: llama3.2:3b o qwen2.5:3b (lentos pero sirven en el mini PC). También un servicio en la nube compatible con OpenAI ',
      '(con su clave). Sin modelo, las playlists se arman con géneros, ritmo y energía.'),
    el('div', { class: 'ia-form' }, field('Dirección', cUrl), field('Modelo', cModel), field('Tipo', cType), field('Clave', cKey)), probe('chat')));
  main.append(sec('AudioMuse-AI (opcional)',
    el('p', { class: 'card-sub' }, 'Si instalas AudioMuse-AI al lado (ver docs/inteligencia-artificial.md), las canciones parecidas, la radio y el camino se le preguntan primero a él. ',
      'Sin él, TicoVibes usa su propia huella de sonido (sale del análisis de la música).'),
    el('div', { class: 'ia-form' }, field('Dirección', amUrl))));
  main.append(out, el('div', { class: 'toolbar' }, el('button', { class: 'primary', onclick: () => save(true) }, 'Guardar')));
}
