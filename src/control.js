// Control del administrador: quién está viendo o escuchando ahora (con botón de detener y mensaje),
// límites por persona, historial de reproducción de todos, registro de acciones y reportes de problemas.
// Todo vive en archivos JSON pequeños dentro de data\ (entran al respaldo nocturno).
'use strict';
const { mayAbortResponse } = require('./stream-completion');

const crypto = require('crypto');
const path = require('path');
const { JsonStore } = require('./store');

const IDLE_MS = 90 * 1000;        // sin pedir nada en este tiempo y sin conexiones abiertas: terminó
const BLOCK_MS = 5 * 60 * 1000;   // tras «Detener», esa persona no puede retomar ese título por 5 minutos
const MERGE_MS = 30 * 60 * 1000;  // una pausa corta no parte el historial en dos
const HISTORY_MAX = 5000;
const LOG_MAX = 2000;
const QUALITY_ORDER = ['480', '720', '1080', '2160'];
const QUALITY_WIDTH = { 480: 854, 720: 1280, 1080: 1920, 2160: 3840 };

// ¿La conexión viene de fuera de la casa? Por internet (Cloudflare) siempre; por Tailscale llega con una
// dirección 100.64.0.0/10 o, si pasa por «tailscale serve», desde la misma PC con la cabecera X-Forwarded-For.
function isRemote(req, publicMode = false) {
  if (publicMode) return true;
  const a = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  const m = /^100\.(\d+)\./.exec(a);
  if (m && Number(m[1]) >= 64 && Number(m[1]) <= 127) return true;
  const local = a === '127.0.0.1' || a === '::1';
  return local && !!req.headers['x-forwarded-for'];
}

// La calidad que de verdad se sirve: la pedida, o el tope de la persona si pidió más (o la original).
function capQuality(asked, cap) {
  if (!cap || !QUALITY_ORDER.includes(cap)) return asked;
  if (!QUALITY_ORDER.includes(asked)) return cap;
  return QUALITY_ORDER.indexOf(asked) > QUALITY_ORDER.indexOf(cap) ? cap : asked;
}

class Control {
  constructor({ dataDir, now = () => Date.now() }) {
    this.now = now;
    this.limits = new JsonStore(path.join(dataDir, 'limites.json'));
    this.history = new JsonStore(path.join(dataDir, 'historial.json'));
    this.log = new JsonStore(path.join(dataDir, 'bitacora.json'));
    this.reports = new JsonStore(path.join(dataDir, 'reportes.json'));
    // Listas vacías solo en memoria: el archivo se escribe la primera vez que hay algo que guardar.
    for (const s of [this.history, this.log, this.reports]) if (!Array.isArray(s.get('list'))) s.data.list = [];
    this.sessions = new Map(); // `${userId}:${itemId}` -> reproducción abierta
    this.blocked = new Map();  // misma llave -> { until, text }
    this.messages = new Map(); // userId -> { text, at }
    // Ganchos para las señales de la casa inteligente (src/casa.js): empezó y terminó una reproducción.
    this.onStart = null;
    this.onEnd = null;
  }

  // ---------- Límites por persona ----------
  // videos: cuántos videos a la vez (0 = sin límite). remoteQ: calidad máxima fuera de casa ('' = sin tope).
  limitsOf(userId) {
    const l = this.limits.get(userId) || {};
    return { videos: Number(l.videos) || 0, remoteQ: QUALITY_ORDER.includes(l.remoteQ) ? l.remoteQ : '' };
  }

  setLimits(userId, body = {}) {
    const cur = this.limitsOf(userId);
    if (body.videos !== undefined) {
      const n = Math.floor(Number(body.videos));
      if (!(n >= 0 && n <= 10)) throw Object.assign(new Error('Los videos a la vez van de 0 (sin límite) a 10'), { status: 400 });
      cur.videos = n;
    }
    if (body.remoteQ !== undefined) {
      const q = String(body.remoteQ || '');
      if (q && !QUALITY_ORDER.includes(q)) throw Object.assign(new Error('Calidad no válida'), { status: 400 });
      cur.remoteQ = q;
    }
    if (!cur.videos && !cur.remoteQ) this.limits.delete(userId); else this.limits.set(userId, cur);
    return cur;
  }

  // Tope de calidad para esta conexión (solo aplica fuera de casa).
  capFor(userId, remote) { return remote ? this.limitsOf(userId).remoteQ : ''; }

