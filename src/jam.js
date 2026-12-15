// Escuchar juntos (como Jam de Spotify o SharePlay): varias personas oyen la misma música al mismo tiempo,
// cada una en su aparato. El servidor guarda la fila, cuál suena, por dónde va y si está en pausa;
// cada aparato la sigue y cualquiera puede poner pausa, saltar o agregar canciones.
// Las sesiones se guardan en data/juntos.json: si el servidor se actualiza o se reinicia, siguen abiertas.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_QUEUE = 500;
const IDLE_MS = 6 * 3600000; // sin nadie tocando nada en 6 horas, se cierra sola
const isSong = (v) => typeof v === 'string' && /^[a-f0-9]{16}$/.test(v);

class Jams {
  // file: dónde se guardan las sesiones abiertas. Así una actualización o un reinicio del servidor (que pasa
  // justo cuando nadie está transmitiendo, p. ej. con Ver juntos en pausa) no las cierra: al volver siguen igual.
  constructor({ now = () => Date.now(), file = null } = {}) {
    this.now = now;
    this.file = file;
    this.sessions = new Map(); // code -> sesión
    this.waiters = new Map();  // code -> [resolve]
    this.saveTimer = null;
    this.load();
  }

  load() {
    if (!this.file) return;
    try {
      const list = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const t = this.now();
      for (const s of Array.isArray(list) ? list : []) {
        if (!s || !/^\d{4}$/.test(s.code) || !Array.isArray(s.members) || !s.members.length) continue;
        if (t - (s.touchedAt || 0) > IDLE_MS) continue;
        // Lo que sonaba sigue desde donde iba, pero en pausa: nadie lo estaba mirando mientras el servidor volvía.
        if (s.playing) { s.position += Math.max(0, (t - s.updatedAt) / 1000); s.playing = false; s.updatedAt = t; }
        this.sessions.set(s.code, s);
      }
    } catch { /* sin archivo o dañado: se empieza sin sesiones */ }
  }

