// Video y TV en vivo en la web (ideas 8 a 19): guía de programación, canales propios 24/7, ver varios canales
// a la vez, grabar TV, realce de diálogos, modo cine, guardar y compartir escenas, filas de Inicio (temporada y
// las del admin), trivia con los celulares, feed de clips, Trakt y Letterboxd, y los ajustes del administrador.
// Usa lo de app.js (state, el, $, activate, thumb, playItem, render, route…) y de ver.js (videoPrefs, saveVideoPrefs).
'use strict';

const vtGet = (u) => fetch(u).then((r) => (r.ok ? r.json() : null)).catch(() => null);
async function vtSend(method, u, body) {
  const r = await fetch(u, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'No se pudo');
  return d;
}
const vtHour = (ms) => new Date(ms).toLocaleTimeString('es-CR', { hour: 'numeric', minute: '2-digit' });
const vtDay = (ms) => new Date(ms).toLocaleString('es-CR', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const narrowScreen = () => window.matchMedia('(max-width: 800px)').matches || window.matchMedia('(pointer: coarse)').matches;
function vtDialog(title, ...children) {
  const dlg = el('dialog', { class: 'dialog vt-dialog' }, el('h2', {}, title), ...children);
  const close = () => { dlg.close(); dlg.remove(); };
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  return { dlg, close };
}
// Hora local para <input type="datetime-local">.
function toLocalInput(ms) { const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60000); return d.toISOString().slice(0, 16); }

// =====================================================================================
// 10. Realce de diálogos y volumen parejo (botón en el reproductor; se guarda en el perfil)
// =====================================================================================
function dialogOn() { return typeof videoPrefs === 'function' && !!videoPrefs().dialogBoost; }
const vozBtn = el('button', { id: 'voz', hidden: true, title: 'Realce de diálogos y volumen parejo: se oyen mejor las voces y las explosiones no revientan' }, '🗣 Diálogos');
const sceneBtn = el('button', { id: 'scene', hidden: true, title: 'Guardar una escena (hasta 60 segundos) y compartirla con tus amigos' }, '✂ Escena');
$('#quality').after(vozBtn, sceneBtn);
function drawVoz() { vozBtn.classList.toggle('on', dialogOn()); vozBtn.textContent = dialogOn() ? '🗣 Diálogos: sí' : '🗣 Diálogos'; }
vozBtn.addEventListener('click', async () => {
  await saveVideoPrefs({ dialogBoost: !dialogOn() });
  drawVoz();
  if (state.current && state.current.kind === 'video') setSource(state.current, position());
});

// =====================================================================================
// 13. Guardar y compartir una escena (marcar inicio y fin mientras se ve)
// =====================================================================================
let sceneStart = null;
function resetScene() { sceneStart = null; sceneBtn.textContent = '✂ Escena'; sceneBtn.classList.remove('on'); }
sceneBtn.addEventListener('click', () => {
  const it = state.current;
  if (!it || it.kind !== 'video') return;
  const t = position();
  if (sceneStart == null) {
    sceneStart = t;
    sceneBtn.classList.add('on');
    sceneBtn.textContent = `✂ Marcar el final (desde ${fmtTime(t)})`;
    return;
  }
  let a = Math.min(sceneStart, t); let b = Math.max(sceneStart, t);
  if (b - a > 60) b = a + 60;
  if (b - a < 2) b = a + 10;
  resetScene();
  openSceneDialog(it, a, b);
});
async function openSceneDialog(it, a, b) {
  const friends = ((await vtGet('/api/me/friends')) || {}).friends || [];
  const note = el('input', { maxlength: 140, placeholder: 'Un comentario (opcional)' });
  const boxes = friends.map((f) => { const c = el('input', { type: 'checkbox', value: f.id }); return { c, row: el('label', { class: 'check' }, c, ' ', f.name) }; });
  const msg = el('p', { class: 'form-error' });
  const { close } = vtDialog('Guardar escena',
    el('p', { class: 'card-sub' }, `${it.showId ? `${it.showName} · ${epCode(it)}` : it.title}: de ${fmtTime(a)} a ${fmtTime(b)} (${Math.round(b - a)} s).`),
    el('label', { class: 'field' }, el('span', {}, 'Comentario'), note),
    friends.length ? el('div', {}, el('div', { class: 'card-sub' }, 'Compartir con:'), ...boxes.map((x) => x.row))
      : el('p', { class: 'card-sub' }, 'Todavía no tienes amigos agregados: la escena queda solo para ti (Perfil → Amigos).'),
    el('p', { class: 'card-sub' }, 'Solo se ve dentro de la familia, en casa o por Tailscale.'),
    msg,
    el('div', { class: 'dialog-actions' }, el('button', { class: 'secondary', onclick: () => close() }, 'Cancelar'),
      el('button', { class: 'primary', onclick: async () => {
        try {
          await vtSend('POST', '/api/escenas', { itemId: it.id, start: a, end: b, note: note.value, to: boxes.filter((x) => x.c.checked).map((x) => x.c.value) });
          close();
          $('#status').textContent = 'Escena guardada: se está cortando. La ves en Perfil → Mis escenas.';
        } catch (e) { msg.textContent = e.message; }
      } }, 'Guardar')));
}

// Cada vez que empieza algo en el reproductor (se suma a lo que hace ver.js).
const vtBaseVideoStarted = videoStarted;
videoStarted = function (it) { // eslint-disable-line no-func-assign
  vtBaseVideoStarted(it);
  const video = it && it.kind === 'video';
  vozBtn.hidden = !video || !state.ffmpeg;
  sceneBtn.hidden = !video || state.publicMode;
  resetScene();
  drawVoz();
};

