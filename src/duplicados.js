// Detector de duplicados: películas, episodios y canciones que están dos veces (o más) en las bibliotecas.
// Solo informa: muestra el tamaño y la calidad de cada copia para que el administrador decida cuál quitar
// desde Windows. Nunca borra ni mueve archivos.
//
// Cómo se reconoce que son lo mismo:
//   - Películas: el mismo id de TMDB; si no tienen, el mismo título y año.
//   - Episodios: la misma serie (por TMDB, o por nombre) con la misma temporada y episodio.
//   - Canciones: la misma grabación según la huella de AcoustID; si no hay huella, el mismo artista y título
//     con una duración parecida (menos de 3 segundos de diferencia).
'use strict';

const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/\s*[([].*?[)\]]/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();

function resolution(it) {
  if (!it.width) return '';
  const w = it.width; const h = it.height || 0;
  if (w >= 3200 || h >= 1800) return '4K';
  if (w >= 1800 || h >= 1000) return '1080p';
  if (w >= 1200 || h >= 700) return '720p';
  return `${h || w}p`;
}

// Calidad en palabras (para la tabla) y un número para ordenar de mejor a peor.
function quality(it) {
  if (it.kind === 'audio') {
    const lossless = /^(flac|alac|wav|aiff?|ape|wv)$/i.test(it.ext || '') || /flac|alac|pcm/i.test(it.audioCodec || '');
    const kbps = it.duration ? Math.round((it.size * 8) / it.duration / 1000) : 0;
    const label = [String(it.ext || '').toUpperCase(), lossless ? 'sin pérdida' : kbps ? `${kbps} kbps` : ''].filter(Boolean).join(' · ');
    return { label, score: (lossless ? 1e6 : 0) + kbps };
  }
  const res = resolution(it);
  const parts = [res, it.hdr ? 'HDR' : '', it.videoCodec ? String(it.videoCodec).toUpperCase() : '', String(it.ext || '').toUpperCase(),
    it.atmos ? 'Atmos' : it.channels > 2 ? `${it.channels} canales` : ''].filter(Boolean);
  const pixels = (it.width || 0) * (it.height || 0);
  return { label: parts.join(' · ') || String(it.ext || '').toUpperCase(), score: pixels * 10 + (it.hdr ? 5 : 0) + (it.size || 0) / 1e12 };
}

function label(it, show) {
  if (it.kind === 'audio') return `${it.title || 'Canción'}${it.artist || it.albumArtist ? ` · ${it.artist || it.albumArtist}` : ''}`;
  if (it.category === 'show') {
    const name = (show && show.name) || it.showName || 'Serie';
    return `${name} ${it.season ?? '?'}x${String(it.episode ?? '?').padStart(2, '0')}`;
  }
  return `${it.title || 'Película'}${it.year ? ` (${it.year})` : ''}`;
}

// library: { items: Map, shows: Map }. fingerprintOf(item) -> id de la grabación en AcoustID o null.
function findDuplicates(library, { fingerprintOf = () => null } = {}) {
  const groups = new Map(); // llave -> { kind, items }
  const add = (key, kind, it) => {
    const g = groups.get(key) || { kind, items: [], how: key.split(':')[0] };
    g.items.push(it);
    groups.set(key, g);
  };
  const songs = [];
  for (const it of library.items.values()) {
    if (it.kind === 'video' && it.category === 'movie') {
      if (it.tmdbId) add(`tmdb:movie:${it.tmdbId}`, 'movie', it);
      else if (it.title) add(`titulo:movie:${norm(it.title)}:${it.year || ''}`, 'movie', it);
    } else if (it.kind === 'video' && it.category === 'show') {
      if (it.season == null || it.episode == null) continue;
      const show = library.shows.get(it.showId);
      const serie = show && show.tmdbId ? `t${show.tmdbId}` : `n${norm((show && show.name) || it.showName)}`;
      add(`episodio:${serie}:${it.season}:${it.episode}`, 'episode', it);
    } else if (it.kind === 'audio') songs.push(it);
  }
  // Canciones: primero por huella; las que no tienen huella, por artista + título + duración.
  const byName = new Map();
  for (const it of songs) {
    const fp = fingerprintOf(it);
    if (fp) { add(`huella:${fp}`, 'song', it); continue; }
    const t = norm(it.title);
    if (!t) continue;
    const key = `${norm(it.artist || it.albumArtist)}|${t}`;
    if (!byName.has(key)) byName.set(key, []);
    byName.get(key).push(it);
  }
  for (const [key, list] of byName) {
    // Junta las que duran casi lo mismo (una versión en vivo o extendida no es un duplicado).
    list.sort((a, b) => (a.duration || 0) - (b.duration || 0));
    let run = [];
    const flush = () => { if (run.length > 1) for (const it of run) add(`nombre:${key}:${run[0].id}`, 'song', it); run = []; };
    for (const it of list) {
      if (run.length && !(it.duration && run[0].duration && Math.abs(it.duration - run[run.length - 1].duration) <= 3)) flush();
      run.push(it);
    }
    flush();
  }
  const HOW = { tmdb: 'mismo título en TMDB', titulo: 'mismo título y año', episodio: 'mismo episodio', huella: 'misma huella de AcoustID', nombre: 'mismo artista, título y duración' };
  const out = [];
  for (const g of groups.values()) {
    // Dos archivos de la misma carpeta con el mismo id no pasan (el id sale de la ruta); por si acaso, por archivo.
    const files = new Map(g.items.map((it) => [it.file || it.id, it]));
    if (files.size < 2) continue;
    const copies = [...files.values()].map((it) => {
      const q = quality(it);
      return { id: it.id, file: it.file || '', library: it.libraryName || '', size: it.size || 0, quality: q.label, score: q.score,
        duration: it.duration || null };
    }).sort((a, b) => b.score - a.score || b.size - a.size);
    const first = g.items[0];
    const show = first.showId ? library.shows.get(first.showId) : null;
    out.push({ kind: g.kind, title: label(first, show), how: HOW[g.how] || g.how, copies: copies.map(({ score, ...c }) => c),
      extraBytes: copies.slice(1).reduce((n, c) => n + c.size, 0) });
  }
  const ORDER = { movie: 0, episode: 1, song: 2 };
  out.sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || b.extraBytes - a.extraBytes || a.title.localeCompare(b.title, 'es'));
  return {
    groups: out,
    totals: { movie: out.filter((g) => g.kind === 'movie').length, episode: out.filter((g) => g.kind === 'episode').length,
      song: out.filter((g) => g.kind === 'song').length, extraBytes: out.reduce((n, g) => n + g.extraBytes, 0) },
  };
}

module.exports = { findDuplicates, quality };
