// Sincronizar lo visto con Trakt (cada persona conecta su propia cuenta) y exportar a Letterboxd (CSV).
// Trakt: el administrador crea una «app» en trakt.tv/oauth/applications y pone en la web su Client ID y su
// Client Secret (se guardan en data/trakt.json, nunca en el repo). Cada persona conecta su cuenta con un código
// (OAuth «device code»: en la tele o el celular sale un código que se escribe en trakt.tv/activate).
// Desde ahí, cada película o episodio que termina de ver se marca como visto en Trakt.
// La dirección de Trakt se puede cambiar con TRAKT_API_URL (para probar con un servidor falso).
// Sin Client ID el server funciona igual: solo no aparece el botón.
'use strict';

const path = require('path');
const { JsonStore } = require('./store');

const API = () => (process.env.TRAKT_API_URL || 'https://api.trakt.tv').replace(/\/+$/, '');
function err(message, status = 400) { return Object.assign(new Error(message), { status }); }

class Trakt {
  constructor({ dataDir, fetchImpl, now = () => Date.now() } = {}) {
    this.store = new JsonStore(path.join(dataDir, 'trakt.json'));
    this.fetch = fetchImpl || ((...a) => fetch(...a));
    this.now = now;
    this.polls = new Map(); // userId -> temporizador del código pendiente
    this.queue = new Map(); // userId -> [{ item, show, at }]
    this.sending = new Set();
  }

  // ---------- Ajustes del administrador ----------
  get clientId() { return this.store.get('clientId') || process.env.TRAKT_CLIENT_ID || ''; }
  get clientSecret() { return this.store.get('clientSecret') || process.env.TRAKT_CLIENT_SECRET || ''; }
  get configured() { return !!(this.clientId && this.clientSecret); }
  adminSettings() { return { configured: this.configured, clientId: this.clientId ? `${this.clientId.slice(0, 6)}…` : '', connected: Object.keys(this.store.get('users') || {}).length }; }
  saveSettings({ clientId, clientSecret } = {}) {
    if (typeof clientId === 'string') this.store.set('clientId', clientId.trim().slice(0, 200));
    if (typeof clientSecret === 'string' && clientSecret.trim()) this.store.set('clientSecret', clientSecret.trim().slice(0, 200));
    this.store.saveNow();
    return this.adminSettings();
  }

  users() { return this.store.get('users') || {}; }
  userOf(id) { return this.users()[id] || null; }
  setUser(id, v) { const all = { ...this.users() }; if (v) all[id] = v; else delete all[id]; this.store.set('users', all); this.store.saveNow(); }
  pending() { return this.store.get('pending') || {}; }
  setPending(id, v) { const all = { ...this.pending() }; if (v) all[id] = v; else delete all[id]; this.store.set('pending', all); this.store.saveNow(); }

