// Importar una playlist de otro servicio de música (los 10 más populares): Spotify, Apple Music, YouTube Music,
// Amazon Music, TIDAL, Deezer, SoundCloud, Pandora, Qobuz y Audiomack.
//
// Se pega el enlace de la playlist (o del álbum) y TicoVibes lee la lista de canciones, busca cada una en la
// biblioteca, arma una playlist del usuario con las que ya están y manda las que faltan a Pedidos (de ahí
// pasan solas a TicoVibes Listas). Cuando una canción que faltaba llega a la biblioteca, se agrega sola a la
// playlist importada (fillPending, después de cada escaneo).
//
// Cómo se lee cada servicio (sin llaves ni cuentas):
//  - Spotify: el reproductor «embed» público (el mismo que usa el Top 100).
//  - Deezer: su API pública (api.deezer.com), sin llave.
//  - Apple Music: Apple Music API con la llave de Media Services si está puesta (la misma del Top 100);
//    si no, los datos que trae la página pública.
//  - YouTube / YouTube Music: los datos de la página pública de la playlist (las primeras ~100).
//  - Los demás: los datos que la página pública trae dentro (JSON-LD de schema.org y JSON incrustado).
// Algunos servicios arman la página solo en el navegador y no dejan leerla así. Para esos (y para cualquier
// lista) también se puede pegar el texto o el CSV que exportan TuneMyMusic, Soundiiz o Exportify:
// "Artista - Canción" por línea, o un CSV con columnas de canción y artista.
'use strict';

const { libraryIndex, findInLibrary, songKey, parseSpotifyEmbed } = require('./charts');

const MAX_SONGS = 2000;
const MAX_BYTES = 12 * 1024 * 1024;

const SERVICES = [
  { id: 'spotify', name: 'Spotify', host: /(^|\.)spotify\.com$|^spotify\.link$/ },
  { id: 'apple', name: 'Apple Music', host: /^(music|itunes|embed\.music)\.apple\.com$/ },
  { id: 'youtube', name: 'YouTube Music', host: /(^|\.)youtube\.com$|^youtu\.be$/ },
  { id: 'amazon', name: 'Amazon Music', host: /^(music\.)?amazon\.[a-z.]{2,6}$|^www\.amazon\.[a-z.]{2,6}$|^amzn\.to$/ },
  { id: 'tidal', name: 'TIDAL', host: /(^|\.)tidal\.com$/ },
  { id: 'deezer', name: 'Deezer', host: /(^|\.)deezer\.com$|^deezer\.page\.link$/ },
  { id: 'soundcloud', name: 'SoundCloud', host: /(^|\.)soundcloud\.com$|^on\.soundcloud\.com$/ },
  { id: 'pandora', name: 'Pandora', host: /(^|\.)pandora\.com$/ },
  { id: 'qobuz', name: 'Qobuz', host: /(^|\.)qobuz\.com$/ },
  { id: 'audiomack', name: 'Audiomack', host: /(^|\.)audiomack\.com$/ },
];
const HELP = 'Si el enlace no funciona, exporta la playlist como texto o CSV (gratis en tunemymusic.com o soundiiz.com) y pégala aquí.';

const err = (msg, status = 400) => Object.assign(new Error(msg), { status });
const clean = (s, n = 160) => String(s == null ? '' : s).replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const decode = (s) => String(s).replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));

