// Bibliotecas: escanear, análisis del audio, metadatos de internet, versiones livianas y explorador de carpetas.
// Parte de src/server.js: recibe sus servicios al crearse y los datos de cada pedido en cada llamada.
'use strict';

const { readBody } = require('./http-body');
const { musicStats, spaceReport } = require('./musicstats');
const path = require('path');
const fs = require('fs');
const { TYPE_LABELS } = require('./library');
const crypto = require('crypto');
const { probe } = require('./transcode');
const { SIGUE } = require('./rutas-comun');

module.exports = function crearRutasBibliotecas(deps) {
  const {
    sendJSON, charts, avisos, online, runScan, meta, library, audioAnalysis, acoustid, diskHistory, config, listas,
    vigilante, mail, escuchar, validateLibrary, cleanPaths, saveLibraries, libStore, startRelocation, optimizer,
    listDirs,
  } = deps;
  // Cambian mientras el servidor corre: se leen de deps en cada pedido (ffmpegAvailable, relocation).
  return async function rutasBibliotecas(req, res, url, { p, user }) {
    if (p === '/api/rescan' && req.method === 'POST') {
      return runScan(null, url, res);
    }
    // Actualizar un solo álbum (solo admin): vuelve a leer su carpeta, sus etiquetas y su portada,
    // y busca otra vez sus datos en internet, sin escanear toda la biblioteca.
    if (p === '/api/admin/music/refresh' && req.method === 'POST') {
      const body = await readBody(req);
      const ids = Array.isArray(body.ids) ? body.ids.filter((x) => typeof x === 'string').slice(0, 2000) : [];
      const old = ids.map((id) => library.items.get(id)).filter((it) => it && it.kind === 'audio');
      if (!old.length) return sendJSON(res, 404, { error: 'No encontré ese álbum. Vuelve a escanear la biblioteca.' });
      meta.forget(old);
      const r = await library.refreshMusicFolders(old.map((it) => it.id));
      if (!r) return sendJSON(res, 404, { error: 'No encontré ese álbum. Vuelve a escanear la biblioteca.' });
      await meta.enrichItems(r.items).catch((err) => console.error('[etiquetas]', err));
      audioAnalysis.forget(old.map((it) => it.id));
      audioAnalysis.start(library);
      meta.forget(r.items, { tags: false }); // carátula guardada con el nombre de álbum nuevo, si cambió
      const net = await online.refreshAlbums(library, r.items, old).catch((err) => ({ cover: null, error: err.message }));
      console.log(`[biblioteca] Álbum actualizado: ${r.items.length} canciones (${r.added} nuevas, ${r.gone} quitadas)`);
      return sendJSON(res, 200, { ok: true, ids: r.items.map((it) => it.id), songs: r.items.length, added: r.added,
        removed: r.gone, cover: net.cover, onlineError: net.error });
    }

    // ----- Análisis del audio y estadísticas de la música (solo admin) -----
    if (p === '/api/admin/audio' && req.method === 'GET') {
      return sendJSON(res, 200, { ffmpeg: deps.ffmpegAvailable, status: audioAnalysis.publicStatus(), report: audioAnalysis.report(library),
        acoustid: acoustid.publicSettings() });
    }
    if (p === '/api/admin/audio/pause' && req.method === 'POST') {
      const body = await readBody(req);
      audioAnalysis.setPaused(!!body.paused);
      return sendJSON(res, 200, audioAnalysis.publicStatus());
    }
    if (p === '/api/admin/audio/reanalyze' && req.method === 'POST') {
      const body = await readBody(req);
      const ids = Array.isArray(body.ids) ? body.ids.filter((x) => typeof x === 'string').slice(0, 5000) : null;
      if (!ids && !body.all) return sendJSON(res, 400, { error: 'Di qué canciones volver a analizar' });
      audioAnalysis.forget(ids);
      audioAnalysis.start(library);
      return sendJSON(res, 200, audioAnalysis.publicStatus());
    }
    if (p === '/api/admin/audio/acoustid' && req.method === 'PUT') {
      acoustid.saveSettings(await readBody(req));
      audioAnalysis.status.acoustidError = null;
      await acoustid.detect();
      audioAnalysis.start(library);
      return sendJSON(res, 200, acoustid.publicSettings());
    }
    const ma = /^\/api\/admin\/audio\/([a-f0-9]{16})$/.exec(p);
    if (ma && req.method === 'GET') {
      const it = library.items.get(ma[1]);
      if (!it || it.kind !== 'audio') return sendJSON(res, 404, { error: 'No existe esa canción' });
      return sendJSON(res, 200, audioAnalysis.result(it) || { pending: true });
    }
    if (p === '/api/admin/music/stats' && req.method === 'GET') {
      return sendJSON(res, 200, { ...musicStats(library, audioAnalysis), space: await spaceReport(library, diskHistory) });
    }
    // Top 100: estado, ajustes y "revisar ahora".
    // Registro de fallas que manda cada app (Fire TV, celular): se guarda el último por aparato y usuario.
    if (p === '/api/applog' && req.method === 'POST') {
      const body = await readBody(req);
      const device = String(body.device || 'aparato').replace(/[^\w .-]/g, '').slice(0, 40) || 'aparato';
      const text = String(body.text || '').slice(-200_000);
      const dir = path.join(config.dataDir, 'applogs');
      fs.mkdirSync(dir, { recursive: true });
      const file = `${device}-${String(user.id || user.name || 'x').replace(/[^\w-]/g, '').slice(0, 30)}.txt`;
      fs.writeFileSync(path.join(dir, file), `${user.name || ''} · ${device} · ${body.version || ''}\n${text}`);
      return sendJSON(res, 200, { ok: true });
    }
    if (p === '/api/admin/applogs' && req.method === 'GET') {
      const dir = path.join(config.dataDir, 'applogs');
      const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.txt')) : [];
      const logs = files.map((f) => { const full = path.join(dir, f); return { name: f.replace(/\.txt$/, ''), at: fs.statSync(full).mtimeMs, text: fs.readFileSync(full, 'utf8') }; })
        .sort((a, b) => b.at - a.at);
      return sendJSON(res, 200, { logs });
    }
    if (p === '/api/admin/charts' && req.method === 'GET') return sendJSON(res, 200, charts.status());
    if (p === '/api/admin/charts' && req.method === 'PUT') return sendJSON(res, 200, charts.saveSettings(await readBody(req)));
    if (p === '/api/admin/charts/refresh' && req.method === 'POST') {
      charts.refresh().catch((e) => console.error('[top100]', e.message));
      return sendJSON(res, 202, { ...charts.status(), running: true });
    }
    // Estadísticas de TicoVibes Listas (cuánto de cada lista ya está, qué red trae más canciones), si está en este server.
    if (p === '/api/admin/listas/stats' && req.method === 'GET') {
      if (!listas.activo) return sendJSON(res, 404, { error: 'TicoVibes Listas está apagado en config.json' });
      try {
        const r = await fetch(`${config.listasUrl.replace(/\/+$/, '')}/api/estadisticas`, { signal: AbortSignal.timeout(15000) });
        if (!r.ok) return sendJSON(res, 502, { error: r.status === 404 ? 'TicoVibes Listas necesita actualizarse para dar estadísticas' : `TicoVibes Listas respondió ${r.status}` });
        return sendJSON(res, 200, await r.json());
      } catch { return sendJSON(res, 502, { error: 'TicoVibes Listas no responde' }); }
    }

    // ----- Bibliotecas (pantalla de administración) -----
    if (p === '/api/libraries' && req.method === 'GET') {
      return sendJSON(res, 200, { libraries: library.summary().map((l) => (l.type === 'audiobooks' ? { ...l, count: escuchar.bookList().filter((b) => escuchar.books.get(b.id).libraryId === l.id).length } : l)), status: library.status, tagStatus: meta.status, relocation: deps.relocation,
        vigilar: vigilante.publicStatus(),
        metadata: { ...online.publicSettings(), status: online.status }, mail: mail.publicSettings(), types: TYPE_LABELS });
    }
    if (p === '/api/libraries' && req.method === 'POST') {
      const body = await readBody(req);
      const err = validateLibrary(body);
      if (err) return sendJSON(res, 400, { error: err });
      const lib = { id: crypto.randomBytes(6).toString('hex'), name: body.name.trim(), type: body.type, paths: cleanPaths(body.paths) };
      saveLibraries([...libStore.get('list'), lib]);
      library.scan(lib.id).catch((e) => console.error(e)); // se escanea sola al crearla
      return sendJSON(res, 201, lib);
    }
    if (p === '/api/libraries/relocate' && req.method === 'POST') {
      const out = startRelocation(await readBody(req));
      if (out.error) return sendJSON(res, out.status, { error: out.error });
      return sendJSON(res, 202, { started: true, folders: out.folders, alreadyChanged: out.alreadyChanged });
    }
    let m = /^\/api\/libraries\/([a-f0-9]{12})(\/scan)?$/.exec(p);
    if (m) {
      const list = libStore.get('list');
      const lib = list.find((l) => l.id === m[1]);
      if (!lib) return sendJSON(res, 404, { error: 'No existe esa biblioteca' });
      if (m[2] && req.method === 'POST') return runScan(lib.id, url, res);
      if (req.method === 'PUT') {
        const body = await readBody(req);
        const err = validateLibrary(body);
        if (err) return sendJSON(res, 400, { error: err });
        const updated = { ...lib, name: body.name.trim(), type: body.type, paths: cleanPaths(body.paths) };
        saveLibraries(list.map((l) => (l.id === lib.id ? updated : l)));
        library.scan(lib.id).catch((e) => console.error(e));
        return sendJSON(res, 200, updated);
      }
      if (req.method === 'DELETE') {
        saveLibraries(list.filter((l) => l.id !== lib.id));
        return sendJSON(res, 200, { ok: true });
      }
    }

    // ----- Metadatos de internet (TMDB y MusicBrainz) -----
    // Correo (Resend) para recuperar contraseñas: solo el administrador.
    // ----- Avisos al celular -----
    if (p === '/api/admin/apns' && req.method === 'GET') return sendJSON(res, 200, avisos.apnsSettings());
    if (p === '/api/admin/apns' && req.method === 'PUT') {
      try { return sendJSON(res, 200, avisos.saveApns(await readBody(req))); }
      catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
    }
    if (p === '/api/admin/mail' && req.method === 'PUT') {
      try { return sendJSON(res, 200, mail.saveSettings(await readBody(req))); }
      catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
    }
    if (p === '/api/admin/mail/test' && req.method === 'POST') {
      if (!user.email) return sendJSON(res, 400, { error: 'Primero pon tu correo en tu perfil' });
      try {
        await mail.send({ to: user.email, subject: 'Prueba de TicoVibes', text: '¡Pura vida! Si te llegó este correo, TicoVibes ya puede mandar links para recuperar la contraseña.' });
        return sendJSON(res, 200, { ok: true, to: user.email });
      } catch (err) { return sendJSON(res, 502, { error: err.message }); }
    }
    if (p === '/api/metadata' && req.method === 'GET') {
      return sendJSON(res, 200, { ...online.publicSettings(), status: online.status });
    }
    if (p === '/api/metadata' && req.method === 'PUT') {
      const body = await readBody(req);
      online.saveSettings(body);
      // Clave de DeepL nueva: se prueba al guardar para que la página diga si funciona.
      const deeplTest = typeof body.deeplKey === 'string' && body.deeplKey.trim() ? await online.testDeepl() : undefined;
      return sendJSON(res, 200, { ...online.publicSettings(), deeplTest });
    }
    if (p === '/api/metadata/deepl-test' && req.method === 'POST') return sendJSON(res, 200, await online.testDeepl());
    if (p === '/api/metadata/refresh' && req.method === 'POST') {
      const body = await readBody(req);
      if (online.status.running) return sendJSON(res, 409, { error: 'Ya se están descargando metadatos' });
      online.fetchAll(library, { libraryId: body.libraryId || null, force: !!body.force })
        .catch((err) => console.error('[internet]', err));
      return sendJSON(res, 202, { started: true });
    }

    // ----- Versiones livianas preparadas por adelantado -----
    if (p === '/api/optimize' && req.method === 'POST') {
      if (!deps.ffmpegAvailable) return sendJSON(res, 415, { error: 'Necesita ffmpeg instalado en el servidor' });
      const body = await readBody(req);
      // Acepta ids de películas, episodios o series completas (opcionalmente una temporada).
      const ids = [];
      for (const id of body.ids || []) {
        if (library.shows.has(id)) {
          for (const ep of library.items.values()) {
            if (ep.showId === id && (body.season == null || ep.season === Number(body.season))) ids.push(ep.id);
          }
        } else if (library.items.has(id) && library.items.get(id).kind === 'video') {
          ids.push(id);
        }
      }
      return sendJSON(res, 200, { added: optimizer.add(ids) });
    }
    m = /^\/api\/optimize\/([a-f0-9]{16})$/.exec(p);
    if (m && req.method === 'DELETE') {
      const ids = library.shows.has(m[1])
        ? [...library.items.values()].filter((i) => i.showId === m[1]).map((i) => i.id) : [m[1]];
      ids.forEach((id) => optimizer.remove(id));
      return sendJSON(res, 200, { ok: true });
    }

    // Explorador de carpetas del servidor, para elegir dónde están las películas.
    if (p === '/api/fs' && req.method === 'GET') {
      return sendJSON(res, 200, await listDirs(url.searchParams.get('path')));
    }

    m = /^\/api\/info\/([a-f0-9]{16})$/.exec(p);
    if (m) {
      const item = library.items.get(m[1]);
      if (!item) return sendJSON(res, 404, { error: 'No existe' });
      if (item.duration) return sendJSON(res, 200, { duration: item.duration });
      const info = deps.ffmpegAvailable ? await probe(item.file) : null;
      return sendJSON(res, 200, { duration: info ? info.duration : null });
    }
    return SIGUE;
  };
};
