// Descargas para ver sin conexión, Identificar, avisos al celular y pedidos.
// Parte de src/server.js: recibe sus servicios al crearse y los datos de cada pedido en cada llamada.
'use strict';

const { readBody } = require('./http-body');
const { DOWNLOAD_QUALITIES } = require('./downloads');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const fs = require('fs');
const { SIGUE } = require('./rutas-comun');

module.exports = function crearRutasPedidos(deps) {
  const {
    sendJSON, avisos, requests, library, downloads, streamFile, identify, dialogo, shazam, saveUpload, listas,
    arrived,
  } = deps;
  // Cambian mientras el servidor corre: se leen de deps en cada pedido (ffmpegAvailable).
  return async function rutasPedidos(req, res, url, { p, user, publicMode }) {
    let m;
    // ----- Descargas para ver sin conexión -----
    // Las películas pesan mucho: solo se descargan en la casa o por Tailscale, no por Cloudflare.
    if ((p.startsWith('/api/download/') || p.startsWith('/download/')) && req.headers['cf-connecting-ip']) {
      return sendJSON(res, 403, { error: 'Las películas solo se descargan en la casa o por Tailscale' });
    }
    m = /^\/(?:api\/)?download\/([a-f0-9]{16})(\/status)?$/.exec(p);
    if (m) {
      const item = library.items.get(m[1]);
      if (!item) return sendJSON(res, 404, { error: 'No existe' });
      if (item.kind !== 'video') return sendJSON(res, 400, { error: 'La música se descarga desde /stream' });
      const q = url.searchParams.get('q') || 'original';
      if (!DOWNLOAD_QUALITIES.includes(q)) return sendJSON(res, 400, { error: 'Calidad no válida' });
      const isApi = p.startsWith('/api/');
      if (isApi && m[2] && req.method === 'GET') return sendJSON(res, 200, downloads.status(item, q));
      if (isApi && !m[2] && req.method === 'POST') {
        const ready = downloads.readyFile(item, q);
        if (!ready && !deps.ffmpegAvailable) return sendJSON(res, 415, { error: 'Esto necesita ffmpeg instalado en el servidor' });
        return sendJSON(res, 200, downloads.request(item, q, user && user.id));
      }
      if (isApi && !m[2] && req.method === 'DELETE') return sendJSON(res, 200, downloads.cancel(item, q, user && user.id));
      if (!isApi && !m[2] && (req.method === 'GET' || req.method === 'HEAD')) {
        const ready = downloads.readyFile(item, q);
        if (!ready) return sendJSON(res, 409, { error: 'Todavía se está preparando', ...downloads.status(item, q) });
        downloads.touch(item, q);
        const name = `${item.showId ? `${item.showName} S${String(item.season).padStart(2, '0')}E${String(item.episode ?? 0).padStart(2, '0')} ` : ''}${item.title}${item.year && !item.showId ? ` (${item.year})` : ''}${q === 'original' ? '' : ` ${q}p`}.mp4`
          .replace(/[\\/:*?"<>|]/g, '');
        res.setHeader('Content-Disposition', `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`);
        return streamFile({ file: ready.file, size: ready.size, mime: 'video/mp4' }, req, res);
      }
      return sendJSON(res, 405, { error: 'Método no permitido' });
    }

    // ----- Identificar (buscar en internet para pedir) -----
    if (p === '/api/identify' && req.method === 'GET') {
      try {
        const type = url.searchParams.get('type');
        const results = await identify.search(type, url.searchParams.get('q'), { withLibrary: !publicMode });
        const related = type === 'cancion' ? await identify.related(results, { withLibrary: !publicMode }).catch(() => []) : [];
        return sendJSON(res, 200, { results, related });
      } catch (e) { return sendJSON(res, e.status || 502, { error: e.status ? e.message : `No se pudo buscar en internet (${e.message})` }); }
    }

    // ----- Identificar por audio -----
    if (p === '/api/identify/capabilities' && req.method === 'GET') {
      return sendJSON(res, 200, { dialogue: (await dialogo.ensure()).ready, shazamAndroid: shazam.publicSettings().configured });
    }
    if (p === '/api/identify/shazam-token' && req.method === 'GET') {
      try { return sendJSON(res, 200, shazam.token()); } catch (e) { return sendJSON(res, e.status || 500, { error: e.message }); }
    }
    if (p === '/api/identify/audio' && req.method === 'POST') {
      // Unos segundos de audio (m4a, aac, wav, webm…), como mucho 4 MB.
      const tmp = path.join(os.tmpdir(), `tv-audio-${crypto.randomBytes(6).toString('hex')}`);
      try {
        const size = await saveUpload(req, tmp, 4 * 1024 * 1024);
        if (size < 2000) return sendJSON(res, 400, { error: 'La grabación salió vacía' });
        const out = await dialogo.identifyFile(tmp, url.searchParams.get('type') || 'video', { withLibrary: !publicMode });
        return sendJSON(res, 200, out);
      } catch (e) { return sendJSON(res, e.status || 500, { error: e.message }); }
      finally { fs.rm(tmp, { force: true }, () => {}); }
    }
    if (p === '/api/admin/identify' && req.method === 'GET') {
      return sendJSON(res, 200, { dialogue: await dialogo.detect(), shazam: shazam.publicSettings() });
    }
    if (p === '/api/admin/identify/shazam' && req.method === 'PUT') {
      try { return sendJSON(res, 200, shazam.saveSettings(await readBody(req))); } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
    }

    // ----- Avisos al celular (cada quien los suyos) -----
    if (p === '/api/me/avisos' && req.method === 'GET') {
      const since = Number(url.searchParams.get('since')) || 0;
      return sendJSON(res, 200, { avisos: avisos.inbox(user.id, since), now: Date.now(), prefs: avisos.prefs(user.id), iphone: avisos.apnsConfigured });
    }
    if (p === '/api/me/avisos' && req.method === 'PUT') return sendJSON(res, 200, { prefs: avisos.setPrefs(user.id, await readBody(req).catch(() => ({}))) });
    if (p === '/api/me/avisos/device' && req.method === 'POST') {
      try { return sendJSON(res, 200, avisos.register(user.id, await readBody(req))); }
      catch (err) { return sendJSON(res, err.status || 400, { error: err.message }); }
    }
    if (p === '/api/me/avisos/device' && req.method === 'DELETE') {
      const body = await readBody(req).catch(() => ({}));
      if (body.token && avisos.ownerOf(String(body.token)) === user.id) avisos.unregister(String(body.token));
      return sendJSON(res, 200, { ok: true });
    }
    if (p === '/api/me/avisos/prueba' && req.method === 'POST') {
      const a = avisos.notify(user.id, { kind: 'prueba', title: 'TicoVibes', body: '¡Pura vida! Así se ven los avisos en este aparato.' }, { force: true });
      return sendJSON(res, 200, { ok: true, aviso: a, iphone: avisos.apnsConfigured });
    }

    // ----- Pedidos -----
    if (p === '/api/requests' && req.method === 'GET') return sendJSON(res, 200, requests.visibleTo(user));
    if (p === '/api/requests' && req.method === 'POST') {
      try { const r = requests.create(user, await readBody(req)); listas.sincronizar(); return sendJSON(res, 201, r); } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
    }
    m = /^\/api\/requests\/([a-f0-9]{12})$/.exec(p);
    if (m && req.method === 'PUT') {
      try {
        const body = await readBody(req);
        let r = null;
        if (body.artist !== undefined || body.title !== undefined || body.year !== undefined) {
          const { before, after } = requests.edit(user, m[1], body);
          r = after;
          // Nombre nuevo en la lista de Listas: se quita el viejo y se agrega el corregido.
          if (before.listed && (before.title !== after.title || before.artist !== after.artist)) {
            listas.quitar(before);
            requests.markListed(after.id, false);
            listas.sincronizar();
          }
        }
        const wasAdded = (requests.list().find((x) => x.id === m[1]) || {}).status === 'agregado';
        if (body.status !== undefined || body.adminNote !== undefined) r = requests.update(user, m[1], body);
        // El administrador lo marcó como agregado a mano: aviso a quien lo pidió (si no fue él mismo).
        if (r && r.status === 'agregado' && !wasAdded && r.userId !== user.id) avisos.requestsArrived([r]);
        if (!r) throw new Error('Nada que cambiar');
        // Con el nombre corregido puede que ya coincida con algo de la biblioteca.
        if (r.status === 'pendiente') arrived(library);
        return sendJSON(res, 200, requests.list().find((x) => x.id === r.id));
      } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
    }
    if (m && req.method === 'DELETE') {
      try { requests.remove(user, m[1]); return sendJSON(res, 200, { ok: true }); } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
    }
    return SIGUE;
  };
};
