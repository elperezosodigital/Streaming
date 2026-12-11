// Top 100 de Apple Music y Spotify para Explorar: Global, Costa Rica y por género.
// El server revisa las listas una vez al día (después de las 6 a. m. hora de Costa Rica), las reemplaza
// por las nuevas, marca qué canciones ya están en la biblioteca y manda las que faltan a Pedidos
// (a nombre de "Top 100"), de donde pasan solas a la lista "Top 100" de TicoVibes Listas.
//
// Fuentes:
//  - Apple Music Costa Rica: feed público de Apple (no necesita llave).
//  - Apple Music Global y por género: Apple Music API, con la misma llave de Media Services
//    (MusicKit) que ya usa ShazamKit (data/shazam.json). Sin llave, esas listas no aparecen.
//  - Spotify Global y Costa Rica: la tabla diaria de kworb.net, que copia las listas oficiales de
//    Spotify (Spotify ya no deja leer sus listas con su API). Las carátulas salen del oEmbed de Spotify.
//  - Spotify por género: Spotify no publica rankings por género; se usa una playlist oficial de Spotify por
//    género (la lista pública de su reproductor "embed"). Cada género tiene repuestos: si una playlist
//    desaparece o cambia de formato, se usa la siguiente del mismo género.
'use strict';

const path = require('path');
const { JsonStore } = require('./store');
const { makeToken } = require('./shazam');

const APPLE_RSS = process.env.APPLE_RSS_URL || 'https://rss.marketingtools.apple.com';
const APPLE_API = process.env.APPLE_MUSIC_API_URL || 'https://api.music.apple.com';
const KWORB = process.env.KWORB_URL || 'https://kworb.net';
const SPOTIFY_OEMBED = process.env.SPOTIFY_OEMBED_URL || 'https://open.spotify.com';
const SPOTIFY_EMBED = process.env.SPOTIFY_EMBED_URL || 'https://open.spotify.com';
// Playlists oficiales de Spotify por género (revisadas el 2026-12-11), en orden de preferencia.
// match: cómo se reconoce el mismo género en los nombres de Apple Music (es-MX), para que la tarjeta
// lleve el mismo nombre y salga junto a la de Apple.
const SPOTIFY_GENRES = [
  { name: 'Pop', match: /^pop$/i, ids: ['37i9dQZF1DXcBWIGoYBM5M', '37i9dQZF1DWUa8ZRTfalHk'] }, // Today's Top Hits, Pop Rising
  { name: 'Música latina', match: /latin/i, ids: ['37i9dQZF1DX10zKzsJ2jva', '37i9dQZF1DWY7IeIP1cdjF'] }, // Viva Latino, Baila Reggaeton
  { name: 'Hip-Hop/Rap', match: /hip.?hop|rap/i, ids: ['37i9dQZF1DX0XUsuxWHRQd', '37i9dQZF1DX2RxBh64BHjQ'] }, // RapCaviar, Most Necessary
  { name: 'Rock', match: /^rock$/i, ids: ['37i9dQZF1DWXRqgorJj26U'] }, // Rock Classics
  { name: 'Alternativa', match: /alternativ/i, ids: ['37i9dQZF1DX9GRpeH4CL0S', '37i9dQZF1DXdwmD5Q7Gxah'] }, // Essential Alternative, Lorem
  { name: 'Electrónica', match: /electr/i, ids: ['37i9dQZF1DX4dyzvuaRJ0n'] }, // mint
  { name: 'Dance', match: /^dance$/i, ids: ['37i9dQZF1DX0BcQWzuB7ZO', '37i9dQZF1DX4dyzvuaRJ0n'] }, // Dance Hits, mint
  { name: 'R&B/Soul', match: /r&b|soul/i, ids: ['37i9dQZF1DX4SBhb3fqCJd'] }, // RNB X
  { name: 'Country', match: /country/i, ids: ['37i9dQZF1DX1lVhptIYRda'] }, // Hot Country
  { name: 'Jazz', match: /^jazz$/i, ids: ['37i9dQZF1DX0SM0LYsmbMT'] }, // Jazz Vibes
  { name: 'Blues', match: /^blues$/i, ids: ['37i9dQZF1DXd9rSDyQguIk'] }, // Blues Classics
  { name: 'Reggae', match: /^reggae$/i, ids: ['37i9dQZF1DXbSbnqxMTGx9'] }, // Reggae Classics
  { name: 'Clásica', match: /cl[aá]sica/i, ids: ['37i9dQZF1DWWEJlAGA9gs0'] }, // Classical Essentials
  { name: 'Metal', match: /metal/i, ids: ['37i9dQZF1DWTcqUzwhNmKv'] }, // Kickass Metal
  { name: 'Época festiva', match: /festiv|navid|holiday/i, ids: ['37i9dQZF1DX0Yxoavh5qJV'] }, // Christmas Hits
];
// Lista "Top 100: Global" de Apple Music.
const APPLE_GLOBAL_PLAYLIST = 'pl.d25f5d1181894928af76c85c967f8f31';
const SIZE = 100;
const MAX_GENRES = 16;
const DAY_HOUR = 6; // hora de Costa Rica desde la que se revisa cada día
const CR_OFFSET = -6 * 3600 * 1000; // Costa Rica no cambia de hora
const SYSTEM_USER = { id: 'top100', name: 'Top 100', admin: false };

