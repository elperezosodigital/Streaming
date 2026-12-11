// Pedidos: los usuarios piden un artista, álbum, canción, película o serie; el administrador los marca
// como agregados o rechazados, y cada quien ve en qué va lo suyo.
'use strict';

const crypto = require('crypto');
const { JsonStore } = require('./store');

const KINDS = ['artista', 'album', 'cancion', 'pelicula', 'serie'];
const VIDEO = ['pelicula', 'serie'];
// Carátulas y pósters que vienen de Identificar: solo de estos sitios.
const IMAGE_HOSTS = [process.env.CAA_URL || 'https://coverartarchive.org', process.env.TMDB_IMAGE_URL || 'https://image.tmdb.org/t/p'];
const cleanImage = (v) => { const s = clip(v, 300); return s && IMAGE_HOSTS.some((h) => s.startsWith(h + '/')) && !/[\s"'<>]/.test(s) ? s : null; };
const cleanExtId = (v) => { const s = clip(v, 80); return /^(mb:[0-9a-f-]{36}|tmdb:(movie|tv):\d{1,10})$/.test(s) ? s : null; };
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
    const video = VIDEO.includes(kind);
    const artist = video ? '' : clip(body.artist, 120);
    const title = clip(body.title, 160);
    const note = clip(body.note, 500);
    if (!artist && !title) throw new Error(video ? `Escribe el nombre de la ${kind === 'serie' ? 'serie' : 'película'}` : 'Escribe al menos el artista o el nombre');
    if (kind !== 'artista' && !title) throw new Error(kind === 'album' ? 'Escribe el nombre del álbum' : 'Escribe el nombre de la canción');
    const mine = this.list().filter((r) => r.userId === user.id && r.status === 'pendiente');
    if (mine.length >= 50) throw new Error('Tienes demasiados pedidos pendientes');
    const extId = cleanExtId(body.extId);
    const year = /^\d{4}$/.test(String(body.year || '')) ? String(body.year) : null;
    if (mine.some((r) => r.kind === kind && ((extId && r.extId === extId)
      || (r.title || '').toLowerCase() === title.toLowerCase() && (r.artist || '').toLowerCase() === artist.toLowerCase()))) {
      throw new Error('Ya lo pediste: está en tus pedidos pendientes');
    }
    const now = Date.now();
    const req = { id: crypto.randomBytes(6).toString('hex'), userId: user.id, userName: user.name, kind,
      // Película o serie: artista vacío (no null), así las apps viejas que esperan texto no fallan.
      artist: video ? '' : (artist || null), title: kind === 'artista' ? null : title, note: note || null,
      year, image: cleanImage(body.image), extId,
      status: 'pendiente', adminNote: null, createdAt: now, updatedAt: now };
    this.save([...this.list(), req]);
    return req;
  }

  // Pedidos que hace el propio sistema (p. ej. las canciones del Top 100 que no están en la biblioteca).
  // Sin el tope de 50 pendientes: quien llama ya revisó que no estén repetidos.
  createMany(owner, entries) {
    const now = Date.now();
    const made = entries.map((e, i) => ({ id: crypto.randomBytes(6).toString('hex'), userId: owner.id, userName: owner.name,
      kind: KINDS.includes(e.kind) ? e.kind : 'cancion', artist: clip(e.artist, 120) || null, title: clip(e.title, 160) || null,
      note: clip(e.note, 500) || null, year: null, image: cleanImage(e.image), extId: null, auto: true,
      status: 'pendiente', adminNote: null, createdAt: now + i, updatedAt: now + i }));
    this.save([...this.list(), ...made]);
    return made;
  }

  // Corregir el nombre de un pedido (p. ej. para que coincida con cómo quedó en la biblioteca).
  // El dueño puede mientras está pendiente; el administrador, siempre. Devuelve { before, after }.
  edit(user, id, body = {}) {
    const list = this.list();
    const r = list.find((x) => x.id === id);
    if (!r) throw Object.assign(new Error('No existe'), { status: 404 });
    if (!user.admin && (r.userId !== user.id || r.status !== 'pendiente')) {
      throw Object.assign(new Error('Solo puedes editar tus pedidos pendientes'), { status: 403 });
    }
    const before = { ...r };
    const video = VIDEO.includes(r.kind);
    // Texto vacío y no null: las apps esperan texto en artista.
    if (body.artist !== undefined && !video) r.artist = clip(body.artist, 120);
    if (body.title !== undefined && r.kind !== 'artista') r.title = clip(body.title, 160) || null;
    if (body.year !== undefined) r.year = /^\d{4}$/.test(String(body.year || '')) ? String(body.year) : null;
    if (r.kind === 'artista' ? !r.artist : !r.title) {
      throw new Error(r.kind === 'artista' ? 'Escribe el nombre del artista' : 'El nombre no puede quedar vacío');
    }
    // Si cambió el nombre, el id de internet (Identificar) ya no corresponde.
    if (r.title !== before.title || r.artist !== before.artist) r.extId = null;
    r.updatedAt = Date.now();
    this.save(list);
    return { before, after: r };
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
  markListed(id, listed = true) {
    const list = this.list();
    const r = list.find((x) => x.id === id);
    if (!r || !!r.listed === listed) return;
    r.listed = listed;
    this.save(list);
  }

  removeUser(userId) { this.save(this.list().filter((r) => r.userId !== userId)); }
  pendingCount() { return this.list().filter((r) => r.status === 'pendiente').length; }
}

module.exports = { Requests, KINDS, STATUSES, VIDEO };
