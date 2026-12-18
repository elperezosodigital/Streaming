// Escuchas de cada usuario por año y "Tu año en TicoVibes": el resumen anual de lo que escuchó.
// Se guarda solo lo necesario (contadores), no una lista de cada reproducción, para que el archivo no crezca:
//   data/escuchas.json  ->  { "<userId>:<año>": { s: { cancion: [veces, segundos] }, m: [12 seg], h: [24 veces],
//                                               d: { "MMDD": segundos }, r: { emisora: veces }, first: { id, at },
//                                               ds: { "MMDD": { cancion: veces } } } }
// ds (qué sonó cada día) sirve para el resumen de la semana y del mes, y para «Un día como hoy».
'use strict';

const path = require('path');
const { JsonStore } = require('./store');

const DEFAULT_SONG = 180; // si todavía no se sabe cuánto dura la canción
const MAX_SECONDS = 3 * 3600; // una sola reproducción no suma más de esto (mezclas largas, audiolibros)
const isId = (v) => typeof v === 'string' && /^[a-f0-9]{12,16}$/.test(v);
const pad = (n) => String(n).padStart(2, '0');

class Escuchas {
  constructor(dataDir) {
    this.store = new JsonStore(path.join(dataDir, 'escuchas.json'));
  }

  key(userId, year) { return `${userId}:${year}`; }
  year(userId, year) {
    const y = this.store.get(this.key(userId, year)) || {};
    return { s: y.s || {}, m: y.m || new Array(12).fill(0), h: y.h || new Array(24).fill(0), d: y.d || {}, r: y.r || {}, first: y.first || null, ds: y.ds || {} };
  }

  // Una canción que empezó a sonar. seconds: lo que de verdad se escuchó, si la app lo sabe; si no, lo que dura.
  song(userId, item, { seconds = null, at = Date.now() } = {}) {
    if (!item || !isId(item.id)) return;
    const dur = item.duration > 0 ? item.duration : DEFAULT_SONG;
    let secs = Number(seconds) > 0 ? Math.min(Number(seconds), dur) : dur;
    secs = Math.round(Math.min(secs, MAX_SECONDS));
    const when = new Date(at);
    const y = this.year(userId, when.getFullYear());
    const cur = y.s[item.id] || [0, 0];
    y.s[item.id] = [cur[0] + 1, cur[1] + secs];
    y.m[when.getMonth()] += secs;
    y.h[when.getHours()] += 1;
    const day = pad(when.getMonth() + 1) + pad(when.getDate());
    y.d[day] = (y.d[day] || 0) + secs;
    y.ds[day] = { ...(y.ds[day] || {}), [item.id]: ((y.ds[day] || {})[item.id] || 0) + 1 };
    if (!y.first || at < y.first.at) y.first = { id: item.id, at };
    this.store.set(this.key(userId, when.getFullYear()), y);
  }

  // «Excluir esta escucha de mis gustos»: deshace la última reproducción de esa canción (la de hoy si hay;
  // si no, la del año). Devuelve true si había algo que deshacer.
  unsong(userId, item, at = Date.now()) {
    if (!item || !isId(item.id)) return false;
    const when = new Date(at);
    const y = this.year(userId, when.getFullYear());
    const cur = y.s[item.id];
    if (!cur || cur[0] < 1) return false;
    const secs = Math.round(cur[1] / cur[0]);
    if (cur[0] <= 1) delete y.s[item.id]; else y.s[item.id] = [cur[0] - 1, Math.max(0, cur[1] - secs)];
    y.m[when.getMonth()] = Math.max(0, y.m[when.getMonth()] - secs);
    y.h[when.getHours()] = Math.max(0, y.h[when.getHours()] - 1);
    const day = pad(when.getMonth() + 1) + pad(when.getDate());
    if (y.d[day]) y.d[day] = Math.max(0, y.d[day] - secs);
    if (y.ds[day] && y.ds[day][item.id]) {
      const left = y.ds[day][item.id] - 1;
      y.ds[day] = { ...y.ds[day] };
      if (left > 0) y.ds[day][item.id] = left; else delete y.ds[day][item.id];
    }
    this.store.set(this.key(userId, when.getFullYear()), y);
    return true;
  }

