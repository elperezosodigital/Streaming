// TicoVibes: lo nuevo de la música en la web (va después de app.js y usa sus funciones: el, state, playItem…).
// Fila en otro aparato, fijados, carpetas, posponer, playlists inteligentes, letras traducidas, audiolibros
// (meta diaria, marcadores, bajar episodios), resúmenes de la semana y el mes, y la fiesta con karaoke.
'use strict';

// ---------- Ayudas ----------
async function mApi(method, url, body) {
  const r = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'No se pudo. Intente otra vez.');
  return j;
}
const mGet = (url) => mApi('GET', url);
// Un diálogo sencillo: devuelve { dlg, close }.
function mDialog(cls, ...kids) {
  const dlg = el('dialog', { class: `radio-dialog ${cls || ''}` });
  const close = () => { dlg.close(); dlg.remove(); };
  dlg.append(...kids.filter(Boolean));
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  document.body.append(dlg);
  dlg.showModal();
  return { dlg, close };
}
const songsOf = (ids) => (ids || []).map((id) => state.byId && state.byId.get(id)).filter((x) => x && x.kind === 'audio');
async function selectedSongs(ids) {
  if (!partialHome && !partialMovie) return songsOf(ids);
  const generation = pollGeneration;
  const active = () => generation === pollGeneration && !!state.me;
  try {
    const rows = await TicoCatalogPages.details(async url=>{
      const response = await fetch(url,{cache:'no-store'});
      if (!response.ok) throw Error('Catálogo HTTP '+response.status);
      return response.json();
    },ids || [],active);
    return active() ? (ids||[]).map(id=>rows.get(id)).filter(row=>row && row.kind==='audio') : [];
  } catch (_) { return []; }
}

const fechaCorta = (t) => new Date(t).toLocaleString('es-CR', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
// Un espacio que se llena después (para que lo que se carga lento no cambie el orden de la página).
function mSlot(body) { const box = el('div', {}); body.append(box); return box; }

// ---------- Seguir escuchando en otro aparato ----------
// Cada aparato tiene su número. Mientras suena música se guarda en el server la fila, la canción y el minuto
// (cada 30 s, al cambiar de canción y al pausar). Otro aparato ofrece «Seguir donde ibas en …».
const deviceId = (() => {
  let id = localStorage.getItem('tv-device-id');
  if (!id) { id = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join(''); localStorage.setItem('tv-device-id', id); }
  return id;
})();
let queueSaved = { at: 0, sig: '' };
function queueSnapshot() {
  const cur = state.current;
  if (!cur || cur.kind !== 'audio') return null;
  const ids = (state.queue || []).filter((x) => x && x.kind === 'audio').map((x) => x.id);
  let index = ids.indexOf(cur.id);
  if (index < 0) { ids.unshift(cur.id); index = 0; }
  return { deviceId, ids, index, position: Math.floor(audio.currentTime || 0), shuffled: $('#shuffle').checked, playing: !audio.paused };
}
function pushQueue(force) {
  if (!state.me) return;
  const s = queueSnapshot();
  if (!s) return;
  const sig = `${s.ids.length}:${s.ids[s.index]}`;
  if (!force && sig === queueSaved.sig && Date.now() - queueSaved.at < 30000) return;
  queueSaved = { at: Date.now(), sig };
  fetch('/api/me/cola', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(s), keepalive: true }).catch(() => {});
}
onAudio('timeupdate', () => pushQueue(false));
onAudio('pause', () => pushQueue(true));
window.addEventListener('pagehide', () => pushQueue(true));

async function resumeQueue(cola) {
  const items = await selectedSongs(cola.ids);
  if (!items.length) { alert('Esas canciones ya no están en TicoVibes.'); return; }
  const first = items.find(row=>row.id===cola.ids[cola.index]);
  const start = first && first.kind === 'audio' ? first : items[0];
  if ($('#shuffle').checked) { $('#shuffle').checked = false; syncMiniButtons(); }
  await playItem(start, items);
  const t = start === first ? cola.position || 0 : 0;
  if (t > 3) {
    const seek = () => { if (state.current === start) audio.currentTime = t; };
    if (audio.readyState >= 1) seek(); else audio.addEventListener('loadedmetadata', seek, { once: true });
  }
  pushQueue(true);
}
// Pregunta si hay una fila de otro aparato y, si la hay, arma el aviso. null si no hay nada que ofrecer.
async function otherDeviceQueue() {
  const r = await mGet(`/api/me/cola?aparato=${deviceId}`).catch(() => null);
  if (!r || !r.otroAparato || !r.cola) return null;
  if (localStorage.getItem('cola-vista') === String(r.cola.at)) return null; // ya dijo «Ahora no»
  return r.cola;
}
function resumeBannerFor(cola, onDone) {
  const box = el('div', { class: 'welcome resume-queue' },
    el('strong', {}, `Seguir donde ibas en ${cola.device}`),
    el('p', { class: 'card-sub' }, `${cola.title}${cola.artist ? ` — ${cola.artist}` : ''} · ${fmtTime(cola.position)} · ${plural(cola.count, 'canción', 'canciones')} en la fila`),
    el('div', { class: 'music-actions' },
      el('button', { class: 'primary', onclick: () => { onDone(); resumeQueue(cola); } }, '▶ Seguir aquí'),
      el('button', { class: 'secondary', onclick: () => { localStorage.setItem('cola-vista', String(cola.at)); onDone(); } }, 'Ahora no')));
  return box;
}
// Al abrir la página: si no suena nada y hay una fila de otro aparato, un aviso abajo.
setTimeout(async () => {
  if (!state.me || state.current || state.publicMode) return;
  const cola = await otherDeviceQueue();
  if (!cola || state.current || document.querySelector('.resume-queue')) return;
  const toast = el('div', { class: 'resume-toast' });
  toast.append(resumeBannerFor(cola, () => toast.remove()));
  document.body.append(toast);
  setTimeout(() => toast.remove(), 60000);
}, 3000);

async function renderQueues(body) {
  body.append(el('div', { class: 'music-head' }, el('h2', { class: 'music-h' }, 'Filas anteriores')),
    el('p', { class: 'card-sub' }, 'Lo que venías escuchando, en este y en tus otros aparatos (las últimas 10 filas).'));
  const r = await mGet(`/api/me/cola?aparato=${deviceId}`).catch(() => null);
  if (!r) { body.append(el('p', { class: 'card-sub' }, 'No se pudo cargar.')); return; }
  const row = (c, i) => el('div', { class: 'mrow' },
    el('img', { class: 'song-art', src: c.ids[c.index] ? `/art/${c.ids[c.index]}` : '/icon-192.png', alt: '', loading: 'lazy', onerror: (e) => { e.target.style.visibility = 'hidden'; } }),
    el('span', { style: 'flex:1' }, el('strong', {}, c.title), c.artist ? el('span', { class: 'card-sub' }, ` — ${c.artist}`) : null,
      el('div', { class: 'card-sub' }, `${plural(c.count, 'canción', 'canciones')} · ${c.device} · ${fechaCorta(c.at)}`)),
    el('button', { class: i == null ? 'primary' : 'secondary', onclick: async () => {
      if (i == null) return resumeQueue(c);
      const back = await mApi('POST', `/api/me/cola/historial/${i}`, { deviceId }).catch((e) => alert(e.message));
      if (back) resumeQueue(back);
    } }, i == null ? '▶ Seguir' : '▶ Volver a esta'));
  if (r.cola) body.append(el('h3', { class: 'row-title' }, 'La de ahora'), row(r.cola, null));
  if (r.colas.length) {
    body.append(el('h3', { class: 'row-title' }, 'Antes'));
    const list = el('div', { class: 'song-table' });
    r.colas.forEach((c, i) => list.append(row(c, i)));
    body.append(list);
  }
  if (!r.cola && !r.colas.length) body.append(el('p', { class: 'card-sub' }, 'Todavía no hay filas guardadas. Ponga música y aquí aparece.'));
}

