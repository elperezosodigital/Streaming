// Estadísticas de la biblioteca: canciones, GB y calidad por artista, álbumes incompletos,
// y cuánto espacio le queda a cada disco y a qué ritmo se llena.
// El ritmo sale de una foto diaria del espacio usado (data/disk-history.json).
'use strict';

const fs = require('fs');
const path = require('path');
const { JsonStore } = require('./store');
const { isLossless } = require('./audio-dsp');

const LOSSY = new Set(['mp3', 'aac', 'vorbis', 'opus', 'wmav2', 'wmav1', 'mp2', 'ac3']);

// Calidad de una canción: atmos, hires, cd, perdida o falso (si el análisis lo descubrió).
function qualityOf(item, r) {
  if (item.atmos) return 'atmos';
  const codec = (r && r.codec) || item.audioCodec || '';
  if (r && r.fake === 'falso') return 'falso';
  if (isLossless(codec)) {
    if (r && ((r.bits && r.bits >= 24) || (r.sampleRate && r.sampleRate > 48000))) return 'hires';
    return 'cd';
  }
  if (LOSSY.has(codec) || codec === 'eac3') return 'perdida';
  return codec ? 'perdida' : 'desconocida';
}

function albumKey(it) {
  return `${(it.albumArtist || it.artist || '').toLowerCase()}|${(it.album || it.folder || '').toLowerCase()}`;
}

// Álbum incompleto: el total de pistas de la etiqueta (3/12, TRACKTOTAL) dice más de las que hay,
// o faltan números en medio (1, 2, 4, 5 -> falta la 3).
function incompleteAlbums(songs, resultOf) {
  const albums = new Map();
  for (const it of songs) {
    if (!it.album) continue;
    const k = albumKey(it);
    if (!albums.has(k)) albums.set(k, { artist: it.albumArtist || it.artist || '', album: it.album, songs: [] });
    albums.get(k).songs.push(it);
  }
  const out = [];
  for (const al of albums.values()) {
    const discs = new Map();
    let discTotal = 0;
    for (const it of al.songs) {
      const r = resultOf(it);
      const d = it.disc || 1;
      if (!discs.has(d)) discs.set(d, { tracks: new Set(), total: 0 });
      const disc = discs.get(d);
      if (it.track) disc.tracks.add(it.track);
      if (r && r.trackTotal) disc.total = Math.max(disc.total, r.trackTotal);
      if (r && r.discTotal) discTotal = Math.max(discTotal, r.discTotal);
    }
    const missing = [];
    let expected = 0;
    for (const [d, disc] of [...discs].sort((a, b) => a[0] - b[0])) {
      const max = Math.max(disc.total, ...disc.tracks, 0);
      if (!max) continue;
      expected += max;
      for (let n = 1; n <= max; n++) if (!disc.tracks.has(n)) missing.push(discs.size > 1 || discTotal > 1 ? `${d}-${n}` : String(n));
    }
    const missingDiscs = discTotal > discs.size ? discTotal - discs.size : 0;
    // Un solo tema de un álbum (sencillo guardado con su álbum) no se cuenta como incompleto.
    if ((missing.length || missingDiscs) && al.songs.length >= 2) {
      out.push({ artist: al.artist, album: al.album, have: al.songs.length, expected, missing: missing.slice(0, 30), missingCount: missing.length,
        missingDiscs, ids: al.songs.map((s) => s.id).slice(0, 1) });
    }
  }
  return out.sort((a, b) => a.artist.localeCompare(b.artist, 'es') || a.album.localeCompare(b.album, 'es'));
}

function musicStats(library, analysis) {
  const songs = [...library.items.values()].filter((i) => i.kind === 'audio');
  const resultOf = (it) => (analysis ? analysis.result(it) : null);
  const artists = new Map();
  const totals = { songs: 0, bytes: 0, seconds: 0, quality: {} };
  for (const it of songs) {
    const name = it.albumArtist || it.artist || 'Sin artista';
    if (!artists.has(name)) artists.set(name, { name, songs: 0, bytes: 0, seconds: 0, albums: new Set(), quality: {} });
    const a = artists.get(name);
    const q = qualityOf(it, resultOf(it));
    a.songs++; a.bytes += it.size || 0; a.seconds += it.duration || 0;
    if (it.album) a.albums.add(it.album.toLowerCase());
    a.quality[q] = (a.quality[q] || 0) + 1;
    totals.songs++; totals.bytes += it.size || 0; totals.seconds += it.duration || 0;
    totals.quality[q] = (totals.quality[q] || 0) + 1;
  }
  const incomplete = incompleteAlbums(songs, resultOf);
  const incompleteBy = new Map();
  for (const al of incomplete) incompleteBy.set(al.artist, (incompleteBy.get(al.artist) || 0) + 1);
  return {
    totals,
    artists: [...artists.values()].map((a) => ({ ...a, albums: a.albums.size, incomplete: incompleteBy.get(a.name) || 0 }))
      .sort((x, y) => y.songs - x.songs || x.name.localeCompare(y.name, 'es')),
    incomplete,
  };
}

