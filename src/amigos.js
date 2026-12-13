// Amigos: cada usuario solo ve lo de las personas que agregó como amigas (y que aceptaron).
// Sin amistad nadie ve el nombre, la foto, las playlists ni lo que escucha o ve otra persona.
// Se agrega por correo: quien recibe la solicitud la acepta o la rechaza. La amistad es de ida y vuelta.
'use strict';

const crypto = require('crypto');
const path = require('path');
const { JsonStore } = require('./store');

const MAX_PENDING = 50; // solicitudes sin responder que una persona puede tener mandadas
const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

class Amigos {
  constructor(dataDir) {
    // pairs: { 'a|b': { at } }, requests: { id: { from, to, at } }
    this.store = new JsonStore(path.join(dataDir, 'amigos.json'));
    if (!this.store.get('pairs')) this.store.set('pairs', {});
    if (!this.store.get('requests')) this.store.set('requests', {});
  }

  pairs() { return this.store.get('pairs'); }
  requests() { return this.store.get('requests'); }

  areFriends(a, b) { return !!a && !!b && a !== b && !!this.pairs()[pairKey(a, b)]; }

  // Ids de los amigos de una persona.
  of(userId) {
    const out = [];
    for (const k of Object.keys(this.pairs())) {
      const [a, b] = k.split('|');
      if (a === userId) out.push(b); else if (b === userId) out.push(a);
    }
    return out;
  }

  // La persona y sus amigos: lo que puede "ver" de la casa.
  circle(userId) { return new Set([userId, ...this.of(userId)]); }

  incoming(userId) {
    return Object.entries(this.requests()).filter(([, r]) => r.to === userId).map(([id, r]) => ({ id, from: r.from, at: r.at }))
      .sort((a, b) => b.at - a.at);
  }
  outgoing(userId) {
    return Object.entries(this.requests()).filter(([, r]) => r.from === userId).map(([id, r]) => ({ id, to: r.to, email: r.email, at: r.at }))
      .sort((a, b) => b.at - a.at);
  }

  // Manda una solicitud. Si la otra persona ya le había mandado una, quedan amigos de una vez.
  // Devuelve 'amigos' | 'enviada' | 'ya' (ya eran amigos o ya estaba mandada).
  request(fromId, toId, email = '') {
    if (!fromId || !toId || fromId === toId) return 'nada';
    if (this.areFriends(fromId, toId)) return 'ya';
    const reqs = this.requests();
    const back = Object.entries(reqs).find(([, r]) => r.from === toId && r.to === fromId);
    if (back) { this.befriend(fromId, toId); return 'amigos'; }
    if (Object.values(reqs).some((r) => r.from === fromId && r.to === toId)) return 'ya';
    if (Object.values(reqs).filter((r) => r.from === fromId).length >= MAX_PENDING) {
      throw Object.assign(new Error('Tienes demasiadas solicitudes sin responder'), { status: 429 });
    }
    const id = crypto.randomBytes(6).toString('hex');
    this.store.set('requests', { ...reqs, [id]: { from: fromId, to: toId, email: String(email).slice(0, 120), at: Date.now() } });
    this.store.saveNow();
    return 'enviada';
  }

  // Quien recibió la solicitud la acepta.
  accept(userId, reqId) {
    const r = this.requests()[reqId];
    if (!r || r.to !== userId) throw Object.assign(new Error('Esa solicitud ya no existe'), { status: 404 });
    this.befriend(r.from, r.to);
    return r.from;
  }

  // Rechazar (quien la recibió) o cancelar (quien la mandó).
  dropRequest(userId, reqId) {
    const r = this.requests()[reqId];
    if (!r || (r.to !== userId && r.from !== userId)) throw Object.assign(new Error('Esa solicitud ya no existe'), { status: 404 });
    const reqs = { ...this.requests() };
    delete reqs[reqId];
    this.store.set('requests', reqs);
    this.store.saveNow();
  }

  befriend(a, b) {
    const reqs = Object.fromEntries(Object.entries(this.requests()).filter(([, r]) => !((r.from === a && r.to === b) || (r.from === b && r.to === a))));
    this.store.set('requests', reqs);
    this.store.set('pairs', { ...this.pairs(), [pairKey(a, b)]: { at: Date.now() } });
    this.store.saveNow();
  }

  unfriend(a, b) {
    const pairs = { ...this.pairs() };
    if (!pairs[pairKey(a, b)]) throw Object.assign(new Error('No son amigos'), { status: 404 });
    delete pairs[pairKey(a, b)];
    this.store.set('pairs', pairs);
    this.store.saveNow();
  }

  // Cuando se borra un usuario.
  forgetUser(id) {
    this.store.set('pairs', Object.fromEntries(Object.entries(this.pairs()).filter(([k]) => !k.split('|').includes(id))));
    this.store.set('requests', Object.fromEntries(Object.entries(this.requests()).filter(([, r]) => r.from !== id && r.to !== id)));
    this.store.saveNow();
  }
}

module.exports = { Amigos };
