// «Lo que pasó antes»: antes de ver un episodio, las sinopsis de los 2 o 3 anteriores (las que ya se bajan de TMDB,
// sin IA). Es la versión barata del resumen de Prime Video. Si el episodio es el primero de una temporada, salen
// los últimos de la temporada anterior. Los especiales (temporada 0) no cuentan, salvo que se esté viendo uno.
'use strict';

const code = (e) => (e.episode != null ? `T${e.season}:E${e.episode}${e.episodeEnd ? `-${e.episodeEnd}` : ''}` : `T${e.season}`);

function previously(library, item, count = 3) {
  if (!item || !item.showId) return null;
  const eps = [...library.items.values()]
    .filter((e) => e.showId === item.showId && (item.season === 0 || e.season !== 0))
    .sort((a, b) => (a.season - b.season) || ((a.episode || 0) - (b.episode || 0)));
  const i = eps.findIndex((e) => e.id === item.id);
  if (i <= 0) return { episodes: [], first: true };
  const list = eps.slice(Math.max(0, i - count), i).map((e) => ({
    id: e.id, code: code(e), season: e.season, episode: e.episode ?? null, title: e.title || code(e), plot: e.plot || null,
  }));
  return { episodes: list, first: false, show: item.showName || null };
}

module.exports = { previously };
