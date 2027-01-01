// Panel del administrador: ahora mismo, límites, invitaciones, duplicados, casa, limpieza, revisión y permisos.
// Parte de src/server.js: recibe sus servicios al crearse y los datos de cada pedido en cada llamada.
'use strict';

const { caps } = require('./transcode');
const { readBody } = require('./http-body');
const { REPORT_KINDS } = require('./control');
const { THEMES } = require('./users');
const ninos = require('./ninos');
const { findDuplicates } = require('./duplicados');
const { TYPE_LABELS } = require('./library');
const permisos = require('./permisos');
const { SIGUE } = require('./rutas-comun');

module.exports = function crearRutasAdmin(deps) {
  const {
    sendJSON, control, invitaciones, casa, limpieza, library, limpiezaCtx, revision, activity, hls, users, avisos,
    tokenOf, boletin, resetBase, mail, escapeHtml, audioAnalysis, libStore, dosPasos,
  } = deps;
  // Cambian mientras el servidor corre: se leen de deps en cada pedido (ffmpegAvailable).
  return async function rutasAdmin(req, res, url, { p, user }) {
    let sx;
    // ----- Panel del administrador -----
    if (p === '/api/admin/ahora' && req.method === 'GET') {
      const name = (id) => (users.get(id) || {}).name || 'Alguien';
      return sendJSON(res, 200, { now: control.active().map((s) => ({ ...s, user: name(s.userId), limits: control.limitsOf(s.userId) })),
        converting: activity.transcoding + hls.jobs.size, encoder: caps.encoderLabel || '' });
    }
    if (p === '/api/admin/ahora/detener' && req.method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      const s = control.stop(String(body.key || ''), body.message);
      if (!s) return sendJSON(res, 404, { error: 'Esa reproducción ya terminó' });
      const text = String(body.message || '').trim().slice(0, 200);
      avisos.notify(s.userId, { kind: 'admin', title: 'TicoVibes', body: text || `El administrador detuvo «${s.title}».` }, { force: true });
      control.note('reproducción detenida', { userId: user.id, who: user.name, detail: `${(users.get(s.userId) || {}).name || ''}: ${s.title}` });
      return sendJSON(res, 200, { ok: true });
    }
    if (p === '/api/admin/historial' && req.method === 'GET') {
      const rep = control.historyReport();
      const name = (id) => (users.get(id) || {}).name || 'Usuario borrado';
      return sendJSON(res, 200, { ...rep, recent: rep.recent.map((h) => ({ ...h, user: name(h.u) })), users: rep.users.map((u) => ({ ...u, user: name(u.userId) })) });
    }
    if (p === '/api/admin/bitacora' && req.method === 'GET') return sendJSON(res, 200, { log: control.logList() });
    if (p === '/api/admin/limites' && req.method === 'GET') {
      return sendJSON(res, 200, { users: users.list().map((u) => ({ id: u.id, name: u.name, ...control.limitsOf(u.id) })) });
    }
    sx = /^\/api\/admin\/limites\/([a-f0-9]{12})$/.exec(p);
    if (sx && req.method === 'PUT') {
      const target = users.get(sx[1]);
      if (!target) return sendJSON(res, 404, { error: 'No existe ese usuario' });
      try {
        const l = control.setLimits(target.id, await readBody(req));
        control.note('límites', { userId: user.id, who: user.name, detail: `${target.name}: ${l.videos || 'sin límite de'} videos, fuera de casa ${l.remoteQ ? `${l.remoteQ}p` : 'sin tope'}` });
        return sendJSON(res, 200, l);
      } catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
    }
    if (p === '/api/admin/sesiones' && req.method === 'GET') {
      return sendJSON(res, 200, { users: users.list().map((u) => ({ id: u.id, name: u.name, sessions: users.sessionsOf(u.id, tokenOf(req, url)) })) });
    }
    sx = /^\/api\/admin\/sesiones\/([a-f0-9]{16})$/.exec(p);
    if (sx && req.method === 'DELETE') {
      const gone = users.revokeSession(sx[1]);
      if (gone) control.note('sesión cerrada', { userId: user.id, who: user.name, detail: `${(users.get(gone.userId) || {}).name || ''}: ${gone.device || ''}` });
      return sendJSON(res, gone ? 200 : 404, gone ? { ok: true } : { error: 'Esa sesión ya no existe' });
    }
    if (p === '/api/admin/reportes' && req.method === 'GET') {
      const name = (id) => (users.get(id) || {}).name || 'Usuario borrado';
      return sendJSON(res, 200, { reports: control.reportList().map((r) => ({ ...r, user: name(r.userId) })), kinds: REPORT_KINDS });
    }
    sx = /^\/api\/admin\/reportes\/([a-f0-9]{12})$/.exec(p);
    if (sx && req.method === 'PUT') {
      try {
        const body = await readBody(req);
        const r = control.setReport(sx[1], body);
        if (!r) return sendJSON(res, 404, { error: 'Ese reporte ya no existe' });
        if (body.status === 'resuelto' && r.userId !== user.id) {
          avisos.notify(r.userId, { kind: 'reporte', title: 'Problema resuelto', body: `${r.title}: ${r.answer || 'ya quedó arreglado. ¡Gracias por avisar!'}` }, { force: true });
        }
        return sendJSON(res, 200, r);
      } catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
    }
    if (sx && req.method === 'DELETE') return sendJSON(res, control.removeReport(sx[1]) ? 200 : 404, { ok: true });
    if (p === '/api/admin/boletin' && req.method === 'GET') {
      return sendJSON(res, 200, { ...boletin.status(users.list()), preview: boletin.news(library) });
    }
    if (p === '/api/admin/boletin' && req.method === 'PUT') {
      boletin.saveSettings(await readBody(req).catch(() => ({})));
      return sendJSON(res, 200, boletin.status(users.list()));
    }
    if (p === '/api/admin/boletin/prueba' && req.method === 'POST') {
      if (!user.email) return sendJSON(res, 400, { error: 'Primero pon tu correo en tu perfil' });
      try { return sendJSON(res, 200, { ...(await boletin.send({ library, users: users.list(), url: resetBase(), only: user, force: true })), to: user.email }); }
      catch (err) { return sendJSON(res, err.status || 502, { error: err.message }); }
    }
    // ----- Invitaciones por enlace -----
    if (p === '/api/admin/invitaciones' && req.method === 'GET') {
      return sendJSON(res, 200, { invitaciones: invitaciones.list().map((i) => invitaciones.public(i)).reverse(), mailReady: mail.configured, themes: THEMES });
    }
    if (p === '/api/admin/invitaciones' && req.method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      try {
        const inv = invitaciones.create({ days: body.days, uses: body.uses, kids: body.kids, theme: body.theme, note: body.note, by: user.name,
          kidAges: ninos.KID_AGES, themes: THEMES });
        const link = `${resetBase()}/#/invitacion/${inv.token}`;
        let sent = null;
        const to = String(body.email || '').trim().toLowerCase();
        if (to) {
          if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(to)) sent = { error: 'Ese correo no parece válido; copia el enlace y mándalo tú.' };
          else if (!mail.configured) sent = { error: 'Falta configurar el correo (Resend). Copia el enlace y mándalo tú.' };
          else {
            try {
              await mail.send({ to, subject: `${user.name} te invita a TicoVibes`,
                text: `¡Hola!\n\n${user.name} te invitó a TicoVibes, el cine y la música de la familia.\n\nPara hacer tu cuenta abre este enlace:\n${link}\n\n` +
                  `El enlace vence el ${new Date(inv.expires).toLocaleDateString('es-CR')}.\n\nTicoVibes`,
                html: `<p>¡Hola!</p><p>${escapeHtml(user.name)} te invitó a TicoVibes, el cine y la música de la familia.</p>` +
                  `<p><a href="${escapeHtml(link)}" style="display:inline-block;padding:12px 20px;background:#ce1126;color:#fff;text-decoration:none;border-radius:6px">Hacer mi cuenta</a></p>` +
                  `<p>O copia este enlace: ${escapeHtml(link)}</p><p>El enlace vence el ${new Date(inv.expires).toLocaleDateString('es-CR')}.</p>` });
              invitaciones.markSent(inv.id, to);
              sent = { ok: true, to };
            } catch (err) { sent = { error: `No se pudo mandar el correo: ${err.message}` }; }
          }
        }
        control.note('invitación creada', { userId: user.id, who: user.name, detail: `${inv.note || 'sin nota'} · vence ${new Date(inv.expires).toLocaleDateString('es-CR')}` });
        return sendJSON(res, 201, { ...inv, link, sent });
      } catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
    }
    sx = /^\/api\/admin\/invitaciones\/([a-f0-9]{12})(\/anular)?$/.exec(p);
    if (sx && sx[2] && req.method === 'POST') return sendJSON(res, invitaciones.revoke(sx[1]) ? 200 : 404, { ok: true });
    if (sx && !sx[2] && req.method === 'DELETE') return sendJSON(res, invitaciones.remove(sx[1]) ? 200 : 404, { ok: true });

    // ----- Duplicados (solo informa; nunca borra) -----
    if (p === '/api/admin/duplicados' && req.method === 'GET') {
      return sendJSON(res, 200, findDuplicates(library, { fingerprintOf: (it) => {
        const r = audioAnalysis.result(it);
        return r && r.acoustid && r.acoustid.recordingId && ['ok', 'envivo', 'otra'].includes(r.acoustid.status) ? r.acoustid.recordingId : null;
      } }));
    }

    // ----- Señales para la casa inteligente -----
    if (p === '/api/admin/casa' && req.method === 'GET') {
      return sendJSON(res, 200, { hooks: casa.publicHooks(), users: users.list().map((u) => ({ id: u.id, name: u.name })) });
    }
    if (p === '/api/admin/casa' && req.method === 'POST') {
      try {
        const h = casa.add(await readBody(req));
        control.note('señal para la casa', { userId: user.id, who: user.name, detail: `nueva: ${h.name}` });
        return sendJSON(res, 201, h);
      } catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
    }
    sx = /^\/api\/admin\/casa\/([a-f0-9]{12})(\/prueba)?$/.exec(p);
    if (sx && sx[2] && req.method === 'POST') {
      const r = await casa.test(sx[1], user);
      return r ? sendJSON(res, 200, r) : sendJSON(res, 404, { error: 'Esa señal ya no existe' });
    }
    if (sx && !sx[2] && req.method === 'PUT') {
      try {
        const h = casa.update(sx[1], await readBody(req));
        return h ? sendJSON(res, 200, h) : sendJSON(res, 404, { error: 'Esa señal ya no existe' });
      } catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
    }
    if (sx && !sx[2] && req.method === 'DELETE') return sendJSON(res, casa.remove(sx[1]) ? 200 : 404, { ok: true });

    // ----- Sugerencias de limpieza y «Se va pronto» (nunca borra) -----
    if (p === '/api/admin/limpieza' && req.method === 'GET') return sendJSON(res, 200, limpieza.report(library, limpiezaCtx()));
    if (p === '/api/admin/limpieza' && req.method === 'PUT') {
      try { limpieza.saveRules(await readBody(req)); return sendJSON(res, 200, limpieza.report(library, limpiezaCtx())); }
      catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
    }
    if (p === '/api/admin/limpieza/marcar' && req.method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      const n = limpieza.mark(Array.isArray(body.ids) ? body.ids.slice(0, 500) : [], library, limpiezaCtx(), user.name);
      if (n) control.note('se va pronto', { userId: user.id, who: user.name, detail: `${n} título(s) marcados` });
      return sendJSON(res, 200, { ...limpieza.report(library, limpiezaCtx()), count: n });
    }
    if (p === '/api/admin/limpieza/quitar' && req.method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      const id = String(body.id || '');
      const t = library.items.get(id) || library.shows.get(id);
      limpieza.unmark(id, { keep: !!body.keep, title: t ? (t.name || t.title || '') : '' });
      return sendJSON(res, 200, limpieza.report(library, limpiezaCtx()));
    }
    sx = /^\/api\/admin\/limpieza\/guardadas\/([a-f0-9]{12,16})$/.exec(p);
    if (sx && req.method === 'DELETE') { limpieza.unkeep(sx[1]); return sendJSON(res, 200, limpieza.report(library, limpiezaCtx())); }

    // ----- Revisión nocturna de archivos dañados -----
    if (p === '/api/admin/revision' && req.method === 'GET') return sendJSON(res, 200, revision.report(library));
    if (p === '/api/admin/revision' && req.method === 'PUT') {
      try { revision.saveSettings(await readBody(req)); return sendJSON(res, 200, revision.report(library)); }
      catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
    }
    if (p === '/api/admin/revision/ahora' && req.method === 'POST') {
      if (!deps.ffmpegAvailable) return sendJSON(res, 415, { error: 'Esto necesita ffmpeg instalado en el servidor' });
      if (!revision.status.running) revision.run(library, { force: true }).catch((err) => console.error('[revisión]', err.message));
      return sendJSON(res, 202, revision.report(library));
    }
    sx = /^\/api\/admin\/revision\/([a-f0-9]{16})\/otra-vez$/.exec(p);
    if (sx && req.method === 'POST') { revision.forget(sx[1]); return sendJSON(res, 200, revision.report(library)); }

    // ----- Permisos por biblioteca -----
    if (p === '/api/admin/permisos' && req.method === 'GET') {
      return sendJSON(res, 200, { libraries: libStore.get('list').map((l) => ({ id: l.id, name: l.name, type: l.type, typeLabel: TYPE_LABELS[l.type] || l.type })),
        users: users.list().map((u) => ({ id: u.id, name: u.name, isAdmin: !!u.admin, kids: u.kids || 0, libs: Array.isArray(u.libs) ? u.libs : null })) });
    }
    sx = /^\/api\/admin\/permisos\/([a-f0-9]{12})$/.exec(p);
    if (sx && req.method === 'PUT') {
      const target = users.get(sx[1]);
      if (!target) return sendJSON(res, 404, { error: 'No existe ese usuario' });
      if (target.admin) return sendJSON(res, 400, { error: 'El administrador siempre ve todas las bibliotecas' });
      try {
        const body = await readBody(req);
        const libs = permisos.cleanLibs(body.libs, libStore.get('list'));
        const u = users.update(target.id, { libs });
        const names = libs ? libStore.get('list').filter((l) => libs.includes(l.id)).map((l) => l.name).join(', ') || 'ninguna' : 'todas';
        control.note('permisos', { userId: user.id, who: user.name, detail: `${target.name}: ${names}` });
        return sendJSON(res, 200, { id: u.id, libs: Array.isArray(u.libs) ? u.libs : null });
      } catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
    }
    // Quitarle a alguien la verificación en dos pasos y sus llaves (por ejemplo, si perdió el celular).
    sx = /^\/api\/admin\/users\/([a-f0-9]{12})\/seguridad$/.exec(p);
    if (sx && req.method === 'DELETE') {
      const target = users.get(sx[1]);
      if (!target) return sendJSON(res, 404, { error: 'No existe ese usuario' });
      dosPasos.disable(target);
      dosPasos.save(users.get(target.id), { passkeys: undefined });
      control.note('dos pasos quitados', { userId: user.id, who: user.name, detail: target.name });
      return sendJSON(res, 200, users.private(users.get(target.id)));
    }
    return SIGUE;
  };
};