// ---------- Fijados arriba ----------
let pinsCache = null;
async function loadPins(force) {
  if (!pinsCache || force) pinsCache = (await mGet('/api/me/fijados').catch(() => ({ pins: [] }))).pins || [];
  return pinsCache;
}
function pinButton(p) {
  if (!state.me) return null;
  const b = el('button', { class: 'link-btn', title: 'Aparece arriba en Música (hasta 6)' }, '📌 Fijar arriba');
  const sync = () => { const on = (pinsCache || []).some((x) => x.type === p.type && x.id === p.id); b.textContent = on ? '📌 Quitar de arriba' : '📌 Fijar arriba'; };
  loadPins().then(sync);
  b.addEventListener('click', async () => {
    try { pinsCache = (await mApi('POST', '/api/me/fijados/alternar', p)).pins; sync(); } catch (e) { alert(e.message); }
  });
  return b;
}
function pinCard(p) {
  if (p.type === 'album') {
    const al = musicLibrary().find((a) => a.key === p.id);
    if (al) return albumCard(al);
    if (!partialHome) return null;
    return activate(el('div',{class:'card album-card'},el('div',{class:'thumb pin-thumb'},el('span',{},'♪')),
      el('div',{class:'card-title'},p.name),el('div',{class:'card-sub'},'Álbum')),
      ()=>{location.hash='#/musica/album/'+encodeURIComponent(p.id);});
  }
  if (p.type === 'playlist') {
    const pl = (state.playlists || []).find((x) => x.id === p.id) || (state.sharedPlaylists || []).find((x) => x.id === p.id);
    if (!pl && partialHome) return activate(el('div',{class:'card album-card'},el('div',{class:'thumb pin-thumb'},el('span',{},'☰')),
      el('div',{class:'card-title'},p.name),el('div',{class:'card-sub'},'Playlist')),
      ()=>{location.hash='#/musica/playlist/'+encodeURIComponent(p.id);});
    if (!pl) return null;
    return activate(el('div', { class: 'card album-card' }, playlistCover(pl, songById()), el('div', { class: 'card-title' }, pl.name), el('div', { class: 'card-sub' }, 'Playlist')),
      () => { location.hash = `#/musica/playlist/${pl.id}`; });
  }
  const art = (sym) => el('div', { class: 'thumb pin-thumb' }, el('span', {}, sym));
  if (p.type === 'artista') {
    return activate(el('div', { class: 'card album-card' }, art(p.name.slice(0, 1).toUpperCase()), el('div', { class: 'card-title' }, p.name), el('div', { class: 'card-sub' }, 'Artista')),
      () => { location.hash = `#/musica/artista/${encodeURIComponent(p.id)}`; });
  }
  return activate(el('div', { class: 'card album-card' }, art('⚙'), el('div', { class: 'card-title' }, p.name), el('div', { class: 'card-sub' }, 'Playlist inteligente')),
    () => { location.hash = `#/musica/inteligente/${p.id}`; });
}
// Arriba de Música: «Seguir donde ibas», lo fijado y accesos a los resúmenes.
function renderPinned(body) {
  if (!state.me) return;
  const resume = mSlot(body);
  const pins = mSlot(body);
  body.append(el('div', { class: 'music-actions period-links' },
    el('a', { class: 'button-link', href: '#/resumen/semana' }, '📅 Mi semana'),
    el('a', { class: 'button-link', href: '#/resumen/mes' }, '🗓 Mi mes'),
    el('a', { class: 'button-link', href: '#/resumen/hoy' }, '🎂 Un día como hoy')));
  if (!state.current) otherDeviceQueue().then((cola) => { if (cola && !document.querySelector('.resume-queue')) resume.append(resumeBannerFor(cola, () => resume.replaceChildren())); });
  loadPins(true).then((list) => {
    const cards = list.map(pinCard).filter(Boolean);
    if (!cards.length) return;
    pins.append(el('h2', { class: 'music-h' }, '📌 Fijados'), el('div', { class: 'grid square' }, ...cards));
  });
}

// ---------- Carpetas de playlists ----------
let foldersCache = [];
function renderPlaylistFolders(body, list, card) {
  const box = mSlot(body);
  const draw = () => {
    box.replaceChildren();
    const ids = new Set(list.map((pl) => pl.id));
    const inFolder = new Set();
    box.append(el('div', { class: 'playlist-tools' }, el('button', { class: 'link-btn', onclick: async () => {
      const name = prompt('Nombre de la carpeta nueva:');
      if (!name || !name.trim()) return;
      try { foldersCache = (await mApi('POST', '/api/me/carpetas', { name: name.trim() })).folders; draw(); } catch (e) { alert(e.message); }
    } }, '📁 Nueva carpeta')));
    for (const f of foldersCache) {
      const mine = f.playlists.filter((id) => ids.has(id));
      mine.forEach((id) => inFolder.add(id));
      const det = el('details', { class: 'pl-folder', open: true },
        el('summary', {}, `📁 ${f.name} `, el('span', { class: 'card-sub' }, `(${mine.length})`)),
        el('div', { class: 'playlist-tools' },
          el('button', { class: 'link-btn', onclick: async () => {
            const name = prompt('Nombre de la carpeta:', f.name);
            if (!name || !name.trim()) return;
            try { foldersCache = (await mApi('PUT', `/api/me/carpetas/${f.id}`, { name: name.trim() })).folders; draw(); } catch (e) { alert(e.message); }
          } }, '✎ Cambiar nombre'),
          el('button', { class: 'link-btn danger', onclick: async () => {
            if (!confirm(`¿Borrar la carpeta «${f.name}»? Las playlists no se borran: quedan sueltas.`)) return;
            foldersCache = (await mApi('DELETE', `/api/me/carpetas/${f.id}`).catch(() => ({ folders: foldersCache }))).folders; draw();
          } }, 'Borrar carpeta')),
        mine.length ? el('div', { class: 'grid square' }, ...mine.map((id) => card(list.find((pl) => pl.id === id))))
          : el('p', { class: 'card-sub' }, 'Vacía. Abra una playlist y toque «📁 Mover a carpeta».'));
      box.append(det);
    }
    const loose = list.filter((pl) => !inFolder.has(pl.id));
    if (loose.length) {
      if (foldersCache.length) box.append(el('h3', { class: 'music-h3' }, 'Sin carpeta'));
      box.append(el('div', { class: 'grid square' }, ...loose.map(card)));
    }
  };
  draw();
  mGet('/api/me/carpetas').then((r) => { foldersCache = r.folders || []; draw(); }).catch(() => {});
}
function folderButton(pl) {
  return el('button', { class: 'link-btn', onclick: async () => {
    const r = await mGet('/api/me/carpetas').catch(() => ({ folders: [] }));
    const folders = r.folders || [];
    const current = folders.find((f) => f.playlists.includes(pl.id));
    const move = async (f) => {
      try {
        if (f) await mApi('PUT', `/api/me/carpetas/${f.id}`, { playlists: [...f.playlists.filter((x) => x !== pl.id), pl.id] });
        else if (current) await mApi('PUT', `/api/me/carpetas/${current.id}`, { playlists: current.playlists.filter((x) => x !== pl.id) });
        close();
      } catch (e) { alert(e.message); }
    };
    const { close } = mDialog('', el('h3', {}, `Mover «${pl.name}» a…`),
      el('div', { class: 'sleep-options' },
        ...folders.map((f) => el('button', { class: current === f ? 'primary' : '', onclick: () => move(f) }, `📁 ${f.name}`)),
        el('button', { class: !current ? 'primary' : '', onclick: () => move(null) }, 'Sin carpeta'),
        el('button', { onclick: async () => {
          const name = prompt('Nombre de la carpeta nueva:');
          if (!name || !name.trim()) return;
          try { await mApi('POST', '/api/me/carpetas', { name: name.trim(), playlists: [pl.id] }); close(); } catch (e) { alert(e.message); }
        } }, '+ Carpeta nueva')),
      el('div', { class: 'dialog-actions' }, el('button', { class: 'secondary', onclick: () => close() }, 'Cerrar')));
  } }, '📁 Mover a carpeta');
}

// ---------- Álbumes completos al azar ----------
async function playAlbumShuffle(mineOnly) {
  const r = await mGet(`/api/me/albumes-aleatorio${mineOnly ? '?mia=1' : ''}`).catch(() => null);
  const items = await selectedSongs(r && r.ids);
  if (!items.length) { alert('No hay álbumes para tocar.'); return; }
  if ($('#shuffle').checked) { $('#shuffle').checked = false; syncMiniButtons(); }
  playItem(items[0], items);
}