// =====================================================================================
// 14. Modo cine: tráilers de otras películas antes de la película
// 12. Canales 24/7: entrar en el minuto que toca
// =====================================================================================
let forcedStart = null; // { id, t }
function takeForcedStart(it) {
  if (!forcedStart || forcedStart.id !== it.id) return null;
  const t = forcedStart.t; forcedStart = null; return t;
}
let canalPlaying = null; // canal 24/7 que se está viendo (al terminar, sigue con lo que toca)
const vtBasePlayItem = playItem;
playItem = async function (it, queue) { // eslint-disable-line no-func-assign
  if (!(it && it.kind === 'video' && canalPlaying && canalPlaying.itemId === it.id)) canalPlaying = null;
  const desktopApp = typeof desktop !== 'undefined' && desktop;
  if (it && it.kind === 'video' && it.category === 'movie' && !desktopApp && !(forcedStart && forcedStart.id === it.id) && videoPrefs().cinema) {
    const p = state.progress[it.id];
    if (!(p && !p.finished && p.t > 5)) {
      const r = await vtGet(`/api/cine/${it.id}`);
      if (r && r.on && r.trailers && r.trailers.length) return runCinema(r.trailers, it, () => vtBasePlayItem(it, queue));
    }
  }
  return vtBasePlayItem(it, queue);
};
function runCinema(trailers, movie, go) {
  if (typeof audio !== 'undefined' && audio && !audio.paused) audio.pause();
  let i = 0;
  const label = el('div', { class: 'cine-label' });
  const media = el('video', { autoplay: true, playsinline: true, controls: false });
  const done = () => { dlg.remove(); document.removeEventListener('keydown', onKey); go(); };
  const show = () => {
    if (i >= trailers.length) return done();
    const t = trailers[i];
    label.textContent = `Modo cine · Tráiler ${i + 1} de ${trailers.length}: ${t.title}${t.year ? ` (${t.year})` : ''} · Después: ${movie.title}`;
    media.src = t.url;
    media.play().catch(() => {});
  };
  media.addEventListener('ended', () => { i++; show(); });
  media.addEventListener('error', () => { i++; show(); });
  const onKey = (e) => { if (e.key === 'Escape') done(); };
  const dlg = el('div', { class: 'trailer-dlg cine' },
    el('div', { class: 'trailer-box with-bar' }, media, label,
      el('div', { class: 'cine-actions' }, el('button', { onclick: () => { i++; show(); } }, 'Saltar tráiler'),
        el('button', { class: 'primary', onclick: done }, '▶ Ir a la película'))));
  document.body.append(dlg);
  document.addEventListener('keydown', onKey);
  show();
}

async function playCanal(c) {
  $('#status').textContent = `Sintonizando ${c.name}…`;
  const r = await vtGet(`/api/canales/${c.id}/ahora`);
  $('#status').textContent = '';
  if (!r) { $('#status').textContent = 'Este canal no tiene nada que pasar ahora.'; return; }
  await ensureTitles([r.itemId]);
  const it = state.byId.get(r.itemId) || state.versionMain.get(r.itemId);
  if (!it) { $('#status').textContent = 'Ese título ya no está en la biblioteca.'; return; }
  // Lo que tardó la respuesta también cuenta.
  forcedStart = { id: it.id, t: r.offset + Math.max(0, (Date.now() - r.serverTime) / 1000) };
  await playItem(it, [it]);
  canalPlaying = { ...c, itemId: it.id };
  $('#now-sub').textContent = `📺 ${c.name} · en vivo${r.next && r.next[0] ? ` · Después: ${r.next[0].title} (${vtHour(r.next[0].start)})` : ''}`;
}
video.addEventListener('ended', () => {
  if (canalPlaying && state.current && state.current.id === canalPlaying.itemId) { const c = canalPlaying; setTimeout(() => playCanal(c), 800); }
});

async function renderCanalesRow(box) {
  const r = await vtGet('/api/canales');
  const list = (r && r.channels) || [];
  if (!list.length) return;
  box.append(el('h3', { class: 'tv-sub' }, 'Canales TicoVibes (24/7)'));
  const row = el('div', { class: 'row' });
  for (const c of list) {
    row.append(activate(el('div', { class: 'card' },
      thumb(c.poster, c.name, { badge: '24/7' }),
      el('div', { class: 'card-title' }, c.number ? `${c.name} · ${c.number}` : c.name),
      el('div', { class: 'card-sub' }, c.now ? `Ahora: ${c.now.title}` : ''),
      c.next ? el('div', { class: 'card-sub tv-next' }, `${vtHour(c.next.start)}: ${c.next.title}`) : null),
    () => playCanal(c)));
  }
  box.append(row);
}

