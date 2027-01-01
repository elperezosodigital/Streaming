// Lo que funciona sin haber entrado: crear el primer usuario, entrar, recuperar la contraseña, invitaciones, llaves, códigos de tele y la página.
// Parte de src/server.js: recibe sus servicios al crearse y los datos de cada pedido en cada llamada.
'use strict';

const { readBody } = require('./http-body');
const fs = require('fs');
const { isRemote } = require('./control');
const { hostOf } = require('./dospasos');
const path = require('path');

module.exports = function crearRutasAcceso(deps) {
  const {
    serveStatic, users, config, lanUrls, sendJSON, meta, loginResponse, tokenOf, amigos, clientKey, isLocked,
    profileKey, dosPasos, deviceName, loginFails, control, noteLoginFail, PROFILE_MAX_FAILS, mail, noteForgot,
    resetBase, escapeHtml, invitaciones, avisos, androidApp, sessionCookie, isLoopback, activity, maintenance,
    BOOT_ID, tvCodes, LATEST_APK, streamFile, ANDROID_DIR,
  } = deps;
  return async function handlePublic(req, res, url, publicMode = false) {
    const p = url.pathname;
    if (p === '/api/setup' && req.method === 'GET') {
      // Las apps guardan estas direcciones y se cambian solas: casa -> Tailscale (todo) -> internet (solo música).
      const info = { needsSetup: users.needsSetup };
      // Ya no hay "¿Quién está viendo?" (ni en casa): cada quien entra con su correo y su PIN,
      // así nadie ve qué otros usuarios existen. loginEmail: las apps nuevas piden "Correo" en vez de "Usuario".
      info.loginForm = true;
      info.loginEmail = true;
      if (!config.radio) info.radio = false;
      if (!config.tv) info.tv = false;
      if (config.publicUrl) info.publicUrl = config.publicUrl;
      if (config.privateUrl) info.privateUrl = config.privateUrl;
      const lan = lanUrls();
      if (lan.length) info.lanUrls = lan;
      return sendJSON(res, 200, info), true;
    }
    if (p === '/api/setup' && req.method === 'POST') {
      if (!users.needsSetup) return sendJSON(res, 409, { error: 'Ya hay usuarios creados' }), true;
      const body = await readBody(req);
      try {
        const admin = users.create({ name: body.name, password: body.pin || body.password, admin: true, theme: body.theme });
        meta.migrateProgress(admin.id);
        return loginResponse(res, req, admin, users.login(admin.id, body.pin || body.password, body.device)), true;
      } catch (err) {
        return sendJSON(res, err.status || 500, { error: err.message }), true;
      }
    }
    // La lista de usuarios ya no se le muestra a nadie (el administrador usa /api/admin/users).
    if (p === '/api/users' && req.method === 'GET') {
      return sendJSON(res, 404, { error: 'Entra con tu correo y tu PIN', loginForm: true }), true;
    }
    // La foto de perfil: la propia, la de los amigos, o cualquiera si es el administrador. Siempre con sesión.
    const av = /^\/api\/users\/([a-f0-9]{12})\/avatar$/.exec(p);
    if (av && req.method === 'GET') {
      const viewer = users.fromToken(tokenOf(req, url));
      if (!viewer || !(viewer.id === av[1] || viewer.admin || amigos.areFriends(viewer.id, av[1]))) {
        return sendJSON(res, 404, { error: 'Sin foto' }), true;
      }
      const found = users.avatarFile(av[1]);
      if (!found) return sendJSON(res, 404, { error: 'Sin foto' }), true;
      const data = fs.readFileSync(found.file);
      res.writeHead(200, { 'Content-Type': found.mime, 'Content-Length': data.length, 'Cache-Control': 'private, max-age=604800' });
      return res.end(data), true;
    }
    if (p === '/api/login' && req.method === 'POST') {
      const who = clientKey(req, publicMode);
      if (isLocked(who)) return sendJSON(res, 429, { error: 'Demasiados intentos. Espera unos minutos.' }), true;
      const body = await readBody(req);
      // Se entra con el correo (o el nombre de usuario, mientras la persona no tenga correo puesto).
      // userId queda solo para apps viejas que todavía muestran la lista de perfiles.
      const user = body.userId ? users.get(body.userId) : users.findByLogin(body.email ?? body.name);
      if (user && isLocked(profileKey(user.id))) {
        return sendJSON(res, 429, { error: 'Este perfil tuvo demasiados intentos. Espera unos minutos.' }), true;
      }
      // Desde internet (Cloudflare) solo entran perfiles con PIN: sin esto, cualquiera que abra la dirección
      // podría entrar al perfil de un familiar y hasta ponerle un PIN propio (auditoría n.º 1, hallazgo 1).
      if (user && publicMode && !user.hash) {
        return sendJSON(res, 403, { error: 'Este perfil necesita contraseña para entrar desde fuera de casa. Póntela desde la casa o por Tailscale.', needsPin: true }), true;
      }
      const pin = body.pin ?? body.password ?? '';
      // Verificación en dos pasos: solo desde fuera de casa (internet o Tailscale) y solo si la persona la encendió.
      // Si el PIN está bien pero falta el código, se pide (needsCode) sin contar como intento fallido.
      if (user && users.checkPin(user, pin) && dosPasos.required(user, isRemote(req, publicMode))) {
        const code = String(body.code ?? body.codigo ?? '').trim();
        if (!code) return sendJSON(res, 401, { error: 'Escribe el código de 6 números de tu app autenticadora', needsCode: true }), true;
        const ok = dosPasos.verify(user, code);
        if (!ok) {
          noteLoginFail(who);
          noteLoginFail(profileKey(user.id), PROFILE_MAX_FAILS);
          control.note('código incorrecto', { userId: user.id, who: user.name, ip: who, detail: publicMode ? 'por internet' : 'por Tailscale' });
          await new Promise((r) => setTimeout(r, 400));
          return sendJSON(res, 401, { error: 'Ese código no es correcto. Escribe el que sale ahora en tu app.', needsCode: true }), true;
        }
        if (ok === 'respaldo') control.note('código de respaldo usado', { userId: user.id, who: user.name, ip: who });
      }
      const token = user && users.login(user.id, pin, body.device || deviceName(req));
      if (!token) {
        noteLoginFail(who);
        if (user) noteLoginFail(profileKey(user.id), PROFILE_MAX_FAILS);
        control.note(isLocked(who) || (user && isLocked(profileKey(user.id))) ? 'bloqueo' : 'entrada fallida',
          { userId: user ? user.id : null, who: user ? user.name : String(body.email ?? body.name ?? '').slice(0, 60), ip: who, detail: publicMode ? 'por internet' : '' });
        await new Promise((r) => setTimeout(r, 400)); // frena intentos repetidos
        // Desde internet no se dice si el usuario existe: el mismo mensaje para nombre o contraseña.
        // Nunca se dice si el correo existe: el mismo mensaje para correo o PIN.
        return sendJSON(res, 401, { error: 'Correo o PIN incorrectos' }), true;
      }
      loginFails.delete(who);
      loginFails.delete(profileKey(user.id));
      control.note('entrada', { userId: user.id, who: user.name, ip: who, detail: String(body.device || deviceName(req)).slice(0, 60) });
      return loginResponse(res, req, user, token), true;
    }
    // ----- Recuperar la contraseña por correo (Resend) -----
    if (p === '/api/password/forgot' && req.method === 'POST') {
      if (!mail.configured) {
        return sendJSON(res, 503, { error: 'Este servidor todavía no puede mandar correos. Pídele al administrador que te cambie la contraseña.' }), true;
      }
      const who = clientKey(req, publicMode);
      if (!noteForgot(`ip:${who}`, 5, 3600000)) return sendJSON(res, 429, { error: 'Demasiados pedidos. Espera un rato.' }), true;
      const body = await readBody(req);
      const user = users.findForReset(body.user ?? body.name ?? body.email);
      // Siempre la misma respuesta: así no se puede averiguar qué usuarios o correos existen.
      const answer = { ok: true, message: 'Si el usuario existe y tiene un correo puesto, te mandamos un link. Revisa tu correo (y la carpeta de spam).' };
      if (user && user.email && noteForgot(`u:${user.id}`, 1, 2 * 60000)) {
        const link = `${resetBase()}/#/recuperar/${users.createReset(user.id)}`;
        mail.send({
          to: user.email,
          subject: 'Recupera tu contraseña de TicoVibes',
          text: `Hola, ${user.name}:\n\nPara poner una contraseña nueva en TicoVibes, abre este link:\n${link}\n\n` +
            'El link sirve una sola vez y vence en 30 minutos. Si no lo pediste, ignora este correo: tu contraseña no cambia.\n\nTicoVibes',
          html: `<p>Hola, ${escapeHtml(user.name)}:</p><p>Para poner una contraseña nueva en TicoVibes, toca este botón:</p>` +
            `<p><a href="${escapeHtml(link)}" style="display:inline-block;padding:12px 20px;background:#ce1126;color:#fff;text-decoration:none;border-radius:6px">Poner contraseña nueva</a></p>` +
            `<p>O copia este link: ${escapeHtml(link)}</p><p>El link sirve una sola vez y vence en 30 minutos. Si no lo pediste, ignora este correo: tu contraseña no cambia.</p>`,
        }).catch((err) => console.error('[correo]', err.message));
      }
      return sendJSON(res, 200, answer), true;
    }
    if (p === '/api/password/reset') {
      const who = clientKey(req, publicMode);
      if (isLocked(who)) return sendJSON(res, 429, { error: 'Demasiados intentos. Espera unos minutos.' }), true;
      const body = req.method === 'POST' ? await readBody(req) : {};
      const token = req.method === 'POST' ? body.token : url.searchParams.get('token');
      const user = users.resetUser(token);
      if (!user) {
        noteLoginFail(who);
        return sendJSON(res, 400, { error: 'El link venció o ya se usó. Pide otro.' }), true;
      }
      if (req.method === 'GET') return sendJSON(res, 200, { name: user.name, isAdmin: !!user.admin }), true;
      try {
        users.useReset(token, body.pin ?? body.password ?? '');
        loginFails.delete(profileKey(user.id));
        return sendJSON(res, 200, { ok: true, name: user.name }), true;
      } catch (err) { return sendJSON(res, err.status || 500, { error: err.message }), true; }
    }
    // ----- Invitación por enlace: la página de bienvenida pregunta y crea la cuenta -----
    if (p === '/api/invitacion' && (req.method === 'GET' || req.method === 'POST')) {
      const who = clientKey(req, publicMode);
      if (isLocked(who)) return sendJSON(res, 429, { error: 'Demasiados intentos. Espera unos minutos.' }), true;
      const body = req.method === 'POST' ? await readBody(req) : {};
      const token = req.method === 'POST' ? body.token : url.searchParams.get('token');
      const inv = invitaciones.find(token);
      if (!inv) {
        noteLoginFail(who);
        return sendJSON(res, 404, { error: 'Esta invitación venció o ya se usó. Pídele otra a quien te invitó.' }), true;
      }
      if (req.method === 'GET') return sendJSON(res, 200, { kids: inv.kids || 0, theme: inv.theme || '', expires: inv.expires, note: inv.note || '' }), true;
      try {
        const pinv = String(body.pin ?? '');
        if (!/^\d+$/.test(pinv)) return sendJSON(res, 400, { error: 'El PIN es solo de números' }), true;
        if (!inv.kids && !String(body.email || '').trim()) return sendJSON(res, 400, { error: 'Escribe tu correo: con él entras a TicoVibes' }), true;
        const created = users.create({ name: body.name, password: pinv, theme: inv.theme || body.theme, email: body.email, kids: inv.kids || 0 });
        invitaciones.use(token, created);
        control.note('invitación usada', { userId: created.id, who: created.name, ip: who });
        for (const a of users.list().filter((u) => u.admin)) {
          avisos.notify(a.id, { kind: 'admin', title: 'TicoVibes', body: `${created.name} entró con tu invitación` }, { force: true });
        }
        return loginResponse(res, req, created, users.startSession(created.id, body.device || deviceName(req))), true;
      } catch (err) { return sendJSON(res, err.status || 500, { error: err.message }), true; }
    }
    // Datos para la guía de bienvenida: dónde bajar la app y las direcciones para entrar (sin datos de nadie).
    if (p === '/api/bienvenida' && req.method === 'GET') {
      return sendJSON(res, 200, { lanUrls: lanUrls(), privateUrl: config.privateUrl || null, publicUrl: config.publicUrl || null,
        android: !!androidApp() }), true;
    }
    // ----- Entrar con una llave de acceso (passkey) -----
    if (p === '/api/llaves/opciones' && req.method === 'POST') {
      if (isLocked(clientKey(req, publicMode))) return sendJSON(res, 429, { error: 'Demasiados intentos. Espera unos minutos.' }), true;
      return sendJSON(res, 200, dosPasos.loginOptions(hostOf(req))), true;
    }
    if (p === '/api/llaves/entrar' && req.method === 'POST') {
      const who = clientKey(req, publicMode);
      if (isLocked(who)) return sendJSON(res, 429, { error: 'Demasiados intentos. Espera unos minutos.' }), true;
      const body = await readBody(req);
      try {
        const user = dosPasos.login(body);
        if (isLocked(profileKey(user.id))) return sendJSON(res, 429, { error: 'Este perfil tuvo demasiados intentos. Espera unos minutos.' }), true;
        loginFails.delete(who);
        control.note('entrada con llave', { userId: user.id, who: user.name, ip: who, detail: String(body.device || deviceName(req)).slice(0, 60) });
        return loginResponse(res, req, user, users.startSession(user.id, body.device || deviceName(req))), true;
      } catch (err) {
        noteLoginFail(who);
        return sendJSON(res, err.status || 401, { error: err.message }), true;
      }
    }
    if (p === '/api/logout' && req.method === 'POST') {
      const token = tokenOf(req, url);
      if (token) users.logout(token);
      res.setHeader('Set-Cookie', sessionCookie(null, req));
      return sendJSON(res, 200, { ok: true }), true;
    }
    // Estado para la actualización nocturna: solo desde la misma PC.
    if (p === '/api/status' && req.method === 'GET') {
      if (!isLoopback(req)) return sendJSON(res, 403, { error: 'Solo desde el servidor' }), true;
      return sendJSON(res, 200, { watching: activity.open, idleSeconds: Math.round((Date.now() - activity.last) / 1000) }), true;
    }
    // Actualización sin cortar a nadie: actualizar.ps1 avisa aquí antes de reiniciar. Los reproductores preguntan
    // /api/ping cada pocos segundos mientras ven algo; si hay aviso, pausan y esperan a que el servidor vuelva.
    if (p === '/api/maintenance' && req.method === 'POST') {
      if (!isLoopback(req)) return sendJSON(res, 403, { error: 'Solo desde el servidor' }), true;
      const body = await readBody(req).catch(() => ({}));
      const secs = Math.max(0, Math.min(900, Number(body.seconds ?? 180) || 0));
      maintenance.until = secs ? Date.now() + secs * 1000 : 0;
      if (secs) console.log(`[actualización] ${new Date().toLocaleString('es-CR')} aviso de pausa a los reproductores (${activity.open} abiertas)`);
      return sendJSON(res, 200, { ok: true, maintenance: secs > 0, watching: activity.open }), true;
    }
    if (p === '/api/ping' && (req.method === 'GET' || req.method === 'HEAD')) {
      res.setHeader('Cache-Control', 'no-store');
      return sendJSON(res, 200, { ok: true, boot: BOOT_ID, maintenance: maintenance.until > Date.now() }), true;
    }
    // App de Android/Fire TV: la versión más nueva publicada en data/apps/android/ (el servidor la baja de GitHub cada minuto).
    if (p === '/api/app/android' && req.method === 'GET') {
      const info = androidApp();
      return info ? sendJSON(res, 200, info) : sendJSON(res, 404, { error: 'No hay versión publicada' }), true;
    }
    // ----- «Entrar en una tele» con un código: la tele lo pide y pregunta si ya lo aprobaron -----
    // Solo en la casa o por Tailscale (desde internet no hay video, así que tampoco teles).
    if (p === '/api/tele/codigo' && req.method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      const r = tvCodes.create({ device: body.device || deviceName(req), ip: clientKey(req, publicMode) });
      return sendJSON(res, r.error ? 429 : 200, r), true;
    }
    if (p === '/api/tele/codigo/estado' && req.method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      const r = tvCodes.status(body.secret);
      if (r.status !== 'aprobado') return sendJSON(res, 200, r), true;
      const user = users.get(r.userId);
      if (!user) return sendJSON(res, 200, { status: 'vencido' }), true;
      control.note('entrada', { userId: user.id, who: user.name, ip: clientKey(req, publicMode), detail: 'con código en una tele' });
      res.setHeader('Set-Cookie', sessionCookie(r.token, req));
      return sendJSON(res, 200, { status: 'aprobado', token: r.token, user: users.private(user) }), true;
    }
    // Página de descarga de las apps y atajo corto para escribir en el control del Fire TV (app Downloader).
    if ((p === '/apps' || p === '/apps/') && req.method === 'GET') return serveStatic('/apps.html', res), true;
    // /tv (lo que se escribe en Downloader) va directo a la versión más nueva publicada en GitHub, así nunca
    // entrega una copia vieja si la del servidor no se pudo actualizar o si algo en el camino la guardó.
    if (p === '/tv' && (req.method === 'GET' || req.method === 'HEAD')) {
      res.writeHead(302, { Location: LATEST_APK, 'Cache-Control': 'no-store' });
      return res.end(), true;
    }
    if (p === '/app/android.apk' && (req.method === 'GET' || req.method === 'HEAD')) {
      const info = androidApp();
      if (!info) return sendJSON(res, 404, { error: 'No hay versión publicada' }), true;
      res.setHeader('Content-Disposition', 'attachment; filename="TicoVibes.apk"');
      return streamFile({ file: path.join(ANDROID_DIR, 'TicoVibes.apk'), size: info.size, mime: 'application/vnd.android.package-archive' }, req, res), true;
    }
    // La página y sus archivos (html, css, js, íconos) son públicos; los datos no.
    if (p === '/tele' && req.method === 'GET') { res.writeHead(302, { Location: '/tele/' + url.search }); res.end(); return true; }
    if ((req.method === 'GET' || req.method === 'HEAD') && !p.startsWith('/api/') && !p.startsWith('/stream/') && !p.startsWith('/art/') && !p.startsWith('/hls/') && !p.startsWith('/download/') && !p.startsWith('/radio/') && !p.startsWith('/tv/') && !p.startsWith('/karaoke/') && !p.startsWith('/trickplay/') && !p.startsWith('/trailer/') && !p.startsWith('/escena/') && !p.startsWith('/foto/') && !p.startsWith('/locutor/')) {
      serveStatic(p, res);
      return true;
    }
    return false;
  };
};