// ---------- La canción que suena: calificar, posponer, excluir; marcadores en audiolibros y podcasts ----------
function openSongMenu() {
  const it = state.current;
  if (!it) return;
  if (it.kind === 'listen') return openBookmarkDialog();
  if (it.kind !== 'audio') return;
  const msg = el('p', { class: 'card-sub', 'aria-live': 'polite' });
  const act = (label, fn, title) => el('button', { title, onclick: async () => {
    try { msg.textContent = await fn(); } catch (e) { msg.textContent = `⚠ ${e.message}`; }
  } }, label);
  const rate = (v, txt) => act(txt, async () => { await mApi('PUT', `/api/me/ratings/${it.id}`, { value: v }); return v === 0 ? 'Listo, sin calificación.' : '✓ Guardado. Sirve para tus playlists inteligentes.'; });
  const snoozedBox = el('div', {});
  const { close } = mDialog('', el('h3', {}, it.title), el('p', { class: 'card-sub' }, [it.artist, it.album].filter(Boolean).join(' — ')),
    el('div', { class: 'sleep-options' },
      rate(2, '❤️ Me encanta'), rate(1, '👍 Me gusta'), rate(-1, '👎 No me gusta'), rate(0, 'Quitar calificación'),
      act('💤 Posponer 30 días', async () => { await mApi('POST', `/api/me/pospuestas/${it.id}`, { days: 30 }); return '✓ Pospuesta: no sale en tus mezclas ni en el autoplay por 30 días.'; },
        'No sale en las mezclas ni en el autoplay por 30 días (en sus playlists y álbumes sí)'),
      act('🚫 Excluir esta escucha de mis gustos', async () => { const r = await mApi('POST', `/api/me/excluir/${it.id}`); return r.undone ? '✓ Esta escucha ya no cuenta para tus gustos ni tu resumen.' : '✓ Anotado: no cuenta para tus gustos.'; },
        'Si la puso otra persona o fue por error: no cuenta para recomendaciones ni para el resumen'),
      el('button', { onclick: () => { close(); openLyrics(); } }, '🎤 Ver la letra')),
    msg, el('h4', {}, 'Pospuestas'), snoozedBox,
    el('div', { class: 'dialog-actions' }, el('button', { class: 'secondary', onclick: () => close() }, 'Cerrar')));
  mGet('/api/me/pospuestas').then(async (r) => {
    await ensureTitles((r.songs || []).map((s) => s.id));
    const list = (r.songs || []).map((s) => ({ s, it: state.byId.get(s.id) })).filter((x) => x.it);
    if (!list.length) { snoozedBox.append(el('p', { class: 'card-sub' }, 'Ninguna.')); return; }
    for (const { s, it: song } of list) {
      const row = el('div', { class: 'mrow' }, el('span', { style: 'flex:1' }, song.title, el('span', { class: 'card-sub' }, ` · hasta ${new Date(s.until).toLocaleDateString('es-CR')}`)),
        el('button', { class: 'link-btn', onclick: async () => { await mApi('DELETE', `/api/me/pospuestas/${s.id}`).catch(() => {}); row.remove(); } }, 'Quitar'));
      snoozedBox.append(row);
    }
  }).catch(() => {});
}

// Marcadores: en el punto exacto, con una nota.
function openBookmarkDialog() {
  const it = state.current;
  if (!it || it.kind !== 'listen') return;
  const t = Math.floor(audio.currentTime || 0);
  const note = el('textarea', { rows: 3, placeholder: 'Nota (opcional): qué pasa aquí, una frase que le gustó…', style: 'width:100%' });
  const msg = el('p', { class: 'card-sub' });
  const list = el('div', {});
  const { close } = mDialog('', el('h3', {}, '🔖 Marcador'), el('p', { class: 'card-sub' }, `${it.title} · en ${fmtTime(t)}`), note,
    el('div', { class: 'music-actions' }, el('button', { class: 'primary', onclick: async () => {
      try {
        await mApi('POST', '/api/me/marcadores', { key: it.key, t, track: it.track, note: note.value, title: it.title });
        close();
      } catch (e) { msg.textContent = `⚠ ${e.message}`; }
    } }, 'Guardar marcador')), msg,
    el('h4', {}, 'Marcadores de esto'), list,
    el('div', { class: 'dialog-actions' }, el('button', { class: 'secondary', onclick: () => close() }, 'Cerrar')));
  renderBookmarkRows(list, it.key, (bm) => {
    close();
    if (it.key.startsWith('b:') && bm.track !== it.track) {
      const q = state.queue.filter((x) => x.key === it.key);
      const target = q.find((x) => x.track === bm.track);
      if (target) { playItem({ ...target, start: bm.t }, q); return; }
    }
    audio.currentTime = bm.t;
  });
}
async function renderBookmarkRows(box, key, play, filter) {
  const r = await mGet(`/api/me/marcadores${key ? `?key=${encodeURIComponent(key)}` : ''}`).catch(() => ({ bookmarks: [] }));
  const list = (r.bookmarks || []).filter((b) => !filter || filter(b));
  box.replaceChildren();
  if (!list.length) { box.append(el('p', { class: 'card-sub' }, 'Todavía no hay marcadores.')); return list; }
  for (const bm of list) {
    const noteEl = el('div', { class: 'card-sub' }, bm.note || '');
    const row = el('div', { class: 'mrow' },
      el('span', { style: 'flex:1' }, el('strong', {}, `🔖 ${fmtTime(bm.t)}`), ` · ${bm.title || ''}`, noteEl),
      el('button', { onclick: () => play(bm) }, '▶'),
      el('button', { title: 'Cambiar la nota', onclick: async () => {
        const n = prompt('Nota:', bm.note || '');
        if (n === null) return;
        const out = await mApi('PUT', `/api/me/marcadores/${bm.id}`, { note: n }).catch((e) => alert(e.message));
        if (out) { bm.note = out.note; noteEl.textContent = out.note || ''; }
      } }, '✎'),
      el('button', { title: 'Borrar', onclick: async () => { await mApi('DELETE', `/api/me/marcadores/${bm.id}`).catch(() => {}); row.remove(); } }, '✕'));
    box.append(row);
  }
  return list;
}
function renderBookmarkList(body, key, play, filter) {
  if (!state.me) return;
  const box = mSlot(body);
  const list = el('div', { class: 'song-table' });
  renderBookmarkRows(list, key, play, filter).then((rows) => { if (rows.length) box.append(el('h3', { class: 'row-title' }, '🔖 Mis marcadores'), list); });
}

// Temporizador: dónde termina el capítulo que suena (libros de un solo archivo con capítulos adentro).
function chapterEnd() {
  const it = state.current;
  if (!it || it.kind !== 'listen' || !it.chapters || it.chapters.length < 2) return null;
  const t = audio.currentTime || 0;
  const next = it.chapters.find((c) => c.start > t + 1);
  return next ? next.start : (isFinite(audio.duration) ? audio.duration : null);
}

// Meta diaria de minutos escuchando audiolibros y podcasts, con racha.
const GOALS = [0, 10, 15, 20, 30, 45, 60, 90, 120];
function renderListenGoal(body) {
  if (!state.me) return;
  const box = mSlot(body);
  const draw = (g) => {
    const sel = el('select', { 'aria-label': 'Meta diaria', onchange: async (e) => { const r = await mApi('PUT', '/api/me/meta-escucha', { minutes: Number(e.target.value) }).catch(() => null); if (r) draw(r); } },
      ...GOALS.map((m) => el('option', { value: m, selected: g.goal === m }, m ? `${m} minutos al día` : 'Sin meta')));
    const pct = g.goal ? Math.min(100, Math.round((g.today / g.goal) * 100)) : 0;
    box.replaceChildren(el('div', { class: 'listen-goal' },
      el('div', { class: 'listen-goal-head' }, el('strong', {}, g.goal ? (g.doneToday ? '✓ Meta de hoy cumplida' : `Hoy: ${g.today} de ${g.goal} minutos`) : 'Meta diaria'),
        g.goal ? el('span', { class: 'card-sub' }, g.streak ? `🔥 ${plural(g.streak, 'día', 'días')} seguidos` : 'Empiece su racha hoy') : null, sel),
      g.goal ? el('div', { class: 'goal-bar' }, el('i', { style: `width:${pct}%` })) : el('p', { class: 'card-sub' }, 'Póngase una meta de minutos al día escuchando libros o podcasts y lleve la racha.'),
      g.goal ? el('div', { class: 'goal-week' }, ...g.week.map((d) => el('span', { class: d.done ? 'on' : '', title: `${d.date}: ${d.minutes} min` }, ['D', 'L', 'K', 'M', 'J', 'V', 'S'][new Date(`${d.date}T12:00`).getDay()]))) : null));
  };
  mGet('/api/me/meta-escucha').then(draw).catch(() => {});
}

