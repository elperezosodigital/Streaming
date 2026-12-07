// Lo de cada usuario que no es progreso: su biblioteca de música (canciones que agregó),
// sus emisoras favoritas y recientes, y cuántas veces escuchó cada canción (para Explorar).
'use strict';

const path = require('path');
const { JsonStore } = require('./store');

const MAX_SONGS = 50000;
const MAX_RECENT = 12;
const MAX_FAV = 200;
const isId = (v) => typeof v === 'string' && /^[a-f0-9]{12,16}$/.test(v);

class Personal {
  constructor(dataDir) {
    this.store = new JsonStore(path.join(dataDir, 'personal.json'));
  }

  of(userId) {
    const d = this.store.get(`u:${userId}`) || {};
    return { songs: d.songs || [], radioFav: d.radioFav || [], radioRecent: d.radioRecent || [], plays: d.plays || {} };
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
function explore({ userId, items, personal, progressOf, userList, limit = 20 }) {
  const audio = items.filter((i) => i.kind === 'audio');
  const video = items.filter((i) => i.kind === 'video');
  const byId = new Map(items.map((i) => [i.id, i]));
  const others = userList.filter((u) => u.id !== userId);
  const all = personal.everyone();
  const mine = personal.of(userId);

  // Lo nuevo: canciones y videos más recientes (por fecha del archivo).
  const newest = [...items].sort((a, b) => (b.mtime || 0) - (a.mtime || 0)).slice(0, limit * 3).map((i) => i.id);

  // Lo más escuchado en la casa (todas las personas juntas).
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

  return { newest, topMusic, topVideo, watching: dedupe(watching).slice(0, limit), family, genres, counts: { audio: audio.length, video: video.length } };
}

function dedupe(list) {
  const seen = new Set();
  return list.filter((w) => { const k = w.user + w.id; if (seen.has(k)) return false; seen.add(k); return true; });
}

module.exports = { Personal, explore };
