// Recursos del server, revisión de discos y respaldos (solo administrador).
// Parte de src/server.js: recibe sus servicios al crearse y los datos de cada pedido en cada llamada.
'use strict';

const os = require('os');
const recursos = require('./recursos');
const { workStatus, caps } = require('./transcode');
const { readBody } = require('./http-body');
const path = require('path');
const fs = require('fs');
const { SIGUE } = require('./rutas-comun');

module.exports = function crearRutasRecursos(deps) {
  const {
    sendJSON, respaldo, karaoke, library, saludDiscos, revisarDiscos, cpu, config, fondo, httpMetrics, activity,
    hls, audioAnalysis, marcas, trickplay, embeddedSubs, subgen, significado, optimizer, downloads, iaServ,
    escuchas, personal, scrobble,
  } = deps;
  return async function rutasRecursos(req, res, url, { p, user }) {
    let m;
    // Recursos: procesador, memoria, discos y lo que TicoVibes hace de fondo; con un botón para pausar lo de fondo.
    if (p === '/api/admin/recursos' && req.method === 'GET') {
      const k = karaoke.summary(library);
      if (!saludDiscos.last && !saludDiscos.checking) revisarDiscos();
      return sendJSON(res, 200, {
        cpu: { ...cpu.read(), threads: os.cpus().length, model: (os.cpus()[0] || {}).model || '' },
        memory: recursos.memory(), disks: recursos.disks(library, config.dataDir), uptime: Math.round(process.uptime()),
        fondo: fondo.status(), salud: saludDiscos.status(), transcodeLimits: workStatus(), http: httpMetrics.snapshot(),
        now: {
          watching: Date.now() - activity.videoLast < 90000, streams: activity.open,
          converting: hls.jobs.size + activity.transcoding, encoder: caps.encoderLabel || null,
        },
        jobs: [
          { key: 'audio', name: 'Análisis de la música', pending: Math.max(0, audioAnalysis.status.total - audioAnalysis.status.done), current: audioAnalysis.status.current },
          { key: 'marcas', name: 'Intro y créditos de las series', pending: Math.max(0, marcas.status.total - marcas.status.done), current: marcas.status.running ? 'revisando' : null },
          { key: 'miniaturas', name: 'Miniaturas al adelantar', ...trickplay.status() },
          { key: 'subtitulos', name: 'Subtítulos internos', ...embeddedSubs.status() },
          { key: 'subtitulos-ia', name: 'Subtítulos generados por IA (de noche)', pending: subgen.lib ? subgen.pendingList().length : 0,
            current: subgen.current ? `${subgen.current.title} (${subgen.current.done}/${subgen.current.total})` : null },
          { key: 'significado', name: 'Búsqueda por significado (IA)', pending: Math.max(0, significado.status_.total - significado.status_.done), current: significado.status_.running ? 'calculando' : null },
          { key: 'karaoke', name: 'Karaoke (pedido con el micrófono)', pending: k.queue, current: k.current ? k.current.title : null, urgent: true },
          { key: 'livianas', name: 'Versiones livianas', pending: Object.values(optimizer.all()).filter((j) => j.status === 'queued').length, current: optimizer.current ? (library.items.get(optimizer.current.id) || {}).title || null : null, urgent: true },
          { key: 'descargas', name: 'Descargas para ver sin internet', pending: Object.values(downloads.jobs.all()).filter((j) => j.status === 'queued').length, current: downloads.current ? 'preparando' : null, urgent: true },
          ...iaServ.jobs().map((j) => ({ key: j.key, name: `${j.name} (IA, de noche)`, pending: j.pending, current: j.current })),
        ],
      });
    }
    // Revisar los discos ahora (espacio y salud), sin esperar la revisión de cada hora.
    if (p === '/api/admin/discos/revisar' && req.method === 'POST') {
      await saludDiscos.check(recursos.disks(library, config.dataDir));
      return sendJSON(res, 200, saludDiscos.status());
    }
    if (p === '/api/admin/recursos' && req.method === 'POST') {
      const body = await readBody(req);
      if (typeof body.paused === 'boolean') {
        fondo.setPaused(body.paused);
        console.log(`[recursos] Trabajos de fondo ${body.paused ? 'en pausa' : 'reanudados'}`);
      }
      return sendJSON(res, 200, { ok: true, fondo: fondo.status() });
    }
    // Respaldos: estado, ajustes, «Respaldar ahora» y bajar uno.
    if (p === '/api/admin/respaldos' && req.method === 'GET') return sendJSON(res, 200, respaldo.status());
    if (p === '/api/admin/respaldos' && req.method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      try { respaldo.setSettings(body); } catch (err) { return sendJSON(res, 400, { error: err.message }); }
      return sendJSON(res, 200, respaldo.status());
    }
    if (p === '/api/admin/respaldos/ahora' && req.method === 'POST') {
      const last = await respaldo.run('a mano');
      return sendJSON(res, last.ok ? 200 : 500, { ...respaldo.status(), error: last.ok ? undefined : last.error });
    }
    m = /^\/api\/admin\/respaldos\/(TicoVibes-respaldo-\d{4}-\d{2}-\d{2}\.zip)$/.exec(p);
    if (m && (req.method === 'GET' || req.method === 'HEAD')) {
      const file = path.join(respaldo.settings().folder, m[1]);
      let st;
      try { st = fs.statSync(file); } catch { return sendJSON(res, 404, { error: 'Ese respaldo ya no está' }); }
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': st.size, 'Content-Disposition': `attachment; filename="${m[1]}"` });
      if (req.method === 'HEAD') return res.end();
      return fs.createReadStream(file).pipe(res);
    }
    m = /^\/api\/played\/([a-f0-9]{16})$/.exec(p);
    if (m && req.method === 'POST') {
      if (!library.items.has(m[1])) return sendJSON(res, 404, { error: 'No existe' });
      const body = await readBody(req).catch(() => ({}));
      const item = library.items.get(m[1]);
      escuchas.seed(user.id, personal.of(user.id).plays, library.items); // lo de antes, una sola vez y antes de sumar esta
      personal.played(user.id, m[1]);
      if (item.kind === 'audio') escuchas.song(user.id, item, { seconds: body && body.seconds });
      if (item.kind === 'audio') scrobble.started(user.id, item); // Last.fm / ListenBrainz, si la persona los conectó
      return sendJSON(res, 200, { ok: true });
    }
    return SIGUE;
  };
};