// Podcasts: que el server baje solo el episodio más nuevo (para escuchar sin esperar, aunque el internet falle).
function podcastAutoButton(feedId) {
  const box = el('label', { class: 'check podcast-auto' });
  mGet('/api/me/podcasts').then((r) => {
    const f = (r.podcasts || []).find((x) => x.id === feedId);
    if (!f) return;
    const cb = el('input', { type: 'checkbox', checked: f.auto !== false, onchange: async (e) => {
      await mApi('PUT', `/api/me/podcasts/${feedId}/auto`, { auto: e.target.checked }).catch(() => {});
    } });
    const n = (f.downloaded || []).length;
    box.append(cb, ' Guardar el episodio nuevo en el server', el('span', { class: 'card-sub' }, n ? ` (${plural(n, 'guardado', 'guardados')})` : ''));
  }).catch(() => {});
  return box;
}

// ---------- Letra: traducción y pronunciación ----------
async function openLyrics(item) {
  const it = item || state.current;
  if (!it || it.kind !== 'audio') return;
  const lines = el('div', { class: 'lyrics-lines' });
  const msg = el('p', { class: 'card-sub', 'aria-live': 'polite' }, 'Buscando la letra…');
  let trBtn, roBtn;
  const { dlg, close } = mDialog('lyrics-dialog', el('h3', {}, `🎤 ${it.title}`), el('p', { class: 'card-sub' }, it.artist || ''),
    el('div', { class: 'music-actions' },
      trBtn = el('button', { onclick: () => extra('traduccion') }, '🌐 Traducir'),
      roBtn = el('button', { title: 'Cómo se lee en letras latinas (japonés y coreano)', onclick: () => extra('pronunciacion') }, '🔤 Pronunciación')),
    msg, lines,
    el('div', { class: 'dialog-actions' }, el('button', { class: 'secondary', onclick: () => { clearInterval(tick); close(); } }, 'Cerrar')));
  let tick = null;
  const r = await mGet(`/api/lyrics/${it.id}`).catch(() => null);
  if (!r || !r.found) { msg.textContent = 'Esta canción todavía no tiene letra.'; trBtn.disabled = true; roBtn.disabled = true; return; }
  if (r.canTranslate === false) { trBtn.disabled = true; trBtn.title = 'Para traducir, el administrador configura DeepL o LibreTranslate en ⚙ Datos de internet'; }
  const synced = r.synced && r.synced.length ? r.synced : null;
  const texts = synced ? synced.map((l) => l.text || '') : String(r.plain || '').split(/\r?\n/);
  const rows = texts.map((t) => el('div', { class: 'lyric-line' }, el('div', { class: 'lyric-text' }, t || '♪')));
  lines.replaceChildren(...rows);
  msg.textContent = synced ? '' : 'Letra sin tiempos (no se va marcando).';
  // Mientras suena esta canción, se marca la línea que va.
  if (synced) {
    let last = -1;
    tick = setInterval(() => {
      if (!dlg.open) { clearInterval(tick); return; }
      if (state.current !== it) return;
      const ms = audio.currentTime * 1000;
      let i = -1;
      for (let k = 0; k < synced.length; k++) if (synced[k].t <= ms) i = k; else break;
      if (i === last) return;
      if (rows[last]) rows[last].classList.remove('on');
      if (rows[i]) { rows[i].classList.add('on'); rows[i].scrollIntoView({ block: 'center', behavior: 'smooth' }); }
      last = i;
    }, 300);
  }
  async function extra(kind) {
    msg.textContent = kind === 'traduccion' ? 'Traduciendo…' : 'Preparando…';
    const x = await mGet(`/api/lyrics/${it.id}/${kind}`).catch((e) => ({ error: e.message }));
    if (x.error) { msg.textContent = `⚠ ${x.error}`; return; }
    if (!x.found || !x.lines || !x.lines.length) { msg.textContent = 'Esta letra no está en japonés ni en coreano: se lee tal cual.'; return; }
    const cls = kind === 'traduccion' ? 'lyric-tr' : 'lyric-ro';
    rows.forEach((row, i) => {
      row.querySelectorAll(`.${cls}`).forEach((n) => n.remove());
      if (x.lines[i] && x.lines[i] !== texts[i]) row.append(el('div', { class: cls }, x.lines[i]));
    });
    msg.textContent = kind === 'traduccion'
      ? `Traducida al ${x.to === 'en' ? 'inglés' : 'español'}${x.source ? ` con ${x.source === 'libre' ? 'LibreTranslate' : 'DeepL'}` : ''}${x.cached ? ' (guardada)' : ''}.`
      : `Pronunciación del ${x.lang === 'ko' ? 'coreano' : 'japonés'}${x.kanji ? '. Los kanji (ideogramas) se dejan como están.' : '.'}`;
  }
}

// Botones nuevos del mini reproductor: letra y «⋯» (o 🔖 en libros y podcasts).
{
  const right = $('.mini-right');
  const lyr = el('button', { class: 'icon', id: 'm-lyrics', title: 'Letra, traducción y pronunciación', onclick: () => openLyrics() }, '🎤');
  const more = el('button', { class: 'icon', id: 'm-more', title: 'Más: calificar, posponer, excluir', onclick: openSongMenu }, '⋯');
  right.prepend(lyr, more);
  const sync = () => {
    const k = state.current && state.current.kind;
    lyr.hidden = k !== 'audio';
    more.hidden = k !== 'audio' && k !== 'listen';
    more.textContent = k === 'listen' ? '🔖' : '⋯';
    more.title = k === 'listen' ? 'Marcador con nota en este punto' : 'Más: calificar, posponer, excluir';
  };
  onAudio('play', sync);
  onAudio('loadstart', sync);
}

