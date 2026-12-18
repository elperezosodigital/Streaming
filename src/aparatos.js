// Aparatos de cada persona (como Spotify Connect) y sonido sincronizado en varios cuartos.
//
// Aparatos: cada reproductor abierto (web, iPhone, Android, Fire TV, app de computadora) se reporta cada pocos
// segundos con lo que suena. Desde cualquier otro aparato de la misma persona se ve «Sonando en <aparato>», se
// controla (play/pausa, siguiente, volumen, adelantar, la fila) y se pasa la música de un aparato a otro.
// Las órdenes llegan por la misma conexión que ya usan Siri y Alexa (GET /api/remote/events, src/voice.js), con
// ?aparato=<id>. Si el aparato no tiene esa conexión abierta, las recoge en su siguiente reporte.
//
// Grupos (varios cuartos): aparatos que suenan la misma canción a la vez. El server da la hora (GET /api/hora:
// cada aparato mide la ida y vuelta y calcula la diferencia con su reloj) y un «ancla»: en tal hora del server la
// canción va por tal segundo. Cada aparato arranca en el momento justo y corrige solo (un poquito más rápido o
// más lento, o un salto si se fue lejos). Cada aparato tiene su retraso manual (parlantes Bluetooth).
//
// Rutas:
//   GET  /api/hora                     -> { t } hora del server en ms (con decimales)
//   GET  /api/aparatos                 -> mis aparatos conectados y mis grupos
//   POST /api/aparatos/estado          {id, name, kind, state}  -> reporte; contesta órdenes pendientes
//   POST /api/aparatos/:id/orden       {action, ...}            -> play | pause | resume | next | previous | seek | volume | jump | add | stop
//   POST /api/aparatos/pasar           {from, to}               -> pasa la música (con la fila y el segundo)
//   PUT  /api/aparatos/:id/retraso     {ms}                     -> retraso manual de ese aparato (-500 a 1000 ms)
//   POST /api/grupos                   {name, members}          -> crea un grupo
//   PUT  /api/grupos/:id               {name?, members?}        -> lo cambia
//   DELETE /api/grupos/:id
//   GET  /api/grupos/:id               -> estado (ancla, fila, miembros con su retraso)
//   POST /api/grupos/:id/orden         {action: load|play|pause|resume|seek|next|previous|ended, queue?, index?, t?}
'use strict';

const path = require('path');
const crypto = require('crypto');
const { JsonStore } = require('./store');

const ONLINE_MS = 35000; // sin reporte en 35 s (y sin conexión abierta) ya no cuenta como conectado
const LEAD_MS = 1500; // los grupos arrancan 1,5 s después de la orden: tiempo para que todos carguen
const ACTIONS = new Set(['play', 'pause', 'resume', 'next', 'previous', 'seek', 'volume', 'jump', 'add', 'stop']);
const KINDS = new Set(['web', 'iphone', 'android', 'tv', 'computadora', 'reloj']);
const isSong = (v) => typeof v === 'string' && /^[a-f0-9]{16}$/.test(v);
const isDevId = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{6,40}$/.test(v);
const err = (status, message) => Object.assign(new Error(message), { status });

// Hora del server en milisegundos con decimales (para medir la ida y vuelta con precisión).
const precise = () => performance.timeOrigin + performance.now();

class Aparatos {
  constructor({ dataDir, now = precise } = {}) {
    this.now = now;
    this.store = dataDir ? new JsonStore(path.join(dataDir, 'aparatos.json')) : null;
    this.devices = new Map(); // `${userId}:${id}` -> { id, userId, name, kind, state, seen, conns:Set, orders:[] }
    this.groups = new Map(); // id -> { id, userId, name, members, queue, index, playing, anchor:{pos, at}, version }
    for (const g of (this.store && this.store.get('groups')) || []) {
      this.groups.set(g.id, { ...g, queue: g.queue || [], index: g.index || 0, playing: false, anchor: { pos: (g.anchor && g.anchor.pos) || 0, at: 0 }, version: 0 });
    }
  }

  key(userId, id) { return `${userId}:${id}`; }