  // ¿El original de este video pasa del tope? Si no se sabe el ancho, se supone que sí (casi todo es 4K).
  overCap(item, cap) {
    if (!cap || item.kind !== 'video') return false;
    return !item.width || item.width > QUALITY_WIDTH[cap];
  }

  // ---------- Ahora mismo ----------
  purge() {
    const now = this.now();
    for (const [key, s] of this.sessions) {
      if (!s.open && now - s.lastAt > IDLE_MS) this.end(key);
    }
    for (const [key, b] of this.blocked) if (b.until < now) this.blocked.delete(key);
  }

  // Cada pedido de /stream o /hls pasa por aquí. Devuelve { error, status } si no se permite.
  touch({ user, item, title, mode, quality = 'original', reason = '', remote = false, device = '', res = null }) {
    this.purge();
    const key = `${user.id}:${item.id}`;
    const b = this.blocked.get(key);
    if (b) return { status: 403, error: b.text || 'El administrador detuvo esta reproducción. Intenta de nuevo en unos minutos.' };
    let s = this.sessions.get(key);
    const isNew = !s;
    if (!s) {
      const max = this.limitsOf(user.id).videos;
      if (item.kind === 'video' && max) {
        const others = [...this.sessions.values()].filter((x) => x.userId === user.id && x.kind === 'video').length;
        if (others >= max) {
          return { status: 429, error: max === 1 ? 'Ya tienes un video abierto en otro aparato. Ciérralo para ver este.'
            : `Ya tienes ${max} videos abiertos en otros aparatos. Cierra uno para ver este.` };
        }
      }
      s = { key, userId: user.id, itemId: item.id, title: title || item.title || item.id, kind: item.kind, startedAt: this.now(), open: 0, conns: new Set() };
      this.sessions.set(key, s);
    }
    Object.assign(s, { mode, quality, reason, remote, device: String(device || s.device || '').slice(0, 80), lastAt: this.now() });
    if (isNew && this.onStart) { try { this.onStart(s); } catch { /* una señal que falla no corta el video */ } }
    if (res) {
      s.open++; s.conns.add(res);
      const done = () => {
        // finish puede llegar antes de close; el socket HTTP puede reutilizarse inmediatamente.
        if (!s.conns.delete(res)) return;
        s.open = Math.max(0,s.open-1); s.lastAt=this.now();
      };
      res.on('finish',done);
      res.on('close',done);
    }
    return { ok: true, session: s };
  }

  active() {
    this.purge();
    return [...this.sessions.values()].map((s) => ({ key: s.key, userId: s.userId, itemId: s.itemId, title: s.title, kind: s.kind,
      mode: s.mode, quality: s.quality, reason: s.reason, remote: s.remote, device: s.device, startedAt: s.startedAt, lastAt: s.lastAt }))
      .sort((a, b) => a.startedAt - b.startedAt);
  }

  // Detener: corta las conexiones, no deja retomar por 5 minutos y deja un mensaje para la persona.
  stop(key, text = '') {
    const s = this.sessions.get(key);
    if (!s) return null;
    const msg = String(text || '').trim().slice(0, 200);
    this.blocked.set(key, { until: this.now() + BLOCK_MS, text: msg ? `El administrador detuvo esta reproducción: ${msg}` : '' });
    this.messages.set(s.userId, { text: msg || 'El administrador detuvo lo que estabas viendo.', at: this.now() });
    for (const res of [...s.conns]) { try { if (mayAbortResponse(res)) res.destroy(); } catch { /* ya cerrada */ } }
    this.end(key);
    return s;
  }

  // El mensaje pendiente de una persona (se entrega una sola vez).
  takeMessage(userId) {
    const m = this.messages.get(userId) || null;
    if (m) this.messages.delete(userId);
    return m;
  }

  end(key) {
    const s = this.sessions.get(key);
    if (!s) return;
    this.sessions.delete(key);
    if (this.onEnd) { try { this.onEnd(s); } catch { /* igual */ } }
    const end = s.lastAt || this.now();
    if (end - s.startedAt < 30000) return; // menos de medio minuto no cuenta
    const list = this.history.get('list');
    const last = [...list].reverse().find((h) => h.u === s.userId && h.i === s.itemId);
    if (last && s.startedAt - last.end < MERGE_MS) { last.end = end; last.mode = s.mode; }
    else list.push({ u: s.userId, i: s.itemId, title: s.title, kind: s.kind, mode: s.mode, q: s.quality, remote: !!s.remote, start: s.startedAt, end });
    if (list.length > HISTORY_MAX) list.splice(0, list.length - HISTORY_MAX);
    this.history.set('list', list);
  }

