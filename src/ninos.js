'use strict';
// Perfil infantil: cada perfil puede tener una edad máxima (7, 12 o 16 años). El administrador la pone.
// Se ve solo lo que TMDB clasifica para esa edad o menos. Lo que no tiene clasificación se ve solo si es
// animación, familiar o infantil. La música y la radio no cambian.

const KID_AGES = [7, 12, 16];
const KID_GENRES = /^(animaci[oó]n|animation|familia|family|infantil|kids|niños)$/i;

// Clasificación escrita en un .nfo (Jellyfin/Kodi): «PG-13», «US:PG-13», «TV-MA», «MX:B», «12»...
const CERT = { G: 0, PG: 7, 'PG-13': 13, R: 17, 'NC-17': 18, 'TV-Y': 0, 'TV-Y7': 7, 'TV-G': 0, 'TV-PG': 10, 'TV-14': 14, 'TV-MA': 17,
  AA: 0, A: 0, B: 12, 'B-15': 15, B15: 15, C: 18, D: 18, TP: 0, APTA: 0 };
function certAge(text) {
  const c = String(text || '').trim().replace(/^[A-Z]{2}[:\-]\s*/i, '').toUpperCase().replace(/^RATED\s+/, '');
  if (!c) return null;
  if (CERT[c] != null) return CERT[c];
  const n = /(\d{1,2})/.exec(c);
  return n ? Math.min(18, Number(n[1])) : null;
}

function kidAge(user) {
  const a = user && Number(user.kids);
  return KID_AGES.includes(a) ? a : 0;
}

// ¿Puede ver este título (película o serie) un perfil con esta edad máxima?
function allowedTitle(t, maxAge) {
  if (!maxAge || !t) return true;
  if (t.age != null && t.age !== '') return Number(t.age) <= maxAge;
  return (t.genres || []).some((g) => KID_GENRES.test(String(g).trim()));
}

// Filtro de la biblioteca: { items, shows } -> lo que ve ese perfil.
function filterLibrary({ items, shows }, maxAge) {
  if (!maxAge) return { items, shows };
  const okShows = shows.filter((s) => allowedTitle(s, maxAge));
  const okIds = new Set(okShows.map((s) => s.id));
  return {
    shows: okShows,
    items: items.filter((it) => {
      if (it.kind !== 'video') return true;
      if (it.category === 'show') return okIds.has(it.showId);
      return allowedTitle(it, maxAge);
    }),
  };
}

// Para cortar /stream, /hls, /download... de lo que no le toca.
// showOf(id): la serie con ese id; si además entiende ids de películas (library.get), también sirve para los
// extras y las otras versiones, que se ven solo si su película o serie se puede ver.
function allowedItem(item, showOf, maxAge) {
  if (!maxAge || !item || item.kind !== 'video') return true;
  if (item.extraOf || item.versionOf) {
    const parent = showOf(item.extraOf || item.versionOf);
    if (!parent) return false;
    return parent.file ? allowedItem(parent, showOf, maxAge) : allowedTitle(parent, maxAge);
  }
  if (item.category === 'extra') return false;
  if (item.category === 'show') return allowedTitle(showOf(item.showId), maxAge);
  return allowedTitle(item, maxAge);
}

module.exports = { certAge, KID_AGES, kidAge, allowedTitle, filterLibrary, allowedItem };