  // ---------- Ajustes guardados por aparato (retraso manual y último nombre) ----------
  saved(userId, id) { return ((this.store && this.store.get('devices')) || {})[this.key(userId, id)] || {}; }
  setSaved(userId, id, patch) {
    if (!this.store) return;
    const all = { ...(this.store.get('devices') || {}) };
    all[this.key(userId, id)] = { ...(all[this.key(userId, id)] || {}), ...patch };
    this.store.set('devices', all);
  }
  delayOf(userId, id) { return Number(this.saved(userId, id).delayMs) || 0; }
  setDelay(user, id, ms) {
    if (!isDevId(id)) throw err(400, 'Aparato no válido');
    const v = Math.round(Number(ms));
    if (!Number.isFinite(v) || v < -500 || v > 1000) throw err(400, 'El retraso va de -500 a 1000 ms');
    this.setSaved(user.id, id, { delayMs: v });
    for (const g of this.groups.values()) if (g.userId === user.id && g.members.includes(id)) this.bump(g);
    return { delayMs: v };
  }

  device(userId, id, create = false) {
    const k = this.key(userId, id);
    let d = this.devices.get(k);
    if (!d && create) {
      d = { id, userId, name: this.saved(userId, id).name || 'Aparato', kind: 'web', state: null, seen: 0, conns: new Set(), orders: [] };
      this.devices.set(k, d);
    }
    return d || null;
  }

  online(d) { return d.conns.size > 0 || this.now() - d.seen < ONLINE_MS; }

  // ---------- Reportes de cada aparato ----------
  report(user, body = {}) {
    const id = String(body.id || '');
    if (!isDevId(id)) throw err(400, 'Falta el id del aparato');
    const d = this.device(user.id, id, true);
    const name = String(body.name || '').trim().slice(0, 40);
    if (name && name !== d.name) { d.name = name; this.setSaved(user.id, id, { name }); }
    if (KINDS.has(body.kind)) d.kind = body.kind;
    d.seen = this.now();
    if (body.state && typeof body.state === 'object') d.state = this.cleanState(body.state);
    const orders = d.orders;
    d.orders = [];
    return { orders, delayMs: this.delayOf(user.id, id), serverTime: this.now() };
  }