// ---------- Resumen de la semana, el mes y «un día como hoy» ----------
function resumenTabs(active) {
  const tab = (k, href, label) => el('a', { href, class: active === k ? 'on' : '' }, label);
  return el('div', { class: 'rs-years rs-tabs' }, tab('anio', '#/resumen', 'El año'), tab('semana', '#/resumen/semana', 'La semana'),
    tab('mes', '#/resumen/mes', 'El mes'), tab('hoy', '#/resumen/hoy', 'Un día como hoy'));
}
const periodBack = { semana: 0, mes: 0 };
async function renderPeriodo(main, kind) {
  const wrap = el('div', { class: 'periodo' });
  main.append(resumenTabs(kind), wrap);
  const playIds = async (ids) => { const s = await selectedSongs(ids); if (s.length) playItem(s[0], s); };
  const songRows = (songs) => el('div', { class: 'song-table' }, ...songs.map((s, i) => activate(el('div', { class: 'mrow' },
    el('img', { class: 'song-art', src: `/art/${s.id}`, alt: '', loading: 'lazy', onerror: (e) => { e.target.style.visibility = 'hidden'; } }),
    el('span', { style: 'flex:1' }, el('strong', {}, `${i + 1}. ${s.title}`), el('span', { class: 'card-sub' }, ` — ${s.artist || ''}`)),
    el('span', { class: 'card-sub' }, plural(s.plays, 'vez', 'veces'))), () => playIds(songs.slice(i).map((x) => x.id)))));
  if (kind === 'hoy') {
    const r = await mGet('/api/me/un-dia-como-hoy').catch(() => null);
    if (!r) { wrap.append(el('p', { class: 'card-sub' }, 'No se pudo cargar.')); return; }
    const d = new Date(`${r.date}T12:00`);
    wrap.append(el('h2', { class: 'music-h big' }, `Un día como hoy · ${d.getDate()} de ${MESES[d.getMonth()]}`));
    if (!r.years.length && !r.albums.length) wrap.append(el('p', { class: 'card-sub' }, 'Todavía no hay recuerdos de esta fecha. ¡Vuelva el otro año!'));
    for (const y of r.years) {
      wrap.append(el('h3', { class: 'row-title' }, `Hace ${plural(y.ago, 'año', 'años')} (${y.year})`), el('p', { class: 'card-sub' }, `Escuchó ${plural(y.minutes, 'minuto', 'minutos')} ese día.`));
      if (y.songs.length) wrap.append(el('div', { class: 'music-actions' }, el('button', { class: 'primary', onclick: () => playIds(y.songs.map((s) => s.id)) }, '▶ Escuchar lo de ese día')), songRows(y.songs));
    }
    if (r.albums.length) {
      wrap.append(el('h3', { class: 'row-title' }, '🎂 Álbumes que cumplen años hoy'));
      wrap.append(el('div', { class: 'grid square' }, ...r.albums.map((a) => activate(el('div', { class: 'card album-card' },
        el('img', { class: 'thumb', src: `/art/${a.cover}`, alt: '', loading: 'lazy' }), el('div', { class: 'card-title' }, a.album),
        el('div', { class: 'card-sub' }, `${a.artist} · cumple ${plural(a.years, 'año', 'años')}`)), () => playIds(a.songs)))));
    }
    return;
  }
  const r = await mGet(`/api/me/resumen/periodo?tipo=${kind}&atras=${periodBack[kind]}`).catch(() => null);
  if (!r) { wrap.append(el('p', { class: 'card-sub' }, 'No se pudo cargar.')); return; }
  const go = (n) => { periodBack[kind] = Math.max(0, periodBack[kind] + n); render(); };
  wrap.append(el('div', { class: 'music-head' }, el('h2', { class: 'music-h big' }, r.title),
    el('div', { class: 'music-actions' }, el('button', { class: 'secondary', onclick: () => go(1) }, kind === 'mes' ? '← Mes anterior' : '← Semana anterior'),
      r.offset ? el('button', { class: 'secondary', onclick: () => go(-1) }, kind === 'mes' ? 'Mes siguiente →' : 'Semana siguiente →') : null)));
  if (!r.complete) wrap.append(el('p', { class: 'card-sub' }, kind === 'mes' ? 'Este mes todavía no termina.' : 'Esta semana todavía no termina.'));
  wrap.append(el('div', { class: 'periodo-stats' },
    ...[[fmtNum(r.minutes), 'minutos'], [fmtNum(r.plays), 'reproducciones'], [fmtNum(r.songs), 'canciones distintas'], [fmtNum(r.artists), 'artistas']]
      .map(([n, l]) => el('div', {}, el('strong', {}, n), el('span', { class: 'card-sub' }, l)))));
  const max = Math.max(1, ...r.days.map((d) => d.minutes));
  wrap.append(el('div', { class: 'periodo-days', title: 'Minutos por día' }, ...r.days.map((d) => {
    const day = new Date(`${d.date}T12:00`);
    return el('div', { class: 'pd', title: `${day.getDate()} de ${MESES[day.getMonth()]}: ${d.minutes} min` },
      el('i', { style: `height:${Math.round((d.minutes / max) * 100)}%` }), el('span', {}, kind === 'mes' ? String(day.getDate()) : ['D', 'L', 'K', 'M', 'J', 'V', 'S'][day.getDay()]));
  })));
  if (r.bestDay && r.bestDay.minutes) { const b = new Date(`${r.bestDay.date}T12:00`); wrap.append(el('p', { class: 'card-sub' }, `El día que más escuchó: ${b.getDate()} de ${MESES[b.getMonth()]} (${r.bestDay.minutes} min).`)); }
  if (!r.plays) { wrap.append(el('p', { class: 'card-sub' }, 'No hubo música en este tiempo.')); return; }
  wrap.append(el('h3', { class: 'row-title' }, 'Lo que más sonó'), el('div', { class: 'music-actions' },
    el('button', { class: 'primary', onclick: () => playIds(r.topSongs.map((s) => s.id)) }, '▶ Escuchar el top')), songRows(r.topSongs));
  if (r.topArtists.length) {
    wrap.append(el('h3', { class: 'row-title' }, 'Artistas'), el('div', { class: 'grid square' }, ...r.topArtists.map((a) => activate(el('div', { class: 'card album-card' },
      el('img', { class: 'thumb', src: `/art/${a.cover}`, alt: '', loading: 'lazy' }), el('div', { class: 'card-title' }, a.name), el('div', { class: 'card-sub' }, plural(a.plays, 'vez', 'veces'))),
    () => { location.hash = `#/musica/artista/${encodeURIComponent(a.name)}`; }))));
  }
  if (r.topAlbums.length) {
    wrap.append(el('h3', { class: 'row-title' }, 'Álbumes'), el('div', { class: 'grid square' }, ...r.topAlbums.map((a) => el('div', { class: 'card album-card' },
      el('img', { class: 'thumb', src: `/art/${a.cover}`, alt: '', loading: 'lazy' }), el('div', { class: 'card-title' }, a.name), el('div', { class: 'card-sub' }, `${a.artist} · ${plural(a.plays, 'vez', 'veces')}`)))));
  }
}