function serviceOf(url) {
  let u;
  try { u = new URL(String(url).trim()); } catch { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname.toLowerCase();
  return SERVICES.find((s) => s.host.test(host)) || null;
}

// ---------- Leer canciones de lo que traiga la página ----------
const artistText = (o) => {
  if (!o) return '';
  if (typeof o === 'string') return o;
  if (Array.isArray(o)) return o.map(artistText).filter(Boolean).join(', ');
  return o.name || o.username || o.title || '';
};
// ¿Este objeto parece una canción? Se aceptan las formas más comunes de cada servicio.
function trackOf(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
  const title = o.name || o.title || o.trackName;
  if (typeof title !== 'string' || !title.trim()) return null;
  const artist = o.artistName || artistText(o.byArtist) || artistText(o.artists) || artistText(o.artist)
    || (o.publisher_metadata && o.publisher_metadata.artist) || artistText(o.performer) || artistText(o.primaryArtist)
    || (Array.isArray(o.subtitleLinks) ? artistText(o.subtitleLinks) : '') || (o.user && o.user.username) || '';
  const type = String(o['@type'] || o.type || o.kind || '').toLowerCase();
  // Sin artista solo vale si dice claramente que es una canción.
  if (!artist && !/musicrecording|^song|^track/.test(type)) return null;
  // Una playlist o un álbum no es una canción aunque tenga nombre y artista.
  if (/playlist|album|artist|musicgroup|person/.test(type)) return null;
  return { title: clean(decode(title)), artist: clean(decode(artist), 200) };
}
// Busca en un JSON la lista más larga de canciones.
function tracksInJson(root) {
  let best = [];
  const seen = new Set();
  const walk = (o, depth) => {
    if (!o || typeof o !== 'object' || depth > 25 || seen.has(o)) return;
    seen.add(o);
    if (Array.isArray(o)) {
      const list = o.map((x) => trackOf(x && (x.item || x.track || x)) ).filter(Boolean);
      if (list.length > best.length && list.length >= Math.min(2, o.length)) best = list;
    }
    for (const v of Object.values(o)) walk(v, depth + 1);
  };
  walk(root, 0);
  return best;
}
function jsonBlocks(html) {
  const out = [];
  for (const m of String(html).matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)) {
    const raw = m[1].trim();
    if (!raw) continue;
    const tryParse = (s) => { try { out.push(JSON.parse(s)); return true; } catch { return false; } };
    if (tryParse(raw)) continue;
    // "window.x = {...};" o "var ytInitialData = {...};"
    const asg = /^(?:window\.|var\s+|let\s+|const\s+|self\.)?[\w.$[\]"']+\s*=\s*([[{][\s\S]*[\]}])\s*;?\s*$/.exec(raw);
    if (asg && tryParse(asg[1])) continue;
    // JSON en base64 (algunos reproductores lo mandan así)
    if (/^[A-Za-z0-9+/=\s]{40,}$/.test(raw)) { try { out.push(JSON.parse(Buffer.from(raw, 'base64').toString('utf8'))); } catch { /* no era */ } }
  }
  return out;
}
function nameInHtml(html) {
  const og = /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i.exec(html)
    || /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i.exec(html);
  const t = og ? og[1] : ((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html) || [])[1] || '');
  return clean(decode(t).replace(/\s*[-|·–]\s*(Spotify|Apple Music|YouTube( Music)?|Deezer|TIDAL|SoundCloud|Amazon Music|Pandora|Qobuz|Audiomack).*$/i, ''), 100);
}
function genericFromHtml(html) {
  let best = [];
  for (const j of jsonBlocks(html)) {
    const t = tracksInJson(j);
    if (t.length > best.length) best = t;
  }
  return best;
}

// YouTube: "Artista - Topic", "ArtistaVEVO" y títulos "Artista - Canción (Video Oficial)".
function youtubeTracks(html) {
  const out = [];
  for (const j of jsonBlocks(html)) {
    const walk = (o, depth) => {
      if (!o || typeof o !== 'object' || depth > 40) return;
      const r = o.playlistVideoRenderer || o.playlistPanelVideoRenderer || o.musicResponsiveListItemRenderer;
      if (r) {
        const runs = (x) => (x && (x.simpleText || (x.runs || []).map((y) => y.text).join(''))) || '';
        let title; let channel;
        if (o.musicResponsiveListItemRenderer) {
          const cols = (r.flexColumns || []).map((c) => runs((c.musicResponsiveListItemFlexColumnRenderer || {}).text));
          [title, channel] = cols;
        } else {
          title = runs(r.title);
          channel = runs(r.shortBylineText || r.longBylineText);
        }
        const t = splitYoutube(title, channel);
        if (t) out.push(t);
        return;
      }
      for (const v of Object.values(o)) walk(v, depth + 1);
    };
    walk(j, 0);
    if (out.length) break;
  }
  return out;
}
function splitYoutube(title, channel) {
  title = clean(title);
  if (!title || /^\[(private|deleted) video\]$/i.test(title)) return null;
  let artist = clean(String(channel || '').replace(/\s*-\s*(topic|tema)$/i, '').replace(/vevo$/i, '').replace(/\s*•.*$/, ''));
  const parts = title.split(/\s+[-–—]\s+/);
  if (parts.length >= 2) {
    const plainA = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
    // "Artista - Canción" cuando el canal no es el artista o lo contiene.
    if (!artist || plainA(parts[0]).includes(plainA(artist)) || plainA(artist).includes(plainA(parts[0])) || /official|music|records|oficial/i.test(artist)) {
      return { title: clean(parts.slice(1).join(' - ')), artist: clean(parts[0]), swap: true };
    }
  }
  return { title, artist, swap: false };
}