  cleanState(s) {
    const queue = Array.isArray(s.queue) ? s.queue.filter(isSong).slice(0, 200) : [];
    const num = (v, lo, hi) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : null);
    return {
      id: isSong(s.id) ? s.id : null,
      title: String(s.title || '').slice(0, 120),
      artist: String(s.artist || '').slice(0, 120),
      position: num(s.position, 0, 86400) || 0,
      duration: num(s.duration, 0, 86400),
      playing: !!s.playing,
      volume: num(s.volume, 0, 1),
      queue,
      index: Number.isInteger(s.index) && s.index >= 0 ? s.index : Math.max(0, queue.indexOf(s.id)),
      group: typeof s.group === 'string' ? s.group.slice(0, 20) : null,
      at: this.now(),
    };
  }

  // Lo que se ve de un aparato. La posición se calcula para "ahora" si está sonando.
  view(d, meId = null) {
    const s = d.state;
    const st = s ? { ...s, position: s.playing ? s.position + (this.now() - s.at) / 1000 : s.position } : null;
    if (st) delete st.at;
    return { id: d.id, name: d.name, kind: d.kind, me: d.id === meId, live: d.conns.size > 0, delayMs: this.delayOf(d.userId, d.id), state: st };
  }

  list(user, meId = null) {
    const out = [];
    for (const d of this.devices.values()) if (d.userId === user.id && this.online(d)) out.push(this.view(d, meId));
    out.sort((a, b) => (b.me - a.me) || ((b.state && b.state.playing) - (a.state && a.state.playing)) || a.name.localeCompare(b.name, 'es'));
    return { devices: out, groups: this.groupsOf(user), serverTime: this.now() };
  }

  // ---------- Conexión en vivo (la de Siri/Alexa) ----------
  // `res` ya es un Server-Sent Events abierto (lo abrió voice.events) o lo abre esta función (own = true).
  attach(user, id, res, req, { name = '', kind = '', own = false } = {}) {
    if (!isDevId(id)) return false;
    const d = this.device(user.id, id, true);
    if (name) d.name = String(name).slice(0, 40);
    if (KINDS.has(kind)) d.kind = kind;
    d.seen = this.now();
    if (own) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(`data: ${JSON.stringify({ action: 'hello', aparato: id })}\n\n`);
    }
    d.conns.add(res);
    // Lo que se mandó mientras no estaba conectado.
    for (const o of d.orders.splice(0)) res.write(`data: ${JSON.stringify(o)}\n\n`);
    const ping = own ? setInterval(() => res.write(': ping\n\n'), 25000) : null;
    req.on('close', () => { if (ping) clearInterval(ping); d.conns.delete(res); d.seen = this.now(); });
    return true;
  }

  // Manda una orden a un aparato: por su conexión en vivo o, si no tiene, en su próximo reporte.
  send(userId, id, msg) {
    const d = this.device(userId, id);
    if (!d) return false;
    if (d.conns.size) {
      const data = `data: ${JSON.stringify(msg)}\n\n`;
      for (const r of d.conns) r.write(data);
    } else {
      d.orders.push(msg);
      if (d.orders.length > 20) d.orders.shift();
    }
    return true;
  }

  command(user, id, body = {}, from = null) {
    const d = this.device(user.id, id);
    if (!d || !this.online(d)) throw err(404, 'Ese aparato ya no está conectado');
    const action = String(body.action || '');
    if (!ACTIONS.has(action)) throw err(400, 'Orden no válida');
    const msg = { action, from: from || undefined };
    if (action === 'play') {
      if (!isSong(body.id) && !isSong(body.item)) throw err(400, 'Falta la canción');
      msg.id = body.id || body.item;
      msg.t = Math.max(0, Number(body.t) || 0);
      if (Array.isArray(body.queue)) { msg.queue = body.queue.filter(isSong).slice(0, 200); msg.index = Math.max(0, msg.queue.indexOf(msg.id)); }
    }
    if (action === 'seek') msg.t = Math.max(0, Number(body.t) || 0);
    if (action === 'volume') { const v = Number(body.v); if (!Number.isFinite(v)) throw err(400, 'Volumen no válido'); msg.v = Math.min(1, Math.max(0, v)); }
    if (action === 'jump') { if (!Number.isInteger(body.index) || body.index < 0) throw err(400, 'Lugar no válido'); msg.index = body.index; }
    if (action === 'add') { msg.ids = [].concat(body.ids || []).filter(isSong).slice(0, 100); msg.next = !!body.next; if (!msg.ids.length) throw err(400, 'Faltan canciones'); }
    this.send(user.id, id, msg);
    // Se adelanta el estado guardado para que la pantalla de quien manda cambie de una vez.
    if (d.state) {
      if (action === 'pause') { d.state.position += d.state.playing ? (this.now() - d.state.at) / 1000 : 0; d.state.playing = false; d.state.at = this.now(); }
      if (action === 'resume') { d.state.playing = true; d.state.at = this.now(); }
      if (action === 'volume') d.state.volume = msg.v;
      if (action === 'seek') { d.state.position = msg.t; d.state.at = this.now(); }
    }
    return { ok: true, device: this.view(d) };
  }

  // Pasa lo que suena en `from` a `to`: la misma fila, la misma canción y el mismo segundo.
  transfer(user, fromId, toId) {
    if (fromId === toId) throw err(400, 'Es el mismo aparato');
    const a = this.device(user.id, fromId);
    const b = this.device(user.id, toId);
    if (!a || !this.online(a)) throw err(404, 'El aparato de donde viene la música ya no está conectado');
    if (!b || !this.online(b)) throw err(404, 'El aparato a donde va la música ya no está conectado');
    const s = a.state && this.view(a).state;
    if (!s || !s.id) throw err(409, `No está sonando nada en ${a.name}`);
    const queue = s.queue.length ? s.queue : [s.id];
    this.send(user.id, toId, { action: 'play', id: s.id, t: Math.round(s.position * 10) / 10 + 0.5, queue, index: Math.max(0, queue.indexOf(s.id)), volume: s.volume, from: a.name, transfer: true });
    this.send(user.id, fromId, { action: 'stop', to: b.name, transfer: true });
    a.state = { ...a.state, playing: false, position: s.position, at: this.now() };
    return { ok: true, from: a.name, to: b.name, id: s.id, t: s.position };
  }

  // ---------- Grupos (varios cuartos) ----------
  groupsOf(user) {
    return [...this.groups.values()].filter((g) => g.userId === user.id).map((g) => this.groupView(g));
  }

  saveGroups() {
    if (!this.store) return;
    this.store.set('groups', [...this.groups.values()].map((g) => ({ id: g.id, userId: g.userId, name: g.name, members: g.members, queue: g.queue, index: g.index, anchor: { pos: this.positionOf(g) } })));
  }

  getGroup(user, gid) {
    const g = this.groups.get(String(gid));
    if (!g || g.userId !== user.id) throw err(404, 'Ese grupo ya no existe');
    return g;
  }

  cleanMembers(list) {
    const m = [...new Set([].concat(list || []).map(String).filter(isDevId))].slice(0, 12);
    if (m.length < 2) throw err(400, 'Un grupo necesita al menos dos aparatos');
    return m;
  }

  createGroup(user, { name, members } = {}) {
    const mine = [...this.groups.values()].filter((g) => g.userId === user.id);
    if (mine.length >= 10) throw err(400, 'Máximo 10 grupos');
    const g = { id: crypto.randomBytes(5).toString('hex'), userId: user.id, name: String(name || '').trim().slice(0, 40) || 'Toda la casa',
      members: this.cleanMembers(members), queue: [], index: 0, playing: false, anchor: { pos: 0, at: 0 }, version: 0 };
    this.groups.set(g.id, g);
    this.saveGroups();
    return this.groupView(g);
  }

  updateGroup(user, gid, { name, members } = {}) {
    const g = this.getGroup(user, gid);
    const before = new Set(g.members);
    if (name != null) g.name = String(name).trim().slice(0, 40) || g.name;
    if (members != null) g.members = this.cleanMembers(members);
    // A los que salen se les avisa para que dejen de seguir al grupo.
    for (const id of before) if (!g.members.includes(id)) this.send(user.id, id, { action: 'grupo', group: null, left: g.id });
    this.saveGroups();
    this.bump(g);
    return this.groupView(g);
  }

  deleteGroup(user, gid) {
    const g = this.getGroup(user, gid);
    this.groups.delete(g.id);
    for (const id of g.members) this.send(user.id, id, { action: 'grupo', group: null, left: g.id });
    this.saveGroups();
    return { ok: true };
  }

  positionOf(g, at = this.now()) {
    if (!g.playing) return g.anchor.pos;
    return Math.max(0, g.anchor.pos + (at - g.anchor.at) / 1000);
  }

  // Lo que necesita cada aparato del grupo: la fila, cuál suena y el ancla (en hora del server).
  groupView(g) {
    return {
      id: g.id, name: g.name, version: g.version, queue: g.queue, index: g.index, current: g.queue[g.index] || null,
      playing: g.playing, anchor: { pos: Math.round(g.anchor.pos * 1000) / 1000, at: g.anchor.at }, position: this.positionOf(g),
      members: g.members.map((id) => {
        const d = this.device(g.userId, id);
        return { id, name: (d && d.name) || this.saved(g.userId, id).name || 'Aparato', online: !!d && this.online(d), delayMs: this.delayOf(g.userId, id) };
      }),
      serverTime: this.now(),
    };
  }

  bump(g) {
    g.version++;
    const view = this.groupView(g);
    for (const id of g.members) this.send(g.userId, id, { action: 'grupo', group: view });
  }

  groupCommand(user, gid, body = {}) {
    const g = this.getGroup(user, gid);
    const t = this.now();
    const action = String(body.action || '');
    const start = (pos) => { g.anchor = { pos, at: t + LEAD_MS }; g.playing = true; };
    if (action === 'load') {
      const q = [].concat(body.queue || []).filter(isSong).slice(0, 500);
      if (!q.length) throw err(400, 'Faltan canciones');
      g.queue = q;
      g.index = Number.isInteger(body.index) && body.index >= 0 && body.index < q.length ? body.index : 0;
      start(Math.max(0, Number(body.t) || 0));
    } else if (action === 'pause') {
      if (g.playing) g.anchor = { pos: this.positionOf(g, t), at: t };
      g.playing = false;
    } else if (action === 'resume' || action === 'play') {
      if (!g.queue.length) throw err(409, 'El grupo no tiene nada en la fila');
      if (!g.playing) start(g.anchor.pos);
    } else if (action === 'seek') {
      const pos = Math.max(0, Number(body.t) || 0);
      if (g.playing) start(pos); else g.anchor = { pos, at: t };
    } else if (action === 'next' || action === 'previous' || action === 'ended') {
      // «ended» lo manda cada aparato al terminar la canción: solo cuenta el primero de esa canción.
      if (action === 'ended' && body.index !== g.index) return this.groupView(g);
      const i = g.index + (action === 'previous' ? -1 : 1);
      if (i < 0 || i >= g.queue.length) { g.playing = false; g.anchor = { pos: 0, at: t }; } else { g.index = i; start(0); }
    } else if (action === 'jump') {
      if (!Number.isInteger(body.index) || body.index < 0 || body.index >= g.queue.length) throw err(400, 'Lugar no válido');
      g.index = body.index;
      start(0);
    } else throw err(400, 'Orden no válida');
    this.saveGroups();
    this.bump(g);
    return this.groupView(g);
  }

  // ---------- Rutas ----------
  // Devuelve true si atendió. `h`: { sendJSON, readBody }.
  async route(req, res, url, user, { sendJSON, readBody }) {
    const p = url.pathname;
    const m = req.method;
    const body = async () => (m === 'POST' || m === 'PUT' ? await readBody(req).catch(() => ({})) : {});
    const fail = (e) => sendJSON(res, e.status || 500, { error: e.message });
    try {
      if (p === '/api/hora' && m === 'GET') { sendJSON(res, 200, { t: this.now() }); return true; }
      if (p === '/api/aparatos' && m === 'GET') { sendJSON(res, 200, this.list(user, url.searchParams.get('yo'))); return true; }
      if (p === '/api/aparatos/estado' && m === 'POST') { sendJSON(res, 200, this.report(user, await body())); return true; }
      if (p === '/api/aparatos/pasar' && m === 'POST') { const b = await body(); sendJSON(res, 200, this.transfer(user, String(b.from || ''), String(b.to || ''))); return true; }
      let x = /^\/api\/aparatos\/([A-Za-z0-9_-]{6,40})\/(orden|retraso)$/.exec(p);
      if (x && x[2] === 'orden' && m === 'POST') { const b = await body(); sendJSON(res, 200, this.command(user, x[1], b, b.from ? String(b.from).slice(0, 40) : null)); return true; }
      if (x && x[2] === 'retraso' && m === 'PUT') { sendJSON(res, 200, this.setDelay(user, x[1], (await body()).ms)); return true; }
      if (p === '/api/grupos' && m === 'GET') { sendJSON(res, 200, { groups: this.groupsOf(user) }); return true; }
      if (p === '/api/grupos' && m === 'POST') { sendJSON(res, 201, this.createGroup(user, await body())); return true; }
      x = /^\/api\/grupos\/([a-f0-9]{10})(\/orden)?$/.exec(p);
      if (x && !x[2] && m === 'GET') { sendJSON(res, 200, this.groupView(this.getGroup(user, x[1]))); return true; }
      if (x && !x[2] && m === 'PUT') { sendJSON(res, 200, this.updateGroup(user, x[1], await body())); return true; }
      if (x && !x[2] && m === 'DELETE') { sendJSON(res, 200, this.deleteGroup(user, x[1])); return true; }
      if (x && x[2] && m === 'POST') { sendJSON(res, 200, this.groupCommand(user, x[1], await body())); return true; }
    } catch (e) { fail(e); return true; }
    return false;
  }
}

module.exports = { Aparatos, ONLINE_MS, LEAD_MS };
