// Mi usuario: sesiones abiertas, verificación en dos pasos, llaves de acceso y reportes de problemas.
// Parte de src/server.js: recibe sus servicios al crearse y los datos de cada pedido en cada llamada.
'use strict';

const { hostOf } = require('./dospasos');
const { REPORT_KINDS } = require('./control');
const { readBody } = require('./http-body');
const { SIGUE } = require('./rutas-comun');

module.exports = function crearRutasCuenta(deps) {
  const {
    sendJSON, control, users, tokenOf, dosPasos, boletin, tvCodes, clientKey, isLocked, profileKey, noteLoginFail,
    PROFILE_MAX_FAILS, library, itemLabel, avisos,
  } = deps;
  return async function rutasCuenta(req, res, url, { p, user, remote, publicMode }) {
    // ----- Mi usuario -----
    const meInfo = () => ({ ...users.private(user), calidadMaxima: control.capFor(user.id, remote) || null, boletin: !boletin.isOff(user.id) });
    if (p === '/api/me' && req.method === 'GET') return sendJSON(res, 200, meInfo());
    // Mensaje del administrador (por ejemplo al detener una reproducción): se entrega una vez.
    if (p === '/api/me/mensaje' && req.method === 'GET') return sendJSON(res, 200, control.takeMessage(user.id) || {});
    if (p === '/api/me/boletin' && req.method === 'PUT') {
      const body = await readBody(req).catch(() => ({}));
      boletin.setOff(user.id, body.on === false);
      return sendJSON(res, 200, { boletin: !boletin.isOff(user.id) });
    }
    // Mis aparatos: dónde tengo la sesión abierta, y cerrarla a distancia.
    // Aprobar desde el celular el código que muestra una tele: la tele queda con la sesión de esta persona.
    if (p === '/api/tele/aprobar' && req.method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      const r = tvCodes.approve(body.code, user, (id, device) => users.startSession(id, device));
      if (r.error) return sendJSON(res, 404, { error: r.error });
      control.note('tele aprobada', { userId: user.id, who: user.name, ip: clientKey(req, publicMode), detail: r.device });
      return sendJSON(res, 200, r);
    }
    if (p === '/api/me/sesiones' && req.method === 'GET') return sendJSON(res, 200, { sessions: users.sessionsOf(user.id, tokenOf(req, url)) });
    let sx = /^\/api\/me\/sesiones\/([a-f0-9]{16})$/.exec(p);
    if (sx && req.method === 'DELETE') {
      const gone = users.revokeSession(sx[1], user.id);
      if (gone) control.note('sesión cerrada', { userId: user.id, who: user.name, detail: gone.device || '' });
      return sendJSON(res, gone ? 200 : 404, gone ? { ok: true } : { error: 'Esa sesión ya no existe' });
    }
    // ----- Seguridad de mi cuenta: verificación en dos pasos y llaves de acceso -----
    if (p === '/api/me/seguridad' && req.method === 'GET') return sendJSON(res, 200, { ...dosPasos.info(user), hasPin: !!user.hash, host: hostOf(req) });
    const needPin = async (body) => {
      if (isLocked(profileKey(user.id))) { sendJSON(res, 429, { error: 'Demasiados intentos. Espera unos minutos.' }); return false; }
      if (user.hash && !users.checkPin(user, String(body.pin ?? ''))) {
        noteLoginFail(profileKey(user.id), PROFILE_MAX_FAILS);
        sendJSON(res, 403, { error: 'El PIN no es correcto' });
        return false;
      }
      return true;
    };
    if (p.startsWith('/api/me/dospasos/') && req.method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      const action = p.slice('/api/me/dospasos/'.length);
      try {
        if (action === 'empezar') { if (!(await needPin(body))) return; return sendJSON(res, 200, dosPasos.begin(user)); }
        if (action === 'activar') {
          const codes = dosPasos.activate(user, body.code);
          control.note('dos pasos encendidos', { userId: user.id, who: user.name });
          return sendJSON(res, 200, { ok: true, codes });
        }
        if (action === 'apagar') {
          if (!(await needPin(body))) return;
          dosPasos.disable(user);
          control.note('dos pasos apagados', { userId: user.id, who: user.name });
          return sendJSON(res, 200, dosPasos.info(users.get(user.id)));
        }
        if (action === 'respaldo') {
          if (!(await needPin(body))) return;
          if (!dosPasos.enabled(user)) return sendJSON(res, 400, { error: 'Primero enciende la verificación en dos pasos' });
          return sendJSON(res, 200, { codes: dosPasos.newBackup(user) });
        }
      } catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
      return sendJSON(res, 404, { error: 'No encontrado' });
    }
    if (p === '/api/me/llaves/opciones' && req.method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      if (!(await needPin(body))) return;
      return sendJSON(res, 200, dosPasos.registerOptions(users.get(user.id), hostOf(req)));
    }
    if (p === '/api/me/llaves' && req.method === 'POST') {
      try {
        const key = dosPasos.register(user, await readBody(req));
        control.note('llave de acceso nueva', { userId: user.id, who: user.name, detail: key.name });
        return sendJSON(res, 201, dosPasos.info(users.get(user.id)));
      } catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
    }
    sx = /^\/api\/me\/llaves\/([\w-]{1,400})$/.exec(p);
    if (sx && req.method === 'DELETE') {
      if (!dosPasos.removeKey(user, sx[1])) return sendJSON(res, 404, { error: 'Esa llave ya no está' });
      control.note('llave de acceso borrada', { userId: user.id, who: user.name });
      return sendJSON(res, 200, dosPasos.info(users.get(user.id)));
    }
    // Reportar un problema con un título (subtítulos, audio, información…): le llega al administrador.
    if (p === '/api/reportes' && req.method === 'GET') return sendJSON(res, 200, { reports: control.reportList({ userId: user.id }), kinds: REPORT_KINDS });
    if (p === '/api/reportes' && req.method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      const it = library.items.get(String(body.itemId || '')) || library.shows.get(String(body.itemId || ''));
      if (!it) return sendJSON(res, 404, { error: 'Ese título ya no está en la biblioteca' });
      try {
        const title = it.file ? itemLabel(it) : (it.name || it.title || '');
        const r = control.addReport({ user, item: it, kind: String(body.kind || ''), note: body.note, title });
        for (const a of users.list().filter((u) => u.admin && u.id !== user.id)) {
          avisos.notify(a.id, { kind: 'reporte', title: 'Reporte de un problema', body: `${user.name}: ${REPORT_KINDS[r.kind]} en ${title}` }, { force: true });
        }
        return sendJSON(res, 201, r);
      } catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
    }
    return SIGUE;
  };
};