  station(userId, id, at = Date.now()) {
    if (!isId(id)) return;
    const when = new Date(at);
    const y = this.year(userId, when.getFullYear());
    y.r[id] = (y.r[id] || 0) + 1;
    this.store.set(this.key(userId, when.getFullYear()), y);
  }

  // Lo que ya se había escuchado antes de existir este archivo (solo se sabe cuántas veces y la última vez):
  // se le cuenta al año de esa última vez. Se hace una sola vez por usuario.
  seed(userId, plays, itemsById) {
    const flag = `seeded:${userId}`;
    if (this.store.get(flag)) return;
    for (const [id, p] of Object.entries(plays || {})) {
      const it = itemsById.get(id);
      if (!it || !(p.n > 0) || !(p.at > 0)) continue;
      for (let i = 0; i < Math.min(p.n, 500); i++) this.song(userId, it, { at: p.at });
    }
    this.store.set(flag, true);
  }

  years(userId) {
    const out = [];
    for (const k of Object.keys(this.store.all())) {
      const m = /^(.+):(\d{4})$/.exec(k);
      if (m && m[1] === userId) out.push(Number(m[2]));
    }
    return out.sort((a, b) => b - a);
  }

  forget(userId) {
    for (const k of Object.keys(this.store.all())) if (k.startsWith(`${userId}:`) || k === `seeded:${userId}`) this.store.delete(k);
  }

  // Minutos de todas las personas de la casa en ese año, por artista y en total (para "eres quien más…").
  house(year) {
    const out = [];
    for (const [k, v] of Object.entries(this.store.all())) {
      const m = /^(.+):(\d{4})$/.exec(k);
      if (m && Number(m[2]) === year && v && v.s) out.push({ userId: m[1], s: v.s });
    }
    return out;
  }
}

const artistOf = (it) => it.albumArtist || it.artist || (it.folder || '').split(' / ')[0] || 'Desconocido';
const albumOf = (it) => it.album || (it.folder || '').split(' / ').slice(1).join(' / ') || null;
const firstArtist = (it) => String(it.artist || artistOf(it)).split(/\s*(?:;|,|\/| feat\.? | ft\.? | & )\s*/i)[0].trim() || artistOf(it);

