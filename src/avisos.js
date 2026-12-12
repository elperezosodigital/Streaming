// Avisos al celular: «ya llegó lo que pediste» y «episodio nuevo de una serie que sigues».
//
// Cada aviso se guarda en el buzón de su usuario (data/avisos.json, los últimos 50) y:
//  - iPhone: se manda al momento por Apple (APNs) con la llave .p8 que el administrador pega en
//    ⚙ Bibliotecas → «Avisos al iPhone» (se guarda en data/apns.json, nunca en el repositorio).
//  - Android: la app pregunta por el buzón cada ~15 minutos (GET /api/me/avisos?since=…) y muestra lo
//    nuevo como notificación. No necesita cuenta de Google ni Firebase.
// Cada usuario puede apagar los avisos de pedidos o los de episodios en su perfil.
'use strict';

const path = require('path');
const http2 = require('http2');
const crypto = require('crypto');
const { JsonStore } = require('./store');

const MAX_INBOX = 50;
const MAX_DEVICES = 10;
// Si un escaneo trae más episodios «nuevos» que esto, casi seguro es un disco que se volvió a conectar
// (o la primera vez que se ve una biblioteca): se anotan sin avisar.
const MAX_EPISODES_PER_SCAN = 150;
const APPLE = { production: 'https://api.push.apple.com', sandbox: 'https://api.sandbox.push.apple.com' };

const b64url = (s) => Buffer.from(s).toString('base64url');
const err = (status, message) => Object.assign(new Error(message), { status });

function requestText(r) {
  const t = r.title ? `«${r.title}»` : '';
  switch (r.kind) {
    case 'cancion': return `${t || 'La canción'}${r.artist ? ` de ${r.artist}` : ''} ya está en TicoVibes.`;
    case 'album': return `El álbum ${t}${r.artist ? ` de ${r.artist}` : ''} ya está en TicoVibes.`;
    case 'artista': return `Ya hay música nueva de ${r.artist || r.title}.`;
    case 'pelicula': return `La película ${t}${r.year ? ` (${r.year})` : ''} ya está para ver.`;
    case 'serie': return `La serie ${t} ya está para ver.`;
    default: return `${t || 'Lo que pediste'} ya está en TicoVibes.`;
  }
}

function episodeText(eps) {
  const sorted = [...eps].sort((a, b) => (a.season - b.season) || ((a.episode || 0) - (b.episode || 0)));
  if (sorted.length === 1) {
    const e = sorted[0];
    const code = e.episode != null ? `T${e.season} · E${e.episode}` : `Temporada ${e.season}`;
    const name = e.title && !/^Episodio \d/.test(e.title) ? ` «${e.title}»` : '';
    return `${code}${name} ya está para ver.`;
  }
  const seasons = [...new Set(sorted.map((e) => e.season))];
  return `Llegaron ${sorted.length} episodios nuevos (${seasons.length === 1 ? `temporada ${seasons[0]}` : `temporadas ${seasons.join(', ')}`}).`;
}

class Avisos {
  constructor({ dataDir, apnsHost = process.env.APNS_HOST || null, log } = {}) {
    this.store = new JsonStore(path.join(dataDir, 'avisos.json'));
    this.apns = new JsonStore(path.join(dataDir, 'apns.json'));
    this.apnsHost = apnsHost; // solo para las pruebas (un Apple falso)
    this.jwt = null;
    this.log = log || ((m) => console.log(`[avisos] ${m}`));
    this.sending = new Set(); // envíos en curso (las pruebas esperan a que terminen)
  }

  // ---------- Llave de Apple (solo el administrador) ----------
  get apnsConfig() { const a = this.apns.all(); return { keyId: a.keyId || '', teamId: a.teamId || '', key: a.key || '', topic: a.topic || '' }; }
  get apnsConfigured() { const c = this.apnsConfig; return !!(c.keyId && c.teamId && c.key && c.topic); }

