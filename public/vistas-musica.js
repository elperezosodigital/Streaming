// Música: secciones, álbum, artista, tabla de canciones y mezclas «Para ti».
// Se carga antes de app.js y solo declara: usa lo de app.js (state, el, $, playItem…) cuando alguien abre la pantalla.
'use strict';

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