// ---------- Comparar canciones ----------
// Sin tildes, minúsculas, sin "(feat. ...)", "[...]" ni " - Remaster ...": así "Tití Me Preguntó"
// del archivo coincide con "Titi Me Pregunto (feat. X)" de la lista.
const plain = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
function normTitle(s) {
  return plain(s)
    .replace(/\s*[([].*?[)\]]/g, ' ')
    .replace(/\s+-\s+.*$/, ' ')
    .replace(/\b(feat|ft|featuring|con|with)\b\.?.*$/, ' ')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}
// Artistas por separado: "KAROL G, Judeline & rusowsky" -> ["karol g", "judeline", "rusowsky"].
function artistsOf(s) {
  return plain(s).split(/\s*(?:,|&|\+|;|\/|\bx\b|\by\b|\band\b|\bfeat\.?|\bft\.?|\bfeaturing\b|\bwith\b|\bcon\b)\s*/)
    .map((a) => a.replace(/[^a-z0-9]+/g, ' ').trim()).filter(Boolean);
}
const songKey = (title, artist) => `${normTitle(title)}|${artistsOf(artist)[0] || ''}`;

// Índice de la música de la biblioteca: título normalizado -> canciones.
function libraryIndex(items) {
  const idx = new Map();
  for (const it of items) {
    if (it.kind !== 'audio') continue;
    const t = normTitle(it.title);
    if (!t) continue;
    const artists = new Set([...artistsOf(it.artist), ...artistsOf(it.albumArtist), ...artistsOf(String(it.folder || '').split(' / ')[0])]);
    if (!idx.has(t)) idx.set(t, []);
    idx.get(t).push({ id: it.id, artists });
  }
  return idx;
}
function findInLibrary(idx, title, artist) {
  const list = idx.get(normTitle(title));
  if (!list) return null;
  const wanted = artistsOf(artist);
  const hit = list.find((x) => wanted.some((a) => x.artists.has(a)))
    // Artista escrito distinto ("Bad Bunny" vs "badbunny"): basta con que uno contenga al otro.
    || list.find((x) => wanted.some((a) => [...x.artists].some((b) => b.replace(/ /g, '').includes(a.replace(/ /g, '')) || a.replace(/ /g, '').includes(b.replace(/ /g, '')))));
  return hit ? hit.id : null;
}

// ---------- Leer cada fuente ----------
const decode = (s) => String(s).replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
const art = (url, size = 300) => (url ? String(url).replace('{w}x{h}', `${size}x${size}`).replace(/\/\d+x\d+bb\./, `/${size}x${size}bb.`) : null);

