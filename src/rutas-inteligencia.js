// Búsqueda por significado y frases, subtítulos, reparto, sonido parecido y ajustes de IA.
// Parte de src/server.js: recibe sus servicios al crearse y los datos de cada pedido en cada llamada.
'use strict';

const ninos = require('./ninos');
const { previously } = require('./antes');
const { readBody } = require('./http-body');
const crypto = require('crypto');
const { SIGUE } = require('./rutas-comun');

module.exports = function crearRutasInteligencia(deps) {
  const {
    library, sendJSON, sincronizar, frases, significado, ia, reparto, serveFile, sonido, describir, personal,
    dialogo, subgen, control,
  } = deps;
  // Cambian mientras el servidor corre: se leen de deps en cada pedido (ffmpegAvailable).
  return async function rutasInteligencia(req, res, url, { p, kidAge, user }) {
    let m;
    // ----- Inteligencia artificial (docs/inteligencia-artificial.md) -----
    const showOf = (id) => library.shows.get(id);
    const canSee = (it) => !kidAge || ninos.allowedItem(it, showOf, kidAge);
    // Ajustar los subtítulos automáticamente: pedir (POST), ver cómo va (GET) o deshacer (DELETE).
    m = /^\/api\/subs\/([a-f0-9]{16})\/(\d+)\/ajustar$/.exec(p);
    if (m) {
      const item = library.items.get(m[1]);
      if (!item || item.kind !== 'video' || !(item.subFiles || [])[Number(m[2])]) return sendJSON(res, 404, { error: 'Ese video no tiene esos subtítulos' });
      if (req.method === 'POST') {
        if (!deps.ffmpegAvailable) return sendJSON(res, 409, { error: 'Falta ffmpeg en el server para escuchar el audio' });
        try { return sendJSON(res, 200, sincronizar.request(item, Number(m[2]))[0]); } catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
      }
      if (req.method === 'DELETE') { sincronizar.reset(item, Number(m[2])); return sendJSON(res, 200, { state: 'nada' }); }
      return sendJSON(res, 200, sincronizar.info(item, Number(m[2])));
    }
    // Buscar por frase de diálogo: película o episodio, la línea y el minuto.
    if (p === '/api/frases' && req.method === 'GET') {
      const q = String(url.searchParams.get('q') || '').slice(0, 200);
      return sendJSON(res, 200, { results: frases.search(q, { allowed: canSee }), status: frases.status() });
    }
    // Buscar por significado («la del robot que se enamora»).
    if (p === '/api/significado' && req.method === 'GET') {
      const q = String(url.searchParams.get('q') || '').slice(0, 300);
      const r = await significado.search(q, { allowed: (t) => !kidAge || ninos.allowedTitle(t.ref, kidAge) });
      return sendJSON(res, 200, { ...r, ia: ia.embedReady });
    }
    // «Más como esto» de una película o una serie (o de la serie de un episodio).
    m = /^\/api\/parecidos\/([a-f0-9]{12,16})$/.exec(p);
    if (m && req.method === 'GET') {
      const ep = library.items.get(m[1]);
      const id = ep && ep.showId ? ep.showId : m[1];
      const t = library.shows.get(id) || library.items.get(id);
      if (!t || (kidAge && !ninos.allowedTitle(t, kidAge))) return sendJSON(res, 404, { error: 'No existe' });
      const r = significado.similar(id, { allowed: (x) => !kidAge || ninos.allowedTitle(x.ref, kidAge) });
      return r ? sendJSON(res, 200, r) : sendJSON(res, 404, { error: 'No existe' });
    }
    // «Lo que pasó antes»: sinopsis de los episodios anteriores.
    m = /^\/api\/antes\/([a-f0-9]{16})$/.exec(p);
    if (m && req.method === 'GET') {
      const item = library.items.get(m[1]);
      if (!item || !item.showId || !canSee(item)) return sendJSON(res, 404, { error: 'No es un episodio' });
      return sendJSON(res, 200, previously(library, item));
    }
    // Reparto al pausar, con foto.
    m = /^\/api\/reparto\/foto\/(p[a-f0-9]{16})$/.exec(p);
    if (m && req.method === 'GET') {
      const file = reparto.photoFile(m[1]);
      if (!file) return sendJSON(res, 404, { error: 'Sin foto' });
      return serveFile(file, req, res, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=2592000' });
    }
    m = /^\/api\/reparto\/([a-f0-9]{16})$/.exec(p);
    if (m && req.method === 'GET') {
      const item = library.items.get(m[1]);
      if (!item || item.kind !== 'video' || !canSee(item)) return sendJSON(res, 404, { error: 'No existe' });
      const r = await reparto.of(item, item.showId ? showOf(item.showId) : null);
      return sendJSON(res, 200, { cast: r.cast.map((c) => ({ ...c, photo: c.photo ? `/api/reparto/foto/${c.photo}` : null })), source: r.source });
    }
    // Canciones parecidas por sonido, radio de una canción y camino entre dos.
    m = /^\/api\/sonido\/(parecidas|radio)\/([a-f0-9]{16})$/.exec(p);
    if (m && req.method === 'GET') {
      sonido.ensure(library);
      const size = Math.min(100, Math.max(5, Number(url.searchParams.get('size')) || (m[1] === 'radio' ? 50 : 25)));
      const r = m[1] === 'radio' ? await sonido.radio(m[2], { size, allowed: canSee }) : await sonido.similar(m[2], { size, allowed: canSee });
      return r ? sendJSON(res, 200, r) : sendJSON(res, 404, { error: 'No es una canción' });
    }
    if (p === '/api/sonido/camino' && req.method === 'GET') {
      sonido.ensure(library);
      const r = await sonido.path(String(url.searchParams.get('de') || ''), String(url.searchParams.get('a') || ''),
        { steps: Number(url.searchParams.get('n')) || 12, allowed: canSee });
      return r ? sendJSON(res, 200, r) : sendJSON(res, 404, { error: 'Elige dos canciones' });
    }
    // Playlist por descripción, con una razón por canción. save: true la guarda en sus playlists.
    if (p === '/api/me/playlist-ia' && req.method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      try {
        const songs = [...library.items.values()].filter((i) => i.kind === 'audio' && canSee(i));
        const r = await describir.make(body.text, songs, { size: body.size });
        if (body.save) {
          const pl = personal.createPlaylist(user.id, { name: r.name, songs: r.songs.map((x) => x.id) }, crypto.randomBytes(6).toString('hex'));
          r.playlistId = pl.id;
        }
        return sendJSON(res, 200, r);
      } catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
    }
    // Qué hay de IA (para que las apps muestren o escondan botones).
    if (p === '/api/ia' && req.method === 'GET') {
      return sendJSON(res, 200, { frases: frases.status().indexed > 0, significado: significado.useIa ? 'ia' : 'palabras', chat: ia.chatReady,
        ajustar: deps.ffmpegAvailable, sonido: sonido.vecs.size > 0 || !!ia.audiomuseUrl });
    }
    // ----- Administrador: ⚙ Inteligencia artificial -----
    if (p === '/api/admin/ia' && req.method === 'GET') {
      await dialogo.ensure().catch(() => {});
      return sendJSON(res, 200, { settings: ia.publicSettings(), subgen: subgen.status(), frases: frases.status(), significado: significado.status(),
        sonido: sonido.status(library), ffmpeg: deps.ffmpegAvailable, ajustes: Object.keys(sincronizar.store.all()).filter((k) => !k.startsWith('voz:')).length });
    }
    if (p === '/api/admin/ia' && req.method === 'PUT') {
      const body = await readBody(req).catch(() => ({}));
      try {
        const settings = ia.saveSettings(body);
        if (body.subgen) subgen.saveSettings(body.subgen);
        significado.loadVecs(); significado.start(library);
        control.note('ajustes', { userId: user.id, who: user.name, detail: 'Inteligencia artificial' });
        return sendJSON(res, 200, { settings, subgen: subgen.status() });
      } catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
    }
    if (p === '/api/admin/ia/probar' && req.method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      return sendJSON(res, 200, await ia.test(body.which === 'chat' ? 'chat' : 'embed'));
    }
    m = /^\/api\/admin\/subs-ia\/([a-f0-9]{16})$/.exec(p);
    if (m && (req.method === 'POST' || req.method === 'DELETE')) {
      const item = library.items.get(m[1]);
      if (!item || item.kind !== 'video') return sendJSON(res, 404, { error: 'No existe' });
      if (req.method === 'DELETE') { subgen.remove(item); frases.start(library); return sendJSON(res, 200, { ok: true }); }
      try { return sendJSON(res, 200, subgen.request(item)); } catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
    }
    // Desde un reporte de subtítulos: ajustar todas las pistas de ese video.
    m = /^\/api\/admin\/reportes\/([a-f0-9]{12})\/ajustar$/.exec(p);
    if (m && req.method === 'POST') {
      const r = control.reportList().find((x) => x.id === m[1]);
      const item = r && library.items.get(r.itemId);
      if (!item || item.kind !== 'video') return sendJSON(res, 404, { error: 'Ese reporte no es de un video que exista' });
      if (!deps.ffmpegAvailable) return sendJSON(res, 409, { error: 'Falta ffmpeg en el server para escuchar el audio' });
      try { return sendJSON(res, 200, { tracks: sincronizar.request(item, 'all'), labels: (item.subtitles || []).map((x) => x.label) }); }
      catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
    }
    return SIGUE;
  };
};
