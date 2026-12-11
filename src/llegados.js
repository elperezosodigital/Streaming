// Pedidos que ya llegaron: después de cada escaneo se comparan los pedidos pendientes con lo que hay en la
// biblioteca del server. Lo que ya está pasa solo a «Agregado» (sale de Pendientes, y quien lo pidió lo ve
// como agregado) y, si TicoVibes lo había puesto en la lista de descargas de Listas, se quita de ahí para
// que nadie lo vuelva a bajar.
'use strict';

const { normTitle, artistsOf, libraryIndex, findInLibrary } = require('./charts');
const { norm } = require('./identify');

const NOTA = 'Ya está en la biblioteca';
// Margen para «llegó después del pedido» (relojes y copias que conservan la fecha del archivo).
const MARGEN = 24 * 3600 * 1000;

// ¿Algún artista pedido coincide con los de la canción? Igual que el Top 100: "Bad Bunny" = "badbunny".
function sameArtist(wanted, have) {
  const plain = (s) => s.replace(/ /g, '');
  return wanted.some((a) => have.has(a) || [...have].some((b) => plain(b).includes(plain(a)) || plain(a).includes(plain(b))));
}
const artistsOfItem = (it) => new Set([...artistsOf(it.artist), ...artistsOf(it.albumArtist), ...artistsOf(String(it.folder || '').split(' / ')[0])]);
const nearYear = (a, b) => !a || !b || Math.abs(Number(a) - Number(b)) <= 1;

// Devuelve el id de lo que cumple el pedido, o null.
function findRequest(library, r, idx) {
  const items = () => library.items.values();
  if (r.kind === 'cancion') return r.title ? findInLibrary(idx, r.title, r.artist) : null;
  if (r.kind === 'album') {
    const t = normTitle(r.title);
    if (!t) return null;
    const wanted = artistsOf(r.artist);
    for (const it of items()) {
      if (it.kind === 'audio' && it.album && normTitle(it.album) === t && (!wanted.length || sameArtist(wanted, artistsOfItem(it)))) return it.id;
    }
    return null;
  }
  if (r.kind === 'artista') {
    // Pedir un artista que ya tiene algo en la biblioteca casi siempre es pedir más de él: solo cuenta
    // música de ese artista que llegó después del pedido.
    const wanted = artistsOf(r.artist);
    if (!wanted.length) return null;
    for (const it of items()) {
      if (it.kind === 'audio' && (it.mtime || 0) >= r.createdAt - MARGEN && sameArtist(wanted, artistsOfItem(it))) return it.id;
    }
    return null;
  }
  if (r.kind === 'pelicula') {
    const tmdb = /^tmdb:movie:(\d+)$/.exec(r.extId || '');
    const t = norm(r.title);
    for (const it of items()) {
      if (it.category !== 'movie') continue;
      if (tmdb && String(it.tmdbId) === tmdb[1]) return it.id;
      if (t && (norm(it.title) === t || norm(it.parsedTitle) === t) && nearYear(r.year, it.year)) return it.id;
    }
    return null;
  }
  if (r.kind === 'serie') {
    const t = norm(r.title);
    if (!t) return null;
    for (const sh of library.shows.values()) {
      if ((norm(sh.name) === t || norm(sh.parsedName) === t) && nearYear(r.year, sh.year)) return sh.id;
    }
  }
  return null;
}

// Marca como agregados los pedidos pendientes que ya están en la biblioteca. Devuelve los que cambiaron.
function markArrived({ requests, library, listas, log = (m) => console.log(`[pedidos] ${m}`) }) {
  // Con la biblioteca a medio escanear todo parecería faltar (o no estar): esperar a que termine.
  if (!requests || !library || !library.scannedAt || library.scanning) return [];
  const pending = requests.list().filter((r) => r.status === 'pendiente');
  if (!pending.length) return [];
  const idx = libraryIndex(library.items.values());
  const done = [];
  for (const r of pending) {
    if (!findRequest(library, r, idx)) continue;
    const updated = requests.update({ admin: true }, r.id, { status: 'agregado', adminNote: r.adminNote || NOTA });
    done.push(updated);
    log(`Ya llegó: ${r.artist ? r.artist + ' - ' : ''}${r.title || ''} (pedido de ${r.userName})`);
    if (listas && r.listed) listas.quitar(updated).catch(() => {});
  }
  return done;
}

module.exports = { markArrived, findRequest, NOTA };
