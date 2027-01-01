// Video y TV en vivo: guía, canales 24/7, filas de Inicio, escenas, clips, modo cine, trivia, grabaciones, Trakt y fondos.
// Parte de src/server.js: recibe sus servicios al crearse y los datos de cada pedido en cada llamada.
'use strict';

const { choices: canalChoices, progTitle } = require('./canales');
const { readBody } = require('./http-body');
const ninos = require('./ninos');
const fs = require('fs');
const { clipsFeed } = require('./escenas');
const { cinemaTrailers } = require('./cine');
const { letterboxdCsv } = require('./trakt');

module.exports = function crearRutasVideo(deps) {
  const {
    wantsJson, guia, library, filas, titleLabel, escenas, grabador, trakt, tv, canales, sendErr, publicItem, amigos,
    users, streamFile, meta, trivia, personal,
  } = deps;
  // Cambian mientras el servidor corre: se leen de deps en cada pedido (ffmpegAvailable).
  return async function videoBRoutes(req, res, url, p, user, kidAge, publicMode) {
    const method = req.method;
    const showOf = (id) => library.shows.get(id);
    const canSee = (it) => !!it && (!kidAge || ninos.allowedItem(it, showOf, kidAge));
    const mine = () => {
      const all = { items: [...library.items.values()], shows: [...library.shows.values()] };
      return kidAge ? ninos.filterLibrary(all, kidAge) : all;
    };
    let m;

    // ----- Guía de programación (XMLTV) -----
    if (p === '/api/tv/guia' && method === 'GET') {
      return wantsJson(res, 200, { channels: guia.nowAll(tv.list().map((c) => c.id)), configured: guia.configured() });
    }
    if (p === '/api/tv/guia/grilla' && method === 'GET') {
      const hours = Number(url.searchParams.get('horas')) || 6;
      const grid = guia.grid(tv.list().map((c) => c.id), hours);
      // Los canales propios 24/7 también salen en la grilla (su horario se calcula).
      if (!publicMode) {
        grid.propios = canales.list().map((c) => {
          const items = canales.itemsOf(c, library).filter(canSee);
          const sched = canales.schedule(c, items, 40, grid.from).filter((x) => x.startsAt < grid.to);
          return { id: c.id, name: c.name, programs: sched.map((x) => ({ title: progTitle(x.item), itemId: x.item.id, start: x.startsAt, stop: x.endsAt })) };
        }).filter((c) => c.programs.length);
      }
      return wantsJson(res, 200, grid);
    }
    if (p === '/api/admin/guia' && method === 'GET') return wantsJson(res, 200, guia.adminView());
    if (p === '/api/admin/guia' && method === 'PUT') {
      try { const out = guia.saveSettings(await readBody(req)); if (guia.configured()) guia.refresh().catch(() => {}); return wantsJson(res, 200, out); } catch (e) { return sendErr(res, e); }
    }
    if (p === '/api/admin/guia/actualizar' && method === 'POST') {
      if (!guia.configured()) return wantsJson(res, 409, { error: 'Primero ponga la dirección de la guía (XMLTV)' });
      await guia.refresh();
      return wantsJson(res, 200, guia.adminView());
    }

    // ----- Canales propios 24/7 -----
    if (p === '/api/canales' && method === 'GET') {
      const list = canales.list().map((c) => {
        const all = canales.itemsOf(c, library);
        const items = all.filter(canSee);
        // Un perfil infantil solo ve los canales donde todo le toca.
        return items.length && items.length === all.length ? (user.admin ? canales.admin(c, items) : canales.view(c, items)) : null;
      }).filter(Boolean);
      return wantsJson(res, 200, { channels: list });
    }
    if (p === '/api/canales' && method === 'POST') {
      try { const c = canales.add(await readBody(req)); return wantsJson(res, 201, canales.admin(c, canales.itemsOf(c, library))); } catch (e) { return sendErr(res, e); }
    }
    if (p === '/api/canales/opciones' && method === 'GET') return wantsJson(res, 200, canalChoices(library));
    m = /^\/api\/canales\/([a-f0-9]{12})(\/ahora)?$/.exec(p);
    if (m) {
      const c = canales.get(m[1]);
      if (!c) return wantsJson(res, 404, { error: 'No existe ese canal' });
      if (m[2] && method === 'GET') {
        const items = canales.itemsOf(c, library).filter(canSee);
        const sched = canales.schedule(c, items, 3);
        if (!sched.length) return wantsJson(res, 404, { error: 'Este canal no tiene nada que pasar' });
        const cur = sched[0];
        const it = cur.item;
        return wantsJson(res, 200, { channel: { id: c.id, name: c.name }, itemId: it.id, title: progTitle(it), offset: cur.offset,
          startsAt: cur.startsAt, endsAt: cur.endsAt, serverTime: Date.now(), item: publicItem(it),
          next: sched.slice(1).map((x) => ({ itemId: x.item.id, title: progTitle(x.item), start: x.startsAt, stop: x.endsAt })) });
      }
      if (!m[2] && method === 'PUT') { try { const u = canales.update(c.id, await readBody(req)); return wantsJson(res, 200, canales.admin(u, canales.itemsOf(u, library))); } catch (e) { return sendErr(res, e); } }
      if (!m[2] && method === 'DELETE') { try { canales.remove(c.id); return wantsJson(res, 200, { ok: true }); } catch (e) { return sendErr(res, e); } }
    }

    // ----- Filas de Inicio (temporada y las que arma el administrador) -----
    if (p === '/api/inicio' && method === 'GET') {
      const lib = mine();
      const at = user.admin && url.searchParams.get('fecha') ? Date.parse(`${url.searchParams.get('fecha')}T12:00:00-06:00`) || Date.now() : Date.now();
      return wantsJson(res, 200, { rows: filas.home(lib, at) });
    }
    if (p === '/api/admin/inicio' && method === 'GET') return wantsJson(res, 200, filas.adminView(mine()));
    if (p === '/api/admin/inicio' && method === 'PUT') {
      try { filas.save(await readBody(req)); return wantsJson(res, 200, filas.adminView(mine())); } catch (e) { return sendErr(res, e); }
    }

    // ----- Escenas compartidas (solo en casa o por Tailscale) -----
    const isFriend = (id) => amigos.areFriends(user.id, id);
    const sceneCtx = { areFriends: (a, b) => amigos.areFriends(a, b), label: titleLabel,
      name: (id) => { const u = users.get(id); return u ? u.name : 'Alguien'; }, visible: (id) => canSee(library.items.get(id)) };
    if (p === '/api/escenas' && method === 'GET') return wantsJson(res, 200, escenas.forUser(user.id, sceneCtx));
    if (p === '/api/escenas' && method === 'POST') {
      const body = await readBody(req);
      const it = library.items.get(body.itemId);
      if (!canSee(it)) return wantsJson(res, 404, { error: 'No existe' });
      try {
        const sc = escenas.create({ userId: user.id, item: it, start: body.start, end: body.end, note: body.note, to: body.to, isFriend });
        return wantsJson(res, 201, escenas.view(sc, { ...sceneCtx, me: user.id }));
      } catch (e) { return sendErr(res, e); }
    }
    m = /^\/api\/escenas\/([a-f0-9]{12})$/.exec(p);
    if (m && method === 'PUT') {
      try { const sc = escenas.share(user.id, m[1], (await readBody(req)).to, isFriend); return wantsJson(res, 200, escenas.view(sc, { ...sceneCtx, me: user.id })); } catch (e) { return sendErr(res, e); }
    }
    if (m && method === 'DELETE') { try { escenas.remove(user.id, m[1], user.admin); return wantsJson(res, 200, { ok: true }); } catch (e) { return sendErr(res, e); } }
    m = /^\/escena\/([a-f0-9]{12})\.mp4$/.exec(p);
    if (m && (method === 'GET' || method === 'HEAD')) {
      const sc = escenas.get(m[1]);
      if (!sc || sc.status !== 'lista' || !escenas.canSee(sc, user.id, sceneCtx.areFriends) || !canSee(library.items.get(sc.itemId))) return wantsJson(res, 404, { error: 'No existe' });
      let st;
      try { st = fs.statSync(escenas.file(sc)); } catch { return wantsJson(res, 404, { error: 'No existe' }); }
      streamFile({ file: escenas.file(sc), size: st.size, mime: 'video/mp4' }, req, res);
      return true;
    }

    // ----- Feed vertical de clips (pestaña opcional del celular) -----
    if (p === '/api/clips' && method === 'GET') {
      const { shared, mine: own } = escenas.forUser(user.id, sceneCtx);
      const lib = mine();
      const trailers = lib.items.filter((i) => i.kind === 'video' && i.category === 'movie' && i.trailerFile);
      return wantsJson(res, 200, { clips: clipsFeed({ scenes: [...shared, ...own.filter((x) => x.url)], trailers }) });
    }

    // ----- Modo cine: tráilers antes de la película -----
    m = /^\/api\/cine\/([a-f0-9]{16})$/.exec(p);
    if (m && method === 'GET') {
      const it = library.items.get(m[1]);
      if (!canSee(it)) return wantsJson(res, 404, { error: 'No existe' });
      const prefs = users.private(user).video || {};
      const count = Number(url.searchParams.get('n')) || prefs.cinemaCount || 2;
      return wantsJson(res, 200, { on: !!prefs.cinema, trailers: cinemaTrailers({ movie: it, movies: mine().items, progress: meta.progressFor(user.id), count }) });
    }

    // ----- Trivia -----
    if (p === '/api/trivia' && method === 'POST') {
      const body = await readBody(req);
      const lib = mine();
      const titles = [...lib.items.filter((i) => i.kind === 'video' && i.category === 'movie'), ...lib.shows.map((s) => ({ ...s, title: s.name }))];
      try { return wantsJson(res, 201, trivia.create(user, titles, { count: body.count })); } catch (e) { return sendErr(res, e); }
    }
    m = /^\/api\/trivia\/(\d{4})(?:\/(unirse|salir|responder|empezar|siguiente|otra))?$/.exec(p);
    if (m) {
      try {
        if (!m[2] && method === 'GET') return wantsJson(res, 200, trivia.view(trivia.get(m[1]), user.id));
        if (m[2] === 'unirse' && method === 'POST') return wantsJson(res, 200, trivia.join(user, m[1]));
        if (m[2] === 'salir' && method === 'POST') { trivia.leave(user, m[1]); return wantsJson(res, 200, { ok: true }); }
        if (m[2] === 'responder' && method === 'POST') return wantsJson(res, 200, trivia.answer(user, m[1], await readBody(req)));
        if (['empezar', 'siguiente', 'otra'].includes(m[2]) && method === 'POST') return wantsJson(res, 200, trivia.control(user, m[1], m[2]));
      } catch (e) { return sendErr(res, e); }
    }

    // ----- Grabar TV en vivo -----
    if (p === '/api/grabaciones' && method === 'GET') {
      return wantsJson(res, 200, { recordings: grabador.forUser(user), channels: tv.publicList().filter((c) => c.grabable).map((c) => ({ id: c.id, name: c.name })),
        ffmpeg: deps.ffmpegAvailable });
    }
    if (p === '/api/grabaciones' && method === 'POST') {
      if (!deps.ffmpegAvailable) return wantsJson(res, 503, { error: 'Hace falta ffmpeg en el server para grabar' });
      try { return wantsJson(res, 201, grabador.view(grabador.schedule(user, await readBody(req)))); } catch (e) { return sendErr(res, e); }
    }
    m = /^\/api\/grabaciones\/([a-f0-9]{12})$/.exec(p);
    if (m && method === 'DELETE') { try { const r = grabador.cancel(user, m[1]); return wantsJson(res, 200, r ? grabador.view(r) : { ok: true }); } catch (e) { return sendErr(res, e); } }
    if (p === '/api/admin/grabaciones' && method === 'GET') return wantsJson(res, 200, { folder: grabador.folder() });
    if (p === '/api/admin/grabaciones' && method === 'PUT') { try { return wantsJson(res, 200, { folder: grabador.setFolder((await readBody(req)).folder) }); } catch (e) { return sendErr(res, e); } }

    // ----- Trakt y Letterboxd -----
    if (p === '/api/me/trakt' && method === 'GET') {
      const st = trakt.status(user.id);
      if (st.pending) { try { return wantsJson(res, 200, await trakt.poll(user.id)); } catch { /* sin internet */ } }
      return wantsJson(res, 200, st);
    }
    if (p === '/api/me/trakt' && method === 'POST') { try { return wantsJson(res, 200, await trakt.connect(user.id)); } catch (e) { return sendErr(res, e); } }
    if (p === '/api/me/trakt' && method === 'DELETE') { trakt.disconnect(user.id); return wantsJson(res, 200, trakt.status(user.id)); }
    if (p === '/api/me/trakt/sincronizar' && method === 'POST') {
      const done = Object.entries(meta.progressFor(user.id)).filter(([, v]) => v.finished)
        .map(([id, v]) => ({ item: library.items.get(id), at: v.updatedAt })).filter((e) => e.item && e.item.kind === 'video')
        .map((e) => ({ ...e, show: e.item.showId ? library.shows.get(e.item.showId) : null }));
      try { return wantsJson(res, 200, await trakt.syncAll(user.id, done)); } catch (e) { return sendErr(res, e); }
    }
    if (p === '/api/me/letterboxd.csv' && method === 'GET') {
      const ratings = personal.ratings(user.id);
      const rows = Object.entries(meta.progressFor(user.id)).filter(([, v]) => v.finished)
        .map(([id, v]) => ({ item: library.items.get(id), at: v.updatedAt || Date.now(), rating: ratings[id] }))
        .filter((e) => e.item && e.item.category === 'movie').sort((a, b) => a.at - b.at);
      const csv = letterboxdCsv(rows);
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="ticovibes-letterboxd.csv"', 'Cache-Control': 'no-store' });
      res.end(csv);
      return true;
    }
    if (p === '/api/admin/trakt' && method === 'GET') return wantsJson(res, 200, trakt.adminSettings());
    if (p === '/api/admin/trakt' && method === 'PUT') return wantsJson(res, 200, trakt.saveSettings(await readBody(req)));

    // ----- Fondos para el protector de pantalla (Fire TV y web) -----
    if (p === '/api/fondos' && method === 'GET') {
      const lib = mine();
      const pick = [...lib.items.filter((i) => i.kind === 'video' && i.category === 'movie' && i.backdropFile), ...lib.shows.filter((s) => s.backdropFile)];
      for (let i = pick.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [pick[i], pick[j]] = [pick[j], pick[i]]; }
      return wantsJson(res, 200, { fondos: pick.slice(0, 40).map((t) => ({ id: t.id, title: t.title || t.name, year: t.year || null,
        tagline: t.tagline || null, image: `/art/${t.id}?type=backdrop`, kind: t.category === 'movie' ? 'movie' : 'show' })) });
    }
    return false;
  };
};
