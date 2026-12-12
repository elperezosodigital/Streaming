'use strict';
// Recomendaciones de películas y series, como Netflix:
//  - «Porque viste X»: lo que TMDB recomienda para X y lo que más se le parece (géneros, reparto, director).
//  - «Recomendado para ti»: todo lo que aún no ha visto, puntuado con sus gustos (me gusta / no es para mí y lo visto).
// Trabaja por «título»: una película o una serie entera (los episodios suman a su serie).

const LIKE_W = { 2: 3, 1: 2, [-1]: -3 };

// Títulos de la biblioteca: { key, type, id, name, genres, cast, director, tmdbId, tmdbRecs, rating, addedAt }.
function titlesOf(items, shows) {
  const out = new Map();
  for (const it of items) {
    if (it.kind !== 'video' || it.category !== 'movie') continue;
    out.set(it.id, { key: it.id, type: 'movie', id: it.id, name: it.title || it.name, genres: it.genres || [],
      cast: it.cast || [], director: it.director || null, tmdbId: it.tmdbId || null, tmdbRecs: it.tmdbRecs || [],
      rating: it.rating || 0, addedAt: it.addedAt || it.mtime || 0 });
  }
  for (const sh of shows) {
    out.set(sh.id, { key: sh.id, type: 'show', id: sh.id, name: sh.name, genres: sh.genres || [], cast: sh.cast || [],
      director: null, tmdbId: sh.tmdbId || null, tmdbRecs: sh.tmdbRecs || [], rating: sh.rating || 0, addedAt: sh.addedAt || 0 });
  }
  return out;
}

// Lo que vio cada título: última vez y si lo terminó (una serie cuenta si vio algún episodio).
function watchedOf(items, progress) {
  const seen = new Map();
  for (const it of items) {
    const p = progress[it.id];
    if (!p || it.kind !== 'video') continue;
    const key = it.category === 'show' ? it.showId : it.id;
    if (!key) continue;
    const much = p.finished || (p.duration > 0 && p.t / p.duration > 0.5);
    const prev = seen.get(key) || { at: 0, much: false };
    seen.set(key, { at: Math.max(prev.at, p.updatedAt || 0), much: prev.much || much });
  }
  return seen;
}

function similarity(a, b) {
  if (a.key === b.key) return 0;
  let s = 0;
  if (a.tmdbId && b.tmdbRecs.includes(a.tmdbId)) s += 4;
  if (b.tmdbId && a.tmdbRecs.includes(b.tmdbId)) s += 6;
  const g = a.genres.filter((x) => b.genres.includes(x)).length;
  s += g * 1.5;
  s += a.cast.filter((x) => b.cast.includes(x)).length * 1.2;
  if (a.director && a.director === b.director) s += 2;
  if (a.type === b.type) s += 0.5;
  return s;
}

function recommend({ items, shows, progress = {}, ratings = {}, rows = 3, size = 20 }) {
  const titles = titlesOf(items, shows);
  const watched = watchedOf(items, progress);
  const disliked = new Set(Object.entries(ratings).filter(([, v]) => v === -1).map(([k]) => k));
  const fresh = (t) => !watched.has(t.key) && !disliked.has(t.key) && !ratings[t.key];
  const ref = (t) => ({ type: t.type, id: t.id });

  // Semillas: lo que le gustó y lo que vio de verdad, lo más reciente primero.
  const seeds = [];
  const add = (key, at, w) => { const t = titles.get(key); if (t && !seeds.some((s) => s.t.key === key)) seeds.push({ t, at, w }); };
  for (const [k, v] of Object.entries(ratings)) if (v > 0) add(k, (watched.get(k) || {}).at || 0, LIKE_W[v]);
  for (const [k, w] of watched) if (w.much && !disliked.has(k)) add(k, w.at, 1);
  seeds.sort((a, b) => b.at - a.at || b.w - a.w);

  const out = [];
  const used = new Set();
  for (const seed of seeds) {
    if (out.length >= rows) break;
    const list = [...titles.values()].filter(fresh)
      .map((t) => ({ t, s: similarity(t, seed.t) })).filter((x) => x.s >= 2)
      .sort((a, b) => b.s - a.s || b.t.rating - a.t.rating).slice(0, size).map((x) => x.t);
    if (list.length < 3) continue;
    // Que cada fila no repita lo mismo que la anterior.
    const key = list.slice(0, 3).map((t) => t.key).join();
    if (used.has(key)) continue;
    used.add(key);
    out.push({ kind: 'because', title: `Porque viste ${seed.t.name}`, seed: ref(seed.t), titles: list.map(ref) });
  }

  // Gustos: pesos por género, actor y director.
  const taste = new Map();
  const bump = (k, w) => taste.set(k, (taste.get(k) || 0) + w);
  const weighOf = (key) => (ratings[key] ? LIKE_W[ratings[key]] : 0) + (watched.has(key) ? (watched.get(key).much ? 1 : 0.3) : 0);
  for (const t of titles.values()) {
    const w = weighOf(t.key);
    if (!w) continue;
    for (const g of t.genres) bump(`g:${g}`, w);
    for (const c of t.cast.slice(0, 4)) bump(`c:${c}`, w * 0.5);
    if (t.director) bump(`d:${t.director}`, w * 0.7);
  }
  if (taste.size) {
    const liked = seeds.map((s) => s.t);
    const scored = [...titles.values()].filter(fresh).map((t) => {
      let s = 0;
      for (const g of t.genres) s += taste.get(`g:${g}`) || 0;
      for (const c of t.cast.slice(0, 4)) s += taste.get(`c:${c}`) || 0;
      if (t.director) s += taste.get(`d:${t.director}`) || 0;
      for (const l of liked.slice(0, 10)) if (l.tmdbRecs.includes(t.tmdbId)) s += 3;
      return { t, s: s + t.rating * 0.2 };
    }).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, size).map((x) => x.t);
    if (scored.length >= 3) out.unshift({ kind: 'foryou', title: 'Recomendado para ti', titles: scored.map(ref) });
  }
  return out;
}

module.exports = { recommend, titlesOf, watchedOf, similarity };
