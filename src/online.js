// Metadatos de internet, como Jellyfin:
//  - Películas y series: TMDB (The Movie Database). Necesita una clave gratuita.
//  - Música: MusicBrainz + Cover Art Archive (portadas). No necesita clave.
// Las imágenes se descargan una vez a data/online/ y desde ahí se sirven.
// Lo que hay en tus carpetas (poster.jpg, .nfo, cover.jpg) siempre tiene prioridad.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { JsonStore } = require('./store');

const TMDB_API = process.env.TMDB_API_URL || 'https://api.themoviedb.org/3';
const TMDB_IMG = process.env.TMDB_IMAGE_URL || 'https://image.tmdb.org/t/p';
const MB_API = process.env.MB_API_URL || 'https://musicbrainz.org/ws/2';
const CAA = process.env.CAA_URL || 'https://coverartarchive.org';
const YOUTUBE = process.env.YOUTUBE_URL || 'https://www.youtube.com';
const USER_AGENT = 'TicoVibes/0.4 (servidor personal de streaming)';
const RETRY_MISSES_AFTER = 30 * 24 * 3600 * 1000; // lo no encontrado se reintenta al mes

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hash = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);

class Online {
  constructor({ dataDir }) {
    this.dir = path.join(dataDir, 'online');
    fs.mkdirSync(this.dir, { recursive: true });
    this.store = new JsonStore(path.join(dataDir, 'online.json'));
    this.settings = new JsonStore(path.join(dataDir, 'settings.json'));
    this.status = { running: false, done: 0, total: 0, error: null };
    this.lastMb = 0;
  }

  // ---------- Ajustes ----------
  get tmdbKey() { return this.settings.get('tmdbKey') || process.env.TMDB_API_KEY || ''; }
  get language() { return this.settings.get('metadataLanguage') || 'es-MX'; }
  get musicEnabled() { return this.settings.get('musicMetadata') !== false; }
  // DeepL (plan gratis, 500.000 letras al mes): traduce el lema del inglés cuando TMDB no lo tiene en español.
  get deeplKey() { return this.settings.get('deeplKey') || process.env.DEEPL_API_KEY || ''; }

  // Traductor de las letras de canciones: DeepL (con la misma clave) o LibreTranslate (un servidor propio o
  // uno público; dirección configurable, también con LIBRETRANSLATE_URL para probar con uno falso).
  get libreUrl() { return this.settings.get('libreUrl') || process.env.LIBRETRANSLATE_URL || ''; }
  get libreKey() { return this.settings.get('libreKey') || process.env.LIBRETRANSLATE_KEY || ''; }
  get lyricsTranslator() {
    const t = this.settings.get('lyricsTranslator');
    if (t === 'deepl' || t === 'libre' || t === 'off') return t;
    return this.deeplKey ? 'deepl' : this.libreUrl ? 'libre' : 'off';
  }

  publicSettings() {
    return { tmdbConfigured: !!this.tmdbKey, deeplConfigured: !!this.deeplKey, language: this.language, musicMetadata: this.musicEnabled,
      lyricsTranslator: this.lyricsTranslator, lyricsTranslatorSetting: this.settings.get('lyricsTranslator') || 'auto',
      libreUrl: this.libreUrl, libreConfigured: !!this.libreUrl, libreKeyConfigured: !!this.libreKey };
  }

  saveSettings({ tmdbKey, deeplKey, language, musicMetadata, lyricsTranslator, libreUrl, libreKey }) {
    if (typeof tmdbKey === 'string') this.settings.set('tmdbKey', tmdbKey.trim());
    if (typeof deeplKey === 'string') this.settings.set('deeplKey', deeplKey.trim());
    if (['deepl', 'libre', 'off', 'auto'].includes(lyricsTranslator)) this.settings.set('lyricsTranslator', lyricsTranslator === 'auto' ? '' : lyricsTranslator);
    if (typeof libreUrl === 'string') this.settings.set('libreUrl', /^https?:\/\/\S+$/.test(libreUrl.trim()) ? libreUrl.trim().replace(/\/+$/, '') : '');
    if (typeof libreKey === 'string') this.settings.set('libreKey', libreKey.trim());
    if (language) this.settings.set('metadataLanguage', String(language));
    if (typeof musicMetadata === 'boolean') this.settings.set('musicMetadata', musicMetadata);
    this.settings.saveNow();
  }