  headers(token) {
    const h = { 'Content-Type': 'application/json', 'trakt-api-version': '2', 'trakt-api-key': this.clientId, 'User-Agent': 'TicoVibes/1.0' };
    if (token) h.Authorization = `Bearer ${token}`;
    return h;
  }
  async call(method, p, body, token) {
    const res = await this.fetch(`${API()}${p}`, { method, headers: this.headers(token), body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) });
    let data = null;
    try { data = await res.json(); } catch { /* sin cuerpo */ }
    return { status: res.status, data };
  }

  // Estado para la persona.
  status(userId) {
    const u = this.userOf(userId);
    const p = this.pending()[userId];
    return { configured: this.configured, connected: !!u, name: u ? u.name || null : null, lastSync: u ? u.lastSync || null : null,
      sent: u ? (u.sent || []).length : 0,
      pending: p && p.expiresAt > this.now() ? { code: p.userCode, url: p.url, expiresAt: p.expiresAt } : null };
  }

  // Paso 1: pedir el código para conectar. Se revisa solo cada `interval` segundos hasta que la persona lo apruebe.
  async connect(userId) {
    if (!this.configured) throw err('El administrador todavía no configuró Trakt', 409);
    const r = await this.call('POST', '/oauth/device/code', { client_id: this.clientId });
    if (r.status !== 200 || !r.data || !r.data.device_code) throw err('Trakt no respondió. Pruebe en un rato.', 502);
    const d = r.data;
    this.setPending(userId, { deviceCode: d.device_code, userCode: d.user_code, url: d.verification_url || 'https://trakt.tv/activate',
      interval: Math.max(1, Number(d.interval) || 5), expiresAt: this.now() + (Number(d.expires_in) || 600) * 1000 });
    this.schedulePoll(userId);
    return this.status(userId);
  }

  schedulePoll(userId) {
    clearTimeout(this.polls.get(userId));
    const p = this.pending()[userId];
    if (!p) return;
    const t = setTimeout(() => this.poll(userId).catch(() => {}), p.interval * 1000);
    if (t.unref) t.unref();
    this.polls.set(userId, t);
  }

  // Paso 2: ¿ya aprobó? 200 = sí (tokens); 400 = todavía no; 404/409/410/418 = código malo, usado, vencido o negado.
  async poll(userId) {
    const p = this.pending()[userId];
    if (!p) return this.status(userId);
    if (p.expiresAt <= this.now()) { this.setPending(userId, null); return this.status(userId); }
    const r = await this.call('POST', '/oauth/device/token', { code: p.deviceCode, client_id: this.clientId, client_secret: this.clientSecret });
    if (r.status === 200 && r.data && r.data.access_token) {
      this.setPending(userId, null);
      clearTimeout(this.polls.get(userId));
      const u = { access: r.data.access_token, refresh: r.data.refresh_token, expiresAt: this.now() + (Number(r.data.expires_in) || 7776000) * 1000, sent: [], connectedAt: this.now() };
      this.setUser(userId, u);
      try { const me = await this.call('GET', '/users/settings', null, u.access); if (me.data && me.data.user) this.setUser(userId, { ...u, name: me.data.user.username || null }); } catch { /* nada */ }
      return this.status(userId);
    }
    if ([404, 409, 410, 418].includes(r.status)) { this.setPending(userId, null); clearTimeout(this.polls.get(userId)); return { ...this.status(userId), error: r.status === 418 ? 'Se negó el permiso en Trakt' : 'El código venció; pida otro' }; }
    if (r.status === 429) p.interval += 1;
    this.schedulePoll(userId);
    return this.status(userId);
  }

  // Al arrancar el server: sigue esperando los códigos que quedaron pendientes.
  resume() { for (const id of Object.keys(this.pending())) this.schedulePoll(id); }

  disconnect(userId) {
    this.setUser(userId, null);
    this.setPending(userId, null);
    clearTimeout(this.polls.get(userId));
  }

  async token(userId) {
    let u = this.userOf(userId);
    if (!u) return null;
    if (u.expiresAt - this.now() < 86400000 && u.refresh) {
      const r = await this.call('POST', '/oauth/token', { refresh_token: u.refresh, client_id: this.clientId, client_secret: this.clientSecret,
        redirect_uri: 'urn:ietf:wg:oauth:2.0:oob', grant_type: 'refresh_token' });
      if (r.status === 200 && r.data && r.data.access_token) {
        u = { ...u, access: r.data.access_token, refresh: r.data.refresh_token || u.refresh, expiresAt: this.now() + (Number(r.data.expires_in) || 7776000) * 1000 };
        this.setUser(userId, u);
      }
    }
    return u.access;
  }

  // Lo que se manda a Trakt: películas por TMDB (o título y año); episodios por la serie y su número.
  static body(entries) {
    const movies = [];
    const shows = new Map();
    for (const { item, show, at } of entries) {
      const watched_at = new Date(at ?? Date.now()).toISOString();
      if (item.category === 'movie') {
        movies.push(item.tmdbId ? { ids: { tmdb: item.tmdbId }, watched_at } : { title: item.title, year: item.year || undefined, watched_at });
      } else if (show && item.season != null && item.episode != null) {
        const key = show.id;
        if (!shows.has(key)) shows.set(key, { ...(show.tmdbId ? { ids: { tmdb: show.tmdbId } } : { title: show.name, year: show.year || undefined }), seasons: new Map() });
        const s = shows.get(key);
        if (!s.seasons.has(item.season)) s.seasons.set(item.season, []);
        s.seasons.get(item.season).push({ number: item.episode, watched_at });
      }
    }
    return { movies, shows: [...shows.values()].map((s) => ({ ...s, seasons: [...s.seasons].map(([number, episodes]) => ({ number, episodes })) })) };
  }

  // Algo se terminó de ver: va a la fila y se manda enseguida (si hay cuenta conectada).
  watched(userId, item, show, at = this.now()) {
    const u = this.userOf(userId);
    if (!u || !this.configured || (u.sent || []).includes(item.id)) return;
    const q = this.queue.get(userId) || [];
    if (!q.some((e) => e.item.id === item.id)) q.push({ item, show, at });
    this.queue.set(userId, q);
    return this.flush(userId);
  }

  async flush(userId) {
    if (this.sending.has(userId)) return;
    const q = this.queue.get(userId) || [];
    if (!q.length) return;
    this.sending.add(userId);
    try {
      const token = await this.token(userId);
      if (!token) return;
      const batch = q.slice(0, 100);
      const r = await this.call('POST', '/sync/history', Trakt.body(batch), token);
      if (r.status === 201 || r.status === 200) {
        this.queue.set(userId, q.slice(batch.length));
        const u = this.userOf(userId);
        if (u) this.setUser(userId, { ...u, lastSync: this.now(), sent: [...new Set([...(u.sent || []), ...batch.map((e) => e.item.id)])].slice(-5000) });
      } else if (r.status === 401) {
        const u = this.userOf(userId);
        if (u) this.setUser(userId, { ...u, expiresAt: 0 }); // la próxima vez se renueva
      }
    } catch { /* sin internet: se reintenta en la próxima */ } finally { this.sending.delete(userId); }
    if ((this.queue.get(userId) || []).length) setTimeout(() => this.flush(userId), 30000).unref();
  }

  // «Sincronizar todo»: todo lo terminado que todavía no se mandó.
  syncAll(userId, finished) {
    const u = this.userOf(userId);
    if (!u) throw err('Primero conecte su cuenta de Trakt', 409);
    const sent = new Set(u.sent || []);
    const q = this.queue.get(userId) || [];
    for (const e of finished) if (!sent.has(e.item.id) && !q.some((x) => x.item.id === e.item.id)) q.push(e);
    this.queue.set(userId, q);
    return this.flush(userId).then(() => this.status(userId));
  }
}

// ---------- Letterboxd: CSV que se sube en letterboxd.com/import ----------
const csvCell = (v) => { const t = v == null ? '' : String(v); return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
// Calificación de TicoVibes -> estrellas de Letterboxd: Me encanta 5, Me gusta 4, No es para mí 2.
const STARS = { 2: 5, 1: 4, '-1': 2 };
function letterboxdCsv(entries) {
  const lines = ['Title,Year,tmdbID,WatchedDate,Rating'];
  for (const { item, at, rating } of entries) {
    if (item.category !== 'movie') continue;
    const d = new Date(at - 6 * 3600000).toISOString().slice(0, 10);
    lines.push([item.title, item.year || '', item.tmdbId || '', d, STARS[rating] || ''].map(csvCell).join(','));
  }
  return '\ufeff' + lines.join('\r\n') + '\r\n';
}

module.exports = { Trakt, letterboxdCsv };
