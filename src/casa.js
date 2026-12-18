// Señales para la casa inteligente: TicoVibes avisa a una dirección (webhook) cuando alguien empieza a ver algo,
// lo pausa, lo sigue, llega a los créditos o termina. Sirve con Home Assistant (disparador «Webhook»:
// http://homeassistant.local:8123/api/webhook/<id>) o con cualquier cosa que reciba un POST con JSON.
// Ejemplo: bajar las luces al empezar una película y subirlas cuando llegan los créditos.
//
// Lo que se manda (JSON):
//   { evento: 'empezar'|'pausa'|'seguir'|'creditos'|'terminar', event: (lo mismo en inglés), quien, userId, titulo, tipo:
//     'pelicula'|'episodio'|'musica', itemId, serie, temporada, episodio, aparato, fueraDeCasa, segundo, duracion, hora }
// Las señales salen en segundo plano y con poco tiempo de espera: si la casa no contesta, la reproducción sigue igual.
'use strict';

const crypto = require('crypto');
const path = require('path');
const { JsonStore } = require('./store');

const EVENTS = { empezar: 'start', pausa: 'pause', seguir: 'resume', creditos: 'credits', terminar: 'stop' };
const EVENT_LABELS = { empezar: 'Empieza', pausa: 'Pausa', seguir: 'Sigue después de una pausa', creditos: 'Llegan los créditos', terminar: 'Termina' };
const KINDS = ['video', 'audio'];
const PAUSE_MS = 25 * 1000; // sin avanzar en este tiempo (y la app no avisó): se toma como pausa

function validUrl(u) {
  try {
    const x = new URL(String(u || '').trim());
    return (x.protocol === 'http:' || x.protocol === 'https:') ? x.toString() : null;
  } catch { return null; }
}

class Casa {
  constructor({ dataDir, fetchImpl = (...a) => fetch(...a), now = () => Date.now(), log = console }) {
    this.store = new JsonStore(path.join(dataDir, 'casa.json'));
    if (!Array.isArray(this.store.get('hooks'))) this.store.data.hooks = [];
    this.fetch = fetchImpl;
    this.now = now;
    this.log = log;
    this.plays = new Map(); // `${userId}:${itemId}` -> { paused, credits, t, at }
    this.last = new Map(); // id de la señal -> { at, ok, status, error }
    this.pending = new Set();
  }

  hooks() { return this.store.get('hooks'); }
  publicHooks() { return this.hooks().map((h) => ({ ...h, last: this.last.get(h.id) || null })); }

  clean(body, old = {}) {
    const url = body.url !== undefined ? validUrl(body.url) : old.url;
    if (!url) throw Object.assign(new Error('Escribe una dirección que empiece con http:// o https://'), { status: 400 });
    const events = body.events !== undefined ? [...new Set([].concat(body.events).filter((e) => EVENTS[e]))] : old.events;
    if (!events || !events.length) throw Object.assign(new Error('Elige al menos un momento'), { status: 400 });
    const kinds = body.kinds !== undefined ? [...new Set([].concat(body.kinds).filter((k) => KINDS.includes(k)))] : (old.kinds || ['video']);
    if (!kinds.length) throw Object.assign(new Error('Elige video, música o los dos'), { status: 400 });
    const users = body.users !== undefined ? [...new Set([].concat(body.users || []).filter((u) => /^[a-f0-9]{12}$/.test(u)))] : (old.users || []);
    return { name: String(body.name ?? old.name ?? '').trim().slice(0, 60) || 'Casa', url, events, kinds, users,
      enabled: body.enabled !== undefined ? !!body.enabled : old.enabled !== false };
  }

  add(body) {
    const h = { id: crypto.randomBytes(6).toString('hex'), ...this.clean(body) };
    this.store.set('hooks', [...this.hooks(), h]);
    this.store.saveNow();
    return h;
  }

  update(id, body) {
    const old = this.hooks().find((h) => h.id === id);
    if (!old) return null;
    const h = { id, ...this.clean(body, old) };
    this.store.set('hooks', this.hooks().map((x) => (x.id === id ? h : x)));
    this.store.saveNow();
    return h;
  }

  remove(id) {
    const list = this.hooks();
    this.store.set('hooks', list.filter((h) => h.id !== id));
    this.store.saveNow();
    this.last.delete(id);
    return list.length !== this.hooks().length;
  }

  forgetUser(userId) {
    const list = this.hooks().map((h) => ({ ...h, users: (h.users || []).filter((u) => u !== userId) }));
    this.store.set('hooks', list);
  }

