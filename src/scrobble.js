// Enviar lo escuchado a Last.fm y a ListenBrainz («scrobbling», como Navidrome o Plex).
//
//  - Last.fm: el administrador pone en la web la clave de API y el secreto de Last.fm (se guardan en
//    data/scrobble.json, nunca en el repo). Cada persona conecta su cuenta: TicoVibes le da un enlace de
//    Last.fm, la persona dice que sí y vuelve a tocar «Ya lo autoricé».
//  - ListenBrainz: cada persona pega su token (lo da listenbrainz.org en su perfil).
//
// Cuándo se envía: el server ya sabe cuándo empieza cada canción (las apps avisan con /api/played). Primero va
// «sonando ahora»; si la canción sigue sonando la mitad (o 4 minutos), se envía como escuchada. Si la persona
// pasa a otra antes, no cuenta (igual que en Last.fm). Lo que no se pudo enviar (sin internet) se reintenta.
//
// Direcciones configurables para probar con servidores falsos:
//   LASTFM_API_URL (https://ws.audioscrobbler.com/2.0/), LASTFM_AUTH_URL (https://www.last.fm/api/auth/),
//   LISTENBRAINZ_URL (https://api.listenbrainz.org)
'use strict';

const path = require('path');
const crypto = require('crypto');
const { JsonStore } = require('./store');

const LASTFM_API = process.env.LASTFM_API_URL || 'https://ws.audioscrobbler.com/2.0/';
const LASTFM_AUTH = process.env.LASTFM_AUTH_URL || 'https://www.last.fm/api/auth/';
const LISTENBRAINZ = (process.env.LISTENBRAINZ_URL || 'https://api.listenbrainz.org').replace(/\/+$/, '');
const USER_AGENT = 'TicoVibes (servidor personal de musica)';
const MAX_QUEUE = 1000;
const err = (status, message) => Object.assign(new Error(message), { status });

// Firma de Last.fm: los parámetros ordenados, pegados nombre+valor, más el secreto, en MD5.
function lastfmSig(params, secret) {
  const text = Object.keys(params).filter((k) => k !== 'format' && k !== 'callback').sort().map((k) => k + params[k]).join('') + secret;
  return crypto.createHash('md5').update(text, 'utf8').digest('hex');
}

// Cuánto tiene que sonar para contar: la mitad o 4 minutos (lo que pase primero); nada de menos de 30 s.
function threshold(duration) {
  if (!duration || duration < 30) return null;
  return Math.max(30, Math.min(duration / 2, 240));
}

function trackOf(item) {
  return {
    artist: String(item.artist || item.albumArtist || '').trim(),
    track: String(item.title || '').trim(),
    album: String(item.album || '').trim(),
    albumArtist: String(item.albumArtist || '').trim(),
    duration: item.duration ? Math.round(item.duration) : null,
    trackNumber: item.track || null,
  };
}

class Scrobble {
  constructor({ dataDir, fetchImpl = (...a) => fetch(...a), now = () => Date.now(), lastfmUrl = LASTFM_API, authUrl = LASTFM_AUTH, listenbrainzUrl = LISTENBRAINZ } = {}) {
    this.store = new JsonStore(path.join(dataDir, 'scrobble.json'));
    this.fetch = fetchImpl;
    this.now = now;
    this.lastfmUrl = lastfmUrl;
    this.authUrl = authUrl;
    this.lbUrl = listenbrainzUrl.replace(/\/+$/, '');
    this.playing = new Map(); // userId -> { itemId, startedAt, timer }
    this.retryTimer = null;
  }