  apnsSettings() {
    const c = this.apnsConfig;
    const devices = Object.values(this.store.get('devices') || {}).flat().filter((d) => d.platform === 'ios').length;
    return { configured: this.apnsConfigured, keySaved: !!c.key, keyId: c.keyId, teamId: c.teamId, topic: c.topic,
      iphones: devices, lastError: this.store.get('apnsError') || null };
  }

  saveApns({ keyId, teamId, key, topic } = {}) {
    const k = String(keyId || '').trim().toUpperCase();
    const t = String(teamId || '').trim().toUpperCase();
    const tp = String(topic || '').trim();
    if (!/^[A-Z0-9]{10}$/.test(k)) throw err(400, 'El Key ID son 10 letras y números');
    if (!/^[A-Z0-9]{10}$/.test(t)) throw err(400, 'El Team ID son 10 letras y números');
    if (!/^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(tp)) throw err(400, 'El identificador de la app es algo como com.elperezosodigital.ticovibes.app');
    const pem = String(key || '').trim() || this.apnsConfig.key;
    if (!pem) throw err(400, 'Pega el contenido de la llave .p8');
    try { crypto.createPrivateKey(pem); } catch { throw err(400, 'La llave .p8 no es válida'); }
    this.apns.set('keyId', k); this.apns.set('teamId', t); this.apns.set('topic', tp); this.apns.set('key', pem);
    this.apns.saveNow();
    this.jwt = null;
    this.store.delete('apnsError');
    return this.apnsSettings();
  }

