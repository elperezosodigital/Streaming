// Radio y TV en vivo.
// Parte de src/server.js: recibe sus servicios al crearse y los datos de cada pedido en cada llamada.
'use strict';

const { readBody } = require('./http-body');
const { SIGUE } = require('./rutas-comun');

module.exports = function crearRutasEnVivo(deps) {
  const {
    sendJSON, radio, videoBRoutes, tv, guia, serveFile,
  } = deps;
  // Cambian mientras el servidor corre: se leen de deps en cada pedido (ffmpegAvailable).
  return async function rutasEnVivo(req, res, url, { p, user, kidAge, publicMode }) {
    let m;
    // ----- Radio en vivo -----
    if (p === '/api/radio/countries' && req.method === 'GET') return sendJSON(res, 200, { countries: radio.countries() });
    if (p === '/api/radio/featured' && req.method === 'GET') return sendJSON(res, 200, { stations: radio.featured() });
    if (p === '/api/radio/find' && req.method === 'GET') return sendJSON(res, 200, { stations: await radio.find(url.searchParams.get('q') || '') });
    m = /^\/api\/radio\/country\/([A-Za-z]{2})$/.exec(p);
    if (m && req.method === 'GET') {
      try { return sendJSON(res, 200, { stations: await radio.byCountry(m[1]) }); } catch (e) { return sendJSON(res, e.status || 502, { error: e.message }); }
    }
    // ---------- TV en vivo ----------
    if (p === '/api/tv' && req.method === 'GET') {
      // Con guía: cada canal trae lo que pasa ahora y lo que sigue. Sin guía, la lista queda como siempre.
      return sendJSON(res, 200, { channels: tv.publicList().map((c) => ({ ...c, ...(guia.nowNext(c.id) || {}) })), guide: guia.programs.size > 0 });
    }
    if (await videoBRoutes(req, res, url, p, user, kidAge, publicMode)) return;
    if (p === '/api/tv/admin' && req.method === 'GET') return sendJSON(res, 200, { channels: tv.adminList() });
    if (p === '/api/tv/catalog' && req.method === 'GET') return sendJSON(res, 200, { channels: tv.catalog() });
    if (p === '/api/tv' && req.method === 'POST') {
      try { return sendJSON(res, 201, tv.admin(tv.add(await readBody(req)))); } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
    }
    if (p === '/api/tv/order' && req.method === 'PUT') {
      tv.reorder((await readBody(req)).ids);
      return sendJSON(res, 200, { channels: tv.adminList() });
    }
    m = /^\/api\/tv\/([a-f0-9]{12})(?:\/(logo|live))?$/.exec(p);
    if (m && m[2] === 'logo' && req.method === 'GET') {
      const file = await tv.logo(m[1]);
      if (!file) return sendJSON(res, 404, { error: 'Sin logo' });
      return serveFile(file, req, res, { 'Content-Type': tv.logoType(file), 'Cache-Control': 'max-age=86400' });
    }
    if (m && m[2] === 'live' && req.method === 'GET') {
      try { return sendJSON(res, 200, await tv.live(m[1])); } catch (e) { return sendJSON(res, e.status || 500, { error: e.message }); }
    }
    if (m && !m[2] && req.method === 'PUT') {
      try { return sendJSON(res, 200, tv.admin(tv.update(m[1], await readBody(req)))); } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
    }
    if (m && !m[2] && req.method === 'DELETE') {
      try { tv.remove(m[1]); return sendJSON(res, 200, { ok: true }); } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
    }
    m = /^\/tv\/([a-f0-9]{12})$/.exec(p);
    if (m && (req.method === 'GET' || req.method === 'HEAD')) {
      if (!deps.ffmpegAvailable) return sendJSON(res, 503, { error: 'Hace falta ffmpeg para ver la TV en la web' });
      return tv.stream(m[1], req, res);
    }
    if (p === '/api/radio' && req.method === 'GET') return sendJSON(res, 200, { stations: radio.publicList() });
    if (p === '/api/radio' && req.method === 'POST') {
      try { return sendJSON(res, 201, radio.public(radio.add(await readBody(req)))); } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
    }
    if (p === '/api/radio/order' && req.method === 'PUT') {
      radio.reorder((await readBody(req)).ids);
      return sendJSON(res, 200, { stations: radio.publicList() });
    }
    if (p === '/api/radio/catalog' && req.method === 'GET') return sendJSON(res, 200, { stations: radio.catalog() });
    if (p === '/api/radio/search' && req.method === 'GET') {
      try {
        return sendJSON(res, 200, { results: await radio.search({ q: url.searchParams.get('q') || '', country: url.searchParams.get('country') || '' }) });
      } catch (e) { return sendJSON(res, e.status || 502, { error: e.message }); }
    }
    m = /^\/api\/radio\/([a-f0-9]{12})(?:\/(logo|now|video))?$/.exec(p);
    // /logo, /now y /video solo se leen (antes un PUT a /now llegaba a "cambiar emisora" sin ser administrador).
    if (m && m[2] && req.method !== 'GET' && req.method !== 'HEAD') return sendJSON(res, 405, { error: 'Método no permitido' });
    if (m && m[2] === 'logo') {
      const file = await radio.logo(m[1]);
      if (!file) return sendJSON(res, 404, { error: 'Sin logo' });
      return serveFile(file, req, res, { 'Content-Type': radio.logoType(file), 'Cache-Control': 'max-age=86400' });
    }
    if (m && m[2] === 'now') {
      try { return sendJSON(res, 200, await radio.nowPlaying(m[1])); } catch (e) { return sendJSON(res, e.status || 500, { error: e.message }); }
    }
    if (m && m[2] === 'video') {
      try { return sendJSON(res, 200, await radio.video(m[1])); } catch (e) { return sendJSON(res, e.status || 500, { error: e.message }); }
    }
    if (m && req.method === 'PUT') {
      try { return sendJSON(res, 200, radio.public(radio.update(m[1], await readBody(req)))); } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
    }
    if (m && req.method === 'DELETE') {
      try { radio.remove(m[1]); return sendJSON(res, 200, { ok: true }); } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
    }
    m = /^\/radio\/([a-f0-9]{12})$/.exec(p);
    if (m) return radio.stream(m[1], req, res);
    return SIGUE;
  };
};
