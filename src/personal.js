// Lo de cada usuario que no es progreso: su biblioteca de música (canciones que agregó),
// sus emisoras favoritas y recientes, y cuántas veces escuchó cada canción (para Explorar).
'use strict';

const path = require('path');
const { JsonStore } = require('./store');

const MAX_SONGS = 50000;
const MAX_RECENT = 12;
const MAX_FAV = 200;
const MAX_PLAYLISTS = 500;
const MAX_PLAYLIST_SONGS = 10000;
const isId = (v) => typeof v === 'string' && /^[a-f0-9]{12,16}$/.test(v);
const uniqIds = (list) => [...new Set([].concat(list || []).filter(isId))].slice(0, MAX_PLAYLIST_SONGS);
function cleanName(name) {
  const n = String(name == null ? '' : name).replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
  if (!n) throw Object.assign(new Error('La playlist necesita un nombre'), { status: 400 });
  return n;
}

// Quién agregó cada canción (en las compartidas se muestra «agregada por …»).
function noteAdded(pl, userId, add) {
  const ids = [].concat(add || []).filter(isId).filter((x) => !pl.songs.includes(x));
  if (!ids.length) return;
  pl.addedBy = pl.addedBy || {};
  for (const x of ids) pl.addedBy[x] = userId;
}

class Personal {
  constructor(dataDir) {
    this.store = new JsonStore(path.join(dataDir, 'personal.json'));
  }

  of(userId) {
    const d = this.store.get(`u:${userId}`) || {};
    // ...d: lo demás de la persona (podcasts, progreso de audiolibros) se conserva al guardar.
    return { ...d, songs: d.songs || [], playlists: d.playlists || [], radioFav: d.radioFav || [], radioRecent: d.radioRecent || [], plays: d.plays || {},
      ratings: d.ratings || {} };
  }
  put(userId, d) { this.store.set(`u:${userId}`, d); }
  forget(userId) { this.store.delete(`u:${userId}`); }

  // ---------- Mi biblioteca de música ----------
  songs(userId) { return this.of(userId).songs; }
  changeSongs(userId, { add = [], remove = [] } = {}) {
    const d = this.of(userId);
    const set = new Set(d.songs);
    for (const id of [].concat(remove)) if (isId(id)) set.delete(id);
    for (const id of [].concat(add)) if (isId(id) && set.size < MAX_SONGS) set.add(id);
    d.songs = [...set];
    this.put(userId, d);
    return d.songs;
  }

  // ---------- Me gusta / No me gusta (películas y series, como Netflix) ----------
  // { id: 1 (me gusta) | 2 (me encanta) | -1 (no es para mí) }. Para una serie se usa el id de la serie.
  ratings(userId) { return this.of(userId).ratings; }
  rate(userId, id, value) {
    if (!isId(id)) throw Object.assign(new Error('No existe'), { status: 404 });
    const v = Number(value);
    const d = this.of(userId);
    d.ratings = { ...d.ratings };
    if ([1, 2, -1].includes(v)) d.ratings[id] = v; else delete d.ratings[id];
    this.put(userId, d);
    return d.ratings;
  }

