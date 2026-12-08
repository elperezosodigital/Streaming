// Pedidos de música: los usuarios piden un artista, álbum o canción; el administrador los marca
// como agregados o rechazados, y cada quien ve en qué va lo suyo.
'use strict';

const crypto = require('crypto');
const { JsonStore } = require('./store');

const KINDS = ['artista', 'album', 'cancion'];
const STATUSES = ['pendiente', 'agregado', 'rechazado'];
const clip = (v, n) => String(v == null ? '' : v).trim().slice(0, n);

class Requests {
  constructor(file) {
    this.store = new JsonStore(file);
  }

  list() { return this.store.get('list') || []; }
  save(list) { this.store.set('list', list); }

  // El administrador ve todos; los demás, solo los suyos. Lo más nuevo primero.
  visibleTo(user) {
    const all = user.admin ? this.list() : this.list().filter((r) => r.userId === user.id);
    return [...all].sort((a, b) => b.createdAt - a.createdAt);
  }

  create(user, body = {}) {
    const kind = KINDS.includes(body.kind) ? body.kind : 'album';
    const artist = clip(body.artist, 120);
    const title = clip(body.title, 160);
    const note = clip(body.note, 500);
    if (!artist && !title) throw new Error('Escribe al menos el artista o el nombre');
    if (kind !== 'artista' && !title) throw new Error(kind === 'album' ? 'Escribe el nombre del álbum' : 'Escribe el nombre de la canción');
    const mine = this.list().filter((r) => r.userId === user.id && r.status === 'pendiente');
    if (mine.length >= 50) throw new Error('Tienes demasiados pedidos pendientes');
    const now = Date.now();
    const req = { id: crypto.randomBytes(6).toString('hex'), userId: user.id, userName: user.name, kind,
      artist: artist || null, title: kind === 'artista' ? null : title, note: note || null,
      status: 'pendiente', adminNote: null, createdAt: now, updatedAt: now };
    this.save([...this.list(), req]);
    return req;
  }

  // Solo el administrador cambia el estado o deja una respuesta.
  update(user, id, body = {}) {
    if (!user.admin) throw Object.assign(new Error('Solo el administrador puede hacer esto'), { status: 403 });
    const list = this.list();
    const r = list.find((x) => x.id === id);
    if (!r) throw Object.assign(new Error('No existe'), { status: 404 });
    if (body.status !== undefined) {
      if (!STATUSES.includes(body.status)) throw new Error('Estado no válido');
      r.status = body.status;
    }
    if (body.adminNote !== undefined) r.adminNote = clip(body.adminNote, 300) || null;
    r.updatedAt = Date.now();
    this.save(list);
    return r;
  }

  // El dueño puede borrar su pedido mientras está pendiente; el administrador, cualquiera.
  remove(user, id) {
    const r = this.list().find((x) => x.id === id);
    if (!r) throw Object.assign(new Error('No existe'), { status: 404 });
    if (!user.admin && (r.userId !== user.id || r.status !== 'pendiente')) {
      throw Object.assign(new Error('Solo puedes borrar tus pedidos pendientes'), { status: 403 });
    }
    this.save(this.list().filter((x) => x.id !== id));
  }

  // Marca que el pedido ya quedó en la lista de descargas de TicoVibes Listas (ver listas.js).
  markListed(id) {
    const list = this.list();
    const r = list.find((x) => x.id === id);
    if (!r || r.listed) return;
    r.listed = true;
    this.save(list);
  }

  removeUser(userId) { this.save(this.list().filter((r) => r.userId !== userId)); }
  pendingCount() { return this.list().filter((r) => r.status === 'pendiente').length; }
}

module.exports = { Requests, KINDS, STATUSES };