// ---------- Texto o CSV pegado ----------
function splitCsvLine(line, sep) {
  const out = [];
  let cur = ''; let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c;
    } else if (c === '"') q = true;
    else if (c === sep) { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}
function parseText(text) {
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return [];
  // CSV con encabezado (Exportify, TuneMyMusic, Soundiiz, Apple Music exportado…)
  const first = lines[0];
  const sep = ['\t', ';', ','].find((s) => first.includes(s));
  if (sep) {
    const head = splitCsvLine(first, sep).map((h) => h.toLowerCase());
    const col = (re) => head.findIndex((h) => re.test(h));
    const ti = col(/^(track ?name|track|title|song|song name|name|canci[oó]n|t[ií]tulo|nombre)$/);
    const ai = col(/^(artist ?name\(?s?\)?|artists?|artist name|artista|artistas|int[eé]rprete)$/);
    if (ti >= 0 && ai >= 0) {
      return lines.slice(1).map((l) => splitCsvLine(l, sep)).map((c) => ({ title: clean(c[ti]), artist: clean(c[ai], 200).replace(/;/g, ', ') }))
        .filter((s) => s.title).slice(0, MAX_SONGS);
    }
  }
  // Una canción por línea: "Artista - Canción" (también "1. Artista - Canción" o separado por tab).
  return lines.map((l) => l.replace(/^\d{1,4}[.)\-\s]+(?=\S)/, '')).map((l) => {
    const parts = l.split(/\t|\s+[-–—]\s+/);
    if (parts.length >= 2) return { artist: clean(parts[0], 200), title: clean(parts.slice(1).join(' - ')), swap: true };
    const by = /^(.+?)\s+(?:by|de|por)\s+(.+)$/i.exec(l);
    if (by) return { title: clean(by[1]), artist: clean(by[2], 200) };
    return { title: clean(l), artist: '' };
  }).filter((s) => s.title).slice(0, MAX_SONGS);
}

class Importer {
  constructor({ library, personal, requests, listas, shazam, fetchImpl, newId, log } = {}) {
    this.library = library;
    this.personal = personal;
    this.requests = requests;
    this.listas = listas;
    this.shazam = shazam;
    this.fetch = fetchImpl || globalThis.fetch;
    this.newId = newId;
    this.log = log || ((m) => console.log(`[importar] ${m}`));
  }