// El resumen de un año. items: Map id -> item. progress: progreso de videos del usuario (o null por internet).
function summary({ escuchas, userId, year, items, radio = null, progress = null, now = Date.now(), circle = null }) {
  const y = escuchas.year(userId, year);
  const songs = [];
  for (const [id, [n, secs]] of Object.entries(y.s)) {
    const it = items.get(id);
    if (it && it.kind === 'audio') songs.push({ it, n, secs });
  }
  const totalSecs = songs.reduce((a, s) => a + s.secs, 0);
  const plays = songs.reduce((a, s) => a + s.n, 0);
  const minutes = Math.round(totalSecs / 60);

  const group = (keyOf) => {
    const map = new Map();
    for (const s of songs) {
      const k = keyOf(s.it);
      if (!k) continue;
      const g = map.get(k) || { name: k, n: 0, secs: 0, songs: 0, cover: null, best: 0 };
      g.n += s.n; g.secs += s.secs; g.songs++;
      if (s.n > g.best) { g.best = s.n; g.cover = s.it.id; }
      map.set(k, g);
    }
    return [...map.values()].sort((a, b) => b.secs - a.secs || b.n - a.n);
  };
  const pub = (g) => ({ name: g.name, plays: g.n, minutes: Math.round(g.secs / 60), songs: g.songs, cover: g.cover });

  const artists = group(firstArtist);
  const albums = group((it) => { const a = albumOf(it); return a ? `${a}\u0000${artistOf(it)}` : null; })
    .map((g) => ({ ...g, name: g.name.split('\u0000')[0], artist: g.name.split('\u0000')[1] }));
  const genreMap = new Map();
  for (const s of songs) for (const g of s.it.genres || []) genreMap.set(g, (genreMap.get(g) || 0) + s.secs);
  const genres = [...genreMap].sort((a, b) => b[1] - a[1]).slice(0, 5)
    .map(([name, secs]) => ({ name, minutes: Math.round(secs / 60), share: totalSecs ? Math.round((secs / totalSecs) * 100) : 0 }));

  const topSongs = [...songs].sort((a, b) => b.n - a.n || b.secs - a.secs).slice(0, 10)
    .map((s) => ({ id: s.it.id, title: s.it.title, artist: s.it.artist || artistOf(s.it), album: albumOf(s.it), plays: s.n, minutes: Math.round(s.secs / 60) }));

  // Días: el que más escuchó y la racha más larga de días seguidos.
  const days = Object.entries(y.d).filter(([, v]) => v > 0).map(([k, v]) => ({ date: `${year}-${k.slice(0, 2)}-${k.slice(2)}`, secs: v }));
  const bestDay = days.sort((a, b) => b.secs - a.secs)[0] || null;
  const dayNums = days.map((d) => Math.round(new Date(`${d.date}T12:00:00`).getTime() / 86400000)).sort((a, b) => a - b);
  let streak = dayNums.length ? 1 : 0;
  for (let i = 1, run = 1; i < dayNums.length; i++) { run = dayNums[i] - dayNums[i - 1] === 1 ? run + 1 : 1; streak = Math.max(streak, run); }

  // Hora favorita, por partes del día.
  const parts = [['madrugada', 0, 5], ['mañana', 5, 12], ['tarde', 12, 18], ['noche', 18, 24]];
  const byPart = parts.map(([name, a, b]) => ({ name, n: y.h.slice(a, b).reduce((x, v) => x + v, 0) }));
  const hourTotal = byPart.reduce((a, p) => a + p.n, 0);
  const topPart = byPart.sort((a, b) => b.n - a.n)[0];
  const peakHour = y.h.indexOf(Math.max(...y.h));

  // Entre sus amigos (sin decir nombres de nadie): si es quien más escuchó a su artista n.º 1, y cuántos escucharon menos.
  // circle: la persona y sus amigos; sin amigos no hay comparación.
  let house = null;
  const everyone = escuchas.house(year).filter((u) => u.userId !== userId && (!circle || circle.has(u.userId)));
  if (everyone.length) {
    const minsOf = (s) => Object.entries(s).reduce((a, [id, v]) => (items.has(id) ? a + v[1] : a), 0);
    const below = everyone.filter((u) => minsOf(u.s) < totalSecs).length;
    let topFan = false;
    if (artists[0]) {
      const artistSecs = (s) => Object.entries(s).reduce((a, [id, v]) => { const it = items.get(id); return it && firstArtist(it) === artists[0].name ? a + v[1] : a; }, 0);
      topFan = everyone.every((u) => artistSecs(u.s) < artists[0].secs);
    }
    house = { people: everyone.length + 1, listenedMoreThan: below, topFan };
  }

  // Tu estilo: una etiqueta con sabor tico según cómo escucha.
  const share = (n) => (plays ? n / plays : 0);
  const night = hourTotal ? (y.h.slice(22).concat(y.h.slice(0, 4)).reduce((a, v) => a + v, 0) / hourTotal) : 0;
  const morning = hourTotal ? (y.h.slice(5, 9).reduce((a, v) => a + v, 0) / hourTotal) : 0;
  let style;
  if (!plays) style = null;
  else if (topSongs[0] && share(topSongs[0].plays) >= 0.2 && plays >= 10) style = { id: 'repeat', name: 'En repetición', text: `Cuando una canción te pega, no la sueltas. «${topSongs[0].title}» lo sabe.` };
  else if (artists[0] && share(artists[0].n) >= 0.35 && plays >= 10) style = { id: 'fiel', name: 'Fiel de corazón', text: `Tienes tu gente: ${artists[0].name} fue tu casa todo el año.` };
  else if (night >= 0.35) style = { id: 'buho', name: 'Búho de montaña', text: 'La música te acompaña cuando todo el valle duerme.' };
  else if (morning >= 0.3) style = { id: 'yiguirro', name: 'Yigüirro madrugador', text: 'Como el yigüirro, le cantas al día antes que nadie.' };
  else if (artists.length >= 15 && artists.length / plays >= 0.4) style = { id: 'explorador', name: 'Explorador de volcanes', text: 'No te quedas quieto: brincas de artista en artista buscando lo nuevo.' };
  else style = { id: 'puravida', name: 'Pura vida', text: 'Un poco de todo, a cualquier hora. Sin complicarse.' };

  // Emisora de radio favorita del año.
  let station = null;
  const st = Object.entries(y.r).sort((a, b) => b[1] - a[1])[0];
  if (st && radio) { const s = radio.get(st[0]); if (s) station = { id: s.id, name: s.name, times: st[1] }; }

  // Películas y series (solo en casa): lo que terminó de ver este año según su progreso.
  let video = null;
  if (progress) {
    const start = new Date(year, 0, 1).getTime();
    const end = new Date(year + 1, 0, 1).getTime();
    let movies = 0, episodes = 0;
    const shows = new Map();
    for (const [id, p] of Object.entries(progress)) {
      if (!p || !(p.updatedAt >= start && p.updatedAt < end)) continue;
      const it = items.get(id);
      if (!it || it.kind !== 'video') continue;
      if (it.showId) {
        if (p.finished) episodes++;
        const s = shows.get(it.showId) || { name: it.showName || 'Serie', n: 0, cover: it.id, showId: it.showId };
        s.n++; shows.set(it.showId, s);
      } else if (p.finished) movies++;
    }
    const topShow = [...shows.values()].sort((a, b) => b.n - a.n)[0] || null;
    if (movies || episodes || topShow) video = { movies, episodes, topShow: topShow && { name: topShow.name, episodes: topShow.n, showId: topShow.showId } };
  }

  const firstSong = y.first && items.get(y.first.id);
  const isOver = now >= new Date(year + 1, 0, 1).getTime();
  return {
    year, complete: isOver, minutes, plays, songs: songs.length, artists: artists.length, albums: albums.length,
    topSongs, topArtists: artists.slice(0, 5).map(pub), topAlbums: albums.slice(0, 5).map((g) => ({ ...pub(g), artist: g.artist })),
    topGenres: genres,
    months: y.m.map((s) => Math.round(s / 60)),
    hours: y.h,
    favoriteTime: hourTotal ? { part: topPart.name, hour: peakHour } : null,
    bestDay: bestDay && { date: bestDay.date, minutes: Math.round(bestDay.secs / 60) },
    streak,
    firstSong: firstSong ? { id: firstSong.id, title: firstSong.title, artist: firstSong.artist || artistOf(firstSong), at: y.first.at } : null,
    style, station, video, house,
  };
}