  // ---------- Playlists de cada usuario ----------
  // Cada playlist: { id, name, songs: [ids en orden], createdAt, updatedAt }. Una canción aparece una sola
  // vez por playlist (agregarla otra vez no hace nada).
  playlists(userId) { return this.of(userId).playlists; }
  playlist(userId, id) {
    const pl = this.playlists(userId).find((x) => x.id === id);
    if (!pl) throw Object.assign(new Error('No existe esa playlist'), { status: 404 });
    return pl;
  }
  createPlaylist(userId, { name, songs = [], shared = false } = {}, newId) {
    const d = this.of(userId);
    if (d.playlists.length >= MAX_PLAYLISTS) throw Object.assign(new Error('Ya tiene demasiadas playlists'), { status: 400 });
    const now = Date.now();
    const pl = { id: newId, name: cleanName(name), songs: uniqIds(songs), createdAt: now, updatedAt: now };
    if (shared) pl.shared = true;
    d.playlists = [pl, ...d.playlists];
    this.put(userId, d);
    return pl;
  }
  // name: cambia el nombre. add: al final. remove: quita. songs: orden nuevo completo (para reordenar).
  changePlaylist(userId, id, { name, add = [], remove = [], songs, shared } = {}) {
    const d = this.of(userId);
    const pl = d.playlists.find((x) => x.id === id);
    if (!pl) throw Object.assign(new Error('No existe esa playlist'), { status: 404 });
    if (name !== undefined) pl.name = cleanName(name);
    if (shared !== undefined) { if (shared) pl.shared = true; else delete pl.shared; }
    noteAdded(pl, userId, add);
    let list = Array.isArray(songs) ? uniqIds(songs) : pl.songs;
    const out = new Set([].concat(remove).filter(isId));
    list = list.filter((x) => !out.has(x));
    pl.songs = uniqIds([...list, ...[].concat(add)]);
    pl.updatedAt = Date.now();
    // La que se tocó de último sube arriba, como en Apple Music.
    d.playlists = [pl, ...d.playlists.filter((x) => x.id !== id)];
    this.put(userId, d);
    return pl;
  }
  // ---------- Playlists importadas de otro servicio ----------
  // pending: las canciones que no estaban en la biblioteca al importar ({ title, artist }). Cuando llegan,
  // resolvePending las agrega al final de la playlist y las quita de pending.
  setPending(userId, id, pending, source) {
    const d = this.of(userId);
    const pl = d.playlists.find((x) => x.id === id);
    if (!pl) throw Object.assign(new Error('No existe esa playlist'), { status: 404 });
    const list = [].concat(pending || []).filter((s) => s && s.title).slice(0, 2000)
      .map((s) => ({ title: String(s.title).slice(0, 160), artist: String(s.artist || '').slice(0, 200), ...(s.swap ? { swap: true } : {}) }));
    if (list.length) pl.pending = list; else delete pl.pending;
    if (source) pl.importedFrom = String(source).slice(0, 40);
    this.put(userId, d);
    return pl;
  }
  // find(song) -> id de la canción en la biblioteca o null. Devuelve cuántas se agregaron en total.
  resolvePending(find) {
    let added = 0;
    for (const u of this.everyone()) {
      const d = this.of(u.userId);
      let changed = false;
      for (const pl of d.playlists) {
        if (!Array.isArray(pl.pending) || !pl.pending.length) continue;
        const left = [];
        const ids = [];
        for (const s of pl.pending) {
          const id = find(s);
          if (id && isId(id)) ids.push(id); else left.push(s);
        }
        if (!ids.length) continue;
        pl.songs = uniqIds([...pl.songs, ...ids]);
        if (left.length) pl.pending = left; else delete pl.pending;
        pl.updatedAt = Date.now();
        const set = new Set(d.songs);
        for (const id of ids) set.add(id);
        d.songs = [...set].slice(0, MAX_SONGS);
        added += ids.length;
        changed = true;
      }
      if (changed) this.put(u.userId, d);
    }
    return added;
  }

  // ---------- Playlists compartidas (como las colaborativas de Spotify) ----------
  // El dueño marca la playlist como compartida: toda la casa la ve y cualquiera agrega, quita o reordena
  // canciones. Solo el dueño le cambia el nombre, la deja de compartir o la borra.
  sharedPlaylists(exceptUserId) {
    const out = [];
    for (const u of this.everyone()) {
      if (u.userId === exceptUserId) continue;
      for (const pl of u.playlists || []) if (pl.shared) out.push({ ...pl, owner: u.userId });
    }
    return out.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }
  findPlaylist(id) {
    for (const u of this.everyone()) {
      const pl = (u.playlists || []).find((x) => x.id === id);
      if (pl) return { ownerId: u.userId, pl };
    }
    return null;
  }
  // Otra persona cambia las canciones de una playlist compartida.
  changeShared(byUserId, id, { add = [], remove = [], songs } = {}) {
    const found = this.findPlaylist(id);
    if (!found || !found.pl.shared) throw Object.assign(new Error('No existe esa playlist'), { status: 404 });
    const d = this.of(found.ownerId);
    const pl = d.playlists.find((x) => x.id === id);
    noteAdded(pl, byUserId, add);
    let list = Array.isArray(songs) ? uniqIds(songs) : pl.songs;
    const out = new Set([].concat(remove).filter(isId));
    list = list.filter((x) => !out.has(x));
    pl.songs = uniqIds([...list, ...[].concat(add)]);
    pl.updatedAt = Date.now();
    this.put(found.ownerId, d);
    return { ...pl, owner: found.ownerId };
  }

