// Mezclas que se arman solas (como «Para ti» de Apple Music o Discover Weekly de Spotify) y
// el autoplay: al terminarse lo que suena, seguir con música parecida.
//
// Todo sale de lo que ya sabe TicoVibes de cada canción (artista, géneros, año, BPM y tono si se analizó)
// y de lo que escucha cada persona (personal.json: cuántas veces y cuándo fue la última).
'use strict';

const DAY = 86400000;
const artistOf = (it) => String(it.albumArtist || it.artist || String(it.folder || '').split(' / ')[0] || '').trim().toLowerCase();
const albumOf = (it) => String(it.album || String(it.folder || '').split(' / ')[1] || '').trim().toLowerCase();

// Números al azar que se repiten con la misma semilla: la mezcla del día es la misma todo el día
// (en el iPhone, en Android y en la web) y cambia al día siguiente.
function seeded(seedText) {
  let h = 1779033703 ^ seedText.length;
  for (let i = 0; i < seedText.length; i++) { h = Math.imul(h ^ seedText.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Gusto de la persona: peso de cada artista y género según lo que escucha y lo que tiene en su biblioteca.
function taste(byId, mine, { since = 0 } = {}) {
  const artist = new Map();
  const genre = new Map();
  const add = (it, w) => {
    const a = artistOf(it);
    if (a) artist.set(a, (artist.get(a) || 0) + w);
    for (const g of it.genres || []) genre.set(g, (genre.get(g) || 0) + w);
  };
  for (const [id, p] of Object.entries(mine.plays || {})) {
    const it = byId.get(id);
    if (it && (p.at || 0) >= since) add(it, Math.min(p.n || 1, 20));
  }
  for (const id of mine.songs || []) { const it = byId.get(id); if (it) add(it, 2); }
  return { artist, genre, maxA: Math.max(1, ...artist.values()), maxG: Math.max(1, ...genre.values()) };
}

// ¿Qué tan bien suena después? Tono compatible en la rueda Camelot (8A -> 8A, 7A, 9A, 8B).
function camelotNear(a, b) {
  const pa = /^(\d{1,2})([AB])$/.exec(String(a || '')), pb = /^(\d{1,2})([AB])$/.exec(String(b || ''));
  if (!pa || !pb) return 0;
  const na = Number(pa[1]), nb = Number(pb[1]);
  if (pa[2] === pb[2]) { const d = Math.min((na - nb + 12) % 12, (nb - na + 12) % 12); return d === 0 ? 1 : d === 1 ? 0.7 : 0; }
  return na === nb ? 0.6 : 0;
}

// Parecido entre dos canciones (0 a ~3).
function similarity(a, b) {
  let s = 0;
  if (artistOf(a) && artistOf(a) === artistOf(b)) s += 1;
  const ga = new Set(a.genres || []);
  const shared = (b.genres || []).filter((g) => ga.has(g)).length;
  if (shared) s += 0.8 + 0.2 * Math.min(shared, 3);
  if (a.year && b.year) s += 0.4 * Math.max(0, 1 - Math.abs(a.year - b.year) / 12);
  if (a.bpm && b.bpm) {
    const r = Math.max(a.bpm, b.bpm) / Math.min(a.bpm, b.bpm);
    const near = Math.min(Math.abs(r - 1), Math.abs(r - 2)); // medio o doble tiempo también pega
    s += 0.4 * Math.max(0, 1 - near / 0.12);
  }
  s += 0.3 * camelotNear(a.camelot, b.camelot);
  return s;
}

// Elige `size` de una lista puntuada, al azar ponderado (lo más parecido sale más, pero nunca igual),
// con un máximo por artista y sin dos seguidas del mismo artista cuando se puede.
function pick(scored, { size, perArtist = 3, rand = Math.random }) {
  const keyed = scored.filter((x) => x.s > 0).map((x) => ({ ...x, k: Math.pow(rand(), 1 / x.s) }));
  keyed.sort((x, y) => y.k - x.k);
  // Con pocos artistas se deja repetir más, para que igual alcance (mejor más del mismo estilo que nada).
  const artists = new Set(keyed.map((x) => x.a)).size;
  if (artists && artists * perArtist < size) perArtist = Math.ceil(size / artists);
  const count = new Map();
  const picked = [];
  for (const x of keyed) {
    if (picked.length >= size) break;
    if ((count.get(x.a) || 0) >= perArtist) continue;
    count.set(x.a, (count.get(x.a) || 0) + 1);
    picked.push(x);
  }
  return spread(picked).map((x) => x.id);
}

function spread(picked) {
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
  return out;
}

// ---------- Autoplay ----------
// Al acabarse un álbum, una playlist o lo que se puso, sigue con canciones parecidas a las últimas que sonaron
// (de toda la casa, no solo de su biblioteca). `seeds`: las últimas que sonaron (la más reciente primero).
function autoplay({ seeds = [], exclude = [], audio, mine = { songs: [], plays: {} }, size = 25, rand = Math.random }) {
  const byId = new Map(audio.map((i) => [i.id, i]));
  const base = seeds.map((id) => byId.get(id)).filter(Boolean).slice(0, 5);
  if (!base.length) return [];
  const skip = new Set([...seeds, ...exclude]);
  const t = taste(byId, mine);
  const seedArtists = new Set(base.map(artistOf));
  const scored = [];
  for (const it of audio) {
    if (skip.has(it.id)) continue;
    let s = 0;
    // La última que sonó pesa más que las de antes.
    base.forEach((b, i) => { s = Math.max(s, similarity(b, it) * (1 - i * 0.12)); });
    if (s < 0.5) continue; // nada que ver: mejor no
    const a = artistOf(it);
    s += 0.3 * (t.artist.get(a) || 0) / t.maxA; // lo que le gusta a la persona suma un poco
    if (seedArtists.has(a)) s *= 0.8; // que no sea solo el mismo artista
    scored.push({ id: it.id, a, s });
  }
  // Si casi no hay parecidas (biblioteca chica o sin géneros), se completa con lo de su gusto.
  if (scored.length < size) {
    const have = new Set(scored.map((x) => x.id));
    for (const it of audio) {
      if (skip.has(it.id) || have.has(it.id)) continue;
      const a = artistOf(it);
      scored.push({ id: it.id, a, s: 0.05 + 0.4 * (t.artist.get(a) || 0) / t.maxA });
    }
  }
  return pick(scored, { size, perArtist: 2, rand });
}

// ---------- Para ti ----------
// Mezclas de cada persona. Cambian solas: las diarias cada día y el Descubrimiento cada lunes.
function forYou({ userId, audio, mine = { songs: [], plays: {} }, all = [], now = Date.now() }) {
  const byId = new Map(audio.map((i) => [i.id, i]));
  const day = new Date(now - 6 * 3600000).toISOString().slice(0, 10); // el día cambia a las 6 a. m. de CR
  const monday = new Date(now - 6 * 3600000);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  const week = monday.toISOString().slice(0, 10);
  const t = taste(byId, mine);
  const plays = mine.plays || {};
  const heardIds = Object.keys(plays).filter((id) => byId.has(id));
  const out = [];
  const coverOf = (songs) => songs.slice(0, 4);

  // Lo que escuchan los demás suma un poquito (ayuda cuando la persona casi no tiene historial).
  const house = new Map();
  for (const u of all) if (u.userId !== userId) for (const [id, p] of Object.entries(u.plays || {})) house.set(id, (house.get(id) || 0) + (p.n || 0));
  const maxH = Math.max(1, ...house.values());
  const tasteScore = (it) => {
    let g = 0;
    for (const x of it.genres || []) g = Math.max(g, (t.genre.get(x) || 0) / t.maxG);
    return (t.artist.get(artistOf(it)) || 0) / t.maxA + 0.7 * g + 0.2 * (house.get(it.id) || 0) / maxH;
  };

  // Mezclas diarias: una por cada gusto grande de la persona (sus 3 géneros más escuchados).
  // Mitad de lo que ya escucha y le gusta, mitad de canciones parecidas que no ha escuchado tanto.
  const topGenres = [...t.genre].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([g]) => g);
  const groups = topGenres.length ? topGenres : (heardIds.length || (mine.songs || []).length ? [null] : []);
  groups.forEach((g, n) => {
    const rand = seeded(`${userId}|diaria|${n}|${day}`);
    const inGroup = (it) => !g || (it.genres || []).includes(g);
    const scored = [];
    for (const it of audio) {
      if (!inGroup(it)) continue;
      const p = plays[it.id];
      let s = 0.05 + tasteScore(it);
      if (p) s += 0.6 + 0.4 * Math.min(p.n || 0, 10) / 10;
      if ((mine.songs || []).includes(it.id)) s += 0.4;
      scored.push({ id: it.id, a: artistOf(it), s });
    }
    const songs = pick(scored, { size: 50, perArtist: 4, rand });
    if (songs.length >= 8) {
      const artists = [...new Set(songs.map((id) => byId.get(id)).map((it) => it.albumArtist || it.artist).filter(Boolean))].slice(0, 3);
      out.push({ id: `diaria-${n + 1}`, kind: 'diaria', name: `Mezcla diaria ${n + 1}`,
        subtitle: artists.length ? `${artists.join(', ')} y más` : (g || 'Lo que escuchas'), genre: g, songs, cover: coverOf(songs) });
    }
  });

  // Descubrimiento semanal: 30 canciones que la persona nunca ha escuchado, parecidas a su gusto. Cambia los lunes.
  {
    const rand = seeded(`${userId}|semanal|${week}`);
    const scored = [];
    for (const it of audio) {
      if (plays[it.id] || (mine.songs || []).includes(it.id)) continue;
      scored.push({ id: it.id, a: artistOf(it), s: 0.1 + tasteScore(it) });
    }
    const songs = pick(scored, { size: 30, perArtist: 2, rand });
    if (songs.length >= 8) out.push({ id: 'descubrimiento', kind: 'semanal', name: 'Descubrimiento semanal', subtitle: 'Música nueva para ti. Cambia cada lunes.', songs, cover: coverOf(songs) });
  }

  // En repetición: lo que más ha escuchado en el último mes.
  {
    const recent = heardIds.filter((id) => (plays[id].at || 0) > now - 30 * DAY).sort((a, b) => (plays[b].n || 0) - (plays[a].n || 0));
    const songs = recent.slice(0, 40);
    if (songs.length >= 8) out.push({ id: 'repeticion', kind: 'repeticion', name: 'En repetición', subtitle: 'Lo que más escuchas este mes', songs, cover: coverOf(songs) });
  }

  // Favoritas olvidadas: las que escuchó mucho y hace más de un mes que no suenan.
  {
    const rand = seeded(`${userId}|olvidadas|${day}`);
    const scored = heardIds.filter((id) => (plays[id].n || 0) >= 3 && (plays[id].at || 0) < now - 30 * DAY)
      .map((id) => ({ id, a: artistOf(byId.get(id)), s: Math.min(plays[id].n, 30) }));
    const songs = pick(scored, { size: 40, perArtist: 4, rand });
    if (songs.length >= 8) out.push({ id: 'olvidadas', kind: 'olvidadas', name: 'Favoritas olvidadas', subtitle: 'Hace rato no las escuchas', songs, cover: coverOf(songs) });
  }

  // Nuevo para ti: lo que llegó a la biblioteca en las últimas 4 semanas y se parece a lo que escucha.
  {
    const rand = seeded(`${userId}|nuevo|${day}`);
    const scored = audio.filter((it) => (it.mtime || 0) > now - 28 * DAY && !plays[it.id])
      .map((it) => ({ id: it.id, a: artistOf(it), s: 0.1 + tasteScore(it) }));
    const songs = pick(scored, { size: 40, perArtist: 5, rand });
    if (songs.length >= 8) out.push({ id: 'nuevo', kind: 'nuevo', name: 'Nuevo para ti', subtitle: 'Lo que llegó a TicoVibes este mes', songs, cover: coverOf(songs) });
  }
  return out;
}

module.exports = { autoplay, forYou, similarity, seeded, artistOf, albumOf, camelotNear };