  // ---------- Ajustes del administrador ----------
  get keys() { return this.store.get('lastfm') || {}; }
  get lastfmReady() { return !!(this.keys.apiKey && this.keys.secret); }
  adminStatus() {
    const k = this.keys;
    const users = this.store.get('users') || {};
    return { lastfm: { configured: this.lastfmReady, apiKey: k.apiKey ? `${k.apiKey.slice(0, 4)}…` : '' },
      connected: { lastfm: Object.values(users).filter((u) => u.lastfm).length, listenbrainz: Object.values(users).filter((u) => u.listenbrainz).length },
      pending: (this.store.get('queue') || []).length, apiUrl: this.lastfmUrl, listenbrainzUrl: this.lbUrl };
  }
  configure({ apiKey, secret } = {}) {
    const k = String(apiKey || '').trim();
    const s = String(secret || '').trim();
    if (!k && !s) { this.store.set('lastfm', {}); this.store.saveNow(); return this.adminStatus(); }
    if (!/^[A-Za-z0-9]{16,64}$/.test(k) || !/^[A-Za-z0-9]{16,64}$/.test(s)) throw err(400, 'La clave y el secreto de Last.fm son letras y números (32 cada uno)');
    this.store.set('lastfm', { apiKey: k, secret: s });
    this.store.saveNow();
    return this.adminStatus();
  }

  // ---------- Cuentas de cada persona ----------
  user(userId) { return (this.store.get('users') || {})[userId] || {}; }
  setUser(userId, patch) {
    const all = { ...(this.store.get('users') || {}) };
    const u = { ...(all[userId] || {}), ...patch };
    for (const k of Object.keys(u)) if (u[k] == null) delete u[k];
    if (Object.keys(u).length) all[userId] = u; else delete all[userId];
    this.store.set('users', all);
    this.store.saveNow();
  }
  status(userId) {
    const u = this.user(userId);
    return {
      lastfm: { available: this.lastfmReady, connected: !!u.lastfm, name: u.lastfm ? u.lastfm.name : null, waiting: !!u.lastfmToken },
      listenbrainz: { connected: !!u.listenbrainz, name: u.listenbrainz ? u.listenbrainz.name : null },
      sent: u.sent || 0,
    };
  }