// =====================================================================================
// 11. Filas de Inicio (orden del admin) y filas de temporada
// =====================================================================================
function titleCards(row, resolved = null) {
  return row.items.map((x) => {
    if (x.type === 'show') {
      const sh = resolved ? resolved.get(x.id) : state.showById.get(x.id);
      return sh && { id: sh.id, title: sh.name, sub: 'Serie', open: () => { location.hash = `#/series/${sh.id}`; } };
    }
    const it = resolved ? resolved.get(x.id) : state.byId.get(x.id);
    return it && { id: it.id, title: it.title, sub: it.year || 'Película', open: () => playItem(it, resolved ? [it] : undefined) };
  }).filter(Boolean);
}
async function renderHomeRows(box, movies, fixedRows) {
  const ctx=screenCatalogContext();
  const r = await vtGet('/api/inicio');
  if (!ctx.active() || route().view !== 'peliculas') return;
  if (!r || !Array.isArray(r.rows)) return fixedRows(box);
  for (const row of r.rows) {
    if(!ctx.active())return;
    const slot = el('div');
    box.append(slot);
    if (row.key === 'continuar') renderContinue(slot, (i) => i.category === 'movie');
    else if (row.kind === 'titulos') {
      try {
        const resolved=partialHome?await TicoCatalogPages.details(ctx.request,(row.items||[]).map(x=>x.id),ctx.active):null;
        if(ctx.active())renderRecent(slot,titleCards(row,resolved),row.title);
      } catch(e){screenCatalogError(slot,e,ctx,render);}
    }
    else if (row.key === 'canales') renderCanalesRow(slot);
    else if (row.key === 'escenas') renderEscenasRow(slot);
    else if (row.key === 'recomendadas') renderRecsRows(slot, 'movie');
    else if (row.key === 'recientes') {
      renderRecent(slot, [...movies].sort((a, b) => (b.mtime || 0) - (a.mtime || 0)).slice(0, 20).map((it) => ({
        id: it.id, title: it.title, sub: it.year || '', open: () => playItem(it, movies) })));
    }
  }
}
// En Explorar: solo las filas de temporada y las que creó el admin.
async function renderSeasonRows(box) {
  const ctx = screenCatalogContext();
  const r = await vtGet('/api/inicio');
  if (!r || !ctx.active()) return;
  const rows = (r.rows || []).filter(row => row.kind === 'titulos');
  let resolved = null;
  if (partialHome) {
    try { resolved = await TicoCatalogPages.details(ctx.request, rows.flatMap(row=>(row.items||[]).map(x=>x.id)),ctx.active); }
    catch(e) { screenCatalogError(box,e,ctx,render); return; }
  }
  if (!ctx.active()) return;
  for (const row of rows) renderRecent(box, titleCards(row,resolved), row.title);
}
async function renderEscenasRow(box) {
  const r = await vtGet('/api/escenas');
  const list = (r && r.shared) || [];
  if (!list.length) return;
  box.append(el('h2', { class: 'row-title' }, 'Escenas compartidas'));
  const row = el('div', { class: 'row' });
  for (const s of list) {
    row.append(activate(el('div', { class: 'card scene-card' },
      thumb(s.poster, s.title, { badge: `${s.length} s` }),
      el('div', { class: 'card-title' }, s.title),
      el('div', { class: 'card-sub' }, `De ${s.from}${s.note ? ` · «${s.note}»` : ''}`)),
    () => openScene(s)));
  }
  box.append(row);
}
async function openScene(s) {
  await ensureTitles([s.itemId]);
  if (typeof audio !== 'undefined' && audio && !audio.paused) audio.pause();
  const it = state.byId.get(s.itemId);
  const close = () => { dlg.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  const dlg = el('div', { class: 'trailer-dlg', onclick: (e) => { if (e.target === dlg) close(); } },
    el('div', { class: 'trailer-box with-bar' }, el('button', { class: 'trailer-close', title: 'Cerrar', onclick: close }, '✕'),
      el('video', { src: s.url, controls: true, autoplay: true, playsinline: true }),
      el('div', { class: 'cine-actions' }, el('span', { class: 'card-sub' }, [s.title, s.sub, s.note && `«${s.note}»`].filter(Boolean).join(' · ')),
        it ? el('button', { class: 'primary', onclick: () => { close(); if (partialHome) { playRemoteVideo(it, { start: s.start }); return; } forcedStart = { id: it.id, t: s.start }; playItem(it); } }, '▶ Ver desde aquí') : null)));
  document.body.append(dlg);
  document.addEventListener('keydown', onKey);
}

// =====================================================================================
// 8, 16 y 17. TV en vivo: guía, varios canales a la vez y grabaciones
// =====================================================================================
function tvHeadButtons(list) {
  const out = [el('button', { class: 'secondary', onclick: () => openGuide(list) }, '📋 Guía')];
  if (list.length >= 2) out.push(el('button', { class: 'secondary', onclick: () => openMultiPicker(list) }, '⊞ Ver varios'));
  out.push(el('button', { class: 'secondary', onclick: () => openRecordings() }, '⏺ Grabaciones'));
  out.push(el('button', { class: 'secondary', onclick: () => { location.hash = '#/trivia'; } }, '🎲 Trivia'));
  return out;
}

async function openGuide(list) {
  const body = el('div', { class: 'guide' }, el('p', { class: 'card-sub' }, 'Cargando la guía…'));
  const { close } = vtDialog('Guía de programación', body, el('div', { class: 'dialog-actions' }, el('button', { class: 'secondary', onclick: () => close() }, 'Cerrar')));
  const g = await vtGet('/api/tv/guia/grilla?horas=4');
  if (!g) { body.replaceChildren(el('p', { class: 'card-sub' }, 'No se pudo cargar la guía.')); return; }
  const rows = [...g.channels.map((c) => ({ ...c, tv: list.find((x) => x.id === c.id) })).filter((c) => c.tv), ...(g.propios || []).map((c) => ({ ...c, propio: true }))];
  if (!rows.length) {
    body.replaceChildren(el('p', { class: 'card-sub' }, 'Todavía no hay guía de programación. ',
      state.me && state.me.isAdmin ? 'Póngala en ⚙ Bibliotecas → TV, canales y filas de Inicio (una dirección XMLTV).' : 'El administrador la puede poner.'));
    return;
  }
  const span = g.to - g.from;
  const pct = (ms) => `${Math.max(0, Math.min(100, ((ms - g.from) / span) * 100))}%`;
  const hours = el('div', { class: 'guide-hours' });
  for (let t = g.from; t < g.to; t += 1800000) hours.append(el('span', { style: `left:${pct(t)}` }, vtHour(t)));
  const now = Date.now();
  const lines = rows.map((c) => {
    const track = el('div', { class: 'guide-track' }, el('i', { class: 'guide-now', style: `left:${pct(now)}` }));
    for (const p of c.programs) {
      const left = Math.max(p.start, g.from); const right = Math.min(p.stop, g.to);
      const live = p.start <= now && p.stop > now;
      const cell = el('button', { class: 'guide-prog' + (live ? ' live' : ''), style: `left:${pct(left)};width:calc(${((right - left) / span) * 100}% - 2px)`,
        title: `${vtHour(p.start)}–${vtHour(p.stop)} ${p.title}${p.desc ? `\n${p.desc}` : ''}` }, el('b', {}, p.title), el('span', {}, `${vtHour(p.start)}`));
      cell.addEventListener('click', () => {
        if (c.propio) { close(); playCanal({ id: c.id, name: c.name }); return; }
        if (live) { close(); openTvChannel(c.tv); return; }
        if (c.tv.grabable && p.start > now) { openRecordDialog(c.tv, p); return; }
        $('#status').textContent = `${p.title}: ${vtDay(p.start)}`;
      });
      track.append(cell);
    }
    return el('div', { class: 'guide-row' }, el('div', { class: 'guide-name' }, c.tv ? c.tv.name : `${c.name} (24/7)`), track);
  });
  body.replaceChildren(el('div', { class: 'guide-row guide-head' }, el('div', { class: 'guide-name' }), hours), ...lines,
    el('p', { class: 'card-sub' }, 'Toque lo que está al aire para verlo; lo que viene, en los canales que se pueden grabar, para programar la grabación.'));
}

// ----- Ver varios canales a la vez -----
function openMultiPicker(list) {
  const max = narrowScreen() ? 2 : 4;
  const boxes = list.map((c) => { const i = el('input', { type: 'checkbox', value: c.id }); return { c, i, row: el('label', { class: 'check' }, i, ' ', c.name, c.now ? el('span', { class: 'card-sub' }, ` · ${c.now.title}`) : null) }; });
  const msg = el('p', { class: 'form-error' });
  boxes.forEach((b) => b.i.addEventListener('change', () => {
    const n = boxes.filter((x) => x.i.checked).length;
    if (n > max) { b.i.checked = false; msg.textContent = `En esta pantalla caben ${max} a la vez.`; } else msg.textContent = '';
  }));
  const { close } = vtDialog('Ver varios canales', el('p', { class: 'card-sub' }, `Elija hasta ${max}. El sonido sale del que toque.`),
    el('div', { class: 'multi-pick' }, ...boxes.map((b) => b.row)), msg,
    el('div', { class: 'dialog-actions' }, el('button', { class: 'secondary', onclick: () => close() }, 'Cancelar'),
      el('button', { class: 'primary', onclick: () => {
        const pick = boxes.filter((x) => x.i.checked).map((x) => x.c);
        if (pick.length < 2) { msg.textContent = 'Elija al menos 2 canales.'; return; }
        close(); openMultiView(pick);
      } }, 'Ver')));
}
async function openMultiView(channels) {
  if (typeof audio !== 'undefined' && audio && !audio.paused) audio.pause();
  const grid = el('div', { class: `multi-grid n${channels.length > 2 ? 4 : 2}` });
  const tiles = [];
  const selectAudio = (k) => tiles.forEach((t, j) => { t.box.classList.toggle('audio', j === k); if (t.media && t.media.tagName === 'VIDEO') t.media.muted = j !== k; });
  const close = () => { tiles.forEach((t) => { if (t.media && t.media.tagName === 'VIDEO') { t.media.pause(); t.media.removeAttribute('src'); t.media.load(); } }); dlg.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  const dlg = el('div', { class: 'trailer-dlg multi' }, el('button', { class: 'trailer-close', title: 'Cerrar', onclick: close }, '✕'), grid);
  document.body.append(dlg);
  document.addEventListener('keydown', onKey);
  channels.forEach((c, k) => {
    const box = el('div', { class: 'multi-tile', onclick: () => selectAudio(k) }, el('div', { class: 'multi-name' }, c.name));
    grid.append(box);
    tiles.push({ box, media: null });
    vtGet(`/api/tv/${c.id}/live`).then((v) => {
      if (!v || !v.live) { box.append(el('p', { class: 'card-sub' }, (v && v.reason) || 'No está al aire')); return; }
      let media;
      if (v.type === 'youtube') media = el('iframe', { src: v.embed.replace('autoplay=1', 'autoplay=1&mute=1'), allow: 'autoplay; fullscreen', title: c.name });
      else {
        const native = !!document.createElement('video').canPlayType('application/vnd.apple.mpegurl');
        media = el('video', { src: native ? v.url : v.web, autoplay: true, playsinline: true, muted: true });
        media.muted = k !== 0;
      }
      tiles[k].media = media;
      box.prepend(media);
      if (k === 0) selectAudio(0);
    });
  });
}

// ----- Grabaciones -----
const REC_STATUS = { programada: 'Programada', grabando: '⏺ Grabando', guardando: 'Guardando…', lista: 'Lista (en Películas → Grabaciones de TV)', error: 'No se pudo', cancelada: 'Cancelada' };
async function openRecordings() {
  const body = el('div');
  const { close } = vtDialog('Grabaciones', body, el('div', { class: 'dialog-actions' }, el('button', { class: 'secondary', onclick: () => close() }, 'Cerrar')));
  const draw = async () => {
    const r = await vtGet('/api/grabaciones');
    if (!r) { body.replaceChildren(el('p', { class: 'card-sub' }, 'No se pudo cargar.')); return; }
    const rows = r.recordings.map((x) => el('div', { class: 'ctl-row' },
      el('div', {}, el('strong', {}, x.title), el('div', { class: 'card-sub' }, `${x.channelName} · ${vtDay(x.start)} a ${vtHour(x.end)} · ${REC_STATUS[x.status] || x.status}${x.error ? ` (${x.error})` : ''}${x.by && state.me.isAdmin ? ` · ${x.by}` : ''}`)),
      el('button', { onclick: async () => { await vtSend('DELETE', `/api/grabaciones/${x.id}`).catch(() => {}); draw(); } },
        x.status === 'programada' ? 'Cancelar' : x.status === 'grabando' ? 'Detener' : 'Quitar de la lista')));
    body.replaceChildren(
      r.channels.length ? el('div', { class: 'toolbar' }, el('button', { class: 'primary', onclick: () => openRecordDialog(null, null, r.channels, draw) }, '+ Programar grabación'))
        : el('p', { class: 'card-sub' }, 'Ningún canal está marcado para grabar. El administrador lo permite en cada canal (✎).'),
      rows.length ? el('div', { class: 'ctl-list' }, ...rows) : el('p', { class: 'card-sub' }, 'No hay grabaciones.'),
      el('p', { class: 'card-sub' }, 'Se graba la señal tal como llega, sin convertirla, y queda como una película más en la biblioteca «Grabaciones de TV».'));
  };
  draw();
}
async function openRecordDialog(channel, prog, channels, after) {
  if (!channels) channels = ((await vtGet('/api/grabaciones')) || {}).channels || [];
  const now = Date.now();
  const sel = el('select', {}, ...channels.map((c) => el('option', { value: c.id, selected: channel && c.id === channel.id }, c.name)));
  const title = el('input', { value: prog ? prog.title : '', placeholder: 'Ej.: Noticiero', maxlength: 100 });
  const start = el('input', { type: 'datetime-local', value: toLocalInput(prog ? prog.start : now) });
  const end = el('input', { type: 'datetime-local', value: toLocalInput(prog ? prog.stop : now + 3600000) });
  const msg = el('p', { class: 'form-error' });
  const { close } = vtDialog('Programar grabación',
    el('label', { class: 'field' }, el('span', {}, 'Canal'), sel),
    el('label', { class: 'field' }, el('span', {}, 'Nombre'), title),
    el('label', { class: 'field' }, el('span', {}, 'Empieza'), start),
    el('label', { class: 'field' }, el('span', {}, 'Termina'), end),
    el('p', { class: 'card-sub' }, 'Hasta 6 horas seguidas. Conviene empezar unos minutos antes.'), msg,
    el('div', { class: 'dialog-actions' }, el('button', { class: 'secondary', onclick: () => close() }, 'Cancelar'),
      el('button', { class: 'primary', onclick: async () => {
        try {
          await vtSend('POST', '/api/grabaciones', { channelId: sel.value, title: title.value, start: new Date(start.value).getTime(), end: new Date(end.value).getTime() });
          close(); $('#status').textContent = 'Grabación programada.'; if (after) after();
        } catch (e) { msg.textContent = e.message; }
      } }, 'Programar')));
}

// =====================================================================================
// 15. Trivia: la tele abre el juego y los celulares contestan
// =====================================================================================
let triviaTimer = null;
async function renderTrivia(main, code) {
  clearTimeout(triviaTimer);
  main.append(el('h2', { class: 'page-title' }, 'Trivia de películas'));
  if (!code) {
    const input = el('input', { inputmode: 'numeric', maxlength: 4, placeholder: 'Código de 4 números', class: 'trivia-code-input' });
    const msg = el('p', { class: 'form-error' });
    main.append(el('div', { class: 'trivia-start' },
      el('div', { class: 'trivia-box' }, el('h3', {}, 'En la tele'), el('p', { class: 'card-sub' }, 'Abra el juego aquí. Saldrá un código para que cada quien entre desde su celular.'),
        el('button', { class: 'primary', onclick: async () => {
          try { const g = await vtSend('POST', '/api/trivia', { count: 10 }); location.hash = `#/trivia/${g.code}`; } catch (e) { msg.textContent = e.message; }
        } }, 'Abrir juego')),
      el('div', { class: 'trivia-box' }, el('h3', {}, 'En el celular'), el('p', { class: 'card-sub' }, 'Escriba el código que sale en la tele.'), input,
        el('button', { class: 'primary', onclick: () => { if (/^\d{4}$/.test(input.value)) location.hash = `#/trivia/${input.value}`; else msg.textContent = 'El código tiene 4 números'; } }, 'Entrar'))),
    msg, el('p', { class: 'card-sub' }, 'Las preguntas salen de las películas y series de la casa: año, director, reparto y sinopsis.'));
    return;
  }
  const box = el('div', { class: 'trivia' });
  main.append(box);
  let joined = false;
  const tick = async () => {
    if (route().view !== 'trivia' || route().arg !== code) return;
    let g = await vtGet(`/api/trivia/${code}`);
    if (!g) { box.replaceChildren(el('p', {}, 'Ese juego ya terminó.'), el('a', { class: 'button-link', href: '#/trivia' }, 'Volver')); return; }
    if (!g.isHost && !g.me.joined && !joined) { joined = true; g = await vtSend('POST', `/api/trivia/${code}/unirse`).catch(() => g); }
    drawTrivia(box, g, code);
    triviaTimer = setTimeout(tick, 1000);
  };
  tick();
}
function drawTrivia(box, g, code) {
  const act = (a) => vtSend('POST', `/api/trivia/${code}/${a}`).catch((e) => { $('#status').textContent = e.message; });
  const players = el('ol', { class: 'trivia-players' }, ...g.players.map((p) => el('li', { class: p.me ? 'me' : '' },
    el('span', {}, p.name), el('b', {}, String(p.score)), g.state === 'respuesta' && p.ok != null ? el('span', {}, p.ok ? ' ✔' : ' ✘') : g.state === 'pregunta' && p.answered ? el('span', {}, ' ✓') : null)));
  const letters = ['A', 'B', 'C', 'D'];
  const q = g.question;
  const parts = [];
  if (g.state === 'espera') {
    parts.push(g.isHost ? el('div', { class: 'trivia-code' }, el('span', {}, 'Entren desde el celular: En vivo → 🎲 Trivia, con el código'), el('b', {}, g.code))
      : el('p', { class: 'trivia-wait' }, `Listo, ya está dentro. Esperando a que ${g.hostName} empiece…`));
    if (g.isHost) parts.push(el('button', { class: 'primary', disabled: !g.players.length, onclick: () => act('empezar') }, g.players.length ? '▶ Empezar' : 'Esperando jugadores…'));
  } else if (q) {
    parts.push(el('div', { class: 'card-sub' }, `Pregunta ${g.index + 1} de ${g.total}${g.timeLeft != null ? ` · ${g.timeLeft} s` : ''}`),
      el('h3', { class: 'trivia-q' }, q.text), q.detail ? el('p', { class: 'trivia-detail' }, q.detail) : null);
    const opts = el('div', { class: 'trivia-opts' });
    q.options.forEach((o, i) => {
      const mine = g.me && g.me.answered === i;
      const cls = 'trivia-opt' + (q.answer === i ? ' right' : '') + (q.answer != null && mine && q.answer !== i ? ' wrong' : '') + (mine ? ' picked' : '');
      opts.append(el('button', { class: cls, disabled: g.isHost || g.state !== 'pregunta' || (g.me && g.me.answered != null),
        onclick: () => vtSend('POST', `/api/trivia/${code}/responder`, { q: g.index, choice: i }).catch(() => {}) }, el('b', {}, letters[i]), ' ', o));
    });
    parts.push(opts);
    if (g.isHost) parts.push(el('button', { onclick: () => act('siguiente') }, g.state === 'pregunta' ? 'Mostrar la respuesta' : 'Siguiente pregunta ›'));
  } else if (g.state === 'fin') {
    const win = g.players[0];
    parts.push(el('h3', { class: 'trivia-q' }, win ? `¡Ganó ${win.name}!` : 'Fin del juego'));
    if (g.isHost) parts.push(el('button', { class: 'primary', onclick: () => act('otra') }, 'Jugar otra vez'));
  }
  box.replaceChildren(el('div', { class: 'trivia-main' + (g.isHost ? ' host' : '') }, ...parts.filter(Boolean)),
    el('div', { class: 'trivia-side' }, el('h3', {}, 'Puntos'), players,
      el('button', { class: 'secondary', onclick: async () => { await act('salir'); location.hash = '#/trivia'; } }, g.isHost ? 'Cerrar el juego' : 'Salir')));
}

// =====================================================================================
// 19. Feed vertical de clips (pestaña opcional del celular)
// =====================================================================================
const clipsTab = el('a', { class: 'tab', id: 'tab-clips', href: '#/clips', 'data-view': 'clips', hidden: true }, 'Clips');
document.querySelector('header nav').append(clipsTab);
function updateClipsTab() { clipsTab.hidden = !(state.me && !state.publicMode && videoPrefs().clipsFeed && narrowScreen()); }
async function renderClips(main) {
  main.classList.add('clips-view');
  const r = await vtGet('/api/clips');
  if (route().view !== 'clips') return;
  const list = (r && r.clips) || [];
  await ensureTitles(list.map((c) => c.itemId));
  if (route().view !== 'clips') return;
  if (!list.length) { main.append(el('p', { class: 'card-sub' }, 'Todavía no hay clips: aparecen cuando las películas tienen tráiler propio o cuando un amigo te comparte una escena.')); return; }
  const feed = el('div', { class: 'clips-feed' });
  const obs = new IntersectionObserver((entries) => {
    for (const e of entries) {
      const v = e.target.querySelector('video');
      if (e.isIntersecting && e.intersectionRatio > 0.6) { v.currentTime = v.dataset.start || 0; v.play().catch(() => {}); } else v.pause();
    }
  }, { threshold: [0, 0.6, 1] });
  for (const c of list) {
    const v = el('video', { src: c.url, playsinline: true, loop: true, muted: true, preload: 'metadata', poster: c.poster, 'data-start': c.start || 0 });
    v.addEventListener('timeupdate', () => { if (c.length && v.currentTime > (c.start || 0) + c.length) v.currentTime = c.start || 0; });
    const it = state.byId.get(c.itemId);
    const sound = el('button', { class: 'clip-sound', onclick: () => { v.muted = !v.muted; sound.textContent = v.muted ? '🔇' : '🔊'; } }, '🔇');
    const card = el('section', { class: 'clip' }, v,
      el('div', { class: 'clip-info' }, el('div', { class: 'clip-kind' }, c.kind === 'escena' ? 'Escena' : 'Tráiler'), el('b', {}, c.title), el('div', { class: 'card-sub' }, c.sub || ''),
        it ? el('button', { class: 'primary', onclick: () => { v.pause(); if (partialHome) playRemoteVideo(it); else playItem(it); } }, it.showId ? '▶ Ver episodio' : '▶ Ver película') : null),
      sound);
    feed.append(card);
    obs.observe(card);
  }
  main.append(feed);
}
// Al salir de Clips se quita el estilo de pantalla completa.
const vtBaseRender = render;
render = function () { // eslint-disable-line no-func-assign
  $('#view').classList.remove('clips-view');
  vtBaseRender();
  updateClipsTab();
};

// =====================================================================================
// Perfil: modo cine, diálogos, clips, mis escenas, Trakt y Letterboxd
// =====================================================================================
function renderVideoTvPrefs(main) {
  const p = videoPrefs();
  const check = (key, text, after) => {
    const c = el('input', { type: 'checkbox', checked: !!p[key] });
    c.addEventListener('change', async () => { await saveVideoPrefs({ [key]: c.checked }); if (after) after(); });
    return el('label', { class: 'check' }, c, ' ', text);
  };
  const count = el('select', {}, ...[1, 2, 3].map((n) => el('option', { value: n, selected: p.cinemaCount === n }, `${n} tráiler${n > 1 ? 'es' : ''}`)));
  count.addEventListener('change', () => saveVideoPrefs({ cinemaCount: Number(count.value) }));
  main.append(el('div', { class: 'form video-prefs' },
    check('cinema', 'Modo cine: pasar tráilers de otras películas de la casa antes de la película'),
    el('label', { class: 'pref-row' }, el('span', {}, 'Cuántos tráilers'), count),
    check('dialogBoost', 'Realce de diálogos y volumen parejo (se oyen mejor las voces; también con el botón 🗣 al ver)', drawVoz),
    check('clipsFeed', 'Pestaña «Clips» en el celular: escenas y tráileres deslizando hacia arriba', updateClipsTab)));
  const scenes = el('div');
  main.append(el('h2', { class: 'row-title' }, 'Mis escenas'), scenes);
  const drawScenes = async () => {
    const r = await vtGet('/api/escenas');
    const mine = (r && r.mine) || [];
    scenes.replaceChildren(mine.length ? el('div', { class: 'ctl-list' }, ...mine.map((s) => el('div', { class: 'ctl-row' },
      el('div', {}, el('strong', {}, s.title), el('div', { class: 'card-sub' }, `${s.sub ? `${s.sub} · ` : ''}${fmtTime(s.start)} (${s.length} s)${s.note ? ` · «${s.note}»` : ''} · ${s.status === 'lista' ? `compartida con ${s.to.length} amigo${s.to.length === 1 ? '' : 's'}` : s.status === 'error' ? `no se pudo: ${s.error}` : 'cortándose…'}`)),
      el('div', { class: 'toolbar' }, s.url ? el('button', { onclick: () => openScene(s) }, '▶') : null,
        el('button', { onclick: async () => { if (confirm('¿Borrar esta escena?')) { await vtSend('DELETE', `/api/escenas/${s.id}`).catch(() => {}); drawScenes(); } } }, 'Borrar')))))
      : el('p', { class: 'card-sub' }, 'Mientras ve una película, toque ✂ Escena al inicio y otra vez al final para guardarla y compartirla.'));
  };
  drawScenes();
  const trakt = el('div', { class: 'form' });
  main.append(el('h2', { class: 'row-title' }, 'Trakt y Letterboxd'), trakt);
  let poll = null;
  const drawTrakt = async () => {
    clearTimeout(poll);
    const t = await vtGet('/api/me/trakt');
    const csv = el('a', { class: 'button-link', href: '/api/me/letterboxd.csv', download: 'ticovibes-letterboxd.csv' }, 'Bajar mis películas vistas para Letterboxd (CSV)');
    const note = el('p', { class: 'card-sub' }, 'En Letterboxd: Settings → Import & Export → Import your data, y suba ese archivo.');
    if (!t || !t.configured) { trakt.replaceChildren(csv, note, el('p', { class: 'card-sub' }, 'Trakt: el administrador todavía no lo configuró.')); return; }
    const parts = [];
    if (t.connected) {
      parts.push(el('p', {}, `Conectado a Trakt${t.name ? ` como ${t.name}` : ''}. Lo que termina de ver se marca solo.${t.lastSync ? ` Última vez: ${vtDay(t.lastSync)}.` : ''}`),
        el('div', { class: 'toolbar' }, el('button', { onclick: async () => { await vtSend('POST', '/api/me/trakt/sincronizar').catch((e) => alert(e.message)); drawTrakt(); } }, 'Mandar todo lo visto'),
          el('button', { onclick: async () => { await vtSend('DELETE', '/api/me/trakt'); drawTrakt(); } }, 'Desconectar')));
    } else if (t.pending) {
      parts.push(el('p', {}, 'Abra ', el('a', { href: t.pending.url, target: '_blank', rel: 'noopener' }, t.pending.url), ' y escriba este código:'),
        el('div', { class: 'trakt-code' }, t.pending.code), el('p', { class: 'card-sub' }, 'Esta pantalla se actualiza sola cuando lo apruebe.'));
      poll = setTimeout(() => { if (route().view === 'perfil') drawTrakt(); }, 5000);
    } else {
      parts.push(el('button', { class: 'primary', onclick: async () => { try { await vtSend('POST', '/api/me/trakt'); } catch (e) { alert(e.message); } drawTrakt(); } }, 'Conectar mi cuenta de Trakt'));
    }
    trakt.replaceChildren(...parts, csv, note);
  };
  drawTrakt();
}

// =====================================================================================
// Administrador: guía, canales 24/7, grabaciones, filas de Inicio y Trakt
// =====================================================================================
const RULE_LABEL = { serie: 'Una serie', genero: 'Un género', decada: 'Una década', saga: 'Una saga', palabra: 'Una palabra (título, sinopsis o palabra clave)' };
async function renderEnVivoAdmin(main) {
  main.append(el('a', { class: 'back', href: '#/bibliotecas' }, '← Bibliotecas'), el('h2', { class: 'page-title' }, 'TV, canales y filas de Inicio'));
  const guide = el('section'); const canales = el('section'); const rows = el('section'); const rec = el('section'); const trakt = el('section');
  main.append(guide, canales, rows, rec, trakt);
  drawGuideAdmin(guide); drawCanalesAdmin(canales); drawRowsAdmin(rows); drawRecAdmin(rec); drawTraktAdmin(trakt);
}

async function drawGuideAdmin(box) {
  const g = await vtGet('/api/admin/guia');
  if (!g) return;
  const url = el('input', { value: g.url || '', placeholder: 'https://…/guia.xml o .xml.gz', class: 'wide' });
  const msg = el('p', { class: 'card-sub' });
  const per = g.channels.map((c) => ({ c, x: el('input', { value: c.xmltvId, placeholder: 'id en la guía (opcional)' }), u: el('input', { value: c.url, placeholder: 'guía propia (opcional)' }) }));
  const st = g.status || {};
  box.replaceChildren(el('h2', { class: 'row-title' }, 'Guía de programación (XMLTV)'),
    el('p', { class: 'card-sub' }, 'Ponga la dirección de una guía en formato XMLTV (la usan casi todas las guías de TV). Se baja cada 6 horas. Los canales se reconocen por el nombre; si no calza, ponga el id que usa la guía. Si no hay guía, la TV funciona igual.'),
    el('label', { class: 'field' }, el('span', {}, 'Dirección general'), url),
    el('details', {}, el('summary', {}, 'Por canal'), el('div', { class: 'ctl-list' }, ...per.map((p) => el('div', { class: 'ctl-row' },
      el('div', {}, el('strong', {}, p.c.name), el('div', { class: 'card-sub' }, `${p.c.programs} programas`)), p.x, p.u)))),
    el('p', { class: 'card-sub' }, st.at ? `Última vez: ${vtDay(st.at)} · ${st.matched} canales con guía · ${st.programs} programas${st.error ? ` · Error: ${st.error}` : ''}` : 'Todavía no se ha bajado.'),
    msg,
    el('div', { class: 'toolbar' }, el('button', { class: 'primary', onclick: async () => {
      try {
        await vtSend('PUT', '/api/admin/guia', { url: url.value, channels: Object.fromEntries(per.map((p) => [p.c.id, { xmltvId: p.x.value, url: p.u.value }])) });
        msg.textContent = 'Guardado. Bajando la guía…';
        await vtSend('POST', '/api/admin/guia/actualizar').catch(() => {});
        drawGuideAdmin(box);
      } catch (e) { msg.textContent = e.message; }
    } }, 'Guardar y bajar ahora')));
}

async function drawCanalesAdmin(box) {
  const [r, op] = await Promise.all([vtGet('/api/canales'), vtGet('/api/canales/opciones')]);
  if (!r || !op) return;
  const name = el('input', { placeholder: 'Nombre del canal, ej.: Noventas' });
  const number = el('input', { placeholder: 'Número (opcional)', maxlength: 4, size: 6 });
  const rule = el('select', {}, ...['serie', 'genero', 'decada', 'saga'].map((k) => el('option', { value: k }, RULE_LABEL[k])));
  const value = el('select');
  const shuffle = el('input', { type: 'checkbox', checked: true });
  const msg = el('p', { class: 'form-error' });
  const fill = () => {
    const opts = rule.value === 'serie' ? op.series.map((s) => [s.id, s.name]) : (rule.value === 'genero' ? op.generos : rule.value === 'decada' ? op.decadas.map((d) => [d, `Los ${d}`]) : op.sagas).map((x) => (Array.isArray(x) ? x : [x, x]));
    value.replaceChildren(...opts.map(([v, l]) => el('option', { value: v }, l)));
    shuffle.checked = rule.value !== 'serie' && rule.value !== 'saga';
  };
  rule.addEventListener('change', fill);
  fill();
  box.replaceChildren(el('h2', { class: 'row-title' }, 'Canales TicoVibes 24/7'),
    el('p', { class: 'card-sub' }, 'Cada canal pasa lo de una serie, un género, una década o una saga, todo el día. El server calcula qué toca según la hora (igual para todos) y al entrar se ve desde ese minuto. No convierte nada de fondo.'),
    r.channels.length ? el('div', { class: 'ctl-list' }, ...r.channels.map((c) => el('div', { class: 'ctl-row' },
      el('div', {}, el('strong', {}, c.name), el('div', { class: 'card-sub' }, `${RULE_LABEL[c.rule]}: ${c.value} · ${c.count} títulos${c.shuffle ? ' · en desorden' : ' · en orden'}${c.now ? ` · Ahora: ${c.now.title}` : ''}`)),
      el('button', { onclick: async () => { if (confirm(`¿Quitar el canal ${c.name}?`)) { await vtSend('DELETE', `/api/canales/${c.id}`).catch(() => {}); drawCanalesAdmin(box); } } }, 'Quitar'))))
      : el('p', { class: 'card-sub' }, 'Todavía no hay canales.'),
    el('div', { class: 'form vt-form' }, name, number, rule, value, el('label', { class: 'check' }, shuffle, ' En desorden (cambia en cada vuelta)'), msg,
      el('button', { class: 'primary', onclick: async () => {
        try { await vtSend('POST', '/api/canales', { name: name.value, number: number.value, rule: rule.value, value: value.value, shuffle: shuffle.checked }); drawCanalesAdmin(box); } catch (e) { msg.textContent = e.message; }
      } }, '+ Crear canal')));
}

async function drawRowsAdmin(box) {
  const a = await vtGet('/api/admin/inicio');
  if (!a) return;
  let rows = a.rows.map((r) => ({ ...r }));
  let custom = a.custom.map((c) => ({ ...c }));
  const seasons = { ...Object.fromEntries(a.seasonList.map((s) => [s.key, s.mode])) };
  const msg = el('p', { class: 'card-sub' });
  const list = el('div', { class: 'ctl-list' });
  const label = (k) => (custom.find((c) => c.key === k) || {}).title || a.labels[k] || k;
  const drawList = () => {
    list.replaceChildren(...rows.map((r, i) => {
      const on = el('input', { type: 'checkbox', checked: r.on });
      on.addEventListener('change', () => { r.on = on.checked; });
      const move = (d) => { const j = i + d; if (j < 0 || j >= rows.length) return; [rows[i], rows[j]] = [rows[j], rows[i]]; drawList(); };
      const isCustom = custom.some((c) => c.key === r.key);
      return el('div', { class: 'ctl-row' }, el('label', { class: 'check' }, on, ' ', label(r.key)),
        el('div', { class: 'toolbar' }, el('button', { title: 'Subir', onclick: () => move(-1) }, '↑'), el('button', { title: 'Bajar', onclick: () => move(1) }, '↓'),
          isCustom ? el('button', { onclick: () => { custom = custom.filter((c) => c.key !== r.key); rows = rows.filter((x) => x.key !== r.key); drawList(); } }, 'Quitar') : null));
    }));
  };
  drawList();
  const ctitle = el('input', { placeholder: 'Título de la fila, ej.: Clásicos de los 80' });
  const crule = el('select', {}, ...['genero', 'decada', 'saga', 'palabra'].map((k) => el('option', { value: k }, RULE_LABEL[k])));
  const cvalue = el('input', { placeholder: 'Ej.: Comedia · 1980 · Harry Potter · dinosaurios' });
  const seasonRows = a.seasonList.map((s) => {
    const sel = el('select', {}, ...[['auto', 'En sus fechas'], ['on', 'Siempre'], ['off', 'Nunca']].map(([v, l]) => el('option', { value: v, selected: s.mode === v }, l)));
    sel.addEventListener('change', () => { seasons[s.key] = sel.value; });
    return el('div', { class: 'ctl-row' }, el('div', {}, el('strong', {}, s.title), s.today ? el('span', { class: 'card-sub' }, ' · hoy') : null,
      el('div', { class: 'card-sub' }, `${s.dates.join(' y ')} · ${s.count} títulos calzan`)), sel);
  });
  box.replaceChildren(el('h2', { class: 'row-title' }, 'Filas de Inicio'),
    el('p', { class: 'card-sub' }, 'El orden y cuáles se ven en la portada de Películas (web) y en la tele. «De temporada» muestra Navidad, Halloween, Día de la Madre, Semana Santa… en sus fechas, con los títulos que calzan.'),
    list,
    el('div', { class: 'form vt-form' }, el('strong', {}, 'Fila nueva'), ctitle, crule, cvalue,
      el('button', { onclick: () => {
        if (!cvalue.value.trim()) return;
        const key = `nueva-${Date.now()}`;
        custom.push({ key, title: ctitle.value || cvalue.value, rule: crule.value, value: cvalue.value });
        rows.push({ key, on: true });
        ctitle.value = ''; cvalue.value = ''; drawList();
      } }, '+ Agregar')),
    el('details', {}, el('summary', {}, 'Temporadas'), el('div', { class: 'ctl-list' }, ...seasonRows)),
    msg,
    el('button', { class: 'primary', onclick: async () => {
      try {
        // Las filas nuevas reciben su clave en el server: se guardan primero y después el orden.
        const saved = await vtSend('PUT', '/api/admin/inicio', { custom: custom.map((c) => ({ ...c, key: /^c-/.test(c.key) ? c.key : undefined })), seasons });
        const keyOf = (k) => { if (/^c-/.test(k) || !k.startsWith('nueva-')) return k; const c = custom.find((x) => x.key === k); const s = saved.custom.find((x) => x.title === c.title && x.value === c.value); return s ? s.key : null; };
        await vtSend('PUT', '/api/admin/inicio', { rows: rows.map((r) => ({ key: keyOf(r.key), on: r.on })).filter((r) => r.key) });
        msg.textContent = 'Guardado.';
        drawRowsAdmin(box);
      } catch (e) { msg.textContent = e.message; }
    } }, 'Guardar filas'));
}

async function drawRecAdmin(box) {
  const a = await vtGet('/api/admin/grabaciones');
  if (!a) return;
  const folder = el('input', { value: a.folder, class: 'wide' });
  const msg = el('p', { class: 'card-sub' });
  box.replaceChildren(el('h2', { class: 'row-title' }, 'Grabaciones de TV'),
    el('p', { class: 'card-sub' }, 'Solo se graban los canales con «Permitir grabar» (✎ en cada canal) y señal propia. Se copia la señal sin convertir. La carpeta entra sola como biblioteca «Grabaciones de TV».'),
    el('label', { class: 'field' }, el('span', {}, 'Carpeta'), folder), msg,
    el('div', { class: 'toolbar' }, el('button', { class: 'primary', onclick: async () => {
      try { await vtSend('PUT', '/api/admin/grabaciones', { folder: folder.value }); msg.textContent = 'Guardado.'; } catch (e) { msg.textContent = e.message; }
    } }, 'Guardar carpeta'), el('button', { onclick: () => openRecordings() }, 'Ver todas las grabaciones')));
}

async function drawTraktAdmin(box) {
  const a = await vtGet('/api/admin/trakt');
  if (!a) return;
  const id = el('input', { placeholder: a.clientId || 'Client ID', class: 'wide' });
  const secret = el('input', { type: 'password', placeholder: a.configured ? '•••••• (guardado)' : 'Client Secret', class: 'wide' });
  const msg = el('p', { class: 'card-sub' });
  box.replaceChildren(el('h2', { class: 'row-title' }, 'Trakt'),
    el('p', { class: 'card-sub' }, 'Para que cada quien pueda marcar lo que ve en su cuenta de Trakt: cree una app en trakt.tv/oauth/applications (Redirect uri: urn:ietf:wg:oauth:2.0:oob) y pegue aquí su Client ID y Client Secret. Se guardan solo en el server.',
      a.configured ? ` Configurado · ${a.connected} persona${a.connected === 1 ? '' : 's'} conectada${a.connected === 1 ? '' : 's'}.` : ''),
    el('label', { class: 'field' }, el('span', {}, 'Client ID'), id), el('label', { class: 'field' }, el('span', {}, 'Client Secret'), secret), msg,
    el('button', { class: 'primary', onclick: async () => {
      const body = {};
      if (id.value.trim()) body.clientId = id.value; if (secret.value.trim()) body.clientSecret = secret.value;
      try { await vtSend('PUT', '/api/admin/trakt', body); msg.textContent = 'Guardado.'; drawTraktAdmin(box); } catch (e) { msg.textContent = e.message; }
    } }, 'Guardar'));
}

// =====================================================================================
// 9. Protector de pantalla en la web de la tele: fondos de las películas cuando nadie toca nada
// =====================================================================================
(function screensaver() {
  const IDLE_MS = 5 * 60000;
  let last = Date.now(); let shown = null; let timer = null;
  const wake = () => { last = Date.now(); if (shown) { shown.remove(); shown = null; clearInterval(timer); } };
  ['mousemove', 'keydown', 'pointerdown', 'wheel', 'touchstart'].forEach((e) => window.addEventListener(e, wake, { passive: true }));
  setInterval(async () => {
    if (shown || Date.now() - last < IDLE_MS || !state.me || document.hidden) return;
    const playing = (typeof video !== 'undefined' && !video.paused) || (typeof audio !== 'undefined' && !audio.paused);
    if (playing || document.querySelector('dialog[open], .trailer-dlg')) return;
    const r = await vtGet('/api/fondos');
    const list = (r && r.fondos) || [];
    if (!list.length || shown) return;
    let i = 0;
    const img = el('img', { alt: '' }); const cap = el('div', { class: 'ss-cap' });
    shown = el('div', { class: 'screensaver', onclick: wake }, img, cap, el('div', { class: 'ss-clock' }));
    const show = () => {
      const f = list[i++ % list.length];
      img.src = f.image; cap.replaceChildren(el('b', {}, f.title), f.year ? ` (${f.year})` : '', f.tagline ? el('div', {}, f.tagline) : '');
      shown.querySelector('.ss-clock').textContent = new Date().toLocaleTimeString('es-CR', { hour: 'numeric', minute: '2-digit' });
    };
    show();
    timer = setInterval(show, 12000);
    document.body.append(shown);
  }, 20000);
})();
