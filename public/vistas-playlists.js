// Playlists de cada usuario y el orden al azar.
// Se carga antes de app.js y solo declara: usa lo de app.js (state, el, $, playItem…) cuando alguien abre la pantalla.
'use strict';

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
