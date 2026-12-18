// Modo cine (como en Jellyfin): antes de una película pasan uno a tres tráileres de OTRAS películas de la
// biblioteca que tienen tráiler propio (archivo «-trailer» o carpeta «trailers»). Se prefieren las que la
// persona no ha visto y que se parecen (mismos géneros), y cambian cada día. Es opción de cada usuario.
'use strict';

const norm = (t) => String(t || '').toLowerCase();

// movie: la película que se va a ver; movies: las que la persona puede ver; progress: su progreso.
function cinemaTrailers({ movie, movies, progress = {}, count = 2, day = Math.floor(Date.now() / 86400000) }) {
  if (!movie || movie.category !== 'movie') return [];
  const n = Math.min(3, Math.max(1, Number(count) || 2));
  const genres = new Set((movie.genres || []).map(norm));
  const pool = movies.filter((m) => m.id !== movie.id && m.category === 'movie' && m.trailerFile);
  // Semilla del día + película: el orden cambia cada día pero no cada vez que se abre.
  let h = 2166136261;
  for (const ch of `${movie.id}:${day}`) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
  const rnd = () => { h ^= h << 13; h >>>= 0; h ^= h >>> 17; h ^= h << 5; h >>>= 0; return h / 4294967296; };
  const scored = pool.map((m) => {
    const p = progress[m.id];
    const seen = p && (p.finished || p.t > 600);
    const shared = (m.genres || []).filter((g) => genres.has(norm(g))).length;
    return { m, score: (seen ? 0 : 10) + shared * 3 + rnd() * 4 };
  }).sort((a, b) => b.score - a.score);
  return scored.slice(0, n).map(({ m }) => ({ id: m.id, title: m.title, year: m.year || null, url: `/trailer/${m.id}`,
    poster: `/art/${m.id}`, ext: m.trailerExt || null }));
}

module.exports = { cinemaTrailers };