  // Token para Apple: se firma con la llave .p8 y se reusa 50 minutos (Apple pide no cambiarlo más de una vez cada 20).
  apnsToken() {
    if (this.jwt && Date.now() - this.jwt.at < 50 * 60000) return this.jwt.value;
    const c = this.apnsConfig;
    const head = b64url(JSON.stringify({ alg: 'ES256', kid: c.keyId }));
    const claims = b64url(JSON.stringify({ iss: c.teamId, iat: Math.floor(Date.now() / 1000) }));
    const sig = crypto.sign('sha256', Buffer.from(`${head}.${claims}`), { key: c.key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
    this.jwt = { at: Date.now(), value: `${head}.${claims}.${sig}` };
    return this.jwt.value;
  }

  // ---------- Aparatos ----------
  devices(userId) { return (this.store.get('devices') || {})[userId] || []; }

  register(userId, { token, platform = 'ios', env = 'production', name = '' } = {}) {
    const tok = String(token || '').trim();
    if (platform !== 'ios') throw err(400, 'Por ahora solo el iPhone se registra (Android pregunta solo)');
    if (!/^[a-fA-F0-9]{32,200}$/.test(tok)) throw err(400, 'Token de aviso no válido');
    const all = { ...(this.store.get('devices') || {}) };
    // El mismo teléfono pudo ser de otra persona (cambió de usuario): queda solo con quien lo registra ahora.
    for (const uid of Object.keys(all)) all[uid] = all[uid].filter((d) => d.token !== tok);
    const dev = { token: tok, platform, env: env === 'sandbox' ? 'sandbox' : 'production', name: String(name).slice(0, 60), at: Date.now() };
    all[userId] = [dev, ...(all[userId] || [])].slice(0, MAX_DEVICES);
    this.store.set('devices', all);
    return { ok: true, devices: all[userId].length };
  }

  unregister(token) {
    const all = { ...(this.store.get('devices') || {}) };
    for (const uid of Object.keys(all)) all[uid] = all[uid].filter((d) => d.token !== token);
    this.store.set('devices', all);
  }

  forgetUser(userId) {
    for (const key of ['devices', 'inbox', 'prefs']) {
      const all = { ...(this.store.get(key) || {}) };
      delete all[userId];
      this.store.set(key, all);
    }
  }

  // ---------- Qué quiere recibir cada quien ----------
  prefs(userId) { return { pedidos: true, episodios: true, ...((this.store.get('prefs') || {})[userId] || {}) }; }

  setPrefs(userId, body = {}) {
    const next = this.prefs(userId);
    for (const k of ['pedidos', 'episodios']) if (typeof body[k] === 'boolean') next[k] = body[k];
    this.store.set('prefs', { ...(this.store.get('prefs') || {}), [userId]: next });
    return next;
  }

  // ---------- Buzón ----------
  inbox(userId, since = 0) {
    const list = (this.store.get('inbox') || {})[userId] || [];
    return list.filter((a) => a.at > since);
  }

  // Guarda el aviso y lo manda a los iPhone de esa persona. Devuelve el aviso (o null si lo tiene apagado).
  notify(userId, { kind, title, body, target = null }, { force = false } = {}) {
    const pref = kind === 'pedido' ? 'pedidos' : kind === 'episodio' ? 'episodios' : null;
    if (!force && pref && this.prefs(userId)[pref] === false) return null;
    const last = this.inbox(userId).reduce((m, a) => Math.max(m, a.at), 0);
    const aviso = { id: crypto.randomBytes(6).toString('hex'), at: Math.max(Date.now(), last + 1), kind, title, body, target };
    const all = { ...(this.store.get('inbox') || {}) };
    all[userId] = [aviso, ...(all[userId] || [])].slice(0, MAX_INBOX);
    this.store.set('inbox', all);
    if (this.apnsConfigured) {
      for (const dev of this.devices(userId).filter((d) => d.platform === 'ios')) {
        const job = this.sendApple(dev, aviso).catch((e) => this.log(`No se pudo mandar a Apple: ${e.message}`)).finally(() => this.sending.delete(job));
        this.sending.add(job);
      }
    }
    return aviso;
  }

  async flush() { while (this.sending.size) await Promise.all([...this.sending]); }

  async sendApple(dev, aviso, retried = false) {
    const c = this.apnsConfig;
    const payload = JSON.stringify({
      aps: { alert: { title: aviso.title, body: aviso.body }, sound: 'default', 'thread-id': aviso.kind },
      aviso: { id: aviso.id, kind: aviso.kind, target: aviso.target },
    });
    const host = this.apnsHost || APPLE[dev.env] || APPLE.production;
    const { status, body } = await h2post(host, `/3/device/${dev.token}`, {
      authorization: `bearer ${this.apnsToken()}`,
      'apns-topic': c.topic,
      'apns-push-type': 'alert',
      'apns-priority': '10',
      'apns-expiration': String(Math.floor(Date.now() / 1000) + 2 * 86400),
      'apns-collapse-id': aviso.id,
    }, payload);
    if (status === 200) { this.store.delete('apnsError'); return true; }
    let reason = '';
    try { reason = JSON.parse(body).reason || ''; } catch { /* sin cuerpo */ }
    // Una app compilada desde Xcode usa el Apple de pruebas y una de TestFlight el normal: se prueba el otro.
    if (reason === 'BadDeviceToken' && !retried && !this.apnsHost) {
      const other = { ...dev, env: dev.env === 'sandbox' ? 'production' : 'sandbox' };
      const ok = await this.sendApple(other, aviso, true).catch(() => false);
      if (ok) { this.register(this.ownerOf(dev.token), other); return true; }
    }
    if (status === 410 || reason === 'BadDeviceToken' || reason === 'Unregistered' || reason === 'DeviceTokenNotForTopic') {
      if (!retried) { this.unregister(dev.token); this.log(`Se olvidó un iPhone (${reason || status})`); }
      return false;
    }
    if (status === 403) this.jwt = null; // la llave o el token vencieron: se firma otro la próxima vez
    if (!retried) this.store.set('apnsError', { at: Date.now(), status, reason: reason || `HTTP ${status}` });
    throw new Error(`Apple contestó ${status} ${reason}`);
  }

  ownerOf(token) {
    const all = this.store.get('devices') || {};
    return Object.keys(all).find((uid) => all[uid].some((d) => d.token === token));
  }

  // ---------- Lo que dispara avisos ----------

  // Pedidos que pasaron a «Agregado» (solos o a mano por el administrador).
  requestsArrived(list = []) {
    const out = [];
    for (const r of list) {
      if (!r || !r.userId) continue;
      const a = this.notify(r.userId, { kind: 'pedido', title: 'Ya llegó lo que pediste', body: requestText(r), target: { request: r.id } });
      if (a) out.push(a);
    }
    return out;
  }

  // Después de cada escaneo: episodios que no se habían visto nunca, avisados a quien sigue esa serie.
  // Seguir una serie = haber visto algún episodio o haberle dado «me gusta».
  checkEpisodes({ library, users = [], progressFor = () => ({}), ratingsFor = () => ({}), canSee = () => true }) {
    if (!library || !library.scannedAt || library.scanning) return [];
    const known = new Set(this.store.get('episodes') || []);
    const seeded = !!this.store.get('episodesSeeded');
    const fresh = new Map(); // showId -> [episodios]
    let count = 0;
    for (const it of library.items.values()) {
      if (it.category !== 'show' || !it.showId) continue;
      // Por serie, temporada y número (no por archivo): si se renombra o se mueve el archivo no es «nuevo».
      const key = `${it.showId}:${it.season}:${it.episode != null ? it.episode : it.id}`;
      if (known.has(key)) continue;
      known.add(key);
      count++;
      if (!fresh.has(it.showId)) fresh.set(it.showId, []);
      fresh.get(it.showId).push(it);
    }
    if (!count) return [];
    this.store.set('episodes', [...known]);
    this.store.set('episodesSeeded', true);
    if (!seeded) { this.log(`Primera vez: ${count} episodios anotados sin avisar`); return []; }
    if (count > MAX_EPISODES_PER_SCAN) { this.log(`${count} episodios nuevos de golpe (¿disco reconectado?): anotados sin avisar`); return []; }

    const sent = [];
    for (const user of users) {
      const followed = new Set();
      for (const id of Object.keys(progressFor(user.id) || {})) {
        const it = library.items.get(id);
        if (it && it.showId) followed.add(it.showId);
      }
      for (const [id, v] of Object.entries(ratingsFor(user.id) || {})) if (v > 0) followed.add(id);
      for (const [showId, eps] of fresh) {
        if (!followed.has(showId)) continue;
        const show = library.shows.get(showId);
        if (!show || !canSee(user, show)) continue;
        const a = this.notify(user.id, { kind: 'episodio', title: show.name, body: episodeText(eps),
          target: { show: showId, item: eps.length === 1 ? eps[0].id : null } });
        if (a) sent.push({ userId: user.id, ...a });
      }
    }
    if (sent.length) this.log(`${sent.length} avisos de episodios nuevos`);
    return sent;
  }
}

// POST por HTTP/2 (Apple solo habla HTTP/2). Sin dependencias.
function h2post(origin, pathName, headers, body) {
  return new Promise((resolve, reject) => {
    const client = http2.connect(origin);
    const done = (fn, v) => { client.close(); fn(v); };
    client.on('error', (e) => done(reject, e));
    client.setTimeout(15000, () => { client.destroy(); reject(new Error('Apple no contestó')); });
    const req = client.request({ ':method': 'POST', ':path': pathName, 'content-type': 'application/json', ...headers });
    let status = 0;
    let text = '';
    req.setEncoding('utf8');
    req.on('response', (h) => { status = h[':status']; });
    req.on('data', (c) => { text += c; });
    req.on('end', () => done(resolve, { status, body: text }));
    req.on('error', (e) => done(reject, e));
    req.end(body);
  });
}

module.exports = { Avisos, requestText, episodeText, MAX_EPISODES_PER_SCAN };