  // Baja una página siguiendo redirecciones solo dentro de los servicios de música (nada de ir a otro sitio).
  async get(url, { json = false, headers = {} } = {}) {
    let cur = url;
    for (let i = 0; i < 6; i++) {
      const host = new URL(cur).hostname.toLowerCase();
      if (!SERVICES.some((s) => s.host.test(host)) && !/^(api\.deezer\.com|api\.music\.apple\.com)$/.test(host)) throw err('Ese enlace lleva a un sitio que no es de música');
      const res = await this.fetch(cur, { redirect: 'manual', signal: AbortSignal.timeout(20000), headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
        'Accept-Language': 'es-419,es;q=0.9,en;q=0.8', ...headers } });
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) { cur = new URL(res.headers.get('location'), cur).toString(); continue; }
      if (res.status === 404) throw err('No encontré esa playlist. Revisa que sea pública.', 404);
      if (!res.ok) throw err(`${new URL(cur).hostname} respondió ${res.status}`, 502);
      const text = await res.text();
      if (text.length > MAX_BYTES) throw err('La página es demasiado grande', 502);
      return { text: json ? null : text, json: json ? JSON.parse(text) : null, url: cur };
    }
    throw err('Demasiadas redirecciones', 502);
  }

  // Lee el enlace: { service, name, songs: [{ title, artist }] }.
  async load(url) {
    const svc = serviceOf(url);
    if (!svc) throw err(`Pega el enlace de una playlist de ${SERVICES.map((s) => s.name).join(', ')}. ${HELP}`);
    // Enlaces cortos (spotify.link, deezer.page.link, on.soundcloud.com, amzn.to): primero a dónde llevan.
    let page = null;
    let u = new URL(url);
    if (/^(spotify\.link|deezer\.page\.link|on\.soundcloud\.com|amzn\.to|youtu\.be)$/.test(u.hostname)) {
      page = await this.get(u.toString());
      u = new URL(page.url);
    }
    let songs = []; let name = '';
    if (svc.id === 'spotify') {
      const m = /\/(playlist|album)\/([A-Za-z0-9]{10,40})/.exec(u.pathname);
      if (!m) throw err('Ese enlace de Spotify no es de una playlist ni de un álbum');
      const p = await this.get(`https://open.spotify.com/embed/${m[1]}/${m[2]}`);
      songs = parseSpotifyEmbed(p.text);
      name = nameInHtml(p.text);
      for (const j of jsonBlocks(p.text)) {
        const ent = findKey(j, 'entity');
        if (ent && (ent.name || ent.title)) { name = clean(ent.name || ent.title, 100); break; }
      }
    } else if (svc.id === 'deezer') {
      const m = /\/(playlist|album)\/(\d{1,20})/.exec(u.pathname);
      if (!m) throw err('Ese enlace de Deezer no es de una playlist ni de un álbum');
      const head = (await this.get(`https://api.deezer.com/${m[1]}/${m[2]}`, { json: true })).json;
      if (head.error) throw err('No encontré esa playlist de Deezer. Revisa que sea pública.', 404);
      name = clean(head.title, 100);
      let next = `https://api.deezer.com/${m[1]}/${m[2]}/tracks?limit=100&index=0`;
      while (next && songs.length < MAX_SONGS) {
        const j = (await this.get(next, { json: true })).json;
        songs.push(...(j.data || []).map((t) => ({ title: clean(t.title), artist: clean(t.artist && t.artist.name, 200) })));
        next = j.next && /^https:\/\/api\.deezer\.com\//.test(j.next) ? j.next : null;
      }
    } else if (svc.id === 'apple') {
      const m = /\/(?:([a-z]{2})\/)?(playlist|album)\/(?:[^/]+\/)?((?:pl\.[\w-]+)|\d+)/.exec(u.pathname);
      const keyOk = (() => { try { return this.shazam && this.shazam.publicSettings().configured; } catch { return false; } })();
      if (m && keyOk) {
        try {
          const sf = m[1] || 'us';
          const kind = m[2] === 'album' ? 'albums' : 'playlists';
          const auth = { Authorization: `Bearer ${this.shazam.token().token}` };
          const head = (await this.get(`https://api.music.apple.com/v1/catalog/${sf}/${kind}/${m[3]}`, { json: true, headers: auth })).json;
          name = clean((((head.data || [])[0] || {}).attributes || {}).name, 100);
          let next = `/v1/catalog/${sf}/${kind}/${m[3]}/tracks?limit=100`;
          while (next && songs.length < MAX_SONGS) {
            const j = (await this.get(`https://api.music.apple.com${next}`, { json: true, headers: auth })).json;
            songs.push(...(j.data || []).map((s) => ({ title: clean((s.attributes || {}).name), artist: clean((s.attributes || {}).artistName, 200) })));
            next = j.next || null;
          }
        } catch (e) { this.log(`Apple Music API: ${e.message}; se intenta con la página`); songs = []; }
      }
      if (!songs.length) {
        page = await this.get(u.toString());
        songs = genericFromHtml(page.text);
        name = name || nameInHtml(page.text);
      }
    } else if (svc.id === 'youtube') {
      const list = u.searchParams.get('list');
      if (!list || !/^[\w-]{10,80}$/.test(list)) throw err('Ese enlace de YouTube no es de una playlist (debe tener «list=»)');
      // music.youtube.com arma la página en el navegador; la de www.youtube.com trae los datos.
      page = await this.get(`https://www.youtube.com/playlist?list=${list}&hl=es-419`);
      songs = youtubeTracks(page.text);
      name = nameInHtml(page.text);
    } else {
      page = page && page.url === u.toString() ? page : await this.get(u.toString());
      songs = genericFromHtml(page.text);
      name = nameInHtml(page.text);
    }
    songs = songs.filter((s) => s && s.title).slice(0, MAX_SONGS);
    if (!songs.length) throw err(`No pude leer las canciones de ese enlace de ${svc.name}. ${HELP}`, 422);
    return { service: svc.name, name: name || `Playlist de ${svc.name}`, songs };
  }

  // Busca cada canción en la biblioteca. "Artista - Canción" pegado también se prueba al revés.
  match(songs) {
    const idx = libraryIndex(this.library.items.values());
    return songs.map((s) => {
      const id = findInLibrary(idx, s.title, s.artist) || (s.swap ? findInLibrary(idx, s.artist, s.title) : null);
      return { title: s.title, artist: s.artist, swap: !!s.swap, id: id || null };
    });
  }

  // Lo que se pega en la app: { url } o { text }, más { name } y { pedir } (por defecto sí).
  async run(user, body = {}) {
    let src;
    if (body.url && String(body.url).trim()) src = await this.load(String(body.url).trim());
    else if (body.text && String(body.text).trim()) {
      const songs = parseText(String(body.text).slice(0, 2 * 1024 * 1024));
      if (!songs.length) throw err('No encontré canciones en el texto. Escribe una por línea: «Artista - Canción».');
      src = { service: null, name: 'Playlist importada', songs };
    } else throw err(`Pega el enlace de la playlist o la lista de canciones. ${HELP}`);
    const matched = this.match(src.songs);
    const found = [...new Set(matched.filter((s) => s.id).map((s) => s.id))];
    const missing = [];
    const seen = new Set();
    for (const s of matched) {
      if (s.id) continue;
      const k = songKey(s.title, s.artist);
      if (seen.has(k)) continue;
      seen.add(k);
      missing.push(s.swap ? { title: s.title, artist: s.artist, swap: true } : { title: s.title, artist: s.artist });
    }
    const name = clean(body.name, 100) || src.name;
    const pl = this.personal.createPlaylist(user.id, { name, songs: found }, this.newId());
    if (found.length) this.personal.changeSongs(user.id, { add: found });
    this.personal.setPending(user.id, pl.id, missing, src.service);
    // Lo que falta va a Pedidos, sin repetir lo que la persona ya pidió.
    let requested = 0;
    if (body.pedir !== false && missing.length && this.requests) {
      const asked = new Set(this.requests.list().filter((r) => r.userId === user.id && r.kind === 'cancion' && r.status === 'pendiente')
        .map((r) => songKey(r.title, r.artist)));
      const fresh = missing.filter((s) => s.artist && !asked.has(songKey(s.title, s.artist)))
        .map((s) => ({ kind: 'cancion', title: s.title, artist: s.artist, note: `Playlist «${name}»${src.service ? ` (${src.service})` : ''}` }));
      if (fresh.length) {
        this.requests.createMany(user, fresh);
        requested = fresh.length;
        if (this.listas) try { this.listas.sincronizar(); } catch { /* se reintenta sola */ }
      }
    }
    this.log(`${user.name} importó «${name}»${src.service ? ` de ${src.service}` : ''}: ${found.length} de ${src.songs.length} en la biblioteca, ${requested} pedidas`);
    return { playlist: this.personal.playlist(user.id, pl.id), service: src.service, total: src.songs.length,
      found: found.length, missing: missing.length, requested, missingSongs: missing.slice(0, 300).map(({ title, artist }) => ({ title, artist })) };
  }

  // Después de cada escaneo: las canciones que faltaban y ya llegaron entran solas a su playlist.
  fillPending() {
    if (!this.library || !this.library.scannedAt || this.library.scanning) return 0;
    const idx = libraryIndex(this.library.items.values());
    return this.personal.resolvePending((s) => findInLibrary(idx, s.title, s.artist) || (s.swap ? findInLibrary(idx, s.artist, s.title) : null));
  }
}

function findKey(o, key, depth = 0) {
  if (!o || typeof o !== 'object' || depth > 12) return null;
  if (o[key] && typeof o[key] === 'object') return o[key];
  for (const v of Object.values(o)) { const r = findKey(v, key, depth + 1); if (r) return r; }
  return null;
}

module.exports = { Importer, SERVICES, serviceOf, parseText, genericFromHtml, youtubeTracks, splitYoutube, tracksInJson };