// ---------- Resumen de la semana y del mes ----------
// kind: 'semana' (de lunes a domingo) o 'mes' (el mes del calendario). offset: 0 = esta, 1 = la anterior…
function periodRange(kind, offset = 0, now = Date.now()) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  if (kind === 'mes') {
    const from = new Date(d.getFullYear(), d.getMonth() - offset, 1);
    const to = new Date(d.getFullYear(), d.getMonth() - offset + 1, 1);
    return { from, to };
  }
  const monday = new Date(d);
  monday.setDate(d.getDate() - ((d.getDay() + 6) % 7) - 7 * offset);
  const to = new Date(monday);
  to.setDate(monday.getDate() + 7);
  return { from: monday, to };
}
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'setiembre', 'octubre', 'noviembre', 'diciembre'];

function periodSummary({ escuchas, userId, kind = 'semana', offset = 0, items, now = Date.now() }) {
  kind = kind === 'mes' ? 'mes' : 'semana';
  offset = Math.max(0, Math.min(60, Math.floor(Number(offset) || 0)));
  const { from, to } = periodRange(kind, offset, now);
  const counts = new Map();
  let totalSecs = 0;
  const days = [];
  for (let day = new Date(from); day < to; day.setDate(day.getDate() + 1)) {
    const y = escuchas.year(userId, day.getFullYear());
    const k = pad(day.getMonth() + 1) + pad(day.getDate());
    const secs = y.d[k] || 0;
    totalSecs += secs;
    days.push({ date: `${day.getFullYear()}-${k.slice(0, 2)}-${k.slice(2)}`, minutes: Math.round(secs / 60) });
    for (const [id, n] of Object.entries(y.ds[k] || {})) counts.set(id, (counts.get(id) || 0) + n);
  }
  const songs = [...counts].map(([id, n]) => ({ it: items.get(id), n })).filter((s) => s.it && s.it.kind === 'audio');
  const plays = songs.reduce((a, s) => a + s.n, 0);
  const group = (keyOf) => {
    const map = new Map();
    for (const s of songs) {
      const k = keyOf(s.it);
      if (!k) continue;
      const g = map.get(k) || { name: k, plays: 0, cover: null, best: 0 };
      g.plays += s.n;
      if (s.n > g.best) { g.best = s.n; g.cover = s.it.id; }
      map.set(k, g);
    }
    return [...map.values()].sort((a, b) => b.plays - a.plays).map(({ best, ...g }) => g);
  };
  const topSongs = songs.sort((a, b) => b.n - a.n || String(a.it.title).localeCompare(String(b.it.title), 'es')).slice(0, 10)
    .map((s) => ({ id: s.it.id, title: s.it.title, artist: s.it.artist || artistOf(s.it), album: albumOf(s.it), plays: s.n }));
  const artists = group(firstArtist);
  const albums = group((it) => { const a = albumOf(it); return a ? `${a}\u0000${artistOf(it)}` : null; })
    .map((g) => ({ ...g, name: g.name.split('\u0000')[0], artist: g.name.split('\u0000')[1] }));
  const last = new Date(to); last.setDate(last.getDate() - 1);
  const title = kind === 'mes'
    ? `${MESES[from.getMonth()][0].toUpperCase()}${MESES[from.getMonth()].slice(1)} ${from.getFullYear()}`
    : `Semana del ${from.getDate()} de ${MESES[from.getMonth()]} al ${last.getDate()} de ${MESES[last.getMonth()]}`;
  const best = days.reduce((b, d) => (d.minutes > (b ? b.minutes : 0) ? d : b), null);
  return {
    kind, offset, title, from: days[0].date, to: days[days.length - 1].date, complete: now >= to.getTime(),
    minutes: Math.round(totalSecs / 60), plays, songs: songs.length, artists: artists.length,
    topSongs, topArtists: artists.slice(0, 5), topAlbums: albums.slice(0, 5), days, bestDay: best,
  };
}

