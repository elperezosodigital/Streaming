// Cómo entiende TicoVibes lo que alguien le pide por voz (Alexa, Siri).
//
// Alexa escribe lo que oye, y con nombres en inglés o poco comunes se equivoca mucho:
// "Bad Bunny" llega como "bad boni", "Dua Lipa" como "dualipa", "Ed Sheeran" como "ed chiran".
// Por eso aquí no se busca texto exacto: cada palabra se compara por cómo suena (clave fonética
// al estilo del español) y con una distancia de edición, y además se compara todo junto sin espacios.
//
// También entiende qué tipo de cosa se pide:
//   "música de Malpaís", "canciones de…", "algo de…"   -> artista (todas sus canciones, en aleatorio)
//   "el álbum Uno", "el disco Uno de Malpaís"           -> álbum completo, en orden
//   "la canción Contramarea", "Contramarea de Malpaís"  -> esa canción y luego el resto de su álbum
//   "la película Shrek", "la serie Lost"               -> video
'use strict';

function normalize(s) {
  return String(s || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' y ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const NUMS = {
  uno: '1', dos: '2', tres: '3', cuatro: '4', cinco: '5', seis: '6', siete: '7', ocho: '8', nueve: '9', diez: '10',
  once: '11', doce: '12', trece: '13', catorce: '14', quince: '15', veinte: '20',
  one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10',
};
// Palabras que no ayudan a distinguir un nombre de otro.
const NAME_STOP = new Set(['el', 'la', 'los', 'las', 'lo', 'de', 'del', 'un', 'una', 'y', 'the', 'a', 'an', 'of', 'and', 'feat', 'ft']);

function words(s) {
  return normalize(s).split(' ').filter(Boolean).map((w) => NUMS[w] || w);
}
function keyWords(s) {
  const all = words(s);
  const k = all.filter((w) => !NAME_STOP.has(w));
  return k.length ? k : all;
}

// Clave de cómo suena una palabra, pensada para nombres en inglés dichos o escritos "a la tica".
function fon(w) {
  return String(w)
    .replace(/x/g, 'ks')
    .replace(/ph/g, 'f')
    .replace(/sh|ch/g, 'X')
    .replace(/qu/g, 'k')
    .replace(/c([ei])/g, 's$1')
    .replace(/g([ei])/g, 'j$1')
    .replace(/[ck]/g, 'k')
    .replace(/z/g, 's')
    .replace(/ll/g, 'y')
    .replace(/[jy]/g, 'i')
    .replace(/w/g, 'u')
    .replace(/v/g, 'b')
    .replace(/ee|ea|ie/g, 'i')
    .replace(/oo|ou/g, 'u')
    .replace(/h/g, '')
    .replace(/(.)\1+/g, '$1');
}

function lev(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}
function sim(a, b) {
  const m = Math.max(a.length, b.length);
  return m ? 1 - lev(a, b) / m : 1;
}

// Parecido entre una palabra dicha y una del nombre (0 a 1).
function wordSim(q, t) {
  if (q.w === t.w) return 1;
  if (q.f === t.f) return 0.95;
  if (/^\d+$/.test(q.w) || /^\d+$/.test(t.w)) return 0; // "Shrek 2" no es "Shrek 3"
  if (q.w.length >= 3 && t.w.length >= 3) {
    const s = sim(q.f, t.f);
    if (s >= 0.66) return s * 0.9;
  }
  if (q.w.length >= 3 && t.w.startsWith(q.w)) return 0.6;
  return 0;
}

function prep(text) {
  const kw = keyWords(text);
  return { words: kw.map((w) => ({ w, f: fon(w) })), joined: fon(kw.join('')), norm: kw.join(' ') };
}

// Qué tanto se parece lo dicho al nombre de algo (0 a ~1,1).
function nameScore(q, t) {
  if (!q.words.length || !t.words.length) return 0;
  if (q.norm === t.norm) return 1.1;
  let qsum = 0;
  for (const qw of q.words) {
    let best = 0;
    for (const tw of t.words) { const s = wordSim(qw, tw); if (s > best) best = s; if (best === 1) break; }
    qsum += best;
  }
  let tsum = 0;
  for (const tw of t.words) {
    let best = 0;
    for (const qw of q.words) { const s = wordSim(qw, tw); if (s > best) best = s; if (best === 1) break; }
    tsum += best;
  }
  let s = 0.6 * (qsum / q.words.length) + 0.4 * (tsum / t.words.length);
  // "dualipa" contra "dua lipa", "bad boni" contra "bad bunny": todo junto, sin espacios.
  if (q.joined.length >= 4 && t.joined.length >= 4) {
    const j = sim(q.joined, t.joined);
    if (j >= 0.7) s = Math.max(s, j * 0.97);
  }
  return s;
}

// ---------- Qué se pidió ----------
const VERBS = /^(?:(?:por favor|oye|y|que|a ver)\s+)*(?:pon(?:me|er|ga|gas|gan|lo|la)?|reproduc\w*|toca(?:r|me)?|quiero (?:escuchar|oir|ver|poner)|escuchar|oir|ver|busca(?:r|me)?|play)\s+/;
const FILLER_END = /\s+(?:por favor|porfa|gracias)$/;
const SHUFFLE_END = /\s+(?:en (?:modo )?aleatorio|aleatori[oa]s?|al azar|revuelt[oa]s?|mezclad[oa]s?|en shuffle|shuffle)$/;
const ORDER_END = /\s+(?:en orden|en su orden|completo)$/;

function parseRequest(raw) {
  let t = normalize(raw).replace(VERBS, '').replace(FILLER_END, '');
  let shuffle = null;
  if (SHUFFLE_END.test(t)) { shuffle = true; t = t.replace(SHUFFLE_END, ''); }
  if (ORDER_END.test(t)) { shuffle = false; t = t.replace(ORDER_END, ''); }
  let mode = null;
  let m;
  if ((m = /^(?:la |una )?(?:cancion|tema|rola)\s+(.+)$/.exec(t))) { mode = 'song'; t = m[1]; }
  else if ((m = /^(?:el |un )?(?:album|disco|cd)\s+(.+)$/.exec(t))) { mode = 'album'; t = m[1]; }
  else if ((m = /^(?:la |una )?(?:pelicula|peli|movie)\s+(.+)$/.exec(t))) { mode = 'movie'; t = m[1]; }
  else if ((m = /^(?:la |una )?serie\s+(.+)$/.exec(t))) { mode = 'show'; t = m[1]; }
  else if ((m = /^(?:(?:la |un poco de |algo de )?musica|(?:las |unas )?canciones|(?:los )?(?:temas|exitos)|algo|lo mejor|lo ultimo|un poco|(?:al |el )?(?:artista|cantante|grupo|banda))\s+(?:de |del |de la |de los |de las )?(.+)$/.exec(t))) {
    mode = 'artist'; t = m[1];
  } else if ((m = /^(?:al |el |a la |la )?(?:artista|cantante|grupo|banda)\s+(.+)$/.exec(t))) { mode = 'artist'; t = m[1]; }
  return { text: t.trim(), mode, shuffle };
}

// ---------- Índice de la biblioteca ----------
function artistOf(item) {
  if (item.albumArtist) return item.albumArtist;
  if (item.artist) return String(item.artist).split(/\s*(?:;|\/|,| feat\.? | ft\.? | & | x )\s*/i)[0];
  const parts = String(item.folder || '').split(' / ');
  return parts.length >= 2 ? parts[0] : '';
}
function albumOf(item) {
  if (item.album) return item.album;
  const parts = String(item.folder || '').split(' / ');
  return parts.length >= 2 ? parts[parts.length - 1] : parts[0] || '';
}
function trackOrder(a, b) {
  return ((a.disc || 0) - (b.disc || 0)) || ((a.track || 0) - (b.track || 0)) ||
    String(a.file || a.title).localeCompare(String(b.file || b.title), 'es', { numeric: true });
}

function buildIndex(items) {
  const artists = new Map();
  const albums = new Map();
  const songs = [];
  const movies = [];
  const shows = new Map();
  for (const it of items) {
    if (it.kind === 'audio') {
      const ar = artistOf(it);
      const al = albumOf(it);
      const arKey = normalize(ar);
      if (arKey) {
        if (!artists.has(arKey)) artists.set(arKey, { type: 'artist', name: ar, p: prep(ar), items: [] });
        artists.get(arKey).items.push(it);
      }
      const alKey = `${it.folder}|${normalize(al)}`;
      if (!albums.has(alKey)) albums.set(alKey, { type: 'album', name: al, artist: ar, p: prep(al), ap: prep(ar), items: [] });
      albums.get(alKey).items.push(it);
      songs.push({ type: 'song', name: it.title, artist: ar, p: prep(it.title), ap: prep(ar), item: it, albumKey: alKey });
    } else if (it.kind === 'video') {
      if (it.showId) {
        if (!shows.has(it.showId)) shows.set(it.showId, { type: 'show', name: it.showName || it.folder, p: prep(it.showName || it.folder), showId: it.showId, item: it });
      } else {
        movies.push({ type: 'movie', name: it.title, p: prep(it.title), item: it });
      }
    }
  }
  for (const a of albums.values()) a.items.sort(trackOrder);
  return { artists: [...artists.values()], albums: [...albums.values()], albumsByKey: albums, songs, movies, shows: [...shows.values()] };
}

let cache = { items: null, size: -1, tagged: -1, at: 0, index: null };
function indexFor(itemsMap) {
  const now = Date.now();
  let tagged = 0;
  if (cache.items === itemsMap && cache.size === itemsMap.size && now - cache.at < 120000) return cache.index;
  for (const it of itemsMap.values()) if (it.artist || it.album) tagged++;
  if (cache.items !== itemsMap || cache.size !== itemsMap.size || cache.tagged !== tagged) {
    cache = { items: itemsMap, size: itemsMap.size, tagged, at: now, index: buildIndex(itemsMap.values()) };
  } else cache.at = now;
  return cache.index;
}

// "Contramarea de Malpaís" -> [{ name: 'contramarea', artist: 'malpais' }]
function splitsByArtist(text) {
  const out = [];
  const re = /\s(?:de|del|by)\s/g;
  let m;
  while ((m = re.exec(text))) {
    const left = text.slice(0, m.index).trim();
    const right = text.slice(m.index + m[0].length).trim();
    if (left && right) out.push({ left: prep(left), right: prep(right) });
  }
  return out;
}

const MODE_BONUS = 0.25;
const MIN_SCORE = 0.62;

// Busca lo que mejor encaja. fields: {artist, album, song} si Alexa ya separó las partes.
// prefer: 'audio' cuando quien pregunta es un parlante (el Echo).
function resolve(itemsMap, { q = '', artist = '', album = '', song = '', prefer } = {}) {
  const idx = indexFor(itemsMap);
  const req = q ? parseRequest(q) : { text: '', mode: null, shuffle: null };
  let mode = req.mode;
  let text = req.text;
  const cands = [];
  // raw: qué tanto se parece; bonus: empujón por el tipo pedido (no basta para aceptar algo que no se parece).
  const push = (entity, raw, bonus = 0) => { if (raw >= MIN_SCORE) cands.push({ entity, raw, score: raw + bonus }); };

  if (artist || album || song) {
    const ap = artist ? prep(artist) : null;
    if (song) {
      const sp = prep(song);
      for (const e of idx.songs) {
        let s = nameScore(sp, e.p);
        if (ap && s > 0.4) s = 0.65 * s + 0.35 * nameScore(ap, e.ap) + 0.1;
        push(e, s, MODE_BONUS);
      }
    } else if (album) {
      const bp = prep(album);
      for (const e of idx.albums) {
        let s = nameScore(bp, e.p);
        if (ap && s > 0.4) s = 0.65 * s + 0.35 * nameScore(ap, e.ap) + 0.1;
        push(e, s, MODE_BONUS);
      }
    } else {
      for (const e of idx.artists) push(e, nameScore(ap, e.p), MODE_BONUS);
    }
  } else if (text) {
    const tp = prep(text);
    const bonus = (type) => (mode === type ? MODE_BONUS : 0) +
      (prefer === 'audio' && ['artist', 'album', 'song'].includes(type) ? 0.08 : 0);
    const want = (type) => !mode || mode === type || (mode === 'song' && type === 'song');
    if (want('artist')) for (const e of idx.artists) push(e, nameScore(tp, e.p), bonus('artist') + 0.02);
    if (want('album')) for (const e of idx.albums) push(e, nameScore(tp, e.p), bonus('album'));
    if (want('song')) for (const e of idx.songs) push(e, nameScore(tp, e.p), bonus('song') - 0.01);
    if (want('movie')) for (const e of idx.movies) push(e, nameScore(tp, e.p), bonus('movie'));
    if (want('show')) for (const e of idx.shows) push(e, nameScore(tp, e.p), bonus('show'));
    // "X de Y": canción o álbum X del artista Y.
    if (!mode || mode === 'song' || mode === 'album') {
      for (const { left, right } of splitsByArtist(text)) {
        if (!mode || mode === 'song') {
          for (const e of idx.songs) {
            const s = nameScore(left, e.p);
            if (s < 0.5) continue;
            push(e, 0.65 * s + 0.35 * nameScore(right, e.ap) + 0.08, bonus('song') + 0.04);
          }
        }
        if (!mode || mode === 'album') {
          for (const e of idx.albums) {
            const s = nameScore(left, e.p);
            if (s < 0.5) continue;
            push(e, 0.65 * s + 0.35 * nameScore(right, e.ap) + 0.08, bonus('album') + 0.04);
          }
        }
      }
    }
  }
  if (!cands.length) {
    // "la canción Uno" cuando Uno es un álbum: se prueba sin fijarse en el tipo.
    if (mode && !(artist || album || song)) return resolve(itemsMap, { q: text, prefer });
    return null;
  }
  const order = { artist: 0, album: 1, song: 2, show: 3, movie: 4 };
  cands.sort((a, b) => b.score - a.score || order[a.entity.type] - order[b.entity.type]);
  const best = cands[0];
  return { match: best.entity, score: Math.round(best.score * 100) / 100, shuffle: req.shuffle, idx };
}

function shuffled(list, rnd = Math.random) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

// Lo que va a sonar, en orden, según lo que se encontró.
function queueFor(found) {
  const e = found.match;
  if (e.type === 'artist') return found.shuffle === false ? e.items.slice().sort(trackOrder) : shuffled(e.items);
  if (e.type === 'album') return found.shuffle ? shuffled(e.items) : e.items.slice();
  if (e.type === 'song') {
    const album = (found.idx.albumsByKey.get(e.albumKey) || { items: [e.item] }).items;
    const i = album.findIndex((x) => x.id === e.item.id);
    return [e.item, ...album.slice(i + 1)];
  }
  return [e.item];
}

function describe(e) {
  if (e.type === 'artist') return `música de ${e.name}`;
  if (e.type === 'album') return e.artist ? `el álbum ${e.name}, de ${e.artist}` : `el álbum ${e.name}`;
  if (e.type === 'song') return e.artist ? `${e.name}, de ${e.artist}` : e.name;
  return e.name;
}

module.exports = { normalize, fon, nameScore, prep, parseRequest, resolve, queueFor, describe, buildIndex, shuffled, trackOrder, artistOf, albumOf };