// Tabla diaria de Spotify en kworb: "<a artist>Artista</a> - <a track/ID>Título</a> (w/ <a>Otro</a>)".
function parseKworb(html) {
  const out = [];
  const rows = String(html).split(/<tr[\s>]/i).slice(1);
  for (const row of rows) {
    const cell = /<td class="text mp">([\s\S]*?)<\/td>/i.exec(row);
    if (!cell) continue;
    const track = /<a href="\.\.\/track\/([A-Za-z0-9]+)\.html">([\s\S]*?)<\/a>/i.exec(cell[1]);
    if (!track) continue;
    const before = cell[1].slice(0, track.index);
    const after = cell[1].slice(track.index + track[0].length);
    const names = (s) => [...s.matchAll(/<a href="\.\.\/artist\/[^"]+">([\s\S]*?)<\/a>/gi)].map((m) => decode(m[1]).trim());
    const main = names(before);
    const guests = /\(w\/\s*([\s\S]*?)\)\s*<\/div>/i.test(after) ? names(after) : [];
    if (!main.length) continue;
    out.push({ title: decode(track[2]).trim(), artist: main.join(', '), guests, spotifyId: track[1] });
    if (out.length >= SIZE) break;
  }
  return out;
}

// Reproductor "embed" de una playlist de Spotify: la página trae sus canciones en un JSON (__NEXT_DATA__).
// Se busca la lista "trackList" donde esté, para aguantar cambios pequeños de formato.
function parseSpotifyEmbed(html) {
  const out = [];
  const scripts = [...String(html).matchAll(/<script[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  const walk = (o, depth = 0) => {
    if (!o || typeof o !== 'object' || depth > 12 || out.length) return;
    if (Array.isArray(o.trackList) && o.trackList.length) {
      for (const t of o.trackList) {
        const title = t && (t.title || t.name);
        const artist = t && (t.subtitle || (Array.isArray(t.artists) ? t.artists.map((a) => a.name).join(', ') : ''));
        const id = t && /spotify:track:(\w+)/.exec(t.uri || '');
        if (title && artist) out.push({ title: String(title).trim(), artist: String(artist).replace(/\u00a0/g, ' ').trim(), spotifyId: id ? id[1] : null });
      }
      return;
    }
    for (const v of Object.values(o)) walk(v, depth + 1);
  };
  for (const raw of scripts) {
    let j;
    try { j = JSON.parse(raw); } catch { try { j = JSON.parse(Buffer.from(raw.trim(), 'base64').toString('utf8')); } catch { continue; } }
    walk(j);
    if (out.length) break;
  }
  return out;
}

class Charts {
  constructor({ dataDir, requests, listas, library, shazam, fetchImpl, log, now } = {}) {
    this.store = new JsonStore(path.join(dataDir, 'charts.json'));
    this.requests = requests;
    this.listas = listas;
    this.library = library;
    this.shazam = shazam; // la llave de Media Services sirve también para Apple Music API
    this.fetch = fetchImpl || globalThis.fetch;
    this.log = log || ((m) => console.log(`[top100] ${m}`));
    this.now = now || Date.now;
    this.running = null;
    this.timer = null;
  }

  // ---------- Ajustes (solo admin) ----------
  get settings() {
    const s = this.store.get('settings') || {};
    return { enabled: s.enabled !== false, sendToRequests: s.sendToRequests !== false, genresToRequests: s.genresToRequests !== false };
  }
  saveSettings(body = {}) {
    const s = this.settings;
    for (const k of ['enabled', 'sendToRequests', 'genresToRequests']) if (typeof body[k] === 'boolean') s[k] = body[k];
    this.store.set('settings', s);
    this.store.saveNow();
    return this.status();
  }
  status() {
    const lists = this.store.get('lists') || [];
    return { ...this.settings, appleKey: this.appleKey(), lastRun: this.store.get('lastRun') || null,
      lastError: this.store.get('lastError') || null, running: !!this.running, lists: lists.map((l) => ({ id: l.id, title: l.title, count: l.songs.length })) };
  }

  appleKey() {
    try { return !!(this.shazam && this.shazam.publicSettings().configured); } catch { return false; }
  }

  async get(url, headers) {
    const res = await this.fetch(url, { headers: { 'User-Agent': 'TicoVibes/1.0', ...(headers || {}) }, signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw Object.assign(new Error(`${new URL(url).host} respondió ${res.status}`), { status: res.status });
    return res;
  }

  // ---------- Apple ----------
  appleHeaders() {
    const t = this.shazam.token();
    return { Authorization: `Bearer ${t.token}` };
  }
  async appleApi(p) {
    const res = await this.get(APPLE_API + p, this.appleHeaders());
    return res.json();
  }
  static appleSong(s) {
    const a = s.attributes || {};
    return { title: a.name, artist: a.artistName, art: art(a.artwork && a.artwork.url), genre: (a.genreNames || []).find((g) => !/^(music|música)$/i.test(g)) || null, appleId: s.id };
  }
  async appleCR() {
    const j = await (await this.get(`${APPLE_RSS}/api/v2/cr/music/most-played/${SIZE}/songs.json`)).json();
    return ((j.feed && j.feed.results) || []).map((r) => ({ title: r.name, artist: r.artistName, art: art(r.artworkUrl100),
      genre: ((r.genres || []).find((g) => g.genreId !== '34') || {}).name || null, appleId: r.id }));
  }
  async appleGlobal() {
    try {
      return await this.applePlaylist(APPLE_GLOBAL_PLAYLIST);
    } catch (e) {
      // Si Apple cambia el número de la lista, se busca por nombre en el catálogo.
      if (e.status !== 404) throw e;
      const j = await this.appleApi(`/v1/catalog/us/search?types=playlists&limit=25&term=${encodeURIComponent('Top 100 Global')}`);
      const found = ((((j.results || {}).playlists || {}).data) || [])
        .find((p) => /^top 100:?\s*global$/i.test(((p.attributes || {}).name || '').trim()));
      if (!found) throw e;
      this.log(`La lista Top 100: Global de Apple cambió de número: ${found.id}`);
      return this.applePlaylist(found.id);
    }
  }
  async applePlaylist(id) {
    const out = [];
    let next = `/v1/catalog/us/playlists/${id}/tracks?limit=100`;
    while (next && out.length < SIZE) {
      const j = await this.appleApi(next);
      out.push(...(j.data || []).map(Charts.appleSong));
      next = j.next || null;
    }
    return out.slice(0, SIZE);
  }
  async appleGenreList() {
    const j = await this.appleApi('/v1/catalog/cr/genres?l=es-MX&limit=100');
    // Solo los géneros principales (los que cuelgan de "Música").
    return (j.data || []).filter((g) => g.attributes && g.attributes.parentId === '34').map((g) => ({ id: g.id, name: g.attributes.name }));
  }
  async appleGenre(id) {
    const out = [];
    for (let offset = 0; offset < SIZE; offset += 50) {
      const j = await this.appleApi(`/v1/catalog/cr/charts?types=songs&chart=most-played&genre=${encodeURIComponent(id)}&limit=50&offset=${offset}&l=es-MX`);
      const songs = (((j.results || {}).songs || [])[0] || {}).data || [];
      out.push(...songs.map(Charts.appleSong));
      if (songs.length < 50) break;
    }
    return out.slice(0, SIZE);
  }

  // ---------- Spotify ----------
  async spotify(country) {
    const html = await (await this.get(`${KWORB}/spotify/country/${country}_daily.html`)).text();
    const songs = parseKworb(html);
    if (!songs.length) throw new Error(`la tabla de Spotify (${country}) vino vacía o cambió de formato`);
    await this.spotifyArt(songs);
    for (const s of songs) {
      if (s.guests.length) s.artist = [s.artist, ...s.guests].join(', ');
      delete s.guests;
    }
    return songs;
  }
  // Carátulas de Spotify (oEmbed), guardadas para no volver a pedirlas.
  async spotifyArt(songs) {
    const cache = this.store.get('spotifyArt') || {};
    for (const s of songs) {
      if (!s.spotifyId) { s.art = null; continue; }
      if (!(s.spotifyId in cache)) {
        try {
          const j = await (await this.get(`${SPOTIFY_OEMBED}/oembed?url=${encodeURIComponent('https://open.spotify.com/track/' + s.spotifyId)}`)).json();
          cache[s.spotifyId] = /^https:\/\/[\w.-]+\.(scdn\.co|spotifycdn\.com)\//.test(j.thumbnail_url || '') ? j.thumbnail_url : null;
        } catch { /* sin carátula: se intenta mañana */ }
      }
      s.art = cache[s.spotifyId] || null;
    }
    this.store.set('spotifyArt', cache);
  }
  async spotifyPlaylist(id) {
    const html = await (await this.get(`${SPOTIFY_EMBED}/embed/playlist/${id}`)).text();
    const songs = parseSpotifyEmbed(html).slice(0, SIZE);
    if (songs.length < 10) throw new Error(`la playlist ${id} de Spotify vino vacía o cambió de formato`);
    await this.spotifyArt(songs);
    return songs;
  }
  // Una playlist por género; si la primera falla, la siguiente del mismo género.
  async spotifyGenre(g) {
    let last;
    for (const id of g.ids) {
      try { return await this.spotifyPlaylist(id); } catch (e) { last = e; }
    }
    throw last || new Error('sin playlists');
  }

  // ---------- Revisar todo ----------
  plan() {
    const p = [
      { id: 'apple-global', source: 'apple', title: 'Top 100 Global', needsKey: true, load: () => this.appleGlobal() },
      { id: 'apple-cr', source: 'apple', title: 'Top 100 Costa Rica', load: () => this.appleCR() },
      { id: 'spotify-global', source: 'spotify', title: 'Top 100 Global', load: () => this.spotify('global') },
      { id: 'spotify-cr', source: 'spotify', title: 'Top 100 Costa Rica', load: () => this.spotify('cr') },
    ];
    return p.filter((x) => !x.needsKey || this.appleKey());
  }

  refresh() {
    if (this.running) return this.running;
    this.running = this._refresh().finally(() => { this.running = null; });
    return this.running;
  }

  async _refresh() {
    const old = new Map((this.store.get('lists') || []).map((l) => [l.id, l]));
    const lists = [];
    const errors = [];
    const keep = (def) => { if (old.has(def.id)) lists.push(old.get(def.id)); }; // si falla, queda la de ayer
    for (const def of this.plan()) {
      try {
        const songs = await def.load();
        if (!songs.length) throw new Error('vino vacía');
        lists.push({ id: def.id, source: def.source, title: def.title, genre: null, updatedAt: this.now(), songs: songs.map((s, i) => ({ rank: i + 1, ...s })) });
      } catch (e) { errors.push(`${def.source} ${def.title}: ${e.message}`); keep(def); }
    }
    if (this.appleKey()) {
      try {
        const genres = (await this.appleGenreList()).slice(0, MAX_GENRES);
        for (const g of genres) {
          const id = `apple-genre-${g.id}`;
          try {
            const songs = await this.appleGenre(g.id);
            if (songs.length >= 10) lists.push({ id, source: 'apple', title: g.name, genre: g.name, updatedAt: this.now(), songs: songs.map((s, i) => ({ rank: i + 1, ...s })) });
          } catch (e) { errors.push(`apple ${g.name}: ${e.message}`); keep({ id }); }
        }
      } catch (e) {
        errors.push(`apple géneros: ${e.message}`);
        for (const l of old.values()) if (l.genre && l.source === 'apple') lists.push(l);
      }
    }
    // Spotify por género, con el mismo nombre que el género de Apple para que salgan juntas.
    const appleNames = lists.filter((l) => l.genre && l.source === 'apple').map((l) => l.genre);
    for (const g of SPOTIFY_GENRES) {
      const id = `spotify-genre-${g.ids[0]}`;
      const name = appleNames.find((n) => g.match.test(n)) || g.name;
      try {
        const songs = await this.spotifyGenre(g);
        lists.push({ id, source: 'spotify', title: name, genre: name, updatedAt: this.now(), songs: songs.map((s, i) => ({ rank: i + 1, ...s })) });
      } catch (e) { errors.push(`spotify ${g.name}: ${e.message}`); keep({ id }); }
    }
    this.store.set('lists', lists);
    this.store.set('lastRun', this.now());
    this.store.set('lastError', errors.length ? errors.join(' · ') : null);
    this.store.saveNow();
    if (errors.length) this.log(`Algunas listas no se pudieron leer: ${errors.join(' · ')}`);
    const sent = this.sendMissing();
    this.log(`Listas al día: ${lists.length}. Canciones nuevas en Pedidos: ${sent}.`);
    return this.status();
  }

  // Manda a Pedidos las canciones que no están en la biblioteca ni pedidas antes (por nadie, en ningún estado:
  // si el admin rechazó una, no vuelve a aparecer mañana).
  sendMissing() {
    const s = this.settings;
    if (!s.sendToRequests || !this.requests) return 0;
    // Con la biblioteca a medio escanear todo parecería faltar: esperar a que termine.
    if (this.library && (!this.library.scannedAt || this.library.scanning)) return 0;
    const idx = libraryIndex(this.libraryItems());
    // Las que el sistema pidió y ya llegaron a la biblioteca quedan como agregadas.
    for (const r of this.requests.list()) {
      if (r.auto && r.status === 'pendiente' && findInLibrary(idx, r.title, r.artist)) {
        this.requests.update({ admin: true }, r.id, { status: 'agregado', adminNote: 'Ya está en la biblioteca' });
      }
    }
    const asked = new Set(this.requests.list().filter((r) => r.kind === 'cancion').map((r) => songKey(r.title, r.artist)));
    const fresh = [];
    for (const l of this.store.get('lists') || []) {
      if (l.genre && !s.genresToRequests) continue;
      for (const song of l.songs) {
        if (findInLibrary(idx, song.title, song.artist)) continue;
        const key = songKey(song.title, song.artist);
        if (asked.has(key)) continue;
        asked.add(key);
        fresh.push({ kind: 'cancion', title: song.title, artist: song.artist,
          note: `${l.source === 'apple' ? 'Apple Music' : 'Spotify'} · ${l.title} · #${song.rank}`, image: null });
      }
    }
    if (fresh.length) {
      this.requests.createMany(SYSTEM_USER, fresh);
      if (this.listas) this.listas.sincronizar();
    }
    return fresh.length;
  }

  libraryItems() { return this.library ? [...this.library.items.values()] : []; }

  // ---------- Para Explorar ----------
  // Resumen para la fila de Explorar: cada lista con su carátula y cuántas hay en la biblioteca.
  summary() {
    const idx = libraryIndex(this.libraryItems());
    // Intercaladas: Global Apple, Global Spotify, Costa Rica Apple, Costa Rica Spotify; después los géneros.
    const ORDER = ['apple-global', 'spotify-global', 'apple-cr', 'spotify-cr'];
    // Géneros: cada uno con Apple y luego Spotify, en el orden en que llegaron los de Apple.
    const all = this.store.get('lists') || [];
    const genreOrder = [...new Set(all.filter((l) => l.genre).map((l) => l.genre))];
    const rank = (l) => {
      const i = ORDER.indexOf(l.id);
      if (i >= 0) return i;
      if (!l.genre) return ORDER.length;
      return ORDER.length + 1 + genreOrder.indexOf(l.genre) * 2 + (l.source === 'spotify' ? 1 : 0);
    };
    const lists = [...all].sort((a, b) => rank(a) - rank(b));
    return lists.map((l) => ({
      id: l.id, source: l.source, title: l.title, genre: l.genre, updatedAt: l.updatedAt, count: l.songs.length,
      inLibrary: l.songs.filter((s) => findInLibrary(idx, s.title, s.artist)).length,
      cover: (l.songs.find((s) => s.art) || {}).art || null,
    }));
  }

  // Una lista completa: cada canción dice si está en la biblioteca (id para tocarla) o si ya está pedida.
  list(id) {
    const l = (this.store.get('lists') || []).find((x) => x.id === id);
    if (!l) return null;
    const idx = libraryIndex(this.libraryItems());
    const pending = new Set((this.requests ? this.requests.list() : []).filter((r) => r.kind === 'cancion' && r.status === 'pendiente').map((r) => songKey(r.title, r.artist)));
    return { id: l.id, source: l.source, title: l.title, genre: l.genre, updatedAt: l.updatedAt,
      songs: l.songs.map((s) => {
        const libId = findInLibrary(idx, s.title, s.artist);
        return { rank: s.rank, title: s.title, artist: s.artist, art: s.art || null, genre: s.genre || null,
          id: libId, requested: !libId && pending.has(songKey(s.title, s.artist)) };
      }) };
  }

  // ---------- Una vez al día ----------
  // Toca revisar si la última revisión fue antes de las 6 a. m. (hora de Costa Rica) más recientes.
  lastSlot(t = this.now()) {
    const local = t + CR_OFFSET;
    let slot = Math.floor(local / 86400000) * 86400000 + DAY_HOUR * 3600000;
    if (slot > local) slot -= 86400000;
    return slot - CR_OFFSET;
  }
  due() {
    if (!this.settings.enabled) return false;
    const last = this.store.get('lastRun');
    if (!last || last < this.lastSlot()) return true;
    // Si falta alguna lista principal (falló o es nueva), se vuelve a probar cada hora en vez de esperar a mañana.
    const have = new Set((this.store.get('lists') || []).map((l) => l.id));
    return this.plan().some((d) => !have.has(d.id)) && this.now() - last >= 3600 * 1000;
  }
  tick() {
    if (!this.due()) return;
    this.refresh().catch((e) => {
      this.store.set('lastError', e.message);
      this.log(`No se pudo revisar: ${e.message}`);
    });
  }
  start(everyMs = 3600 * 1000) {
    setTimeout(() => this.tick(), 60 * 1000).unref?.(); // un minuto después de arrancar
    this.timer = setInterval(() => this.tick(), everyMs);
    this.timer.unref?.();
  }
  stop() { clearInterval(this.timer); this.timer = null; }
}

module.exports = { Charts, parseKworb, parseSpotifyEmbed, SPOTIFY_GENRES, normTitle, artistsOf, libraryIndex, findInLibrary, songKey, SYSTEM_USER };