// ---------- Un día como hoy ----------
// Lo que escuchó esta misma fecha en años anteriores y los álbumes que cumplen años de salir hoy
// (cuando la etiqueta trae la fecha completa: 2003-05-12).
function onThisDay({ escuchas, userId, items, now = Date.now() }) {
  const d = new Date(now);
  const k = pad(d.getMonth() + 1) + pad(d.getDate());
  const years = [];
  for (const year of escuchas.years(userId)) {
    if (year >= d.getFullYear()) continue;
    const y = escuchas.year(userId, year);
    const songs = Object.entries(y.ds[k] || {}).map(([id, n]) => ({ it: items.get(id), n })).filter((s) => s.it && s.it.kind === 'audio')
      .sort((a, b) => b.n - a.n).slice(0, 10)
      .map((s) => ({ id: s.it.id, title: s.it.title, artist: s.it.artist || artistOf(s.it), album: albumOf(s.it), plays: s.n }));
    const minutes = Math.round((y.d[k] || 0) / 60);
    if (songs.length || minutes) years.push({ year, ago: d.getFullYear() - year, minutes, songs });
  }
  const albums = new Map();
  for (const it of items.values()) {
    if (it.kind !== 'audio' || !/^\d{4}-\d{2}-\d{2}$/.test(it.released || '')) continue;
    const [ry, rm, rd] = it.released.split('-').map(Number);
    if (rm !== d.getMonth() + 1 || rd !== d.getDate() || ry >= d.getFullYear()) continue;
    const key = `${albumOf(it)}\u0000${artistOf(it)}`;
    if (!albums.has(key)) albums.set(key, { album: albumOf(it) || it.title, artist: artistOf(it), released: it.released, years: d.getFullYear() - ry, cover: it.id, songs: [] });
    albums.get(key).songs.push(it.id);
  }
  return { date: `${d.getFullYear()}-${k.slice(0, 2)}-${k.slice(2)}`, years, albums: [...albums.values()].sort((a, b) => b.years - a.years).slice(0, 20) };
}

module.exports = { Escuchas, summary, periodSummary, periodRange, onThisDay };