  async lastfmCall(params, { post = false, signed = true } = {}) {
    const k = this.keys;
    const all = { ...params, api_key: k.apiKey };
    if (signed) all.api_sig = lastfmSig(all, k.secret);
    all.format = 'json';
    const body = new URLSearchParams(all).toString();
    const url = post ? this.lastfmUrl : `${this.lastfmUrl}?${body}`;
    const res = await this.fetch(url, post ? { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': USER_AGENT }, body, signal: AbortSignal.timeout(10000) }
      : { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(10000) });
    let data = null;
    try { data = await res.json(); } catch { /* sin JSON */ }
    if (data && data.error) throw Object.assign(new Error(data.message || 'Last.fm dio un error'), { status: res.status >= 500 ? 502 : 400, lastfmCode: data.error });
    if (!res.ok) throw Object.assign(new Error(`Last.fm contestó ${res.status}`), { status: 502, retry: res.status >= 500 || res.status === 429 });
    return data || {};
  }

  // Paso 1: pedir un permiso a Last.fm y dar el enlace para que la persona diga que sí.
  async lastfmStart(userId) {
    if (!this.lastfmReady) throw err(409, 'El administrador todavía no puso la clave de Last.fm');
    const r = await this.lastfmCall({ method: 'auth.getToken' }, { signed: true });
    if (!r.token) throw err(502, 'Last.fm no dio el permiso');
    this.setUser(userId, { lastfmToken: r.token });
    const u = new URL(this.authUrl);
    u.searchParams.set('api_key', this.keys.apiKey);
    u.searchParams.set('token', r.token);
    return { url: u.toString() };
  }

  // Paso 2: la persona ya dijo que sí en Last.fm.
  async lastfmFinish(userId) {
    const tok = this.user(userId).lastfmToken;
    if (!tok) throw err(409, 'Primero toca «Conectar con Last.fm»');
    let r;
    try { r = await this.lastfmCall({ method: 'auth.getSession', token: tok }); } catch (e) {
      if (e.lastfmCode === 14) throw err(409, 'Todavía no lo has autorizado en Last.fm. Ábrelo, toca «Permitir» y vuelve a probar.');
      throw e;
    }
    const s = r.session || {};
    if (!s.key) throw err(502, 'Last.fm no dio la sesión');
    this.setUser(userId, { lastfm: { name: s.name || '', sk: s.key }, lastfmToken: null });
    return this.status(userId);
  }

  async listenbrainzSet(userId, token) {
    const t = String(token || '').trim();
    if (!/^[A-Za-z0-9-]{20,80}$/.test(t)) throw err(400, 'Ese no parece un token de ListenBrainz');
    let data = null;
    try {
      const res = await this.fetch(`${this.lbUrl}/1/validate-token`, { headers: { Authorization: `Token ${t}`, 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(10000) });
      data = await res.json().catch(() => null);
    } catch { throw err(502, 'No se pudo hablar con ListenBrainz. Revisa el internet del server.'); }
    if (!data || !data.valid) throw err(400, 'ListenBrainz dice que ese token no sirve');
    this.setUser(userId, { listenbrainz: { name: data.user_name || '', token: t } });
    return this.status(userId);
  }

  disconnect(userId, service) {
    if (service === 'lastfm') this.setUser(userId, { lastfm: null, lastfmToken: null });
    else if (service === 'listenbrainz') this.setUser(userId, { listenbrainz: null });
    else throw err(400, 'Servicio no válido');
    return this.status(userId);
  }

  connected(userId) { const u = this.user(userId); return !!((u.lastfm && this.lastfmReady) || u.listenbrainz); }

  // ---------- Lo que suena ----------
  // Empezó una canción (aviso de las apps). Si pasa a otra antes de tiempo, la anterior no cuenta.
  started(userId, item) {
    if (!item || item.kind !== 'audio') return;
    const prev = this.playing.get(userId);
    if (prev) { clearTimeout(prev.timer); this.playing.delete(userId); }
    if (!this.connected(userId)) return;
    const t = trackOf(item);
    if (!t.artist || !t.track) return;
    const at = Math.floor(this.now() / 1000);
    this.nowPlaying(userId, t).catch(() => {});
    const need = threshold(item.duration);
    if (need == null) return;
    const cur = { itemId: item.id, startedAt: at };
    cur.timer = setTimeout(() => {
      if (this.playing.get(userId) !== cur) return;
      this.playing.delete(userId);
      this.submit(userId, t, at).catch(() => {});
    }, need * 1000);
    if (cur.timer.unref) cur.timer.unref();
    this.playing.set(userId, cur);
  }

  // La persona pausó o cerró: la canción que iba no se cuenta si no llegó.
  stopped(userId) {
    const prev = this.playing.get(userId);
    if (prev) { clearTimeout(prev.timer); this.playing.delete(userId); }
  }

  async nowPlaying(userId, t) {
    const u = this.user(userId);
    const jobs = [];
    if (u.lastfm && this.lastfmReady) {
      const p = { method: 'track.updateNowPlaying', artist: t.artist, track: t.track, sk: u.lastfm.sk };
      if (t.album) p.album = t.album;
      if (t.duration) p.duration = String(t.duration);
      jobs.push(this.lastfmCall(p, { post: true }));
    }
    if (u.listenbrainz) jobs.push(this.lbSubmit(u.listenbrainz.token, 'playing_now', [{ track_metadata: this.lbMeta(t) }]));
    await Promise.allSettled(jobs);
  }

  lbMeta(t) {
    const extra = { submission_client: 'TicoVibes', media_player: 'TicoVibes' };
    if (t.duration) extra.duration_ms = t.duration * 1000;
    if (t.trackNumber) extra.tracknumber = t.trackNumber;
    const m = { artist_name: t.artist, track_name: t.track, additional_info: extra };
    if (t.album) m.release_name = t.album;
    return m;
  }

  async lbSubmit(token, type, payload) {
    const res = await this.fetch(`${this.lbUrl}/1/submit-listens`, {
      method: 'POST', headers: { Authorization: `Token ${token}`, 'Content-Type': 'application/json', 'User-Agent': USER_AGENT },
      body: JSON.stringify({ listen_type: type, payload }), signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw Object.assign(new Error(`ListenBrainz contestó ${res.status}`), { retry: res.status >= 500 || res.status === 429, status: res.status });
    return true;
  }

  // Envía una escuchada a los servicios conectados. Lo que falla por red queda en la fila para reintentar.
  async submit(userId, t, at, only = null) {
    const u = this.user(userId);
    const failed = [];
    let sent = 0;
    if ((!only || only === 'lastfm') && u.lastfm && this.lastfmReady) {
      const p = { method: 'track.scrobble', artist: t.artist, track: t.track, timestamp: String(at), sk: u.lastfm.sk };
      if (t.album) p.album = t.album;
      if (t.albumArtist && t.albumArtist !== t.artist) p.albumArtist = t.albumArtist;
      if (t.duration) p.duration = String(t.duration);
      if (t.trackNumber) p.trackNumber = String(t.trackNumber);
      try { await this.lastfmCall(p, { post: true }); sent++; } catch (e) {
        if (e.lastfmCode === 9) this.setUser(userId, { lastfm: null }); // la persona quitó el permiso en Last.fm
        else if (e.retry !== false && (e.retry || !e.lastfmCode || e.lastfmCode === 11 || e.lastfmCode === 16)) failed.push('lastfm');
      }
    }
    if ((!only || only === 'listenbrainz') && u.listenbrainz) {
      try { await this.lbSubmit(u.listenbrainz.token, 'single', [{ listened_at: at, track_metadata: this.lbMeta(t) }]); sent++; } catch (e) {
        if (e.status === 401) this.setUser(userId, { listenbrainz: null });
        else failed.push('listenbrainz');
      }
    }
    if (sent) this.setUser(userId, { sent: (this.user(userId).sent || 0) + sent });
    if (failed.length) this.enqueue(failed.map((service) => ({ userId, service, t, at })));
    return { sent, failed };
  }

  enqueue(list) {
    const q = [...(this.store.get('queue') || []), ...list];
    // Last.fm no acepta escuchadas de hace más de 14 días.
    const limit = Math.floor(this.now() / 1000) - 14 * 86400;
    this.store.set('queue', q.filter((x) => x.at > limit).slice(-MAX_QUEUE));
    this.scheduleRetry();
  }

  scheduleRetry(ms = 15 * 60000) {
    if (this.retryTimer) return;
    this.retryTimer = setTimeout(() => { this.retryTimer = null; this.flush().catch(() => {}); }, ms);
    if (this.retryTimer.unref) this.retryTimer.unref();
  }

  // Reintenta lo pendiente (en orden). Si sigue fallando, queda para la próxima.
  async flush() {
    const q = this.store.get('queue') || [];
    if (!q.length) return { sent: 0, left: 0 };
    this.store.set('queue', []);
    let sent = 0;
    for (const x of q) { const r = await this.submit(x.userId, x.t, x.at, x.service); sent += r.sent; }
    const left = (this.store.get('queue') || []).length;
    return { sent, left };
  }

  // ---------- Rutas ----------
  async route(req, res, url, user, { sendJSON, readBody }) {
    const p = url.pathname;
    const m = req.method;
    const body = async () => (m === 'POST' || m === 'PUT' ? await readBody(req).catch(() => ({})) : {});
    try {
      if (p === '/api/me/scrobble' && m === 'GET') { sendJSON(res, 200, this.status(user.id)); return true; }
      if (p === '/api/me/scrobble/lastfm/conectar' && m === 'POST') { sendJSON(res, 200, await this.lastfmStart(user.id)); return true; }
      if (p === '/api/me/scrobble/lastfm/listo' && m === 'POST') { sendJSON(res, 200, await this.lastfmFinish(user.id)); return true; }
      if (p === '/api/me/scrobble/listenbrainz' && m === 'PUT') { sendJSON(res, 200, await this.listenbrainzSet(user.id, (await body()).token)); return true; }
      const x = /^\/api\/me\/scrobble\/(lastfm|listenbrainz)$/.exec(p);
      if (x && m === 'DELETE') { sendJSON(res, 200, this.disconnect(user.id, x[1])); return true; }
      if (p === '/api/admin/scrobble') {
        if (!user.admin) { sendJSON(res, 403, { error: 'Solo el administrador puede hacer esto' }); return true; }
        if (m === 'GET') { sendJSON(res, 200, this.adminStatus()); return true; }
        if (m === 'PUT') { sendJSON(res, 200, this.configure(await body())); return true; }
      }
    } catch (e) { sendJSON(res, e.status || 500, { error: e.message }); return true; }
    return false;
  }
}

module.exports = { Scrobble, lastfmSig, threshold };