  deletePlaylist(userId, id) {
    const d = this.of(userId);
    const before = d.playlists.length;
    d.playlists = d.playlists.filter((x) => x.id !== id);
    if (d.playlists.length === before) throw Object.assign(new Error('No existe esa playlist'), { status: 404 });
    this.put(userId, d);
  }

  // ---------- Radio ----------
  radio(userId) { const d = this.of(userId); return { favorites: d.radioFav, recent: d.radioRecent }; }
  favorite(userId, id, on) {
    if (!isId(id)) throw Object.assign(new Error('Emisora no válida'), { status: 400 });
    const d = this.of(userId);
    d.radioFav = d.radioFav.filter((x) => x !== id);
    if (on) d.radioFav.unshift(id);
    d.radioFav = d.radioFav.slice(0, MAX_FAV);
    this.put(userId, d);
    return this.radio(userId);
  }
  listened(userId, id) {
    if (!isId(id)) throw Object.assign(new Error('Emisora no válida'), { status: 400 });
    const d = this.of(userId);
    d.radioRecent = [id, ...d.radioRecent.filter((x) => x !== id)].slice(0, MAX_RECENT);
    this.put(userId, d);
    return this.radio(userId);
  }

  // ---------- Lo que escucha cada uno ----------
  played(userId, id) {
    if (!isId(id)) return;
    const d = this.of(userId);
    const p = d.plays[id] || { n: 0, at: 0 };
    d.plays[id] = { n: p.n + 1, at: Date.now() };
    this.put(userId, d);
  }

  everyone() {
    return Object.entries(this.store.all()).filter(([k]) => k.startsWith('u:')).map(([k, v]) => ({ userId: k.slice(2), ...v }));
  }
}

// Explorar: lo que invita a salir de la rutina. Solo devuelve ids; cada app los busca en su biblioteca
// (por internet no llega el video, así que esos ids simplemente no aparecen).
// only: ids de quienes cuentan (la persona y sus amigos); sin él, toda la casa.
function explore({ userId, items, personal, progressOf, userList, limit = 20, only = null }) {
  const audio = items.filter((i) => i.kind === 'audio');
  const video = items.filter((i) => i.kind === 'video');
  const byId = new Map(items.map((i) => [i.id, i]));
  const others = userList.filter((u) => u.id !== userId);
  const all = personal.everyone().filter((u) => !only || only.has(u.userId));
  const mine = personal.of(userId);

  // Lo nuevo: canciones y videos más recientes (por fecha del archivo).
  const newest = [...items].sort((a, b) => (b.mtime || 0) - (a.mtime || 0)).slice(0, limit * 3).map((i) => i.id);

  // Lo más escuchado por la persona y sus amigos (todos juntos).
  const plays = new Map();
  for (const u of all) for (const [id, p] of Object.entries(u.plays || {})) if (byId.has(id)) plays.set(id, (plays.get(id) || 0) + (p.n || 0));
  const topMusic = [...plays].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([id]) => id);

  // Lo más visto: cuántas personas lo vieron (o lo están viendo).
  const seen = new Map();
  const watching = [];
  const since = Date.now() - 21 * 86400000;
  for (const u of userList) {
    const prog = progressOf(u.id) || {};
    for (const [id, p] of Object.entries(prog)) {
      const it = byId.get(id);
      if (!it || it.kind !== 'video') continue;
      seen.set(id, (seen.get(id) || 0) + 1);
      if (u.id !== userId && !p.finished && (p.updatedAt || 0) > since) watching.push({ user: u.id, name: u.name, id, at: p.updatedAt || 0 });
    }
  }
  const topVideo = [...seen].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([id]) => id);
  watching.sort((a, b) => b.at - a.at);

  // Lo que la familia tiene en su biblioteca y usted no.
  const mineSet = new Set(mine.songs);
  const family = others.map((u) => {
    const d = all.find((x) => x.userId === u.id);
    const songs = ((d && d.songs) || []).filter((id) => byId.has(id) && !mineSet.has(id));
    return { user: u.id, name: u.name, songs: songs.slice(-200).reverse() };
  }).filter((f) => f.songs.length);

  // Géneros por descubrir: los que hay en la casa y la persona casi no escucha.
  const heard = new Map();
  for (const [id, p] of Object.entries(mine.plays)) {
    const it = byId.get(id);
    for (const g of (it && it.genres) || []) heard.set(g, (heard.get(g) || 0) + (p.n || 0));
  }
  const genreCount = new Map();
  for (const it of audio) for (const g of it.genres || []) genreCount.set(g, (genreCount.get(g) || 0) + 1);
  const genres = [...genreCount].filter(([g]) => (heard.get(g) || 0) < 3).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([g]) => g);

  const surprise = surpriseMix({ audio, mine, all, userId });

  return { newest, topMusic, topVideo, watching: dedupe(watching).slice(0, limit), family, genres, surprise, counts: { audio: audio.length, video: video.length } };
}