// ---------- Discos ----------
// Un "disco" por cada unidad donde hay bibliotecas (D:\, T:\…). En Linux/Mac se agrupa por el sistema de archivos.
async function volumeOf(dir) {
  try {
    const st = await fs.promises.statfs(dir);
    const total = st.blocks * st.bsize;
    const free = st.bavail * st.bsize;
    return { total, free, sig: `${st.type}:${st.blocks}:${st.bsize}` };
  } catch { return null; }
}

function labelFor(dir, platform = process.platform) {
  if (platform === 'win32') return path.parse(path.resolve(dir)).root.replace(/\\$/, '') || dir;
  return dir;
}

async function diskUsage(library) {
  const volumes = new Map();
  for (const lib of library.libraries) {
    for (const dir of lib.paths) {
      const v = await volumeOf(dir);
      if (!v) continue;
      const key = process.platform === 'win32' ? labelFor(dir) : v.sig;
      if (!volumes.has(key)) volumes.set(key, { label: labelFor(dir), total: v.total, free: v.free, paths: [], bytes: { music: 0, movies: 0, shows: 0 } });
      const vol = volumes.get(key);
      vol.paths.push(dir);
      if (process.platform !== 'win32' && dir.length < vol.label.length) vol.label = dir;
    }
  }
  // Cuánto ocupa cada tipo de biblioteca en cada disco.
  const byPath = [];
  for (const vol of volumes.values()) for (const p of vol.paths) byPath.push({ root: path.resolve(p), vol });
  byPath.sort((a, b) => b.root.length - a.root.length);
  const libType = new Map(library.libraries.map((l) => [l.id, l.type]));
  for (const it of library.items.values()) {
    const f = path.resolve(it.file);
    const hit = byPath.find((b) => f === b.root || f.startsWith(b.root + path.sep));
    if (!hit) continue;
    const t = libType.get(it.libraryId);
    if (t && hit.vol.bytes[t] != null) hit.vol.bytes[t] += it.size || 0;
  }
  return [...volumes.values()].map((v) => ({ label: v.label, total: v.total, free: v.free, used: v.total - v.free, bytes: v.bytes }));
}

class DiskHistory {
  constructor({ dataDir }) {
    this.store = new JsonStore(path.join(dataDir, 'disk-history.json'));
  }

  // Una foto por día (la última del día gana). Se guardan hasta 400 días.
  record(volumes, musicBytes, now = new Date()) {
    const day = now.toISOString().slice(0, 10);
    const samples = (this.store.get('samples') || []).filter((s) => s.day !== day);
    samples.push({ day, music: musicBytes, volumes: Object.fromEntries(volumes.map((v) => [v.label, { used: v.used, total: v.total }])) });
    this.store.set('samples', samples.slice(-400));
    this.store.saveNow();
  }

  // Ritmo de llenado (bytes por día) con una recta sobre los últimos 60 días. Necesita al menos 2 días.
  rates(now = new Date()) {
    const samples = (this.store.get('samples') || []).filter((s) => (now - new Date(s.day)) / 86400000 <= 60);
    const fit = (pick) => {
      const pts = samples.map((s) => [new Date(s.day).getTime() / 86400000, pick(s)]).filter(([, y]) => typeof y === 'number');
      if (pts.length < 2 || pts[pts.length - 1][0] - pts[0][0] < 1) return null;
      const n = pts.length;
      const mx = pts.reduce((s, p) => s + p[0], 0) / n;
      const my = pts.reduce((s, p) => s + p[1], 0) / n;
      let num = 0; let den = 0;
      for (const [x, y] of pts) { num += (x - mx) * (y - my); den += (x - mx) ** 2; }
      return { perDay: den ? num / den : 0, days: Math.round(pts[n - 1][0] - pts[0][0]) };
    };
    const labels = new Set(samples.flatMap((s) => Object.keys(s.volumes || {})));
    return {
      music: fit((s) => s.music),
      volumes: Object.fromEntries([...labels].map((l) => [l, fit((s) => s.volumes[l] && s.volumes[l].used)])),
    };
  }
}

async function spaceReport(library, history) {
  const volumes = await diskUsage(library);
  const musicBytes = [...library.items.values()].filter((i) => i.kind === 'audio').reduce((s, i) => s + (i.size || 0), 0);
  history.record(volumes, musicBytes);
  const rates = history.rates();
  return {
    volumes: volumes.map((v) => {
      const rate = rates.volumes[v.label];
      const perDay = rate ? rate.perDay : null;
      return { ...v, perDay, measuredDays: rate ? rate.days : 0, daysLeft: perDay > 0 ? Math.round(v.free / perDay) : null };
    }),
    music: { bytes: musicBytes, perDay: rates.music ? rates.music.perDay : null, measuredDays: rates.music ? rates.music.days : 0 },
  };
}

module.exports = { musicStats, incompleteAlbums, qualityOf, diskUsage, DiskHistory, spaceReport, labelFor };