  // ---------- HTTP ----------
  async tmdb(pathname, params = {}) {
    const key = this.tmdbKey;
    const url = new URL(TMDB_API + pathname);
    for (const [k, v] of Object.entries({ language: this.language, ...params })) {
      if (v != null && v !== '') url.searchParams.set(k, v);
    }
    const headers = { Accept: 'application/json' };
    // Sirve la "API Key" corta o el "token de lectura" largo que da TMDB.
    if (key.length > 40) headers.Authorization = `Bearer ${key}`;
    else url.searchParams.set('api_key', key);
    const res = await fetch(url, { headers });
    if (res.status === 401) throw Object.assign(new Error('La clave de TMDB no es válida'), { fatal: true });
    if (res.status === 429) { await sleep(2000); return this.tmdb(pathname, params); }
    if (!res.ok) throw new Error(`TMDB respondió ${res.status}`);
    return res.json();
  }

  // Tráiler SOLO en español latino (Hernan, 2026-12-15: ni inglés ni España): el latino de TMDB; si no hay, se
  // busca en YouTube; si tampoco, ninguno (la portada muestra la imagen).
  async trailerFor(details, title, originalTitle, date, kind = 'película') {
    const best = trailerPick(details);
    if (best && best.latino) return best.key;
    const year = String(date || '').slice(0, 4);
    return (await this.youtubeLatino(title, originalTitle, year, kind).catch(() => null)) || null;
  }