// Sorpréndeme: una mezcla de canciones de toda la casa que NO están en la biblioteca de la persona,
// parecidas a lo que escucha (sus artistas y géneros), de varios artistas y sin dos seguidas del mismo.
const artistOf = (it) => String(it.albumArtist || it.artist || String(it.folder || '').split(' / ')[0] || '').trim().toLowerCase();

function surpriseMix({ audio, mine, all, userId, size = 60, perArtist = 3, rand = Math.random }) {
  const byId = new Map(audio.map((i) => [i.id, i]));
  const inLib = new Set(mine.songs);
  // Gusto de la persona: lo que escucha (cuántas veces) y lo que tiene en su biblioteca.
  const artistW = new Map();
  const genreW = new Map();
  const add = (it, w) => {
    const a = artistOf(it);
    if (a) artistW.set(a, (artistW.get(a) || 0) + w);
    for (const g of it.genres || []) genreW.set(g, (genreW.get(g) || 0) + w);
  };
  for (const [id, p] of Object.entries(mine.plays || {})) { const it = byId.get(id); if (it) add(it, Math.min(p.n || 1, 20)); }
  for (const id of mine.songs) { const it = byId.get(id); if (it) add(it, 2); }
  const maxA = Math.max(1, ...artistW.values());
  const maxG = Math.max(1, ...genreW.values());
  // Lo que escuchan los demás también suma un poquito (ayuda cuando la persona casi no tiene historial).
  const house = new Map();
  for (const u of all) if (u.userId !== userId) for (const [id, p] of Object.entries(u.plays || {})) house.set(id, (house.get(id) || 0) + (p.n || 0));
  const maxH = Math.max(1, ...house.values());

  const scored = [];
  for (const it of audio) {
    if (inLib.has(it.id)) continue;
    const a = artistOf(it);
    const myPlays = (mine.plays && mine.plays[it.id] && mine.plays[it.id].n) || 0;
    let s = 0.15 + 0.2 * (house.get(it.id) || 0) / maxH;
    s += 1.0 * (artistW.get(a) || 0) / maxA;
    let g = 0;
    for (const x of it.genres || []) g = Math.max(g, (genreW.get(x) || 0) / maxG);
    s += 0.7 * g;
    if (myPlays) s += 0.6; // ya la escuchó pero no la agregó: también es "lo que escucha"
    // Orden aleatorio ponderado (Efraimidis-Spirakis): lo más parecido sale más, pero nunca igual.
    scored.push({ id: it.id, a, k: Math.pow(rand(), 1 / s) });
  }
  scored.sort((x, y) => y.k - x.k);
  const count = new Map();
  const picked = [];
  for (const x of scored) {
    if (picked.length >= size) break;
    if ((count.get(x.a) || 0) >= perArtist) continue;
    count.set(x.a, (count.get(x.a) || 0) + 1);
    picked.push(x);
  }
  // Sin dos seguidas del mismo artista cuando se puede.
  const out = [];
  const rest = picked.slice();
  while (rest.length) {
    const last = out.length ? out[out.length - 1].a : null;
    const left = new Map();
    for (const x of rest) left.set(x.a, (left.get(x.a) || 0) + 1);
    const [big, bigN] = [...left].filter(([a]) => a !== last).sort((p, q) => q[1] - p[1])[0] || [];
    let i = bigN * 2 > rest.length ? rest.findIndex((x) => x.a === big) : rest.findIndex((x) => x.a !== last);
    if (i < 0) i = 0;
    out.push(rest.splice(i, 1)[0]);
  }
  return out.map((x) => x.id);
}

function dedupe(list) {
  const seen = new Set();
  return list.filter((w) => { const k = w.user + w.id; if (seen.has(k)) return false; seen.add(k); return true; });
}

module.exports = { Personal, explore, surpriseMix };