// ---------- Playlists inteligentes ----------
let smartOpts = null;
async function smartOptions() { if (!smartOpts) smartOpts = await mGet('/api/me/inteligentes/opciones'); return smartOpts; }
function renderSmartRow(body, q) {
  if (!state.me) return;
  const box = mSlot(body);
  mGet('/api/me/inteligentes').then((r) => {
    const list = (r.playlists || []).filter((pl) => !q || matches(q, pl.name));
    box.append(el('div', { class: 'music-head' }, el('h3', { class: 'music-h3' }, '⚙ Playlists inteligentes'),
      el('div', { class: 'music-actions' }, el('button', { class: 'secondary', title: 'Con reglas: género, año, artista, BPM, tono, calificación… se actualiza sola', onclick: () => openSmartEditor() }, '+ Nueva inteligente'))));
    if (!list.length) { box.append(el('p', { class: 'card-sub' }, 'Arme una con reglas (por ejemplo: «rock de los 80 que nunca he escuchado») y se actualiza sola.')); return; }
    box.append(el('div', { class: 'grid square' }, ...list.map((pl) => activate(el('div', { class: 'card album-card' },
      el('div', { class: 'thumb pin-thumb' }, el('span', {}, '⚙')), el('div', { class: 'card-title' }, pl.name), el('div', { class: 'card-sub' }, plural(pl.count, 'canción', 'canciones'))),
    () => { location.hash = `#/musica/inteligente/${pl.id}`; }))));
  }).catch(() => {});
}
function smartRuleText(r, o) {
  const f = o.fields.find((x) => x.id === r.field);
  const op = f && f.ops.find((x) => x.id === r.op);
  const v = Array.isArray(r.value) ? r.value.join(' y ') : r.value == null ? '' : r.value;
  return [f ? f.label : r.field, op ? op.label : r.op, v].filter((x) => x !== '').join(' ');
}
async function renderSmart(body, id) {
  const [r, o] = await Promise.all([mGet(`/api/me/inteligentes/${id}`).catch(() => null), smartOptions().catch(() => null)]);
  if (!r || !o) { body.append(el('p', {}, 'Esa playlist ya no existe.')); return; }
  const pl = r.playlist;
  const songs = await selectedSongs(r.songs);
  if (!body.isConnected) return;
  body.append(el('div', { class: 'music-head' }, el('h2', { class: 'music-h big' }, `⚙ ${pl.name}`)),
    el('p', { class: 'card-sub' }, `${pl.match === 'any' ? 'Cualquiera de estas' : 'Todas estas'}: ${pl.rules.map((x) => smartRuleText(x, o)).join(' · ')}. Se actualiza sola.`),
    el('div', { class: 'music-actions' },
      el('button', { class: 'primary', disabled: !songs.length, onclick: () => playItem(songs[0], songs) }, '▶ Reproducir'),
      el('button', { class: 'secondary', disabled: !songs.length, onclick: () => shufflePlay(songs) }, '⤮ Aleatorio')),
    el('div', { class: 'playlist-tools' },
      el('button', { class: 'link-btn', onclick: () => openSmartEditor(pl) }, '✎ Cambiar reglas'),
      pinButton({ type: 'inteligente', id: pl.id, name: pl.name }),
      el('button', { class: 'link-btn danger', onclick: async () => {
        if (!confirm(`¿Borrar la playlist «${pl.name}»?`)) return;
        await mApi('DELETE', `/api/me/inteligentes/${pl.id}`).catch(() => {});
        location.hash = '#/musica/playlists';
      } }, 'Borrar')));
  body.append(songs.length ? songTable(songs, { numbered: true, showAlbum: true }) : el('p', { class: 'card-sub' }, 'Ninguna canción cumple las reglas por ahora.'));
}
async function openSmartEditor(pl) {
  const o = await smartOptions().catch(() => null);
  if (!o) { alert('No se pudo cargar.'); return; }
  const name = el('input', { type: 'text', value: pl ? pl.name : '', placeholder: 'Ej.: Rock de los 80 sin escuchar', style: 'width:100%' });
  const match = el('select', {}, el('option', { value: 'all', selected: !pl || pl.match !== 'any' }, 'todas las reglas'), el('option', { value: 'any', selected: pl && pl.match === 'any' }, 'cualquiera de las reglas'));
  const sort = el('select', {}, ...o.sorts.map((s) => el('option', { value: s.id, selected: (pl ? pl.sort : 'azar') === s.id }, s.label)));
  const limit = el('input', { type: 'number', min: 1, max: 500, value: pl ? pl.limit : 100, style: 'width:90px' });
  const rulesBox = el('div', { class: 'smart-rules' });
  const preview = el('p', { class: 'card-sub', 'aria-live': 'polite' });
  const rows = [];
  const addRule = (r = { field: 'genero', op: 'es', value: '' }) => {
    const field = el('select', {}, ...o.fields.map((f) => el('option', { value: f.id, selected: f.id === r.field }, f.label)));
    const op = el('select', {});
    const inputs = el('span', { class: 'smart-inputs' });
    let vals = [].concat(r.value == null ? [] : r.value);
    const fillOps = () => {
      const f = o.fields.find((x) => x.id === field.value);
      op.replaceChildren(...f.ops.map((x) => el('option', { value: x.id, selected: x.id === r.op }, x.label)));
      fillInputs();
    };
    const fillInputs = () => {
      const f = o.fields.find((x) => x.id === field.value);
      const kind = (f.ops.find((x) => x.id === op.value) || {}).input;
      const mk = (v, ph) => el('input', { type: kind === 'texto' ? 'text' : 'number', value: v == null ? '' : v, placeholder: ph, style: 'width:110px', oninput: refresh });
      inputs.replaceChildren(...(kind === 'nada' ? [] : kind === 'rango' ? [mk(vals[0], 'desde'), ' y ', mk(vals[1], 'hasta')]
        : [mk(vals[0], field.value === 'tono' ? 'Ej.: Am' : field.value === 'genero' ? 'Ej.: Rock' : '')]));
    };
    field.addEventListener('change', () => { vals = []; r.op = null; fillOps(); refresh(); });
    op.addEventListener('change', () => { fillInputs(); refresh(); });
    fillOps();
    const row = el('div', { class: 'smart-rule' }, field, op, inputs, el('button', { title: 'Quitar esta regla', onclick: () => { rows.splice(rows.indexOf(rule), 1); row.remove(); refresh(); } }, '✕'));
    const rule = { row, get: () => {
      const v = [...inputs.querySelectorAll('input')].map((i) => i.value.trim());
      return { field: field.value, op: op.value, value: v.length > 1 ? v : v[0] ?? null };
    } };
    rows.push(rule);
    rulesBox.append(row);
  };
  (pl ? pl.rules : [undefined]).forEach((r) => addRule(r));
  const data = () => ({ name: name.value.trim(), match: match.value, sort: sort.value, limit: Number(limit.value) || 100, rules: rows.map((r) => r.get()) });
  let timer = null;
  function refresh() {
    clearTimeout(timer);
    // Solo se prueba con reglas completas (sin el dato escrito no hay nada que buscar).
    const ready = rows.map((r) => r.get()).filter((r) => [].concat(r.value ?? []).every((v) => v !== ''));
    if (!ready.length) { preview.textContent = 'Escriba el dato de la regla para ver cuántas canciones salen.'; return; }
    timer = setTimeout(async () => {
      const x = await mApi('POST', '/api/me/inteligentes/probar', { ...data(), name: data().name || 'prueba' }).catch((e) => ({ error: e.message }));
      preview.textContent = x.error ? `⚠ ${x.error}` : `Ahora tendría ${plural(x.count, 'canción', 'canciones')}.`;
    }, 400);
  }
  [match, sort, limit].forEach((n) => n.addEventListener('change', refresh));
  const msg = el('p', { class: 'card-sub' });
  const { close } = mDialog('smart-dialog', el('h3', {}, pl ? 'Cambiar playlist inteligente' : 'Playlist inteligente nueva'),
    el('label', {}, 'Nombre'), name,
    el('p', {}, 'Canciones que cumplan ', match, ':'), rulesBox,
    el('button', { class: 'link-btn', onclick: () => { addRule(); refresh(); } }, '+ Otra regla'),
    el('p', {}, 'Orden: ', sort, ' · Máximo ', limit, ' canciones'), preview, msg,
    el('div', { class: 'dialog-actions' }, el('button', { class: 'secondary', onclick: () => close() }, 'Cancelar'),
      el('button', { class: 'primary', onclick: async () => {
        try {
          const saved = pl ? await mApi('PUT', `/api/me/inteligentes/${pl.id}`, data()) : await mApi('POST', '/api/me/inteligentes', data());
          close();
          if (location.hash === `#/musica/inteligente/${saved.id}`) render(); else location.hash = `#/musica/inteligente/${saved.id}`;
        } catch (e) { msg.textContent = `⚠ ${e.message}`; }
      } }, 'Guardar')));
  refresh();
}

// ---------- Fiesta y karaoke en la tele ----------
// Esta pantalla (la tele o la compu) abre la fiesta: muestra el código QR, toca la música (sin voz si el
// karaoke ya la separó) y mezcla la voz de quien canta desde su celular. Los demás piden canciones desde
// el celular; los invitados sin cuenta, desde una página sencilla (fiesta.html) que no ve la biblioteca.
const party = { code: null, audio: null, current: null, loop: 0, micLoop: 0, ctx: null, micGain: null, micAt: 0, seq: 0, lastReaction: 0, ui: null, started: false, view: null };
function partyStop() {
  party.loop++; party.micLoop++;
  if (party.audio) { party.audio.pause(); party.audio.removeAttribute('src'); party.audio.load(); }
  party.code = null; party.current = null; party.view = null; party.started = false;
}
window.addEventListener('hashchange', () => { if (party.code && route().sub !== 'fiesta') partyStop(); });

