// Detalles de la música de cada persona (como Roon, Apple Music y Spotify):
//   - Seguir escuchando en otro aparato: la fila completa, la canción y el minuto se guardan en el servidor
//     (cada tanto y al pausar). Al abrir otro aparato sale «Seguir donde ibas en <aparato>». Se guardan
//     también las últimas 10 filas para volver a ellas.
//   - Fijados arriba: hasta 6 playlists, álbumes o artistas al principio de la biblioteca.
//   - Carpetas de playlists.
//   - Posponer una canción: no sale en mezclas ni en el autoplay por 30 días.
//   - Excluir una escucha de mis gustos (se deshace lo que contó esa reproducción).
//   - Aleatorio de álbumes completos: los álbumes en desorden, cada uno con sus canciones en orden.
//   - Playlists inteligentes: reglas (género, año, artista, BPM, tono, agregado hace poco, más escuchadas,
//     nunca escuchadas, calificación, Atmos) que se calculan cada vez que se abren, así se actualizan solas.
// Todo se guarda en data/musica.json, por usuario.
'use strict';

const path = require('path');
const crypto = require('crypto');
const { JsonStore } = require('./store');

const DAY = 86400000;
const MAX_QUEUE = 500;
const HISTORY = 10;
const MAX_PINS = 6;
const MAX_FOLDERS = 50;
const MAX_SMART = 50;
const SNOOZE_DAYS = 30;
const isSong = (v) => typeof v === 'string' && /^[a-f0-9]{16}$/.test(v);
const isPl = (v) => typeof v === 'string' && /^[a-f0-9]{12}$/.test(v);
const clean = (s, n = 80) => String(s == null ? '' : s).replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const fold = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const err = (m, status = 400) => Object.assign(new Error(m), { status });
const newId = () => crypto.randomBytes(6).toString('hex');

const artistOf = (it) => String(it.albumArtist || it.artist || String(it.folder || '').split(' / ')[0] || '').trim();
const albumOf = (it) => String(it.album || String(it.folder || '').split(' / ')[1] || '').trim();
const albumKey = (it) => `${artistOf(it).toLowerCase()}|${albumOf(it).toLowerCase()}`;
const trackOrder = (a, b) => (a.disc || 1) - (b.disc || 1) || (a.track || 999) - (b.track || 999) || String(a.title).localeCompare(String(b.title), 'es');