  // ---------- Lo que pasa en las reproducciones ----------
  // info: { user, item, label, show, device, remote }
  payload(event, info, extra = {}) {
    const it = info.item || {};
    const tipo = it.kind === 'audio' ? 'musica' : it.category === 'show' ? 'episodio' : 'pelicula';
    return { evento: event, event: EVENTS[event], quien: info.user ? info.user.name : '', userId: info.user ? info.user.id : null,
      titulo: info.label || it.title || '', tipo, itemId: it.id || null,
      serie: it.showName || (info.show && info.show.name) || undefined, temporada: it.season ?? undefined, episodio: it.episode ?? undefined,
      aparato: info.device || '', fueraDeCasa: !!info.remote, duracion: it.duration || undefined, hora: new Date(this.now()).toISOString(), ...extra };
  }

  emit(event, info, extra = {}) {
    const it = info.item || {};
    const kind = it.kind === 'audio' ? 'audio' : 'video';
    if (kind === 'audio' && event === 'creditos') return [];
    const targets = this.hooks().filter((h) => h.enabled !== false && h.events.includes(event) && (h.kinds || ['video']).includes(kind)
      && (!h.users || !h.users.length || (info.user && h.users.includes(info.user.id))));
    const body = this.payload(event, info, extra);
    return targets.map((h) => this.send(h, body));
  }

  async send(h, body) {
    const job = (async () => {
      try {
        const r = await this.fetch(h.url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': 'TicoVibes' },
          body: JSON.stringify(body), signal: AbortSignal.timeout(5000) });
        this.last.set(h.id, { at: this.now(), ok: r.ok, status: r.status, event: body.evento });
        return { ok: r.ok, status: r.status };
      } catch (err) {
        const error = err.name === 'TimeoutError' ? 'No contestó a tiempo' : 'No se pudo conectar';
        this.last.set(h.id, { at: this.now(), ok: false, error, event: body.evento });
        return { ok: false, error };
      }
    })();
    this.pending.add(job);
    job.finally(() => this.pending.delete(job));
    return job;
  }

  // Botón «Probar»: manda una señal de ejemplo y dice qué contestó.
  async test(id, user) {
    const h = this.hooks().find((x) => x.id === id);
    if (!h) return null;
    const item = { id: '0000000000000000', kind: 'video', category: 'movie', title: 'Prueba de TicoVibes', duration: 5400 };
    return this.send(h, this.payload('empezar', { user, item, label: 'Prueba de TicoVibes', device: 'Panel de control' }, { prueba: true }));
  }

  // Empezó una reproducción nueva (la primera vez que se pide el video o la canción).
  started(info) {
    const key = `${info.user.id}:${info.item.id}`;
    this.plays.set(key, { paused: false, credits: false, t: 0, at: this.now(), info });
    this.emit('empezar', info);
  }

  // Terminó (se cerró la reproducción en el panel «Ahora mismo»).
  ended(info) {
    const key = `${info.user.id}:${info.item.id}`;
    const p = this.plays.get(key);
    this.plays.delete(key);
    this.emit('terminar', p ? { ...p.info, ...info } : info, p ? { segundo: Math.round(p.t) } : {});
  }

  // Cada vez que la app guarda el avance. paused: la app avisó que está en pausa (true/false) o no dijo (undefined).
  progress(info, t, duration, paused) {
    const key = `${info.user.id}:${info.item.id}`;
    let p = this.plays.get(key);
    if (!p) { p = { paused: false, credits: false, t, at: this.now(), info }; this.plays.set(key, p); }
    const now = this.now();
    const still = Math.abs(t - p.t) < 1 && now - p.at >= PAUSE_MS;
    const isPaused = paused === true || (paused === undefined && still);
    const extra = { segundo: Math.round(t) };
    if (isPaused && !p.paused) { p.paused = true; this.emit('pausa', p.info, extra); }
    else if (!isPaused && p.paused && (paused === false || Math.abs(t - p.t) >= 1)) { p.paused = false; this.emit('seguir', p.info, extra); }
    // Créditos: donde los encontró src/marcas.js; si no se sabe, en el último 5 % (como mínimo 2 minutos antes del final).
    const it = info.item;
    const dur = duration || it.duration || 0;
    const at = it.credits != null ? it.credits : dur > 600 ? dur - Math.max(120, dur * 0.05) : null;
    if (it.kind === 'video' && at != null && !p.credits && t >= at && (!dur || t < dur + 5)) {
      p.credits = true;
      this.emit('creditos', p.info, { ...extra, desdeMarcas: it.credits != null });
    } else if (p.credits && at != null && t < at - 30) p.credits = false; // se devolvió: puede volver a avisar
    if (Math.abs(t - p.t) >= 1 || paused !== undefined) { p.t = t; p.at = now; }
  }

  async idle() { await Promise.all([...this.pending]); }
}

module.exports = { Casa, EVENTS, EVENT_LABELS };