async function renderFiesta(body) {
  body.append(el('div', { class: 'music-head' }, el('h2', { class: 'music-h' }, '🎤 Fiesta y karaoke')));
  const r = await mGet('/api/fiesta').catch(() => null);
  if (!r) { body.append(el('p', { class: 'card-sub' }, 'No se pudo cargar.')); return; }
  if (r.mine && r.mine.isHost) return fiestaHost(body, r.mine);
  if (r.mine) return fiestaMember(body, r.mine);
  const limit = el('select', {}, ...[1, 2, 3, 5, 10].map((n) => el('option', { value: n, selected: n === 3 }, `${n}`)));
  const code = el('input', { type: 'text', inputmode: 'numeric', maxlength: 4, placeholder: '1234', style: 'width:90px' });
  const msg = el('p', { class: 'card-sub' });
  body.append(el('div', { class: 'form' },
    el('h3', {}, 'Abrir una fiesta en esta pantalla'),
    el('p', { class: 'card-sub' }, 'Póngala en la tele. Sale un código QR: sus amigos lo escanean y piden canciones desde el celular, sin cuenta y sin ver el resto de su música. Con la app de TicoVibes, el celular sirve de micrófono.'),
    el('label', {}, 'Canciones pendientes por invitado: ', limit),
    el('div', { class: 'music-actions' }, el('button', { class: 'primary', onclick: async () => {
      try { const v = await mApi('POST', '/api/fiesta', { limit: Number(limit.value) }); body.replaceChildren(); fiestaHost(body, v); } catch (e) { msg.textContent = `⚠ ${e.message}`; }
    } }, '🎉 Abrir la fiesta'))),
  el('div', { class: 'form' },
    el('h3', {}, 'Entrar a una fiesta'),
    el('p', { class: 'card-sub' }, 'Escriba el código de 4 números que sale en la tele (sirve si es amigo de quien la abrió; si no, escanee el QR).'),
    el('div', { class: 'music-actions' }, code, el('button', { onclick: () => joinFiesta(body, code.value.trim(), msg) }, 'Entrar')),
    ...(r.open || []).map((f) => el('div', { class: 'music-actions' }, el('button', { onclick: () => joinFiesta(body, f.code, msg) }, `Entrar a la fiesta de ${f.hostName}`)))),
  msg);
}
async function joinFiesta(body, code, msg) {
  if (!/^\d{4}$/.test(code)) { msg.textContent = 'El código son 4 números.'; return; }
  try { const v = await mApi('POST', `/api/fiesta/${code}/unirse`, {}); body.replaceChildren(); fiestaMember(body, v); } catch (e) { msg.textContent = `⚠ ${e.message}`; }
}
const fiestaSong = (id) => (state.byId && state.byId.get(id)) || null;
// Los nombres de lo que suena y lo que sigue, antes de dibujar la fiesta.
function fiestaWait(v, again) {
  if (v.titlesReady || (!partialHome && !partialMovie)) return false;
  v.titlesReady = true; // una sola vez: si no se pudo, se dibuja igual con «Canción»
  ensureTitles([v.current, ...(v.queue || [])]).then(again);
  return true;
}
// Buscar en la biblioteca y pedir canciones (para quien tiene cuenta).
function fiestaSearch(code, onView) {
  const q = el('input', { type: 'search', placeholder: 'Buscar una canción para pedir', style: 'flex:1' });
  const out = el('div', { class: 'song-table' });
  const msg = el('p', { class: 'card-sub' });
  let turn = 0;
  q.addEventListener('input', async () => {
    const v = q.value.trim(), mine = ++turn;
    out.replaceChildren();
    if (v.length < 2) return;
    if (partialHome || partialMovie) await new Promise((r) => setTimeout(r, 250));
    if (mine !== turn) return;
    let hits;
    try { hits = await findSongs(v, 15); } catch (_) { if (mine === turn) msg.textContent = '⚠ No se pudo buscar. Intente otra vez.'; return; }
    if (mine !== turn) return;
    out.append(...hits.map((it) => el('div', { class: 'mrow' }, el('span', { style: 'flex:1' }, el('strong', {}, it.title), el('span', { class: 'card-sub' }, ` — ${it.artist || ''}`)),
      el('button', { onclick: async () => {
        try { onView(await mApi('POST', `/api/fiesta/${code}/cola`, { id: it.id })); msg.textContent = `✓ «${it.title}» va en la fila.`; } catch (e) { msg.textContent = `⚠ ${e.message}`; }
      } }, '+ Pedir'))));
  });
  return el('div', {}, el('div', { class: 'music-actions' }, q), msg, out);
}
function fiestaQueue(v, canRemove) {
  const list = el('div', { class: 'song-table' });
  const next = v.queue.slice(v.index + 1);
  if (!next.length) list.append(el('p', { class: 'card-sub' }, 'No hay más canciones en la fila. ¡Pidan una!'));
  next.forEach((id, k) => {
    const i = v.index + 1 + k;
    const s = fiestaSong(id);
    list.append(el('div', { class: 'mrow' }, el('span', { style: 'flex:1' }, el('strong', {}, s ? s.title : 'Canción'), el('span', { class: 'card-sub' }, ` — ${s ? s.artist || '' : ''} · pidió ${v.addedBy[i] || '?'}`)),
      canRemove(v.addedBy[i]) ? el('button', { title: 'Quitar de la fila', onclick: () => mApi('POST', `/api/fiesta/${v.code}/quitar`, { index: i }).catch((e) => alert(e.message)) }, '✕') : null));
  });
  return list;
}
function fiestaReactions(box, v) {
  for (const r of v.reactions || []) {
    if (r.n <= party.lastReaction) continue;
    party.lastReaction = r.n;
    const b = el('div', { class: 'reaction-pop', style: `left:${10 + Math.random() * 75}%` }, el('span', {}, r.emoji), el('small', {}, r.by || ''));
    box.append(b);
    setTimeout(() => b.remove(), 4000);
  }
}

// --- La tele (quien abrió la fiesta) ---
function fiestaHost(body, v) {
  party.code = v.code;
  party.view = v;
  if (!party.audio) {
    party.audio = new Audio();
    party.audio.addEventListener('ended', () => { if (party.code) mApi('POST', `/api/fiesta/${party.code}/control`, { next: true }).then(hostUpdate).catch(() => {}); });
  }
  const nowBox = el('div', { class: 'fiesta-now' });
  const queueBox = el('div', {});
  const pop = el('div', { class: 'reaction-layer' });
  const startBtn = el('button', { class: 'primary', hidden: party.started, onclick: hostStart }, '▶ Empezar la música');
  const micVol = el('input', { type: 'range', min: 0, max: 2, step: 0.05, value: Number(localStorage.getItem('fiesta-mic') || 1), 'aria-label': 'Volumen del micrófono',
    oninput: (e) => { localStorage.setItem('fiesta-mic', e.target.value); if (party.micGain) party.micGain.gain.value = Number(e.target.value); } });
  const singer = el('p', { class: 'fiesta-singer' });
  party.ui = { nowBox, queueBox, pop, singer, startBtn };
  if (audio && !audio.paused) audio.pause(); // la música normal se calla durante la fiesta
  body.append(el('div', { class: 'fiesta-host' },
    el('div', { class: 'fiesta-qr' },
      el('img', { src: `/api/fiesta/${v.code}/qr.svg`, alt: 'Código QR para entrar a la fiesta' }),
      el('div', { class: 'fiesta-code' }, v.code),
      el('p', { class: 'card-sub' }, 'Escaneen con la cámara del celular para pedir canciones.'),
      el('p', { class: 'card-sub fiesta-url' }, v.joinUrl || '')),
    el('div', { class: 'fiesta-main' }, pop, nowBox, singer,
      el('div', { class: 'music-actions' }, startBtn,
        el('button', { class: 'secondary', onclick: () => { if (party.audio.paused) party.audio.play().catch(() => {}); else party.audio.pause(); } }, '⏯ Pausa'),
        el('button', { class: 'secondary', onclick: () => mApi('POST', `/api/fiesta/${v.code}/control`, { next: true }).then(hostUpdate).catch(() => {}) }, '⏭ Siguiente'),
        el('button', { class: 'secondary', onclick: async () => {
          if (!confirm('¿Terminar la fiesta? Todos salen.')) return;
          await mApi('DELETE', `/api/fiesta/${v.code}`).catch(() => {});
          partyStop(); render();
        } }, 'Terminar la fiesta')),
      el('label', { class: 'card-sub' }, '🎤 Volumen del micrófono ', micVol),
      el('h3', { class: 'row-title' }, 'Lo que sigue'), queueBox,
      el('h3', { class: 'row-title' }, 'Pedir desde aquí'), fiestaSearch(v.code, hostUpdate))));
  hostUpdate(v);
  hostListen(++party.loop, v.version);
}
function hostStart() {
  party.started = true;
  if (party.ui) party.ui.startBtn.hidden = true;
  // El audio del micrófono se toca con Web Audio (necesita que alguien toque un botón primero).
  if (!party.ctx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (Ctx) {
      party.ctx = new Ctx();
      party.micGain = party.ctx.createGain();
      party.micGain.gain.value = Number(localStorage.getItem('fiesta-mic') || 1);
      party.micGain.connect(party.ctx.destination);
    }
  }
  if (party.ctx && party.ctx.state === 'suspended') party.ctx.resume().catch(() => {});
  party.current = null;
  if (party.view) hostUpdate(party.view);
}
async function hostLoad(id) {
  const s = fiestaSong(id);
  // Sin voz si el karaoke ya la separó; si no, la canción normal (y se pide separarla).
  const k = await mGet(`/api/karaoke/${id}`).catch(() => null);
  if (party.current !== id) return;
  const ready = k && k.state === 'ready';
  party.audio.src = ready ? `/karaoke/${id}/instrumental.m4a` : `/stream/${id}`;
  party.audio.play().catch(() => {});
  const mode = party.ui && party.ui.nowBox.querySelector('.fiesta-mode');
  if (mode) mode.textContent = ready ? 'Pista sin voz (karaoke)' : k && k.available ? 'Con voz: la pista sin voz se está preparando' : 'Con voz (el karaoke no está instalado en el server)';
  if (s) karaokeLyrics(id);
}
function hostUpdate(v) {
  if (!v || v.ended) { partyStop(); render(); return; }
  party.view = v;
  const ui = party.ui;
  if (!ui) return;
  if (fiestaWait(v, () => { if (party.view === v) hostUpdate(v); })) return;
  const id = v.current;
  const s = id ? fiestaSong(id) : null;
  if (id !== ui.nowBox.dataset.id) {
    ui.nowBox.dataset.id = id || '';
    ui.nowBox.replaceChildren(id
      ? el('div', { class: 'fiesta-song' }, el('img', { src: `/art/${id}`, alt: '', onerror: (e) => { e.target.style.visibility = 'hidden'; } }),
        el('div', {}, el('h2', {}, s ? s.title : 'Canción'), el('div', { class: 'card-sub' }, `${s ? s.artist || '' : ''} · pidió ${v.addedBy[v.index] || '?'}`), el('div', { class: 'card-sub fiesta-mode' }, '')))
      : el('div', { class: 'fiesta-song' }, el('h2', {}, 'Esperando canciones…'), el('p', { class: 'card-sub' }, 'Escaneen el código y pidan la primera.')),
    el('div', { class: 'karaoke-lines' }));
  }
  if (party.started && id && party.current !== id) { party.current = id; hostLoad(id); }
  if (!id && party.audio) { party.current = null; party.audio.pause(); }
  ui.singer.textContent = v.singer ? `🎤 Está cantando: ${v.singer.name}` : '';
  if (v.singer && party.started) hostMic(v.code); else party.micLoop++;
  ui.queueBox.replaceChildren(fiestaQueue(v, () => true));
  fiestaReactions(ui.pop, v);
}
async function hostListen(loop, version) {
  while (party.loop === loop && party.code) {
    const v = await mGet(`/api/fiesta/${party.code}?v=${version}`).catch(() => null);
    if (party.loop !== loop) return;
    if (!v) { await new Promise((r) => setTimeout(r, 3000)); continue; }
    version = v.version;
    hostUpdate(v);
    if (v.ended) return;
  }
}
// La voz del celular llega en pedacitos (PCM de 16 bits, 16 kHz, mono) y se tocan seguidos.
async function hostMic(code) {
  if (party.micActive) return;
  party.micActive = true;
  const loop = ++party.micLoop;
  try {
    while (party.micLoop === loop && party.code === code && party.ctx) {
      const r = await fetch(`/api/fiesta/${code}/mic?despues=${party.seq}`).catch(() => null);
      if (party.micLoop !== loop) break;
      if (!r || (r.status !== 200 && r.status !== 204)) { await new Promise((x) => setTimeout(x, 1500)); continue; }
      if (r.status === 204) continue;
      party.seq = Number(r.headers.get('X-Seq')) || party.seq;
      const buf = await r.arrayBuffer();
      const dv = new DataView(buf);
      const pcm = new Int16Array(buf.byteLength >> 1);
      for (let i = 0; i < pcm.length; i++) pcm[i] = dv.getInt16(i * 2, true);
      if (!pcm.length) continue;
      const ab = party.ctx.createBuffer(1, pcm.length, 16000);
      const ch = ab.getChannelData(0);
      for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 32768;
      const src = party.ctx.createBufferSource();
      src.buffer = ab;
      src.connect(party.micGain);
      // Si se atrasó mucho (más de medio segundo), se brinca para no cantar con retraso.
      const now = party.ctx.currentTime;
      if (party.micAt < now + 0.05 || party.micAt > now + 0.5) party.micAt = now + 0.08;
      src.start(party.micAt);
      party.micAt += ab.duration;
    }
  } finally { party.micActive = false; }
}
// La letra de la canción en la tele, marcando la línea que va.
async function karaokeLyrics(id) {
  const r = await mGet(`/api/lyrics/${id}`).catch(() => null);
  const box = party.ui && party.ui.nowBox.querySelector('.karaoke-lines');
  if (!box || party.current !== id) return;
  if (!r || !r.found || !r.synced || !r.synced.length) { box.replaceChildren(el('p', { class: 'card-sub' }, r && r.plain ? r.plain.split('\n').slice(0, 6).join(' / ') : '')); return; }
  const lines = r.synced;
  const tick = setInterval(() => {
    if (party.current !== id || !box.isConnected) { clearInterval(tick); return; }
    const ms = party.audio.currentTime * 1000;
    let i = 0;
    for (let k = 0; k < lines.length; k++) if (lines[k].t <= ms) i = k; else break;
    const show = lines.slice(i, i + 3);
    if (box.dataset.i === String(i)) return;
    box.dataset.i = String(i);
    box.replaceChildren(...show.map((l, k) => el('div', { class: k === 0 ? 'on' : '' }, l.text || '♪')));
  }, 250);
}