// Al azar con semilla (la misma playlist inteligente «al azar» sale igual todo el día en todos los aparatos).
function seeded(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  let a = h >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function shuffle(list, rand) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

// ---------- Aleatorio de álbumes completos ----------
// Los álbumes en desorden; dentro de cada uno, las canciones en su orden (disco y número).
function albumShuffle(audio, { rand = Math.random, maxSongs = MAX_QUEUE, onlyIds = null } = {}) {
  const groups = new Map();
  for (const it of audio) {
    if (it.kind !== 'audio' || (onlyIds && !onlyIds.has(it.id))) continue;
    const k = albumKey(it);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(it);
  }
  const out = [];
  for (const songs of shuffle([...groups.values()], rand)) {
    if (out.length >= maxSongs) break;
    out.push(...songs.sort(trackOrder).map((s) => s.id));
  }
  return out.slice(0, maxSongs);
}

// ---------- Playlists inteligentes ----------
// Cada regla: { field, op, value }. Campos y operaciones que se aceptan (lo demás se ignora al guardar).
const FIELDS = {
  genero: ['es', 'no_es'],
  anio: ['es', 'antes', 'despues', 'entre'],
  artista: ['es', 'contiene', 'no_es'],
  bpm: ['mayor', 'menor', 'entre'],
  tono: ['es'],
  agregado: ['ultimos_dias'],
  escuchada: ['mas_de', 'nunca', 'no_en_dias'],
  calificacion: ['me_gusta', 'me_encanta', 'no_me_gusta'],
  atmos: ['si', 'no'],
};
const SORTS = ['azar', 'mas_escuchadas', 'recientes', 'titulo', 'anio', 'artista'];

function cleanRule(r) {
  if (!r || !FIELDS[r.field] || !FIELDS[r.field].includes(r.op)) return null;
  let value = r.value;
  if (['anio', 'bpm', 'agregado', 'escuchada'].includes(r.field)) {
    const nums = [].concat(value).map(Number).filter((n) => Number.isFinite(n)).slice(0, 2);
    if (r.op === 'entre') { if (nums.length < 2) return null; value = [Math.min(...nums), Math.max(...nums)]; }
    else if (r.op === 'nunca') value = null;
    else { if (!nums.length) return null; value = nums[0]; }
  } else if (['genero', 'artista', 'tono'].includes(r.field)) {
    value = clean(value, 80);
    if (!value) return null;
  } else value = null;
  return { field: r.field, op: r.op, value };
}

function cleanSmart(body = {}, old = {}) {
  const name = clean(body.name ?? old.name, 60);
  if (!name) throw err('Ponle un nombre a la playlist');
  const rules = (Array.isArray(body.rules) ? body.rules : old.rules || []).map(cleanRule).filter(Boolean).slice(0, 12);
  if (!rules.length) throw err('Agrega al menos una regla');
  const sort = SORTS.includes(body.sort) ? body.sort : (old.sort || 'azar');
  const limit = Math.max(1, Math.min(500, Math.round(Number(body.limit ?? old.limit) || 100)));
  return { name, match: (body.match ?? old.match) === 'any' ? 'any' : 'all', rules, sort, limit };
}

// ¿La canción cumple la regla? mine: lo de la persona (plays y ratings). now: para «hace N días».
function ruleMatch(r, it, { plays, ratings, now }) {
  const v = r.value;
  switch (r.field) {
    case 'genero': {
      const has = (it.genres || []).some((g) => fold(g) === fold(v) || fold(g).includes(fold(v)));
      return r.op === 'es' ? has : !has;
    }
    case 'anio': {
      const y = Number(it.year);
      if (!y) return false;
      if (r.op === 'es') return y === v;
      if (r.op === 'antes') return y < v;
      if (r.op === 'despues') return y > v;
      return y >= v[0] && y <= v[1];
    }
    case 'artista': {
      const names = [it.artist, it.albumArtist, artistOf(it)].filter(Boolean).map(fold);
      if (r.op === 'contiene') return names.some((n) => n.includes(fold(v)));
      const is = names.some((n) => n === fold(v));
      return r.op === 'es' ? is : !is;
    }
    case 'bpm': {
      const b = Number(it.bpm);
      if (!b) return false;
      if (r.op === 'mayor') return b > v;
      if (r.op === 'menor') return b < v;
      return b >= v[0] && b <= v[1];
    }
    case 'tono': {
      const k = fold(v).replace(/\s+/g, '');
      return [it.camelot, it.key].filter(Boolean).some((x) => fold(x).replace(/\s+/g, '') === k);
    }
    case 'agregado': return Number(it.mtime) >= now - v * DAY;
    case 'escuchada': {
      const p = plays[it.id];
      const n = p ? p.n || 0 : 0;
      if (r.op === 'nunca') return n === 0;
      if (r.op === 'mas_de') return n > v;
      return !p || !p.at || p.at < now - v * DAY;
    }
    case 'calificacion': {
      const g = ratings[it.id];
      if (r.op === 'me_encanta') return g === 2;
      if (r.op === 'me_gusta') return g === 1 || g === 2;
      return g === -1;
    }
    case 'atmos': return r.op === 'si' ? !!it.atmos : !it.atmos;
    default: return false;
  }
}

// Las canciones de una playlist inteligente (ids), calculadas con lo que hay hoy.
function smartSongs(pl, { audio, mine = {}, now = Date.now(), userId = '' }) {
  const plays = mine.plays || {};
  const ratings = mine.ratings || {};
  const ctx = { plays, ratings, now };
  const hits = audio.filter((it) => it.kind === 'audio' && (pl.match === 'any'
    ? pl.rules.some((r) => ruleMatch(r, it, ctx))
    : pl.rules.every((r) => ruleMatch(r, it, ctx))));
  const n = (it) => (plays[it.id] ? plays[it.id].n || 0 : 0);
  const by = {
    mas_escuchadas: (a, b) => n(b) - n(a) || String(a.title).localeCompare(String(b.title), 'es'),
    recientes: (a, b) => (b.mtime || 0) - (a.mtime || 0),
    titulo: (a, b) => String(a.title).localeCompare(String(b.title), 'es'),
    anio: (a, b) => (a.year || 9999) - (b.year || 9999) || trackOrder(a, b),
    artista: (a, b) => artistOf(a).localeCompare(artistOf(b), 'es') || albumOf(a).localeCompare(albumOf(b), 'es') || trackOrder(a, b),
  };
  const list = pl.sort === 'azar' || !by[pl.sort]
    ? shuffle(hits.sort((a, b) => (a.id < b.id ? -1 : 1)), seeded(`${userId}:${pl.id}:${new Date(now).toDateString()}`))
    : hits.sort(by[pl.sort]);
  return list.slice(0, pl.limit || 100).map((it) => it.id);
}

class Musica {
  constructor({ dataDir, now = () => Date.now() }) {
    this.store = new JsonStore(path.join(dataDir, 'musica.json'));
    this.now = now;
  }

  of(userId) {
    const d = this.store.get(`u:${userId}`) || {};
    return { ...d, colas: d.colas || [], fijados: d.fijados || [], carpetas: d.carpetas || [], pospuestas: d.pospuestas || {},
      excluidas: d.excluidas || [], inteligentes: d.inteligentes || [] };
  }
  put(userId, d) { this.store.set(`u:${userId}`, d); }
  forget(userId) { this.store.delete(`u:${userId}`); }

  // ---------- Seguir escuchando en otro aparato ----------
  // body: { deviceId, device, ids, index, position, shuffled, playing }
  saveQueue(userId, body = {}, { deviceName = '' } = {}) {
    let ids = (Array.isArray(body.ids) ? body.ids : []).filter(isSong);
    let index = Math.max(0, Math.floor(Number(body.index) || 0));
    if (!ids.length) throw err('La fila está vacía');
    // Filas enormes (aleatorio sin fin): un tramo alrededor de la que suena.
    if (ids.length > MAX_QUEUE) {
      const from = Math.max(0, Math.min(index - 20, ids.length - MAX_QUEUE));
      ids = ids.slice(from, from + MAX_QUEUE);
      index -= from;
    }
    index = Math.min(index, ids.length - 1);
    const d = this.of(userId);
    const cola = {
      deviceId: clean(body.deviceId, 64) || 'web', device: clean(body.device, 60) || deviceName || 'Otro aparato',
      ids, index, position: Math.max(0, Math.round(Number(body.position) || 0)), shuffled: !!body.shuffled,
      playing: !!body.playing, at: this.now(),
    };
    const old = d.cola;
    // Si cambió la fila (no solo la canción o el minuto), la anterior pasa al historial.
    if (old && old.ids && old.ids.length && old.ids.join() !== ids.join()) {
      d.colas = [old, ...d.colas.filter((c) => c.ids.join() !== old.ids.join())].slice(0, HISTORY);
    }
    d.cola = cola;
    this.put(userId, d);
    return cola;
  }

  queue(userId) { return this.of(userId).cola || null; }
  history(userId) { return this.of(userId).colas; }
  clearQueue(userId) {
    const d = this.of(userId);
    delete d.cola;
    this.put(userId, d);
  }
  // Volver a una fila anterior: pasa a ser la actual (la actual entra al historial).
  restoreQueue(userId, i, body = {}) {
    const d = this.of(userId);
    const c = d.colas[Number(i)];
    if (!c) throw err('Esa fila ya no está', 404);
    d.colas = d.colas.filter((_, j) => j !== Number(i));
    this.put(userId, d);
    return this.saveQueue(userId, { ...c, deviceId: body.deviceId || c.deviceId, device: body.device || c.device, position: c.position });
  }

  // ---------- Fijados arriba ----------
  pins(userId) { return this.of(userId).fijados; }
  setPins(userId, list) {
    const out = [];
    for (const p of Array.isArray(list) ? list : []) {
      const type = ['playlist', 'album', 'artista', 'inteligente'].includes(p && p.type) ? p.type : null;
      const id = clean(p && p.id, 300);
      if (!type || !id || out.some((x) => x.type === type && x.id === id)) continue;
      out.push({ type, id, name: clean(p.name, 120) || id });
    }
    if (out.length > MAX_PINS) throw err(`Se pueden fijar hasta ${MAX_PINS}`);
    const d = this.of(userId);
    d.fijados = out;
    this.put(userId, d);
    return out;
  }
  togglePin(userId, p) {
    const cur = this.pins(userId);
    const has = cur.some((x) => x.type === p.type && x.id === p.id);
    return this.setPins(userId, has ? cur.filter((x) => !(x.type === p.type && x.id === p.id)) : [...cur, p]);
  }

  // ---------- Carpetas de playlists ----------
  folders(userId) { return this.of(userId).carpetas; }
  saveFolder(userId, body = {}, id = null) {
    const d = this.of(userId);
    const name = clean(body.name, 60);
    const playlists = Array.isArray(body.playlists) ? [...new Set(body.playlists.filter(isPl))].slice(0, 300) : null;
    if (id) {
      const f = d.carpetas.find((x) => x.id === id);
      if (!f) throw err('Esa carpeta no existe', 404);
      if (name) f.name = name;
      if (playlists) f.playlists = playlists;
    } else {
      if (!name) throw err('Ponle un nombre a la carpeta');
      if (d.carpetas.length >= MAX_FOLDERS) throw err('Ya hay demasiadas carpetas');
      d.carpetas.push({ id: newId(), name, playlists: playlists || [] });
    }
    // Una playlist vive en una sola carpeta: si se movió a esta, sale de las otras.
    if (playlists) {
      const target = id || d.carpetas[d.carpetas.length - 1].id;
      for (const f of d.carpetas) if (f.id !== target) f.playlists = f.playlists.filter((x) => !playlists.includes(x));
    }
    this.put(userId, d);
    return d.carpetas;
  }
  deleteFolder(userId, id) {
    const d = this.of(userId);
    d.carpetas = d.carpetas.filter((f) => f.id !== id);
    this.put(userId, d);
    return d.carpetas;
  }

  // ---------- Posponer y excluir ----------
  snoozed(userId) {
    const d = this.of(userId);
    const t = this.now();
    const out = new Set();
    let changed = false;
    for (const [id, until] of Object.entries(d.pospuestas)) {
      if (until > t) out.add(id); else { delete d.pospuestas[id]; changed = true; }
    }
    if (changed) this.put(userId, d);
    return out;
  }
  snooze(userId, id, days = SNOOZE_DAYS) {
    if (!isSong(id)) throw err('No existe', 404);
    const d = this.of(userId);
    const n = Math.max(1, Math.min(365, Number(days) || SNOOZE_DAYS));
    d.pospuestas = { ...d.pospuestas, [id]: this.now() + n * DAY };
    this.put(userId, d);
    return { id, until: d.pospuestas[id] };
  }
  unsnooze(userId, id) {
    const d = this.of(userId);
    d.pospuestas = { ...d.pospuestas };
    delete d.pospuestas[id];
    this.put(userId, d);
    return { id, until: null };
  }
  snoozeList(userId) {
    this.snoozed(userId);
    return Object.entries(this.of(userId).pospuestas).map(([id, until]) => ({ id, until }));
  }
  noteExcluded(userId, id) {
    const d = this.of(userId);
    d.excluidas = [{ id, at: this.now() }, ...d.excluidas].slice(0, 200);
    this.put(userId, d);
  }

  // ---------- Playlists inteligentes ----------
  smartList(userId) { return this.of(userId).inteligentes; }
  smart(userId, id) {
    const pl = this.smartList(userId).find((x) => x.id === id);
    if (!pl) throw err('Esa playlist ya no existe', 404);
    return pl;
  }
  saveSmart(userId, body = {}, id = null) {
    const d = this.of(userId);
    const t = this.now();
    if (id) {
      const i = d.inteligentes.findIndex((x) => x.id === id);
      if (i < 0) throw err('Esa playlist ya no existe', 404);
      d.inteligentes[i] = { ...d.inteligentes[i], ...cleanSmart(body, d.inteligentes[i]), updatedAt: t };
      this.put(userId, d);
      return d.inteligentes[i];
    }
    if (d.inteligentes.length >= MAX_SMART) throw err('Ya hay demasiadas playlists inteligentes');
    const pl = { id: newId(), ...cleanSmart(body), createdAt: t, updatedAt: t };
    d.inteligentes.push(pl);
    this.put(userId, d);
    return pl;
  }
  deleteSmart(userId, id) {
    const d = this.of(userId);
    d.inteligentes = d.inteligentes.filter((x) => x.id !== id);
    d.fijados = d.fijados.filter((x) => !(x.type === 'inteligente' && x.id === id));
    this.put(userId, d);
  }
}

module.exports = { Musica, albumShuffle, smartSongs, cleanSmart, ruleMatch, albumKey, FIELDS, SORTS, SNOOZE_DAYS };
