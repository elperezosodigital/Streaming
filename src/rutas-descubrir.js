// Resumen del año, Escuchar y Ver juntos, recomendaciones, mezclas, autoplay, Explorar y Top 100.
// Parte de src/server.js: recibe sus servicios al crearse y los datos de cada pedido en cada llamada.
'use strict';

const { summary } = require('./resumen');
const { readBody } = require('./http-body');
const permisos = require('./permisos');
const { Library } = require('./library');
const ninos = require('./ninos');
const { recommend } = require('./recomendar');
const fs = require('fs');
const mixes = require('./mixes');
const dj = require('./dj');
const { explore } = require('./personal');
const { SIGUE } = require('./rutas-comun');

module.exports = function crearRutasDescubrir(deps) {
  const {
    sendJSON, personal, escuchas, library, radio, circleOf, meta, jams, amigos, progressView, streamFile, musica,
    exploreMemo, libSig, users, charts,
  } = deps;
  return async function rutasDescubrir(req, res, url, { p, user, publicMode, libsOk, kidAge }) {
    let m;
    // Tu año en TicoVibes: el resumen de lo que escuchó (y vio, si está en casa) en un año.
    if (p === '/api/me/resumen' && req.method === 'GET') {
      escuchas.seed(user.id, personal.of(user.id).plays, library.items);
      const years = escuchas.years(user.id);
      const now = new Date().getFullYear();
      if (!years.includes(now)) years.unshift(now);
      const year = Number(url.searchParams.get('year')) || now;
      if (year < 2000 || year > now) return sendJSON(res, 400, { error: 'Año no válido' });
      const out = summary({ escuchas, userId: user.id, year, items: library.items, radio, circle: circleOf(user.id),
        progress: publicMode ? null : meta.progressFor(user.id) });
      return sendJSON(res, 200, { ...out, years });
    }
    // ----- Escuchar juntos (Jam) -----
    if (p === '/api/jam' && req.method === 'GET') {
      const mine = jams.of(user.id);
      // Solo se ven las sesiones abiertas por amigos.
      return sendJSON(res, 200, { mine: mine ? jams.view(mine) : null,
        open: jams.list().filter((j) => (!mine || j.code !== mine.code) && amigos.areFriends(user.id, j.hostId)) });
    }
    if (p === '/api/jam' && req.method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      return sendJSON(res, 200, jams.start(user, body));
    }
    m = /^\/api\/jam\/(\d{4})(?:\/(join|leave|state|add|note))?$/.exec(p);
    if (m) {
      // Una sesión ajena solo la ve o la une un amigo de quien la abrió (el código solo no basta).
      const js = jams.sessions.get(m[1]);
      if (js && js.hostId !== user.id && !js.members.some((x) => x.userId === user.id) && !amigos.areFriends(user.id, js.hostId)) {
        return sendJSON(res, m[2] === 'join' ? 403 : 404, m[2] === 'join'
          ? { error: 'Solo los amigos de quien abrió la sesión pueden unirse. Pídele que te agregue en Perfil → Amigos.' }
          : { code: m[1], ended: true });
      }
      try {
        if (!m[2] && req.method === 'GET') {
          const v = url.searchParams.get('v');
          const s = jams.sessions.get(m[1]);
          if (!s) return sendJSON(res, 200, { code: m[1], ended: true });
          if (v == null) return sendJSON(res, 200, jams.view(s));
          let closed = false;
          req.on('close', () => { closed = true; });
          const out = await jams.wait(m[1], v);
          if (!closed) sendJSON(res, 200, out);
          return;
        }
        if (req.method === 'POST') {
          const body = await readBody(req).catch(() => ({}));
          if (m[2] === 'join') return sendJSON(res, 200, jams.join(user, m[1]));
          if (m[2] === 'leave') return sendJSON(res, 200, jams.leave(user, m[1], { all: body.all === true }));
          if (m[2] === 'add') return sendJSON(res, 200, jams.add(user, m[1], body.ids || body.id));
          if (m[2] === 'state') return sendJSON(res, 200, jams.update(user, m[1], body));
          if (m[2] === 'note') return sendJSON(res, 200, jams.note(user, m[1], body.text));
        }
      } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
    }
    // ----- Me gusta / No me gusta y recomendaciones de películas y series (como Netflix) -----
    if (p === '/api/me/ratings' && req.method === 'GET') return sendJSON(res, 200, personal.ratings(user.id));
    const rm = /^\/api\/me\/ratings\/([a-f0-9]{16})$/.exec(p);
    if (rm && (req.method === 'PUT' || req.method === 'DELETE')) {
      const it = library.items.get(rm[1]);
      // Películas, series y canciones (las canciones: para «me gusta» y las playlists inteligentes).
      const title = library.shows.get(rm[1]) || (it && ((it.kind === 'video' && it.category === 'movie') || it.kind === 'audio') ? it : null);
      if (!title) return sendJSON(res, 404, { error: 'Solo se califican películas, series y canciones' });
      const body = req.method === 'PUT' ? await readBody(req) : {};
      try { return sendJSON(res, 200, personal.rate(user.id, rm[1], req.method === 'PUT' ? body.value : 0)); }
      catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
    }
    if (p === '/api/me/recommendations' && req.method === 'GET') {
      let { items, shows } = permisos.filterLibrary({ items: [...library.items.values()].filter(Library.isMain), shows: [...library.shows.values()] }, libsOk);
      if (kidAge) ({ items, shows } = ninos.filterLibrary({ items, shows }, kidAge));
      return sendJSON(res, 200, { rows: recommend({ items, shows, progress: progressView(user.id), ratings: personal.ratings(user.id) }) });
    }
    // Tráiler propio de una película (archivo «-trailer» junto a ella o en su carpeta «trailers»).
    const tm = /^\/trailer\/([a-f0-9]{16})$/.exec(p);
    if (tm && (req.method === 'GET' || req.method === 'HEAD')) {
      const it = library.items.get(tm[1]);
      if (!it || !it.trailerFile) return sendJSON(res, 404, { error: 'Sin tráiler' });
      let st;
      try { st = fs.statSync(it.trailerFile); } catch { return sendJSON(res, 404, { error: 'Sin tráiler' }); }
      const mime = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska' }[it.trailerExt] || 'application/octet-stream';
      return streamFile({ file: it.trailerFile, size: st.size, mime }, req, res);
    }
    // Mezclas «Para ti» (diarias, Descubrimiento semanal, En repetición, Favoritas olvidadas, Nuevo para ti).
    if (p === '/api/me/mixes' && req.method === 'GET') {
      const snoozed = musica.snoozed(user.id); // «Posponer»: no sale en mezclas ni en el autoplay por 30 días
      const audio = [...library.items.values()].filter((i) => i.kind === 'audio' && !snoozed.has(i.id) && permisos.canSeeItem(i, libsOk));
      const circle = circleOf(user.id);
      return sendJSON(res, 200, { mixes: mixes.forYou({ userId: user.id, audio, mine: personal.of(user.id),
        all: personal.everyone().filter((u) => circle.has(u.userId)) }) });
    }
    // Autoplay: canciones parecidas a las últimas que sonaron, para seguir cuando se acaba la fila.
    if (p === '/api/me/autoplay' && req.method === 'GET') {
      const ids = (k, n) => String(url.searchParams.get(k) || '').split(',').filter((x) => /^[a-f0-9]{16}$/.test(x)).slice(0, n);
      const snoozed = musica.snoozed(user.id);
      const audio = [...library.items.values()].filter((i) => i.kind === 'audio' && !snoozed.has(i.id) && permisos.canSeeItem(i, libsOk));
      const size = Math.min(50, Math.max(1, Number(url.searchParams.get('size')) || 25));
      let songs = mixes.autoplay({ seeds: ids('seed', 5), exclude: ids('exclude', 300), audio, mine: personal.of(user.id), size });
      // Modo DJ: en orden de tono y tempo compatibles, con el cruce de cada paso (segundos y dónde empieza).
      if (url.searchParams.get('dj') === '1') {
        const from = library.items.get(ids('seed', 1)[0]);
        const items = dj.djOrder(from, songs.map((id) => library.items.get(id)).filter(Boolean));
        songs = items.map((i) => i.id);
        const mix = [from, ...items].slice(0, -1).map((a, i) => ({ from: a ? a.id : null, to: items[i].id, ...dj.transition(a, items[i]) }));
        return sendJSON(res, 200, { songs, mix });
      }
      return sendJSON(res, 200, { songs });
    }
    if (p === '/api/explore' && req.method === 'GET') {
      // Recorre y ordena toda la biblioteca: se guarda por persona un momento (20 s) mientras nada cambie.
      const out = exploreMemo.get(`${user.id}|${kidAge || ''}|${publicMode ? 1 : 0}`, libSig(libsOk), () => {
        let items = [...library.items.values()].filter((i) => Library.isMain(i) && permisos.canSeeItem(i, libsOk));
        if (publicMode) items = items.filter((i) => i.kind === 'audio');
        if (kidAge) items = items.filter((i) => ninos.allowedItem(i, (id) => library.get(id), kidAge));
        // Explorar solo mezcla lo de la persona y sus amigos (lo más escuchado, lo que ven, sus bibliotecas).
        const circle = circleOf(user.id);
        const list = users.list().filter((u) => circle.has(u.id)).map((u) => ({ id: u.id, name: u.name }));
        const r = explore({ userId: user.id, items, personal, progressOf: (id) => meta.progressFor(id), userList: list,
          only: circle });
        if (publicMode) { r.topVideo = []; r.watching = []; }
        r.charts = charts.summary();
        return r;
      });
      return sendJSON(res, 200, out);
    }
    // Top 100 de Apple Music y Spotify: la lista completa, con qué canciones ya están en la biblioteca.
    m = /^\/api\/charts\/([\w-]{1,40})$/.exec(p);
    if (m && req.method === 'GET') {
      const l = charts.list(m[1]);
      return l ? sendJSON(res, 200, l) : sendJSON(res, 404, { error: 'No existe esa lista' });
    }
    return SIGUE;
  };
};