// --- Un celular o compu con cuenta que entró a la fiesta ---
const mic = { on: false, stream: null, ctx: null, node: null, buf: [], code: null };
function fiestaMember(body, v) {
  const box = el('div', { class: 'fiesta-member' });
  body.append(box);
  const loop = ++party.loop;
  let latest = null;
  const draw = (x) => {
    latest = x;
    if (!x || x.ended) { box.replaceChildren(el('p', {}, 'La fiesta terminó. ¡Gracias por venir!')); micStop(); return; }
    if (fiestaWait(x, () => { if (latest === x && party.loop === loop) draw(x); })) return;
    const s = x.current ? fiestaSong(x.current) : null;
    box.replaceChildren(
      el('h3', {}, `La fiesta de ${x.hostName}`),
      el('p', {}, x.current ? `Suena: ${s ? s.title : 'Canción'}${s && s.artist ? ` — ${s.artist}` : ''}` : 'Esperando la primera canción…'),
      x.singer ? el('p', { class: 'card-sub' }, `🎤 Está cantando: ${x.singer.name}`) : null,
      el('div', { class: 'music-actions fiesta-emojis' }, ...(x.emojis || []).map((e) => el('button', { onclick: () => mApi('POST', `/api/fiesta/${x.code}/reaccion`, { emoji: e }).catch(() => {}) }, e))),
      el('div', { class: 'music-actions' },
        el('button', { class: mic.on ? 'primary' : '', onclick: () => (mic.on ? micStop(x.code) : micStart(x.code, draw)) }, mic.on ? '⏹ Dejar de cantar' : '🎤 Cantar con este aparato'),
        el('button', { class: 'secondary', onclick: async () => { micStop(x.code); party.loop++; await mApi('POST', `/api/fiesta/${x.code}/salir`, {}).catch(() => {}); render(); } }, 'Salir de la fiesta')),
      el('h3', { class: 'row-title' }, 'Pedir canciones'), fiestaSearch(x.code, draw),
      el('h3', { class: 'row-title' }, 'Lo que sigue'), fiestaQueue(x, (by) => by === (state.me && state.me.name)));
  };
  draw(v);
  (async () => {
    let version = v.version;
    while (party.loop === loop && box.isConnected) {
      const x = await mGet(`/api/fiesta/${v.code}?v=${version}`).catch(() => null);
      if (party.loop !== loop || !box.isConnected) return;
      if (!x) { await new Promise((r) => setTimeout(r, 3000)); continue; }
      version = x.version;
      // No se redibuja mientras escribe en el buscador.
      if (!box.contains(document.activeElement) || document.activeElement.type !== 'search') draw(x);
      if (x.ended) return;
    }
  })();
}
// El micrófono: se graba, se baja a 16 kHz y se manda en pedacitos de ~250 ms.
async function micStart(code, redraw) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    alert('Este navegador no deja usar el micrófono aquí (pide una conexión segura, https). Use la app de TicoVibes en el celular para cantar.');
    return;
  }
  try {
    await mApi('POST', `/api/fiesta/${code}/microfono`, { on: true });
    mic.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (e) {
    alert(e.message || 'No se pudo usar el micrófono.');
    mApi('POST', `/api/fiesta/${code}/microfono`, { on: false }).catch(() => {});
    return;
  }
  const Ctx = window.AudioContext || window.webkitAudioContext;
  mic.ctx = new Ctx();
  const src = mic.ctx.createMediaStreamSource(mic.stream);
  mic.node = mic.ctx.createScriptProcessor(4096, 1, 1);
  const ratio = mic.ctx.sampleRate / 16000;
  let pending = [];
  mic.node.onaudioprocess = (e) => {
    const input = e.inputBuffer.getChannelData(0);
    for (let i = 0; i < input.length / ratio; i++) {
      const v = Math.max(-1, Math.min(1, input[Math.floor(i * ratio)] || 0));
      pending.push(v < 0 ? v * 0x8000 : v * 0x7fff);
    }
    if (pending.length >= 4000) {
      const out = new Int16Array(pending);
      pending = [];
      fetch(`/api/fiesta/${code}/mic`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: out.buffer }).catch(() => {});
    }
  };
  src.connect(mic.node);
  mic.node.connect(mic.ctx.destination); // necesario para que el navegador lo procese (no suena: la salida va en silencio)
  mic.on = true;
  mic.code = code;
  const v = await mGet(`/api/fiesta/${code}`).catch(() => null);
  if (v) redraw(v);
}
function micStop(code) {
  if (!mic.on) return;
  mic.on = false;
  if (mic.node) { mic.node.disconnect(); mic.node.onaudioprocess = null; }
  if (mic.stream) mic.stream.getTracks().forEach((t) => t.stop());
  if (mic.ctx) mic.ctx.close().catch(() => {});
  mic.node = null; mic.stream = null; mic.ctx = null;
  mApi('POST', `/api/fiesta/${code || mic.code}/microfono`, { on: false }).catch(() => {});
}
