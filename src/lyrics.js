// Letras de canciones para el reproductor (karaoke en la tele).
//  1. Un archivo .lrc con el mismo nombre que la canción, en su carpeta (lo suyo siempre manda).
//  2. Si no hay, LRCLIB (lrclib.net): gratis, sin clave. Se pide una sola vez y se guarda en data/lyrics/.
// Devuelve { synced: [{ t, text, words? }], plain, source }: t en milisegundos. words trae el tiempo de cada
// palabra cuando el .lrc es "mejorado" (<mm:ss.xx> antes de cada palabra); si no, la app reparte el tiempo.
'use strict';

const fs = require('fs');
const path = require('path');

const LRCLIB = process.env.LRCLIB_URL || 'https://lrclib.net';
const USER_AGENT = 'TicoVibes (servidor personal de streaming; https://github.com/elperezosodigital/Streaming)';
const RETRY_MISSES_AFTER = 14 * 24 * 3600 * 1000; // lo que no se encontró se vuelve a buscar a las 2 semanas

const TIME = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const WORD = /<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>/g;
const ms = (m, s, f) => (Number(m) * 60 + Number(s)) * 1000 + (f ? Number(String(f).padEnd(3, '0').slice(0, 3)) : 0);

/** Lee un texto .lrc: líneas con [mm:ss.xx] (puede haber varias marcas por línea) y, si trae, <mm:ss.xx> por palabra. */
function parseLrc(text) {
  let offset = 0;
  const out = [];
  for (const raw of String(text || '').replace(/^﻿/, '').split(/\r?\n/)) {
    const off = /^\[offset:\s*([+-]?\d+)\s*\]/i.exec(raw.trim());
    if (off) { offset = Number(off[1]); continue; }
    const times = [];
    TIME.lastIndex = 0;
    let m, last = 0;
    while ((m = TIME.exec(raw)) && m.index === last) { times.push(ms(m[1], m[2], m[3])); last = TIME.lastIndex; }
    if (!times.length) continue;
    const body = raw.slice(last);
    // Palabras con su tiempo (LRC mejorado).
    let words = null;
    if (WORD.test(body)) {
      words = [];
      WORD.lastIndex = 0;
      const parts = body.split(WORD); // [antes, m, s, f, texto, m, s, f, texto...]
      for (let i = 1; i + 3 < parts.length; i += 4) {
        const w = (parts[i + 3] || '').trim();
        if (w) words.push({ t: ms(parts[i], parts[i + 1], parts[i + 2]) - offset, w });
      }
      if (!words.length) words = null;
    }
    const line = body.replace(WORD, '').replace(/\s+/g, ' ').trim();
    for (const t of times) out.push({ t: Math.max(0, t - offset), text: line, ...(words ? { words } : {}) });
  }
  out.sort((a, b) => a.t - b.t);
  return out;
}

class Lyrics {
  constructor({ dataDir, fetchImpl = fetch }) {
    this.dir = path.join(dataDir, 'lyrics');
    fs.mkdirSync(this.dir, { recursive: true });
    this.fetch = fetchImpl;
    this.pending = new Map(); // una sola búsqueda a la vez por canción
  }

  cacheFile(id) { return path.join(this.dir, `${id}.json`); }

  /** El .lrc junto a la canción: "Canción.flac" -> "Canción.lrc" (o "Canción.flac.lrc"). */
  sidecar(item) {
    if (!item.file) return null;
    const base = item.file.slice(0, item.file.length - path.extname(item.file).length);
    for (const f of [base + '.lrc', base + '.LRC', item.file + '.lrc']) {
      try { const txt = fs.readFileSync(f, 'utf8'); const synced = parseLrc(txt); if (synced.length) return { synced, plain: null, source: 'archivo' }; } catch (_) { /* no está */ }
    }
    return null;
  }

  async get(item) {
    if (!item || item.kind !== 'audio') return null;
    const own = this.sidecar(item);
    if (own) return own;
    const file = this.cacheFile(item.id);
    try {
      const c = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (c.found || Date.now() - (c.at || 0) < RETRY_MISSES_AFTER) return c.found ? c.lyrics : null;
    } catch (_) { /* sin caché */ }
    if (this.pending.has(item.id)) return this.pending.get(item.id);
    const job = this.lookup(item).then((lyrics) => {
      // Un error de red no se guarda: se vuelve a intentar la próxima vez.
      if (lyrics !== undefined) fs.writeFileSync(file, JSON.stringify({ at: Date.now(), found: !!lyrics, lyrics: lyrics || null }));
      return lyrics || null;
    }).finally(() => this.pending.delete(item.id));
    this.pending.set(item.id, job);
    return job;
  }

  /** LRCLIB: primero la coincidencia exacta (artista, canción, álbum, duración); si no, la búsqueda. undefined = error de red. */
  async lookup(item) {
    const artist = item.albumArtist && item.artist && item.artist.length < item.albumArtist.length ? item.artist : (item.artist || item.albumArtist);
    const title = item.title;
    if (!artist || !title) return null;
    const headers = { 'User-Agent': USER_AGENT, Accept: 'application/json' };
    const pick = (r) => {
      if (!r || r.instrumental) return null;
      const synced = r.syncedLyrics ? parseLrc(r.syncedLyrics) : [];
      if (!synced.length && !r.plainLyrics) return null;
      return { synced, plain: r.plainLyrics || null, source: 'LRCLIB' };
    };
    try {
      const u = new URL('/api/get', LRCLIB);
      u.searchParams.set('artist_name', artist);
      u.searchParams.set('track_name', title);
      if (item.album) u.searchParams.set('album_name', item.album);
      if (item.duration) u.searchParams.set('duration', String(Math.round(item.duration)));
      const res = await this.fetch(u, { headers, signal: AbortSignal.timeout(8000) });
      if (res.ok) { const found = pick(await res.json()); if (found) return found; }
      else if (res.status !== 404) return undefined;
      const s = new URL('/api/search', LRCLIB);
      s.searchParams.set('artist_name', artist);
      s.searchParams.set('track_name', title);
      const res2 = await this.fetch(s, { headers, signal: AbortSignal.timeout(8000) });
      if (!res2.ok) return undefined;
      const list = (await res2.json()) || [];
      // La de duración más parecida (±5 s) y con letra sincronizada si hay.
      const near = list.filter((r) => !item.duration || !r.duration || Math.abs(r.duration - item.duration) <= 5);
      const best = near.find((r) => r.syncedLyrics) || near.find((r) => r.plainLyrics);
      return pick(best);
    } catch (_) {
      return undefined;
    }
  }
}

module.exports = { Lyrics, parseLrc };