  // Busca en YouTube (sin clave: la página de resultados) un tráiler en español latino del título.
  async youtubeLatino(title, originalTitle, year, kind) {
    if (!title) return null;
    const q = `${title} ${year || ''} tráiler ${kind === 'serie' ? 'serie ' : ''}español latino`.replace(/\s+/g, ' ');
    const url = `${YOUTUBE}/results?search_query=${encodeURIComponent(q)}&hl=es-419&gl=MX`;
    const res = await fetch(url, { headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
      'Accept-Language': 'es-419,es;q=0.9', Cookie: 'CONSENT=YES+1; SOCS=CAI',
    }, signal: AbortSignal.timeout(10000) });
    if (!res.ok) return null;
    return pickLatino(await res.text(), [title, originalTitle]);
  }

  // Traduce un texto corto con DeepL al idioma de los metadatos. Sin clave o si falla: null (no se muestra).
  async translate(text) {
    if (!this.deeplKey || !text) return null;
    const r = await this.deeplRequest(text);
    return r.ok ? r.text : null;
  }

  // Prueba la clave de DeepL con una frase corta, para avisar en ⚙ Datos de internet si sirve.
  async testDeepl() {
    if (!this.deeplKey) return { ok: false, error: 'No hay clave de DeepL guardada' };
    return this.deeplRequest('Free your mind');
  }

  // Traduce varias líneas (una letra completa) a «es» o «en». Devuelve { ok, texts, from } o { ok: false, error }.
  async translateLines(texts, target = 'es') {
    const service = this.lyricsTranslator;
    if (service === 'off') return { ok: false, error: 'No hay un traductor configurado (⚙ Datos de internet)' };
    try {
      if (service === 'deepl') {
        const key = this.deeplKey;
        if (!key) return { ok: false, error: 'Falta la clave de DeepL' };
        const host = process.env.DEEPL_API_URL || (key.endsWith(':fx') ? 'https://api-free.deepl.com' : 'https://api.deepl.com');
        const out = [];
        let from = null;
        for (let i = 0; i < texts.length; i += 50) { // DeepL acepta hasta 50 textos por pedido
          const res = await fetch(`${host}/v2/translate`, { method: 'POST', signal: AbortSignal.timeout(20000),
            headers: { Authorization: `DeepL-Auth-Key ${key}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: texts.slice(i, i + 50), target_lang: target === 'en' ? 'EN-US' : 'ES' }) });
          if (res.status === 403) return { ok: false, error: 'DeepL dice que la clave no es válida' };
          if (res.status === 456) return { ok: false, error: 'Se acabaron las letras gratis de este mes en DeepL' };
          if (!res.ok) return { ok: false, error: `DeepL respondió ${res.status}` };
          const j = await res.json();
          for (const t of j.translations || []) { out.push(String(t.text || '')); from = from || String(t.detected_source_language || '').toLowerCase().slice(0, 2) || null; }
        }
        return out.length === texts.length ? { ok: true, texts: out, from } : { ok: false, error: 'DeepL no devolvió la traducción completa' };
      }
      const res = await fetch(`${this.libreUrl}/translate`, { method: 'POST', signal: AbortSignal.timeout(30000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ q: texts, source: 'auto', target, format: 'text', ...(this.libreKey ? { api_key: this.libreKey } : {}) }) });
      if (!res.ok) return { ok: false, error: `LibreTranslate respondió ${res.status}` };
      const j = await res.json();
      const out = [].concat(j.translatedText || []).map(String);
      const det = [].concat(j.detectedLanguage || [])[0];
      return out.length === texts.length ? { ok: true, texts: out, from: det && det.language ? String(det.language).slice(0, 2) : null }
        : { ok: false, error: 'LibreTranslate no devolvió la traducción completa' };
    } catch (err) { return { ok: false, error: `No se pudo hablar con el traductor (${err.message})` }; }
  }

  async deeplRequest(text) {
    const key = this.deeplKey;
    const host = process.env.DEEPL_API_URL || (key.endsWith(':fx') ? 'https://api-free.deepl.com' : 'https://api.deepl.com');
    const target = this.language.toLowerCase().startsWith('es') ? 'ES' : this.language.slice(0, 2).toUpperCase();
    try {
      const res = await fetch(`${host}/v2/translate`, { method: 'POST',
        headers: { Authorization: `DeepL-Auth-Key ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: [text], target_lang: target, source_lang: 'EN' }) });
      if (res.status === 403) return { ok: false, error: 'DeepL dice que la clave no es válida' };
      if (res.status === 456) return { ok: false, error: 'Se acabaron las letras gratis de este mes en DeepL' };
      if (!res.ok) return { ok: false, error: `DeepL respondió ${res.status}` };
      const out = await res.json();
      const t = (out.translations?.[0]?.text || '').trim();
      return t ? { ok: true, text: t } : { ok: false, error: 'DeepL no devolvió traducción' };
    } catch (err) { return { ok: false, error: `No se pudo hablar con DeepL (${err.message})` }; }
  }

  // Lema de la portada (orden que pidió Hernan): 1) el del idioma elegido (es-MX), 2) el de inglés
  // traducido con DeepL. Otras variantes (es-ES) no se usan. Si no hay ninguno: null y no se muestra.
  async taglineOf(details) {
    const own = (details.tagline || '').trim();
    if (own) return own;
    if (this.language.startsWith('en')) return null;
    const list = details.translations?.translations || [];
    const tg = (t) => (t?.data?.tagline || '').trim();
    const en = list.filter((t) => t.iso_639_1 === 'en' && tg(t)).sort((a, b) => (b.iso_3166_1 === 'US') - (a.iso_3166_1 === 'US'));
    return en.length ? this.translate(tg(en[0])) : null;
  }

  async musicbrainz(pathname, params) {
    // MusicBrainz pide como máximo una consulta por segundo.
    const wait = this.lastMb + 1100 - Date.now();
    if (wait > 0) await sleep(wait);
    this.lastMb = Date.now();
    const url = new URL(MB_API + pathname);
    for (const [k, v] of Object.entries({ fmt: 'json', ...params })) url.searchParams.set(k, v);
    const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } });
    if (res.status === 503) { await sleep(3000); return this.musicbrainz(pathname, params); }
    if (!res.ok) throw new Error(`MusicBrainz respondió ${res.status}`);
    return res.json();
  }

  // Descarga una imagen a data/online/ y devuelve su ruta (o null).
  async download(url, name) {
    if (!url) return null;
    const file = path.join(this.dir, `${name}.jpg`);
    if (fs.existsSync(file)) return file;
    try {
      const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, redirect: 'follow' });
      if (!res.ok) return null;
      const buf = Buffer.from(await res.arrayBuffer());
      fs.writeFileSync(`${file}.part`, buf);
      fs.renameSync(`${file}.part`, file);
      return file;
    } catch {
      return null;
    }
  }

  fresh(key) {
    if (this.forcing) return false;
    const e = this.store.get(key);
    if (!e) return false;
    if (e.notFound) return Date.now() - e.fetchedAt < RETRY_MISSES_AFTER;
    // x: 2 = también trae edad recomendada, tráiler, reparto y recomendaciones (lo de antes se vuelve a pedir una vez).
    // x: 3 = también el lema (tagline) en el idioma de los metadatos (2026-12-14, portada de la tele).
    // x: 6 = si TMDB no tiene tráiler latino, se busca en YouTube «<título> tráiler español latino».
    // x: 5 = tráiler en español latino antes que el de España (pedido de Hernan, 2026-12-15).
    // x: 4 = si falta, el lema sale de otra variante del idioma o del inglés traducido (2026-12-15).
    // x: 7 = también palabras clave (filas de temporada: Navidad, Halloween…) y la saga (canales 24/7), 2026-12-18.
    if ((key.startsWith('movie:') || key.startsWith('show:')) && !(e.x >= 7)) return false;
    return true;
  }

  // ---------- Búsquedas ----------
  async fetchMovie(item) {
    const key = `movie:${item.id}`;
    if (this.fresh(key)) {
      // Lo buscado antes de las sagas no sabe a cuál pertenece: una consulta corta, una sola vez.
      const e = this.store.get(key);
      if (e && !e.notFound && e.tmdbId && e.collection === undefined) {
        const d = await this.tmdb(`/movie/${e.tmdbId}`).catch(() => null);
        if (d) this.store.set(key, { ...e, collection: collectionOf(d) });
      }
      return;
    }
    const query = item.parsedTitle || item.title;
    let found = (await this.tmdb('/search/movie', { query, year: item.year })).results || [];
    if (!found.length && item.year) found = (await this.tmdb('/search/movie', { query })).results || [];
    const hit = found[0];
    if (!hit) { this.store.set(key, { notFound: true, fetchedAt: Date.now() }); return; }
    const details = await this.tmdb(`/movie/${hit.id}`, { append_to_response: 'release_dates,videos,credits,recommendations,translations,keywords',
      include_video_language: 'es,en,null' }).catch(() => hit);
    this.store.set(key, {
      x: 7,
      keywords: keywordsOf(details),
      collection: details.belongs_to_collection && details.belongs_to_collection.name ? clipName(details.belongs_to_collection.name) : null,
      tagline: await this.taglineOf(details), // si no hay en ningún idioma, no se muestra
      ...extras(details, 'movie'),
      trailer: await this.trailerFor(details, details.title || hit.title, details.original_title, details.release_date),
      tmdbId: hit.id,
      title: details.title || hit.title,
      originalTitle: details.original_title || null,
      overview: details.overview || hit.overview || null,
      year: Number(String(details.release_date || hit.release_date || '').slice(0, 4)) || null,
      genres: (details.genres || []).map((g) => g.name),
      rating: details.vote_average ? Math.round(details.vote_average * 10) / 10 : null,
      runtime: details.runtime || null,
      collection: collectionOf(details), // saga (TMDB «belongs_to_collection»)
      poster: await this.download(hit.poster_path && `${TMDB_IMG}/w500${hit.poster_path}`, `m${hit.id}-poster`),
      backdrop: await this.download(hit.backdrop_path && `${TMDB_IMG}/w1280${hit.backdrop_path}`, `m${hit.id}-backdrop`),
      fetchedAt: Date.now(),
    });
  }

  // Una saga de TMDB: nombre, póster y todas sus películas (para «Te faltan»). Se refresca cada mes.
  async fetchCollection(id) {
    const key = `coll:${id}`;
    const e = this.store.get(key);
    if (!this.forcing && e && Date.now() - e.fetchedAt < RETRY_MISSES_AFTER) return;
    const d = await this.tmdb(`/collection/${id}`);
    this.store.set(key, {
      id,
      name: d.name || (e && e.name) || 'Saga',
      overview: d.overview || null,
      poster: await this.download(d.poster_path && `${TMDB_IMG}/w500${d.poster_path}`, `c${id}-poster`),
      backdrop: await this.download(d.backdrop_path && `${TMDB_IMG}/w1280${d.backdrop_path}`, `c${id}-backdrop`),
      parts: (d.parts || []).filter((x) => x && x.id).map((x) => ({
        tmdbId: x.id,
        title: x.title || x.original_title || '',
        year: Number(String(x.release_date || '').slice(0, 4)) || null,
        // Las que aún no se estrenan no se ofrecen para pedir.
        released: !!x.release_date && x.release_date <= new Date().toISOString().slice(0, 10),
        image: x.poster_path ? `${TMDB_IMG}/w342${x.poster_path}` : null,
      })).sort((a, b) => (a.year || 9999) - (b.year || 9999)),
      fetchedAt: Date.now(),
    });
  }

  // Sagas con al menos una película en la biblioteca. visible(it): lo que esa persona puede ver.
  // Cada una: sus películas que hay (ids, en orden) y las que faltan (para pedirlas).
  sagas(library, visible = () => true) {
    const byColl = new Map();
    for (const it of library.items.values()) {
      if (it.category !== 'movie' || it.versionOf || !it.collectionId || !visible(it)) continue;
      if (!byColl.has(it.collectionId)) byColl.set(it.collectionId, []);
      byColl.get(it.collectionId).push(it);
    }
    const out = [];
    for (const [id, movies] of byColl) {
      const c = this.store.get(`coll:${id}`);
      const have = new Set(movies.map((m) => m.tmdbId));
      const parts = c ? c.parts : [];
      // Una saga de una sola película (y sin datos de las demás) no vale la pena.
      if (movies.length < 2 && parts.length < 2) continue;
      movies.sort((a, b) => (a.year || 9999) - (b.year || 9999) || String(a.title).localeCompare(String(b.title), 'es'));
      out.push({
        id,
        name: (c && c.name) || movies[0].collectionName || 'Saga',
        overview: c ? c.overview : null,
        poster: c && c.poster ? `/api/sagas/${id}/poster` : null,
        backdrop: c && c.backdrop ? `/api/sagas/${id}/poster?type=backdrop` : null,
        items: movies.map((m) => m.id),
        total: Math.max(parts.length, movies.length),
        missing: parts.filter((x) => !have.has(x.tmdbId) && x.released)
          .map(({ tmdbId, title, year, image }) => ({ tmdbId, title, year, image })),
      });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name, 'es'));
  }

  sagaImage(id, type) {
    const c = this.store.get(`coll:${id}`);
    return c ? (type === 'backdrop' ? c.backdrop : c.poster) || null : null;
  }

  async fetchShow(show, episodes) {
    const key = `show:${show.id}`;
    if (!this.fresh(key)) {
      const query = show.parsedName || show.name;
      let found = (await this.tmdb('/search/tv', { query, first_air_date_year: show.year })).results || [];
      if (!found.length && show.year) found = (await this.tmdb('/search/tv', { query })).results || [];
      const hit = found[0];
      if (!hit) { this.store.set(key, { notFound: true, fetchedAt: Date.now() }); return; }
      const details = await this.tmdb(`/tv/${hit.id}`, { append_to_response: 'content_ratings,videos,aggregate_credits,recommendations,translations,keywords',
        include_video_language: 'es,en,null' }).catch(() => hit);
      const seasons = {};
      for (const s of details.seasons || []) {
        seasons[s.season_number] = {
          name: s.name,
          poster: await this.download(s.poster_path && `${TMDB_IMG}/w342${s.poster_path}`, `t${hit.id}-s${s.season_number}`),
        };
      }
      this.store.set(key, {
        x: 7,
        keywords: keywordsOf(details),
        tagline: await this.taglineOf(details),
        ...extras(details, 'tv'),
        trailer: await this.trailerFor(details, details.name || hit.name, details.original_name, details.first_air_date, 'serie'),
        tmdbId: hit.id,
        name: details.name || hit.name,
        overview: details.overview || hit.overview || null,
        year: Number(String(details.first_air_date || hit.first_air_date || '').slice(0, 4)) || null,
        genres: (details.genres || []).map((g) => g.name),
        rating: details.vote_average ? Math.round(details.vote_average * 10) / 10 : null,
        poster: await this.download(hit.poster_path && `${TMDB_IMG}/w500${hit.poster_path}`, `t${hit.id}-poster`),
        backdrop: await this.download(hit.backdrop_path && `${TMDB_IMG}/w1280${hit.backdrop_path}`, `t${hit.id}-backdrop`),
        seasons,
        fetchedAt: Date.now(),
      });
    }
    const info = this.store.get(key);
    if (!info || info.notFound) return;
    // Episodios: una consulta por temporada.
    const bySeason = new Map();
    for (const ep of episodes) {
      if (ep.episode == null || this.fresh(`ep:${ep.id}`)) continue;
      if (!bySeason.has(ep.season)) bySeason.set(ep.season, []);
      bySeason.get(ep.season).push(ep);
    }
    for (const [season, eps] of bySeason) {
      let data;
      try { data = await this.tmdb(`/tv/${info.tmdbId}/season/${season}`); } catch { continue; }
      const byNumber = new Map((data.episodes || []).map((e) => [e.episode_number, e]));
      for (const ep of eps) {
        const e = byNumber.get(ep.episode);
        if (!e) { this.store.set(`ep:${ep.id}`, { notFound: true, fetchedAt: Date.now() }); continue; }
        this.store.set(`ep:${ep.id}`, {
          name: e.name || null,
          overview: e.overview || null,
          aired: e.air_date || null,
          still: await this.download(e.still_path && `${TMDB_IMG}/w300${e.still_path}`, `t${info.tmdbId}-s${season}e${ep.episode}`),
          fetchedAt: Date.now(),
        });
      }
    }
  }

  async fetchAlbum(albumKey, artist, album) {
    const key = `album:${albumKey}`;
    if (this.fresh(key)) return;
    const q = `releasegroup:"${album.replace(/"/g, '')}" AND artist:"${artist.replace(/"/g, '')}"`;
    const data = await this.musicbrainz('/release-group/', { query: q, limit: '3' });
    const hit = (data['release-groups'] || []).find((g) => Number(g.score) >= 90);
    if (!hit) { this.store.set(key, { notFound: true, fetchedAt: Date.now() }); return; }
    const cover = await this.download(`${CAA}/release-group/${hit.id}/front-500`, `a${hit.id}`);
    this.store.set(key, {
      mbid: hit.id,
      year: Number(String(hit['first-release-date'] || '').slice(0, 4)) || null,
      cover,
      notFound: !cover,
      fetchedAt: Date.now(),
    });
  }

  // "Actualizar álbum": borra lo guardado de esos álbumes y lo vuelve a buscar ahora mismo.
  // oldItems: las canciones como estaban antes (por si cambió el nombre del álbum en las etiquetas).
  // Devuelve 'internet' si quedó con portada de internet, 'local' si tiene la suya, o un error.
  async refreshAlbums(library, items, oldItems = []) {
    const keyOf = (it) => (it.album && (it.albumArtist || it.artist) ? albumKeyFor(it.albumArtist || it.artist, it.album) : null);
    for (const it of [...oldItems, ...items]) {
      const k = keyOf(it);
      if (!k) continue;
      const e = this.store.get(`album:${k}`);
      if (e && e.cover) { try { fs.unlinkSync(e.cover); } catch {} }
      this.store.delete(`album:${k}`);
    }
    for (const it of oldItems) delete it.onlineImage;
    const result = { cover: items.some((it) => it.imageFile || it.hasEmbeddedArt) ? 'local' : null, error: null };
    if (this.musicEnabled) {
      const todo = new Map();
      for (const it of items) {
        if (it.imageFile || it.hasEmbeddedArt) continue;
        const k = keyOf(it);
        if (k && !todo.has(k)) todo.set(k, [it.albumArtist || it.artist, it.album]);
      }
      for (const [k, [artist, album]] of todo) {
        try {
          await this.fetchAlbum(k, artist, album);
          if ((this.store.get(`album:${k}`) || {}).cover) result.cover = result.cover || 'internet';
        } catch (err) {
          result.error = /fetch failed|ENOTFOUND|ECONNREFUSED/.test(String(err.cause || err.message))
            ? 'No hay conexión a internet desde el servidor' : err.message;
        }
      }
    }
    this.store.saveNow();
    this.apply(library);
    return result;
  }

  // ---------- Recorrido completo ----------
  // libraryId: solo esa biblioteca; force: vuelve a buscar aunque ya se haya buscado.
  async fetchAll(library, { libraryId = null, force = false } = {}) {
    if (this.status.running) return;
    const inLib = (x) => !libraryId || x.libraryId === libraryId;
    this.forcing = force;
    const tasks = [];
    if (this.tmdbKey) {
      for (const it of library.items.values()) {
        // Las otras versiones de una película no se buscan aparte: se muestran dentro de la principal.
        if (it.category === 'movie' && !it.versionOf && inLib(it)) tasks.push(() => this.fetchMovie(it));
      }
      // Al final, las sagas de las películas (después de saber a cuál pertenece cada una).
      tasks.push(async () => {
        const ids = new Set();
        for (const it of library.items.values()) {
          const m = it.category === 'movie' && !it.versionOf && inLib(it) ? this.store.get(`movie:${it.id}`) : null;
          if (m && m.collection) ids.add(m.collection.id);
        }
        for (const id of ids) {
          try { await this.fetchCollection(id); } catch (err) { if (err.fatal) throw err; console.warn(`[internet] saga ${id}: ${err.message}`); }
        }
      });
      for (const sh of library.shows.values()) {
        if (!inLib(sh)) continue;
        const eps = [...library.items.values()].filter((i) => i.showId === sh.id);
        tasks.push(() => this.fetchShow(sh, eps));
      }
    }
    if (this.musicEnabled) {
      const albums = new Map();
      for (const it of library.items.values()) {
        // Solo álbumes sin portada propia (cover.jpg o incrustada).
        if (it.kind !== 'audio' || !inLib(it) || !it.album || it.imageFile || it.hasEmbeddedArt) continue;
        const artist = it.albumArtist || it.artist;
        if (!artist) continue;
        const k = albumKeyFor(artist, it.album);
        if (!albums.has(k)) albums.set(k, () => this.fetchAlbum(k, artist, it.album));
      }
      tasks.push(...albums.values());
    }
    if (!tasks.length) { this.forcing = false; return; }
    this.status = { running: true, done: 0, total: tasks.length, error: null };
    try {
      for (const task of tasks) {
        try {
          await task();
        } catch (err) {
          if (err.fatal) { this.status.error = err.message; break; }
          console.warn(`[internet] ${err.message}`);
          if (/fetch failed|ENOTFOUND|ECONNREFUSED/.test(String(err.cause || err.message))) {
            this.status.error = 'No hay conexión a internet desde el servidor';
            break;
          }
        }
        this.status.done++;
      }
    } finally {
      this.forcing = false;
      this.status.running = false;
      this.store.saveNow();
      this.apply(library);
      console.log(`[internet] Metadatos: ${this.status.done} de ${this.status.total}${this.status.error ? ` (${this.status.error})` : ''}`);
    }
  }

  // Copia lo descargado a cada elemento. Lo local (nfo, poster.jpg) tiene prioridad.
  apply(library) {
    for (const it of library.items.values()) {
      const m = it.category === 'movie' ? this.store.get(`movie:${it.id}`)
        : it.category === 'show' ? this.store.get(`ep:${it.id}`) : null;
      if (it.category === 'movie' && m && !m.notFound) {
        if (!it.fromNfo) { it.title = m.title || it.title; it.plot = m.overview || it.plot; it.year = m.year || it.year; }
        if (m.genres && m.genres.length) it.genres = m.genres;
        it.rating = m.rating;
        it.onlineImage = m.poster;
        it.backdropFile = m.backdrop;
        it.tmdbId = m.tmdbId;
        if (m.age != null) it.age = m.age; // edad recomendada (perfil infantil); si no, la del .nfo
        it.trailerKey = m.trailer || undefined; // tráiler en YouTube
        it.tagline = m.tagline || undefined;
        it.cast = m.cast && m.cast.length ? m.cast : undefined;
        it.director = m.director || undefined;
        it.keywords = m.keywords && m.keywords.length ? m.keywords : undefined; // filas de temporada
        it.collection = m.collection || undefined; // saga (canales 24/7)
        it.tmdbRecs = m.recs; // privado: para «Porque viste…»
        it.collectionId = m.collection ? m.collection.id : undefined;
        it.collectionName = m.collection ? m.collection.name : undefined;
      }
      if (it.category === 'show' && m && !m.notFound) {
        if (!it.fromNfo) {
          if (m.name && (!it.titleFromFile || /^Episodio \d/.test(it.title))) it.title = m.name;
          if (m.overview) it.plot = m.overview;
        }
        it.onlineImage = m.still;
      }
      if (it.kind === 'audio' && it.album) {
        const a = this.store.get(`album:${albumKeyFor(it.albumArtist || it.artist || '', it.album)}`);
        if (a && a.cover) it.onlineImage = a.cover;
      }
    }
    for (const sh of library.shows.values()) {
      const m = this.store.get(`show:${sh.id}`);
      if (!m || m.notFound) continue;
      if (!sh.fromNfo) { sh.name = m.name || sh.name; sh.plot = m.overview || sh.plot; sh.year = m.year || sh.year; }
      if (m.genres && m.genres.length) sh.genres = m.genres;
      sh.rating = m.rating;
      sh.onlineImage = m.poster;
      sh.backdropFile = m.backdrop;
      sh.tmdbId = m.tmdbId;
      if (m.age != null) sh.age = m.age;
      sh.trailerKey = m.trailer || undefined;
      sh.tagline = m.tagline || undefined;
      sh.cast = m.cast && m.cast.length ? m.cast : undefined;
      sh.tmdbRecs = m.recs;
      sh.keywords = m.keywords && m.keywords.length ? m.keywords : undefined;
      sh.onlineSeasonImages = Object.fromEntries(Object.entries(m.seasons || {}).filter(([, s]) => s.poster).map(([n, s]) => [n, s.poster]));
      for (const it of library.items.values()) if (it.showId === sh.id) it.showName = sh.name;
    }
  }
}