  // ---------- Historial de todos ----------
  // Lo último primero, y minutos por día de las últimas dos semanas para el gráfico.
  historyReport({ days = 14, limit = 200 } = {}) {
    const list = this.history.get('list');
    const since = this.now() - days * 86400000;
    const byDay = new Map();
    for (let d = days - 1; d >= 0; d--) byDay.set(dayKey(this.now() - d * 86400000), { video: 0, audio: 0 });
    const byUser = new Map();
    for (const h of list) {
      if (h.end < since) continue;
      const min = Math.round((h.end - h.start) / 60000);
      const slot = byDay.get(dayKey(h.start));
      if (slot) slot[h.kind === 'video' ? 'video' : 'audio'] += min;
      byUser.set(h.u, (byUser.get(h.u) || 0) + min);
    }
    return { recent: list.slice(-limit).reverse(), days: [...byDay].map(([day, v]) => ({ day, ...v })),
      users: [...byUser].map(([userId, minutes]) => ({ userId, minutes })).sort((a, b) => b.minutes - a.minutes) };
  }

  forgetUser(userId) {
    this.limits.delete(userId);
    this.history.set('list', this.history.get('list').filter((h) => h.u !== userId));
    this.reports.set('list', this.reports.get('list').filter((r) => r.userId !== userId));
  }

  // ---------- Registro de acciones ----------
  note(action, { userId = null, who = '', detail = '', ip = '' } = {}) {
    const list = this.log.get('list');
    list.push({ at: this.now(), action, userId, who: String(who).slice(0, 60), detail: String(detail).slice(0, 200), ip: String(ip).slice(0, 64) });
    if (list.length > LOG_MAX) list.splice(0, list.length - LOG_MAX);
    this.log.set('list', list);
  }

  logList(limit = 300) { return this.log.get('list').slice(-limit).reverse(); }

  // ---------- Reportes de problemas ----------
  addReport({ user, item, kind, note = '', title }) {
    if (!REPORT_KINDS[kind]) throw Object.assign(new Error('Elige qué problema tiene'), { status: 400 });
    const list = this.reports.get('list');
    // El mismo problema del mismo título por la misma persona no se repite mientras siga abierto.
    const dup = list.find((r) => r.userId === user.id && r.itemId === item.id && r.kind === kind && r.status === 'abierto');
    if (dup) { dup.note = String(note || dup.note).slice(0, 300); dup.at = this.now(); this.reports.set('list', list); return dup; }
    const r = { id: crypto.randomBytes(6).toString('hex'), userId: user.id, itemId: item.id, title: title || item.title || '',
      kind, note: String(note || '').trim().slice(0, 300), status: 'abierto', at: this.now() };
    list.push(r);
    if (list.length > 1000) list.splice(0, list.length - 1000);
    this.reports.set('list', list);
    return r;
  }

  reportList({ userId = null } = {}) {
    const list = this.reports.get('list');
    return (userId ? list.filter((r) => r.userId === userId) : list).slice().reverse()
      .map((r) => ({ ...r, kindLabel: REPORT_KINDS[r.kind] || r.kind }));
  }

  setReport(id, { status, answer }) {
    const list = this.reports.get('list');
    const r = list.find((x) => x.id === id);
    if (!r) return null;
    if (status !== undefined) {
      if (!['abierto', 'resuelto', 'descartado'].includes(status)) throw Object.assign(new Error('Estado no válido'), { status: 400 });
      r.status = status; r.doneAt = status === 'abierto' ? null : this.now();
    }
    if (answer !== undefined) r.answer = String(answer || '').slice(0, 300);
    this.reports.set('list', list);
    return r;
  }

  removeReport(id) {
    const list = this.reports.get('list');
    const next = list.filter((r) => r.id !== id);
    this.reports.set('list', next);
    return next.length !== list.length;
  }

  flush() { for (const s of [this.limits, this.history, this.log, this.reports]) if (s.timer) s.saveNow(); }
}

const REPORT_KINDS = {
  subtitulos: 'Subtítulos malos o desfasados',
  audio: 'Audio malo o en otro idioma',
  video: 'El video se ve mal o se traba',
  titulo: 'Título, portada o información equivocada',
  episodio: 'Episodio equivocado o en desorden',
  otro: 'Otro problema',
};

function dayKey(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

module.exports = { Control, isRemote, capQuality, REPORT_KINDS, QUALITY_ORDER, IDLE_MS, BLOCK_MS };