  save() {
    if (!this.file || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      try {
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        const tmp = this.file + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify([...this.sessions.values()]));
        fs.renameSync(tmp, this.file);
      } catch (e) { console.error('[juntos] no se pudo guardar:', e.message); }
    }, 1000);
    if (this.saveTimer.unref) this.saveTimer.unref();
  }

  /** Guardar ya (al apagar el servidor). */
  flush() {
    if (!this.file) return;
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; }
    try { fs.writeFileSync(this.file, JSON.stringify([...this.sessions.values()])); } catch { /* nada */ }
  }

  newCode() {
    for (let i = 0; i < 50; i++) {
      const c = String(crypto.randomInt(1000, 10000));
      if (!this.sessions.has(c)) return c;
    }
    throw Object.assign(new Error('No hay códigos libres'), { status: 503 });
  }

  clean() {
    const t = this.now();
    for (const [c, s] of this.sessions) if (t - s.touchedAt > IDLE_MS || !s.members.length) this.end(c);
  }

  // Una persona solo está en una sesión a la vez.
  of(userId) {
    this.clean();
    for (const s of this.sessions.values()) if (s.members.some((m) => m.userId === userId)) return s;
    return null;
  }

  list() {
    this.clean();
    return [...this.sessions.values()].map((s) => this.view(s));
  }

  get(code) {
    const s = this.sessions.get(String(code));
    if (!s) throw Object.assign(new Error('Esa sesión ya terminó'), { status: 404 });
    return s;
  }

  // kind: 'music' (Escuchar juntos) o 'video' (Ver juntos: una película o un episodio, cada quien en su pantalla).
  start(user, { queue = [], index = 0, position = 0, playing = true, kind = 'music' } = {}) {
    const old = this.of(user.id);
    if (old) this.leave(user, old.code);
    const code = this.newCode();
    const t = this.now();
    const s = {
      code, kind: kind === 'video' ? 'video' : 'music', hostId: user.id, hostName: user.name, createdAt: t, touchedAt: t, version: 0,
      members: [{ userId: user.id, name: user.name, joinedAt: t }],
      queue: [], index: 0, position: 0, playing: false, updatedAt: t, by: user.name, addedBy: {},
    };
    this.sessions.set(code, s);
    this.apply(s, user, { queue, index, position, playing });
    return this.view(s);
  }

  join(user, code) {
    const s = this.get(code);
    const old = this.of(user.id);
    if (old && old.code !== s.code) this.leave(user, old.code);
    if (!s.members.some((m) => m.userId === user.id)) s.members.push({ userId: user.id, name: user.name, joinedAt: this.now() });
    this.bump(s, user);
    return this.view(s);
  }

  leave(user, code) {
    const s = this.sessions.get(String(code));
    if (!s) return { ok: true };
    s.members = s.members.filter((m) => m.userId !== user.id);
    if (!s.members.length || s.hostId === user.id) { this.end(s.code); return { ok: true, ended: true }; }
    this.bump(s, user);
    return { ok: true };
  }

  end(code) {
    const s = this.sessions.get(code);
    if (!s) return;
    s.ended = true;
    this.sessions.delete(code);
    this.save();
    this.wake(code, s);
  }

  // Lo que manda un aparato cuando su persona hace algo: otra canción, pausa, adelantar, cambiar la fila.
  update(user, code, body = {}) {
    const s = this.get(code);
    if (!s.members.some((m) => m.userId === user.id)) throw Object.assign(new Error('No está en esta sesión'), { status: 403 });
    this.apply(s, user, body);
    return this.view(s);
  }

  // Agregar canciones a la fila (justo después de lo que ya agregaron otros, como en Jam).
  add(user, code, ids = []) {
    const s = this.get(code);
    if (!s.members.some((m) => m.userId === user.id)) throw Object.assign(new Error('No está en esta sesión'), { status: 403 });
    const add = [].concat(ids).filter(isSong).slice(0, 100);
    if (!add.length) return this.view(s);
    let at = s.index + 1;
    while (at < s.queue.length && s.addedBy[at]) at++;
    s.queue.splice(at, 0, ...add);
    // Las marcas de "quién agregó" se corren con la fila.
    const moved = {};
    for (const [k, v] of Object.entries(s.addedBy)) moved[Number(k) >= at ? Number(k) + add.length : k] = v;
    add.forEach((_, i) => { moved[at + i] = user.name; });
    s.addedBy = moved;
    s.queue = s.queue.slice(0, MAX_QUEUE);
    this.bump(s, user);
    return this.view(s);
  }

  apply(s, user, { queue, index, position, playing }) {
    if (Array.isArray(queue)) {
      const q = queue.filter(isSong).slice(0, MAX_QUEUE);
      if (q.length) { s.queue = q; s.addedBy = {}; }
    }
    if (Number.isInteger(index) && index >= 0 && index < s.queue.length) {
      if (index !== s.index) { const a = {}; for (const [k, v] of Object.entries(s.addedBy)) if (Number(k) > index) a[k] = v; s.addedBy = a; }
      s.index = index;
    }
    if (typeof position === 'number' && position >= 0 && Number.isFinite(position)) s.position = position;
    if (typeof playing === 'boolean') s.playing = playing;
    s.updatedAt = this.now();
    this.bump(s, user);
  }

  bump(s, user) {
    s.version++;
    s.touchedAt = this.now();
    this.save();
    if (user) s.by = user.name;
    this.wake(s.code, s);
  }

  // Lo que ven los aparatos. `position` se calcula para "ahora" si está sonando.
  view(s) {
    const t = this.now();
    const position = s.playing ? s.position + (t - s.updatedAt) / 1000 : s.position;
    return {
      code: s.code, kind: s.kind || 'music', hostId: s.hostId, hostName: s.hostName, version: s.version, ended: !!s.ended,
      members: s.members.map((m) => ({ userId: m.userId, name: m.name })),
      queue: s.queue, index: s.index, current: s.queue[s.index] || null, position, playing: s.playing,
      addedBy: s.addedBy, by: s.by, serverTime: t,
    };
  }

  // Espera hasta que cambie algo (o `ms`), para que los aparatos se enteren al instante sin preguntar a cada rato.
  wait(code, version, ms = 25000) {
    const s = this.sessions.get(String(code));
    if (!s) return Promise.resolve({ code: String(code), ended: true });
    if (s.version !== Number(version)) return Promise.resolve(this.view(s));
    return new Promise((resolve) => {
      const list = this.waiters.get(s.code) || [];
      const done = (x) => { clearTimeout(timer); resolve(x); };
      const timer = setTimeout(() => {
        this.waiters.set(s.code, (this.waiters.get(s.code) || []).filter((f) => f !== done));
        const cur = this.sessions.get(s.code);
        resolve(cur ? this.view(cur) : { code: s.code, ended: true });
      }, ms);
      list.push(done);
      this.waiters.set(s.code, list);
    });
  }

  wake(code, s) {
    const list = this.waiters.get(code) || [];
    this.waiters.delete(code);
    const v = s.ended ? { code, ended: true } : this.view(s);
    for (const f of list) f(v);
  }
}

module.exports = { Jams };
