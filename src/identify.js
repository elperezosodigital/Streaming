// Identificar: alguien escribe lo que se acuerda de una canción, película o serie, TicoVibes la busca en
// internet (MusicBrainz para la música, TMDB para películas y series) y muestra las opciones con su
// carátula o póster. La persona toca la correcta y queda en Pedidos con el nombre exacto.
// También avisa si eso ya está en la biblioteca, para no pedir lo que ya hay.
'use strict';

const CAA = process.env.CAA_URL || 'https://coverartarchive.org';
const TMDB_IMG = process.env.TMDB_IMAGE_URL || 'https://image.tmdb.org/t/p';
const TYPES = ['cancion', 'pelicula', 'serie'];

// Sin tildes, mayúsculas ni signos: "¿Quién?" y "quien" son lo mismo.
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/\s*[([].*?[)\]]/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
const yearOf = (d) => (/^(\d{4})/.exec(String(d || '')) || [])[1] || null;
// MusicBrainz usa Lucene: los signos especiales se escapan para que no rompan la búsqueda.
const lucene = (s) => String(s).replace(/([+\-&|!(){}[\]^"~*?:\\/])/g, '\\$1');

// ¿Ya está en la biblioteca? Compara nombres normalizados (y el año cuando ambos lo traen).
function inLibrary(library, type, r) {
  if (!library) return false;
  const t = norm(r.title);
  if (!t) return false;
  if (type === 'serie') {
    for (const s of library.shows.values()) {
      if (norm(s.name) === t && (!r.year || !s.year || String(s.year) === String(r.year))) return true;
    }
    return false;
  }
  const a = norm(r.artist);
  for (const it of library.items.values()) {
    if (type === 'pelicula') {
      if (it.category === 'movie' && (norm(it.title) === t || norm(it.parsedTitle) === t)
        && (!r.year || !it.year || Math.abs(Number(it.year) - Number(r.year)) <= 1)) return true;
    } else if (it.kind === 'audio' && norm(it.title) === t) {
      const ia = norm(it.artist || it.albumArtist);
      if (!a || !ia || ia.includes(a) || a.includes(ia)) return true;
    }
  }
  return false;
}

// Álbumes de banda sonora: "Coco (Original Motion Picture Soundtrack)", "La Casa de Papel (Banda Sonora Original)"…
const SOUNDTRACK = /\b(soundtrack|banda sonora|motion picture|music from( the)?|m[uú]sica de|original score|score from|o\.?s\.?t\.?)\b/i;
function soundtrackTitle(album) {
  if (!album || !SOUNDTRACK.test(album)) return null;
  const t = String(album).split(/\s*:\s*/)[0]
    .replace(/\s*[([][^)\]]*[)\]]\s*/g, ' ') // lo que va entre paréntesis
    .replace(/\b(original|motion picture|soundtrack|banda sonora|music from( the)?( netflix| hbo| amazon| disney\+?)?( original)?( series| film| movie)?|m[uú]sica de la (pel[ií]cula|serie)|score|o\.?s\.?t\.?|vol(ume|\.)? ?\d+)\b/gi, ' ')
    .replace(/[:\-–—]+\s*$/, '').replace(/\s+/g, ' ').trim();
  return t.length >= 2 ? t : null;
}

class Identify {
  constructor({ online, library }) {
    this.online = online;
    this.library = library;
  }

  // q: lo que la persona escribió. withLibrary=false no revela qué hay en la biblioteca (puerto público).
  async search(type, q, { withLibrary = true } = {}) {
    if (!TYPES.includes(type)) throw Object.assign(new Error('Tipo no válido'), { status: 400 });
    q = String(q || '').trim().slice(0, 150);
    if (q.length < 2) throw Object.assign(new Error('Escribe al menos dos letras'), { status: 400 });
    const results = type === 'cancion' ? await this.songs(q) : await this.video(type, q);
    for (const r of results) r.have = withLibrary ? inLibrary(this.library, type, r) : false;
    return results;
  }

  // Si una canción encontrada es de una banda sonora, propone la película o serie (máximo 3).
  // Así, al reconocer con Shazam una canción que suena en una película, se puede pedir la película.
  async related(results, { withLibrary = true } = {}) {
    if (!this.online.tmdbKey) return [];
    const names = [...new Set(results.map((r) => r.soundtrack || soundtrackTitle(r.album)).filter(Boolean))].slice(0, 2);
    const out = [];
    for (const name of names) {
      for (const type of ['pelicula', 'serie']) {
        const found = await this.video(type, name).catch(() => []);
        const best = found.find((f) => norm(f.title) === norm(name) || norm(f.original) === norm(name));
        if (best && !out.some((o) => o.extId === best.extId)) {
          best.have = withLibrary ? inLibrary(this.library, type, best) : false;
          best.fromSoundtrack = name;
          out.push(best);
        }
      }
    }
    return out.slice(0, 3);
  }

  // Canciones en MusicBrainz. Si se escribe "artista - canción", se busca cada parte en su campo.
  async songs(q) {
    const parts = q.split(/\s+[-–—]\s+/);
    const query = parts.length === 2
      ? `(artist:"${lucene(parts[0])}" AND recording:"${lucene(parts[1])}") OR (artist:"${lucene(parts[1])}" AND recording:"${lucene(parts[0])}")`
      : `recording:(${lucene(q)}) OR artist:(${lucene(q)})`;
    const data = await this.online.musicbrainz('/recording/', { query, limit: '25' });
    const out = [];
    const seen = new Set();
    for (const rec of data.recordings || []) {
      if ((rec.score || 0) < 50) continue;
      const artist = (rec['artist-credit'] || []).map((c) => (c.name || (c.artist && c.artist.name) || '') + (c.joinphrase || '')).join('').trim();
      // De todas las ediciones, se prefiere el álbum de estudio (no compilados, ni en vivo).
      const rels = rec.releases || [];
      const score = (r) => {
        const g = r['release-group'] || {};
        const sec = g['secondary-types'] || [];
        return (g['primary-type'] === 'Album' ? 2 : g['primary-type'] === 'Single' ? 1 : 0) - (sec.length ? 3 : 0) - (r.status && r.status !== 'Official' ? 1 : 0);
      };
      const rel = [...rels].sort((x, y) => score(y) - score(x))[0];
      const group = rel && rel['release-group'];
      // ¿Sale en una banda sonora? (aunque se haya preferido otro álbum para mostrar)
      const st = rels.find((r) => ((r['release-group'] || {})['secondary-types'] || []).includes('Soundtrack') || SOUNDTRACK.test(r.title || ''));
      const soundtrack = st ? (soundtrackTitle(st.title) || soundtrackTitle(`${st.title} (Soundtrack)`)) : null;
      const key = `${norm(rec.title)}|${norm(artist)}`;
      if (seen.has(key)) continue; // la misma canción sale repetida por cada grabación
      seen.add(key);
      out.push({
        type: 'cancion', title: rec.title, artist, album: rel ? rel.title : null,
        year: yearOf(rec['first-release-date'] || (rel && rel.date)),
        image: group && group.id ? `${CAA}/release-group/${group.id}/front-250` : null,
        extId: `mb:${rec.id}`,
        soundtrack,
      });
      if (out.length >= 12) break;
    }
    return out;
  }

  // Películas y series en TMDB (necesita la clave que ya se usa para los metadatos).
  async video(type, q) {
    if (!this.online.tmdbKey) throw Object.assign(new Error('Falta la clave de TMDB: el administrador la pone en ⚙ Bibliotecas → Datos de internet'), { status: 409 });
    const movie = type === 'pelicula';
    const data = await this.online.tmdb(movie ? '/search/movie' : '/search/tv', { query: q, include_adult: 'false' });
    return (data.results || []).slice(0, 12).map((r) => ({
      type, title: movie ? r.title : r.name,
      original: (movie ? r.original_title : r.original_name) || null,
      year: yearOf(movie ? r.release_date : r.first_air_date),
      overview: r.overview ? String(r.overview).slice(0, 300) : null,
      image: r.poster_path ? `${TMDB_IMG}/w185${r.poster_path}` : null,
      extId: `tmdb:${movie ? 'movie' : 'tv'}:${r.id}`,
    })).map((r) => { if (r.original && norm(r.original) === norm(r.title)) r.original = null; return r; });
  }
}

module.exports = { Identify, inLibrary, norm, soundtrackTitle, TYPES };
