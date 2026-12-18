// Canales propios 24/7 en versión liviana (como Tunarr o ErsatzTV, pero sin convertir sin parar):
// el administrador arma un canal con una regla (una serie, un género, una década o una saga) y el server
// calcula qué toca AHORA según la hora, siempre igual para todos (horario determinístico). Al entrar al canal
// se abre ese archivo normal (/stream o HLS, como cualquier película) desde el minuto que corresponde.
// No hay nada corriendo de fondo: si nadie ve el canal, el server no hace nada.
'use strict';

const path = require('path');
const crypto = require('crypto');
const { JsonStore } = require('./store');

const RULES = ['serie', 'genero', 'decada', 'saga'];
const ANCHOR = Date.UTC(2026, 0, 1, 6, 0, 0); // 1 de enero de 2026, medianoche en Costa Rica
const DEFAULT_MOVIE = 100 * 60; // si todavía no se sabe cuánto dura
const DEFAULT_EP = 40 * 60;

const clip = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
const norm = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
function err(message, status = 400) { return Object.assign(new Error(message), { status }); }

// Barajado que siempre da lo mismo con la misma semilla (cada vuelta completa del canal cambia el orden).
function seeded(seed) {
  let h = crypto.createHash('sha256').update(String(seed)).digest().readUInt32LE(0) || 1;
  return () => { h ^= h << 13; h >>>= 0; h ^= h >>> 17; h ^= h << 5; h >>>= 0; return h / 4294967296; };
}
function shuffled(list, seed) {
  const a = [...list];
  const rnd = seeded(seed);
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
// Lo que dura cada programa en el horario: su duración real (redondeada hacia arriba, para no empezar después
// del final); si todavía no se sabe, un largo típico de episodio o de película.
const lenOf = (it) => (it.duration > 0 ? Math.max(1, Math.ceil(it.duration)) : (it.category === 'show' ? DEFAULT_EP : DEFAULT_MOVIE));

class Canales {
  constructor({ dataDir, now = () => Date.now() } = {}) {
    this.store = new JsonStore(path.join(dataDir, 'canales.json'));
    this.now = now;
  }

  list() { return this.store.get('list') || []; }
  save(list) { this.store.set('list', list); this.store.saveNow(); }
  get(id) { return this.list().find((c) => c.id === id) || null; }

  check(body) {
    const rule = RULES.includes(body.rule) ? body.rule : null;
    if (!rule) throw err('Elija qué pasa el canal: una serie, un género, una década o una saga');
    const value = clip(body.value, 120);
    if (!value) throw err('Falta decir cuál (la serie, el género, la década o la saga)');
    if (rule === 'decada' && !/^(19|20)\d0$/.test(value)) throw err('La década se escribe así: 1990');
    return { rule, value };
  }

  add(body = {}) {
    const { rule, value } = this.check(body);
    const c = { id: crypto.randomBytes(6).toString('hex'), name: clip(body.name, 60) || value, rule, value,
      shuffle: body.shuffle !== false, number: clip(body.number, 4) || null, createdAt: this.now() };
    this.save([...this.list(), c]);
    return c;
  }

  update(id, body = {}) {
    const list = this.list();
    const i = list.findIndex((c) => c.id === id);
    if (i < 0) throw err('No existe ese canal', 404);
    const c = { ...list[i] };
    if (body.rule !== undefined || body.value !== undefined) Object.assign(c, this.check({ rule: body.rule ?? c.rule, value: body.value ?? c.value }));
    if (body.name !== undefined) c.name = clip(body.name, 60) || c.value;
    if (body.number !== undefined) c.number = clip(body.number, 4) || null;
    if (body.shuffle !== undefined) c.shuffle = !!body.shuffle;
    this.save(list.map((x, k) => (k === i ? c : x)));
    return c;
  }

  remove(id) {
    if (!this.get(id)) throw err('No existe ese canal', 404);
    this.save(this.list().filter((c) => c.id !== id));
  }

  // Lo que entra en el canal, en su orden base. library: { items: Map, shows: Map }.
  itemsOf(c, library) {
    const all = [...library.items.values()].filter((i) => i.kind === 'video');
    const v = norm(c.value);
    let out = [];
    if (c.rule === 'serie') {
      const show = library.shows.get(c.value) || [...library.shows.values()].find((s) => norm(s.name) === v);
      out = show ? all.filter((i) => i.showId === show.id)
        .sort((a, b) => (a.season - b.season) || ((a.episode ?? 1e9) - (b.episode ?? 1e9)) || String(a.title).localeCompare(String(b.title))) : [];
    } else if (c.rule === 'genero') {
      const showsWith = new Set([...library.shows.values()].filter((s) => (s.genres || []).some((g) => norm(g) === v)).map((s) => s.id));
      out = all.filter((i) => (i.category === 'movie' && (i.genres || []).some((g) => norm(g) === v)) || (i.showId && showsWith.has(i.showId)));
    } else if (c.rule === 'decada') {
      const d = Number(c.value);
      out = all.filter((i) => i.category === 'movie' && i.year >= d && i.year <= d + 9);
    } else if (c.rule === 'saga') {
      out = all.filter((i) => i.category === 'movie' && (norm(i.collection) === v || (v.length >= 3 && norm(i.title).includes(v))))
        .sort((a, b) => (a.year || 0) - (b.year || 0));
    }
    return out;
  }

  // Orden de una vuelta completa. Las series en orden siempre van en su orden (se baraja solo si se pidió).
  cycle(c, items, round) {
    return c.shuffle ? shuffled(items, `${c.id}:${round}`) : items;
  }

  // Qué toca en un momento dado: { item, offset (segundos ya pasados), startsAt, endsAt, index, round }.
  at(c, items, when = this.now()) {
    if (!items.length) return null;
    const total = items.reduce((n, it) => n + lenOf(it), 0) * 1000;
    const since = Math.max(0, when - ANCHOR);
    const round = Math.floor(since / total);
    let into = since - round * total;
    const order = this.cycle(c, items, round);
    let start = ANCHOR + round * total;
    for (let i = 0; i < order.length; i++) {
      const len = lenOf(order[i]) * 1000;
      if (into < len) return { item: order[i], offset: Math.floor(into / 1000), startsAt: start, endsAt: start + len, index: i, round };
      into -= len; start += len;
    }
    return null;
  }

  // Lo que viene: `count` programas desde ahora (para «a continuación» y la grilla).
  schedule(c, items, count = 6, when = this.now()) {
    const out = [];
    let t = when;
    for (let k = 0; k < count; k++) {
      const cur = this.at(c, items, t);
      if (!cur) break;
      out.push(cur);
      t = cur.endsAt + 1;
    }
    return out;
  }

  // Lo que ven las apps de un canal (solo con los títulos que la persona puede ver).
  view(c, items) {
    const sched = this.schedule(c, items, 2);
    const label = (s) => (s ? { id: s.item.id, title: progTitle(s.item), start: s.startsAt, stop: s.endsAt } : null);
    return { id: c.id, name: c.name, number: c.number || null, rule: c.rule, value: c.value, count: items.length,
      poster: sched[0] ? `/art/${sched[0].item.showId || sched[0].item.id}` : null,
      now: label(sched[0]), next: label(sched[1]) };
  }

  admin(c, items) { return { ...this.view(c, items), shuffle: !!c.shuffle }; }
}

function progTitle(it) {
  if (it.showId) return `${it.showName || 'Serie'}${it.season != null && it.episode != null ? ` · T${it.season} E${it.episode}` : ''}${it.title ? ` · ${it.title}` : ''}`;
  return `${it.title}${it.year ? ` (${it.year})` : ''}`;
}

// Opciones para armar un canal: series, géneros, décadas y sagas que hay en la biblioteca.
function choices(library) {
  const movies = [...library.items.values()].filter((i) => i.kind === 'video' && i.category === 'movie');
  const genres = new Map();
  for (const t of [...movies, ...library.shows.values()]) for (const g of t.genres || []) genres.set(norm(g), g);
  const decades = new Set(movies.filter((m) => m.year).map((m) => Math.floor(m.year / 10) * 10));
  const sagas = new Map();
  for (const m of movies) if (m.collection) sagas.set(m.collection, (sagas.get(m.collection) || 0) + 1);
  return {
    series: [...library.shows.values()].map((s) => ({ id: s.id, name: s.name })).sort((a, b) => a.name.localeCompare(b.name, 'es')),
    generos: [...genres.values()].sort((a, b) => a.localeCompare(b, 'es')),
    decadas: [...decades].sort().map(String),
    sagas: [...sagas.entries()].filter(([, n]) => n >= 2).map(([name]) => name).sort((a, b) => a.localeCompare(b, 'es')),
  };
}

module.exports = { Canales, choices, progTitle, ANCHOR };