function collectionOf(details) {
  const c = details && details.belongs_to_collection;
  return c && c.id ? { id: c.id, name: c.name || null } : null;
}
// Palabras clave de TMDB (en inglés: «christmas», «halloween»…): películas en keywords.keywords, series en keywords.results.
function keywordsOf(details) {
  const k = details && details.keywords;
  const list = (k && (k.keywords || k.results)) || [];
  return list.map((x) => String(x.name || '').toLowerCase()).filter(Boolean).slice(0, 40);
}
const clipName = (t) => String(t).replace(/\s*-\s*(colecci[oó]n|collection)$/i, '').replace(/^(colecci[oó]n|saga)\s+/i, '').replace(/\s+(collection|colecci[oó]n)$/i, '').trim().slice(0, 80);

// ---------- Edad recomendada, tráiler, reparto y recomendaciones (de la misma consulta de TMDB) ----------
// Clasificaciones -> edad mínima. Se prefiere la de Estados Unidos, luego México y España.
const AGES = {
  US: { G: 0, PG: 7, 'PG-13': 13, R: 17, 'NC-17': 18, 'TV-Y': 0, 'TV-Y7': 7, 'TV-G': 0, 'TV-PG': 10, 'TV-14': 14, 'TV-MA': 17 },
  MX: { AA: 0, A: 0, B: 12, 'B-15': 15, B15: 15, C: 18, D: 18 },
  ES: { A: 0, TP: 0, APTA: 0, 7: 7, 12: 12, 13: 13, 16: 16, 18: 18 },
};
function ageOf(details, kind) {
  const certs = {};
  if (kind === 'movie') {
    for (const r of (details.release_dates && details.release_dates.results) || []) {
      const c = (r.release_dates || []).map((d) => String(d.certification || '').trim()).find(Boolean);
      if (c) certs[r.iso_3166_1] = c;
    }
  } else {
    for (const r of (details.content_ratings && details.content_ratings.results) || []) if (r.rating) certs[r.iso_3166_1] = String(r.rating).trim();
  }
  for (const country of ['US', 'MX', 'ES']) {
    const c = certs[country];
    if (c != null && AGES[country][c.toUpperCase()] != null) return AGES[country][c.toUpperCase()];
  }
  return null;
}
// De la página de resultados de YouTube: el primer video que diga tráiler/avance + latino (no castellano/España)
// y que nombre el título. Devuelve su id o null.
function pickLatino(html, names) {
  const i = html.indexOf('ytInitialData');
  if (i < 0) return null;
  const start = html.indexOf('{', i);
  const end = html.indexOf(';</script>', start);
  if (start < 0 || end < 0) return null;
  let data;
  try { data = JSON.parse(html.slice(start, end)); } catch { return null; }
  const vids = [];
  (function walk(o) {
    if (!o || typeof o !== 'object' || vids.length >= 20) return;
    if (o.videoRenderer && o.videoRenderer.videoId) {
      const t = o.videoRenderer.title || {};
      vids.push({ id: o.videoRenderer.videoId, title: t.runs ? t.runs.map((r) => r.text).join('') : (t.simpleText || '') });
    }
    for (const v of Object.values(o)) walk(v);
  })(data);
  const norm = (x) => String(x || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/g, ' ');
  const words = names.filter(Boolean).map((n) => norm(n).split(/\s+/).filter((w) => w.length >= 3));
  const ok = vids.find((v) => {
    const t = norm(v.title);
    if (!/trailer|teaser|avance|adelanto/.test(t)) return false;
    if (!/latino|latinoamerica|latam/.test(t) || /castellano|espana/.test(t)) return false;
    // Que nombre el título: al menos la mitad de sus palabras (o una, si es corto).
    return words.some((ws) => ws.length && ws.filter((w) => t.includes(w)).length >= Math.max(1, Math.ceil(ws.length / 2)));
  });
  return ok ? ok.id : null;
}

