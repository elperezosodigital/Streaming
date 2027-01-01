// Mi perfil, amigos, fotos de perfil y administración de usuarios.
// Parte de src/server.js: recibe sus servicios al crearse y los datos de cada pedido en cada llamada.
'use strict';

const { readBody } = require('./http-body');
const { alexaModel } = require('./alexa-modelo');
const fs = require('fs');
const path = require('path');
const { SIGUE } = require('./rutas-comun');

module.exports = function crearRutasUsuarios(deps) {
  const {
    sendJSON, friendsOf, users, newAlexaCode, alexaLinksOf, config, alexaLinks, tokenOf, noteForgot, mail, amigos,
    library, control, readRaw, meta, escuchas, musica, casa, requests, avisos, boletin,
  } = deps;
  // Cambian mientras el servidor corre: se leen de deps en cada pedido (voiceLog).
  return async function rutasUsuarios(req, res, url, { p, user, publicMode }) {
    if (p === '/api/me/alexa') {
      if (req.method === 'POST') return sendJSON(res, 200, { code: newAlexaCode(user.id), expiresIn: 600, linked: alexaLinksOf(user.id).length });
      if (req.method === 'DELETE') { for (const k of alexaLinksOf(user.id)) alexaLinks.delete(k); return sendJSON(res, 200, { linked: 0 }); }
      if (req.method === 'GET') return sendJSON(res, 200, { linked: alexaLinksOf(user.id).length, enabled: !!config.voiceToken });
    }
    // Completar la cuenta (la ventana que sale al entrar): poner el correo que falta y, si no tiene, un PIN.
    // Solo sirve mientras falte algo: para cambiar un correo o un PIN que ya existen se usa PUT /api/me.
    if (p === '/api/me/completar' && req.method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      const info = users.private(user);
      if (!info.needsEmail && !info.needsPin) return sendJSON(res, 200, info);
      const changes = {};
      if (info.needsEmail) {
        const v = users.validateEmail(body.email, user.id);
        if (v.error || !v.email) return sendJSON(res, 400, { error: v.error || 'Escribe tu correo electrónico' });
        changes.email = v.email;
      }
      if (info.needsPin) {
        // Por internet no se entra sin PIN, así que esto solo pasa en casa o por Tailscale.
        if (publicMode) return sendJSON(res, 403, { error: 'Para ponerle PIN a tu perfil, entra desde la casa o por Tailscale' });
        const pin = String(body.pin ?? '');
        if (!/^\d+$/.test(pin)) return sendJSON(res, 400, { error: 'Escribe un PIN (solo números)' });
        changes.password = pin;
        changes.keepToken = tokenOf(req, url);
      }
      try { return sendJSON(res, 200, users.private(users.update(user.id, changes))); }
      catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
    }
    if (p === '/api/me' && req.method === 'PUT') {
      const body = await readBody(req);
      const changes = {};
      if (body.theme != null) changes.theme = body.theme;
      if (body.video && typeof body.video === 'object') changes.video = body.video;
      // El correo sirve para recuperar la contraseña: cambiarlo pide lo mismo que cambiar el PIN.
      const emailChanged = body.email !== undefined &&
        (users.validateEmail(body.email, user.id).email ?? String(body.email)) !== (user.email || '');
      if (emailChanged) {
        if (publicMode && !user.hash) {
          return sendJSON(res, 403, { error: 'Para poner tu correo, entra desde la casa o por Tailscale' });
        }
        if (user.hash && body.pin === undefined && body.password === undefined &&
            !users.checkCredentials(user.name, body.currentPin ?? body.currentPassword ?? '')) {
          return sendJSON(res, 403, { error: 'Para cambiar el correo escribe tu contraseña actual' });
        }
        changes.email = body.email;
      }
      if (body.pin !== undefined || body.password !== undefined) {
        // Un perfil sin PIN no puede ponerse uno desde internet: así nadie de afuera deja a su dueño sin entrar.
        if (publicMode && !user.hash) {
          return sendJSON(res, 403, { error: 'Para ponerle PIN a tu perfil, entra desde la casa o por Tailscale' });
        }
        // Cambiar el propio PIN pide el actual (si tiene).
        if (user.hash && !users.checkCredentials(user.name, body.currentPin ?? body.currentPassword ?? '')) {
          return sendJSON(res, 403, { error: 'El PIN actual no es correcto' });
        }
        changes.password = body.pin ?? body.password;
        changes.keepToken = tokenOf(req, url);
      }
      try { return sendJSON(res, 200, users.private(users.update(user.id, changes))); }
      catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
    }

    // ----- Amigos -----
    // Cada quien solo ve lo de sus amigos. Se agrega por correo; la otra persona acepta o rechaza.
    if (p === '/api/me/friends' && req.method === 'GET') return sendJSON(res, 200, friendsOf(user));
    if (p === '/api/me/friends' && req.method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      const v = users.validateEmail(body.email, user.id);
      const email = String(body.email || '').trim().toLowerCase();
      if (!email || (v.error && !users.findByEmail(email))) return sendJSON(res, 400, { error: v.error || 'Escribe el correo de tu amigo' });
      if (email === user.email) return sendJSON(res, 400, { error: 'Ese es tu propio correo' });
      if (!noteForgot(`amigo:${user.id}`, 20, 3600000)) return sendJSON(res, 429, { error: 'Demasiadas solicitudes. Espera un rato.' });
      const other = users.findByEmail(email);
      let result = 'enviada';
      // Si el correo no es de nadie se responde igual: así no se puede averiguar quién usa TicoVibes.
      if (other && other.id !== user.id) {
        try { result = amigos.request(user.id, other.id, email); } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
        if (result === 'enviada' && mail.configured) {
          mail.send({
            to: other.email,
            subject: `${user.name} quiere ser tu amigo en TicoVibes`,
            text: `Hola, ${other.name}:\n\n${user.name} te mandó una solicitud de amistad en TicoVibes. Si la aceptas, cada uno podrá ver ` +
              'las playlists compartidas, lo que escucha y lo que ve el otro.\n\nPara responder, abre TicoVibes y ve a Perfil → Amigos.\n\nTicoVibes',
          }).catch((err) => console.error('[correo]', err.message));
        }
      }
      return sendJSON(res, 200, { ...friendsOf(user), result: result === 'amigos' ? 'amigos' : 'enviada',
        message: result === 'amigos' ? 'Ya son amigos.' : 'Si ese correo es de alguien en TicoVibes, le llegó tu solicitud.' });
    }
    let fm = /^\/api\/me\/friends\/requests\/([a-f0-9]{12})(\/accept)?$/.exec(p);
    if (fm && req.method === 'POST' && fm[2]) {
      try { amigos.accept(user.id, fm[1]); return sendJSON(res, 200, friendsOf(user)); } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
    }
    if (fm && req.method === 'DELETE' && !fm[2]) {
      try { amigos.dropRequest(user.id, fm[1]); return sendJSON(res, 200, friendsOf(user)); } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
    }
    fm = /^\/api\/me\/friends\/([a-f0-9]{12})$/.exec(p);
    if (fm && req.method === 'DELETE') {
      try { amigos.unfriend(user.id, fm[1]); return sendJSON(res, 200, friendsOf(user)); } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
    }

    // ----- Administración de usuarios -----
    if (p === '/api/admin/voz' && req.method === 'GET') return sendJSON(res, 200, deps.voiceLog.slice(-100).reverse());
    if (p === '/api/admin/alexa-modelo' && req.method === 'GET') {
      const idioma = /^es-(US|MX|ES)$/.test(url.searchParams.get('idioma') || '') ? url.searchParams.get('idioma') : 'es-US';
      let model;
      try { model = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'alexa', 'modelos', `${idioma}.json`), 'utf8')); } catch {
        return sendJSON(res, 404, { error: 'No encontré alexa/modelos en la instalación' });
      }
      const out = alexaModel(model, library.items.values());
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="tico-vibes-${idioma}.json"` });
      return res.end(JSON.stringify(out, null, 2));
    }
    if (p === '/api/admin/users' && req.method === 'GET') return sendJSON(res, 200, users.list().map((u) => users.private(u)));
    if (p === '/api/admin/users' && req.method === 'POST') {
      const body = await readBody(req);
      try {
        const created = users.create({ name: body.name, password: body.pin || body.password, admin: !!body.isAdmin, theme: body.theme, email: body.email, kids: body.kids });
        control.note('usuario creado', { userId: user.id, who: user.name, detail: created.name });
        return sendJSON(res, 201, users.private(created));
      } catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
    }
    // ----- Foto de perfil: la propia, o la de cualquiera si eres administrador -----
    const pa = p === '/api/me/avatar' ? user.id : (/^\/api\/admin\/users\/([a-f0-9]{12})\/avatar$/.exec(p) || [])[1];
    if (pa && (req.method === 'PUT' || req.method === 'POST')) {
      try { return sendJSON(res, 200, users.public(users.setAvatar(pa, await readRaw(req, 5 * 1024 * 1024)))); } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
    }
    if (pa && req.method === 'DELETE') {
      try { return sendJSON(res, 200, users.public(users.removeAvatar(pa))); } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
    }
    let mu = /^\/api\/admin\/users\/([a-f0-9]{12})$/.exec(p);
    if (mu && req.method === 'PUT') {
      const body = await readBody(req);
      const changes = {};
      if (body.name != null) changes.name = body.name;
      if (body.theme != null) changes.theme = body.theme;
      if (body.isAdmin != null) changes.admin = body.isAdmin;
      if (body.pin !== undefined) changes.password = body.pin;
      if (body.email !== undefined) changes.email = body.email;
      if (body.kids !== undefined) changes.kids = body.kids;
      try { return sendJSON(res, 200, users.private(users.update(mu[1], changes))); }
      catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
    }
    if (mu && req.method === 'DELETE') {
      if (mu[1] === user.id) return sendJSON(res, 400, { error: 'No puedes borrar tu propio usuario' });
      try { users.remove(mu[1]); meta.progress.delete(`u:${mu[1]}`); escuchas.forget(mu[1]); musica.forget(mu[1]); casa.forgetUser(mu[1]); requests.removeUser(mu[1]); avisos.forgetUser(mu[1]); amigos.forgetUser(mu[1]); control.forgetUser(mu[1]); boletin.setOff(mu[1], false);
        control.note('usuario borrado', { userId: user.id, who: user.name, detail: mu[1] }); return sendJSON(res, 200, { ok: true }); }
      catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
    }
    return SIGUE;
  };
};
