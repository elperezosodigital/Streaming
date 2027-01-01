// Lo de cada usuario: su música, playlists, podcasts, audiolibros, emisoras, letras y karaoke.
// Parte de src/server.js: recibe sus servicios al crearse y los datos de cada pedido en cada llamada.
'use strict';

const { readBody } = require('./http-body');
const crypto = require('crypto');
const fs = require('fs');
const { SIGUE } = require('./rutas-comun');

module.exports = function crearRutasPersonal(deps) {
  const {
    sendJSON, personal, circleOf, escuchar, amigos, karaoke, library, users, serveFile, streamFile, readRaw,
    importer, radio, escuchas, palabras, lyrics, online,
  } = deps;
  return async function rutasPersonal(req, res, url, { p, user, libsOk }) {
    let m;
    // ----- Lo de cada usuario: su música, sus emisoras, lo que escucha y Explorar -----
    if (p === '/api/me/music' && req.method === 'GET') return sendJSON(res, 200, { songs: personal.songs(user.id) });
    if (p === '/api/me/music' && req.method === 'POST') {
      const body = await readBody(req);
      return sendJSON(res, 200, { songs: personal.changeSongs(user.id, { add: body.add || [], remove: body.remove || [] }) });
    }
    // Playlists de cada usuario. Lo que se agrega a una playlist también entra a su biblioteca (como Apple Music).
    const audioIds = (list) => [].concat(list || []).filter((id) => { const it = library.items.get(id); return it && it.kind === 'audio'; });
    // Las suyas y las que otras personas de la casa compartieron (cualquiera les agrega canciones).
    // Nombres solo de la persona y sus amigos: en una playlist de un amigo, quien no es su amigo sale como «otra persona».
    const myCircle = circleOf(user.id);
    const nameOf = (id) => { const u = users.get(id); return u && myCircle.has(u.id) ? u.name : (u ? 'otra persona' : ''); };
    const names = (pl) => (pl.addedBy ? { ...pl, addedByName: Object.fromEntries(Object.entries(pl.addedBy).map(([k, v]) => [k, nameOf(v)])) } : pl);
    const withOwner = (pl) => names({ ...pl, ownerName: nameOf(pl.owner) });
    if (p === '/api/me/playlists' && req.method === 'GET') {
      const circle = circleOf(user.id);
      return sendJSON(res, 200, { playlists: personal.playlists(user.id).map(names),
        shared: personal.sharedPlaylists(user.id).filter((pl) => circle.has(pl.owner)).map(withOwner) });
    }
    if (p === '/api/me/playlists' && req.method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      try {
        const songs = audioIds(body.songs);
        const pl = personal.createPlaylist(user.id, { name: body.name, songs, shared: !!body.shared }, crypto.randomBytes(6).toString('hex'));
        if (songs.length) personal.changeSongs(user.id, { add: songs });
        return sendJSON(res, 200, pl);
      } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
    }
    // ---------- Podcasts y audiolibros ----------
    if (p === '/api/audiolibros' && req.method === 'GET') {
      return sendJSON(res, 200, { books: escuchar.bookList().filter((b) => !libsOk || libsOk.has((escuchar.books.get(b.id) || {}).libraryId)) });
    }
    m = /^\/api\/audiolibros\/([a-f0-9]{12})\/portada$/.exec(p);
    if (m && req.method === 'GET') {
      const f = escuchar.bookCover(m[1]);
      return f ? serveFile(f, req, res, { 'Cache-Control': 'max-age=86400' }) : sendJSON(res, 404, { error: 'Sin portada' });
    }
    m = /^\/audiolibro\/([a-f0-9]{12})\/(\d{1,4})$/.exec(p);
    if (m && (req.method === 'GET' || req.method === 'HEAD')) {
      const t = escuchar.bookTrack(m[1], m[2]);
      return t ? streamFile(t, req, res) : sendJSON(res, 404, { error: 'No existe ese capítulo' });
    }
    if (p === '/api/podcasts/buscar' && req.method === 'GET') {
      try { return sendJSON(res, 200, { results: await escuchar.search(url.searchParams.get('q')) }); } catch (e) { return sendJSON(res, e.status || 502, { error: e.message }); }
    }
    m = /^\/api\/podcasts\/([a-f0-9]{12})$/.exec(p);
    if (m && req.method === 'GET') {
      const f = await escuchar.refresh(m[1]);
      return f ? sendJSON(res, 200, escuchar.publicFeed(f)) : sendJSON(res, 404, { error: 'No existe ese podcast' });
    }
    m = /^\/podcast\/([a-f0-9]{12})\/([a-f0-9]{12})$/.exec(p);
    if (m && (req.method === 'GET' || req.method === 'HEAD')) {
      // Ya bajado en el server (descarga automática del último episodio): sale del disco, sin esperar al sitio del podcast.
      const local = escuchar.localEpisode(m[1], m[2]);
      return local ? streamFile(local, req, res) : escuchar.proxy(m[1], m[2], req, res);
    }
    if (p === '/api/me/podcasts' && req.method === 'GET') return sendJSON(res, 200, { podcasts: await escuchar.mine(user.id) });
    if (p === '/api/me/podcasts' && req.method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      try {
        const f = await escuchar.subscribe(user.id, body.feedUrl);
        escuchar.autoDownload().catch(() => {}); // el episodio más nuevo queda bajado en el server
        return sendJSON(res, 200, f);
      } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
    }
    m = /^\/api\/me\/podcasts\/([a-f0-9]{12})$/.exec(p);
    if (m && req.method === 'DELETE') { escuchar.unsubscribe(user.id, m[1]); return sendJSON(res, 200, { ok: true }); }
    if (p === '/api/me/escuchar' && req.method === 'GET') return sendJSON(res, 200, escuchar.progress(user.id));
    if (p === '/api/me/escuchar' && (req.method === 'PUT' || req.method === 'POST')) return sendJSON(res, 200, escuchar.saveProgress(user.id, await readBody(req).catch(() => ({}))));

    // Importar una playlist de otro servicio: { url } o { text }, { name }, { pedir }.
    if (p === '/api/me/playlists/import/services' && req.method === 'GET') {
      return sendJSON(res, 200, { services: require('./importar').SERVICES.map((x) => ({ id: x.id, name: x.name })) });
    }
    if (p === '/api/me/playlists/import' && req.method === 'POST') {
      // Hasta 2 MB: un CSV exportado de una playlist larga pasa de los 100 KB normales.
      let body = {};
      try { body = JSON.parse((await readRaw(req, 2 * 1024 * 1024)).toString('utf8') || '{}'); } catch (e) {
        return sendJSON(res, e.status || 400, { error: e.status === 413 ? 'La lista es muy larga (máximo 2 MB)' : 'No pude leer la lista' });
      }
      try { return sendJSON(res, 200, await importer.run(user, body)); } catch (e) {
        if (!e.status) console.error('[importar]', e);
        return sendJSON(res, e.status && e.status < 600 ? e.status : 502, { error: e.status ? e.message : 'No pude leer ese enlace. Revisa que la playlist sea pública o pega la lista de canciones.' });
      }
    }
    m = /^\/api\/me\/playlists\/([a-f0-9]{12})$/.exec(p);
    const sharedOther = m && !personal.playlists(user.id).some((x) => x.id === m[1]) ? personal.findPlaylist(m[1]) : null;
    // Una playlist compartida solo la ven (y le agregan) los amigos de quien la creó.
    if (sharedOther && sharedOther.pl.shared && sharedOther.ownerId !== user.id && amigos.areFriends(user.id, sharedOther.ownerId)) {
      if (req.method === 'GET') return sendJSON(res, 200, withOwner({ ...sharedOther.pl, owner: sharedOther.ownerId }));
      if (req.method === 'PUT' || req.method === 'POST') {
        const body = await readBody(req).catch(() => ({}));
        try {
          const add = audioIds(body.add);
          return sendJSON(res, 200, withOwner(personal.changeShared(user.id, m[1], { add, remove: body.remove || [], songs: body.songs })));
        } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
      }
      if (req.method === 'DELETE') return sendJSON(res, 403, { error: 'Solo quien la creó puede borrarla' });
    }
    if (m && req.method === 'GET') {
      try { return sendJSON(res, 200, personal.playlist(user.id, m[1])); } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
    }
    if (m && (req.method === 'PUT' || req.method === 'POST')) {
      const body = await readBody(req).catch(() => ({}));
      try {
        const add = audioIds(body.add);
        const pl = personal.changePlaylist(user.id, m[1], { name: body.name, add, remove: body.remove || [], songs: body.songs,
          shared: body.shared === undefined ? undefined : !!body.shared });
        if (add.length) personal.changeSongs(user.id, { add });
        return sendJSON(res, 200, pl);
      } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
    }
    if (m && req.method === 'DELETE') {
      try { personal.deletePlaylist(user.id, m[1]); return sendJSON(res, 200, { ok: true }); } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
    }
    if (p === '/api/me/radio' && req.method === 'GET') {
      const r = personal.radio(user.id);
      return sendJSON(res, 200, { favorites: radio.pick(r.favorites), recent: radio.pick(r.recent) });
    }
    if ((p === '/api/me/radio/favorite' || p === '/api/me/radio/played') && req.method === 'POST') {
      const body = await readBody(req);
      if (!radio.get(String(body.id || ''))) return sendJSON(res, 404, { error: 'No existe esa emisora' });
      const r = p.endsWith('/favorite') ? personal.favorite(user.id, body.id, body.on !== false) : personal.listened(user.id, body.id);
      if (!p.endsWith('/favorite')) escuchas.station(user.id, body.id);
      return sendJSON(res, 200, { favorites: radio.pick(r.favorites), recent: radio.pick(r.recent) });
    }
    // Letra de una canción (.lrc junto al archivo o LRCLIB), para el karaoke del reproductor.
    m = /^\/api\/lyrics\/([a-f0-9]{16})$/.exec(p);
    if (m && req.method === 'GET') {
      const item = library.items.get(m[1]);
      if (!item || item.kind !== 'audio') return sendJSON(res, 404, { error: 'No existe' });
      const l = palabras.enhance(item, await lyrics.get(item).catch(() => null));
      // canTranslate: si hay un traductor configurado (para mostrar el botón «Traducir»).
      const canTranslate = online.lyricsTranslator !== 'off';
      return sendJSON(res, 200, l ? { found: true, ...l, canTranslate } : { found: false, synced: [], plain: null, canTranslate });
    }
    // Karaoke: GET dice si la canción ya tiene la voz separada (o cuánto falta); POST pide separarla ya.
    m = /^\/api\/karaoke\/([a-f0-9]{16})$/.exec(p);
    if (m && (req.method === 'GET' || req.method === 'POST')) {
      const item = library.items.get(m[1]);
      if (!item || item.kind !== 'audio') return sendJSON(res, 404, { error: 'No existe' });
      if (req.method === 'POST' && !karaoke.available) return sendJSON(res, 503, { error: 'El karaoke no está instalado en el server', available: false, state: 'none' });
      return sendJSON(res, 200, req.method === 'POST' ? karaoke.request(item) : karaoke.status(item));
    }
    m = /^\/karaoke\/([a-f0-9]{16})\/(instrumental|voz)\.m4a$/.exec(p);
    if (m && (req.method === 'GET' || req.method === 'HEAD')) {
      const item = library.items.get(m[1]);
      if (!item || item.kind !== 'audio' || karaoke.status(item).state !== 'ready') return sendJSON(res, 404, { error: 'Esta canción todavía no tiene karaoke' });
      const file = karaoke.file(item.id, m[2]);
      let size;
      try { size = fs.statSync(file).size; } catch { return sendJSON(res, 404, { error: 'No encontrado' }); }
      return streamFile({ file, size, mime: 'audio/mp4' }, req, res);
    }
    // Administrador: cuántas canciones tienen karaoke y cuánto ocupan.
    if (p === '/api/admin/karaoke' && req.method === 'GET') return sendJSON(res, 200, karaoke.summary(library));
    return SIGUE;
  };
};