// El mejor tráiler de TMDB y si es latino seguro (dice «latino» o es de un país de Latinoamérica).
const LATAM = new Set(['MX', 'AR', 'CO', 'CL', 'PE', 'VE', 'EC', 'GT', 'CR', 'PA', 'UY', 'PY', 'BO', 'DO', 'HN', 'SV', 'NI', 'PR', 'CU', 'US']);
function trailerPick(details) {
  const vids = ((details.videos && details.videos.results) || []).filter((v) => v.site === 'YouTube' && /trailer|teaser/i.test(v.type || ''));
  const latino = (v) => v.iso_639_1 === 'es' && (/latino|latinoam[eé]rica|latam/i.test(v.name || '') || (LATAM.has(v.iso_3166_1) && !/castellano|espa[ñn]a/i.test(v.name || '')));
  const lat = vids.filter(latino).sort((x, y) => (x.type === 'Trailer' ? 0 : 1) + (x.official ? 0 : 0.5) - (y.type === 'Trailer' ? 0 : 1) - (y.official ? 0 : 0.5));
  if (lat.length) return { key: lat[0].key, latino: true };
  const key = trailerOf(details);
  return key ? { key, latino: false } : null;
}

function trailerOf(details) {
  const vids = ((details.videos && details.videos.results) || []).filter((v) => v.site === 'YouTube' && /trailer|teaser/i.test(v.type || ''));
  // Idioma: español latino primero; luego inglés; el de España al final (Hernan lo quiere en latino, no de España).
  const lang = (v) => {
    const name = v.name || '';
    if (v.iso_639_1 === 'es') {
      if (/latino|latinoam[eé]rica|latam/i.test(name)) return 0;
      if (v.iso_3166_1 === 'ES' || /castellano|espa[ñn]a/i.test(name)) return 3;
      return 0.2;
    }
    return v.iso_639_1 === 'en' ? 2 : 4;
  };
  const rank = (v) => lang(v) + (v.type === 'Trailer' ? 0 : 1) + (v.official ? 0 : 0.5);
  vids.sort((a, b) => rank(a) - rank(b));
  return vids[0] ? vids[0].key : null;
}
function extras(details, kind) {
  const credits = kind === 'movie' ? details.credits : details.aggregate_credits;
  const cast = ((credits && credits.cast) || []).slice(0, 6).map((c) => c.name).filter(Boolean);
  const director = kind === 'movie' ? (((credits && credits.crew) || []).find((c) => c.job === 'Director') || {}).name || null : null;
  const recs = ((details.recommendations && details.recommendations.results) || []).slice(0, 20).map((r) => r.id);
  return { age: ageOf(details, kind), trailer: trailerOf(details), cast, director, recs };
}

function albumKeyFor(artist, album) {
  return hash(`${artist.toLowerCase()}|${album.toLowerCase()}`);
}

module.exports = { Online, ageOf, trailerOf, pickLatino };
