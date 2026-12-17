// Podcasts y audiolibros.
//
// Audiolibros: una biblioteca de tipo «Audiolibros» (⚙ Bibliotecas). Cada carpeta con audio es un libro
// («Autor/Título/…» o «Título - Autor/…»), sus archivos en orden son los capítulos; un .m4b suelto también es
// un libro. La portada es cover.jpg / folder.jpg o la primera imagen de la carpeta. No se mezclan con la música.
//
// Podcasts: cada usuario se suscribe (buscando en el directorio de Apple Podcasts o pegando el enlace RSS).
// El server baja los episodios de cada feed (cada hora como mucho) y los entrega por /podcast/:feed/:ep, así
// las apps no hablan con otros sitios ni les mandan su sesión.
//
// Progreso por usuario (dónde quedó cada libro/episodio, si ya lo terminó) y su velocidad preferida.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const dns = require('dns').promises;
const net = require('net');
const { execFile } = require('child_process');
const { JsonStore } = require('./store');

const AUDIO_EXT = { '.m4b': 'audio/mp4', '.m4a': 'audio/mp4', '.mp3': 'audio/mpeg', '.aac': 'audio/aac', '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg', '.flac': 'audio/flac', '.wav': 'audio/wav' };
const IMG = /^(cover|folder|portada|front)\.(jpe?g|png|webp)$/i;
const ITUNES = process.env.ITUNES_SEARCH_URL || 'https://itunes.apple.com';
const FEED_TTL = 60 * 60 * 1000;
const MAX_EPISODES = 300;
const MAX_FEED_BYTES = 15 * 1024 * 1024;

const sha = (s) => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 12);
const natural = new Intl.Collator('es', { numeric: true, sensitivity: 'base' }).compare;
const clean = (s, n = 300) => String(s == null ? '' : s).replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const err = (m, status = 400) => Object.assign(new Error(m), { status });

// ---------- Direcciones de internet seguras (nada de la red de la casa) ----------
function privateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return privateIp(v.slice(7));
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80');
}
async function checkUrl(u, lookup = dns.lookup) {
  let url;
  try { url = new URL(u); } catch { throw err('El enlace no es válido'); }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw err('El enlace debe empezar con https://');
  if (url.username || url.password) throw err('El enlace no es válido');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addrs = net.isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => { throw err('No encontré ese sitio'); });
  if (!addrs.length || addrs.some((a) => privateIp(a.address))) throw err('Ese enlace no es de internet');
  return url;
}

// ---------- RSS ----------
const decode = (s) => String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&#0?39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&amp;/g, '&');
const tag = (xml, name) => { const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i').exec(xml); return m ? decode(m[1]).trim() : ''; };
const attr = (xml, name, a) => { const m = new RegExp(`<${name}\\s[^>]*\\b${a}=["']([^"']+)["']`, 'i').exec(xml); return m ? decode(m[1]) : ''; };
const stripHtml = (s) => decode(String(s).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
function seconds(v) {
  const s = String(v || '').trim();
  if (/^\d+(\.\d+)?$/.test(s)) return Math.round(Number(s));
  const p = s.split(':').map(Number);
  if (p.some((x) => Number.isNaN(x))) return null;
  return p.reduce((t, x) => t * 60 + x, 0) || null;
}
function parseFeed(xml) {
  const head = String(xml).split(/<item[\s>]/i)[0];
  const image = attr(head, 'itunes:image', 'href') || tag(tag(head, 'image') ? head.slice(head.search(/<image[\s>]/i)) : '', 'url');
  const feed = { title: clean(tag(head, 'title'), 200), author: clean(tag(head, 'itunes:author') || tag(head, 'managingEditor'), 200),
    description: clean(stripHtml(tag(head, 'itunes:summary') || tag(head, 'description')), 1000), image: /^https?:\/\//.test(image) ? image : null };
  const episodes = [];
  for (const m of String(xml).matchAll(/<item[\s>]([\s\S]*?)<\/item>/gi)) {
    const it = m[1];
    const url = attr(it, 'enclosure', 'url');
    if (!/^https?:\/\//.test(url)) continue;
    const type = attr(it, 'enclosure', 'type');
    if (type && !/^audio\//i.test(type) && !/\.(mp3|m4a|aac|ogg|opus)(\?|$)/i.test(url)) continue; // solo audio
    const guid = tag(it, 'guid') || url;
    const date = Date.parse(tag(it, 'pubDate')) || null;
    const img = attr(it, 'itunes:image', 'href');
    episodes.push({ id: sha(guid), title: clean(tag(it, 'title'), 300) || 'Episodio', date, duration: seconds(tag(it, 'itunes:duration')),
      description: clean(stripHtml(tag(it, 'itunes:summary') || tag(it, 'description')), 600), url,
      image: /^https?:\/\//.test(img) ? img : null });
    if (episodes.length >= MAX_EPISODES) break;
  }
  episodes.sort((a, b) => (b.date || 0) - (a.date || 0));
  return { ...feed, episodes };
}

// ---------- Audiolibros ----------
function bookName(dir, root) {
  const rel = path.relative(root, dir).split(path.sep).filter(Boolean);
  let title = rel[rel.length - 1] || path.basename(dir);
  let author = rel.length >= 2 ? rel[rel.length - 2] : '';
  const dash = /^(.+?)\s+-\s+(.+)$/.exec(title);
  if (!author && dash) { title = dash[1]; author = dash[2]; }
  return { title: clean(title, 200), author: clean(author, 200) };
}
async function scanBooks(root) {
  let entries;
  try { entries = await fs.promises.readdir(root, { withFileTypes: true }); } catch { return; }
  const files = entries.filter((e) => e.isFile() && AUDIO_EXT[path.extname(e.name).toLowerCase()]).map((e) => e.name).sort(natural);
  const images = entries.filter((e) => e.isFile() && /\.(jpe?g|png|webp)$/i.test(e.name)).map((e) => e.name);
  const cover = images.find((n) => IMG.test(n)) || images[0] || null;
  return { files, cover, dirs: entries.filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name).sort(natural) };
}

class Escuchar {
  constructor({ dataDir, personal, fetchImpl, lookup, ffprobe, log } = {}) {
    this.store = new JsonStore(path.join(dataDir, 'escuchar.json'));
    this.personal = personal;
    this.fetch = fetchImpl || globalThis.fetch;
    this.lookup = lookup || dns.lookup;
    this.ffprobe = ffprobe === undefined ? 'ffprobe' : ffprobe;
    this.log = log || ((m) => console.log(`[escuchar] ${m}`));
    this.books = new Map();
    this.refreshing = new Map();
  }

  // ---------- Audiolibros ----------
  async scanLibraries(libraries) {
    const books = new Map();
    const durations = this.store.get('durations') || {};
    for (const lib of libraries.filter((l) => l.type === 'audiobooks')) {
      for (const root of lib.paths || []) {
        const walk = async (dir, depth) => {
          const r = await scanBooks(dir);
          if (!r) return;
          // Archivos .m4b sueltos junto a otras cosas: cada uno es un libro.
          const m4b = r.files.filter((f) => /\.m4b$/i.test(f));
          const singles = m4b.length > 1 || (m4b.length === 1 && r.dirs.length) ? m4b : [];
          const chapters = r.files.filter((f) => !singles.includes(f));
          for (const f of singles) {
            const file = path.join(dir, f);
            const name = bookName(path.join(dir, path.basename(f, path.extname(f))), root);
            const id = sha('b:' + file);
            books.set(id, { id, libraryId: lib.id, ...name, dir, cover: r.cover ? path.join(dir, r.cover) : null, tracks: [{ n: 0, title: name.title, file }] });
          }
          if (chapters.length && dir !== root) {
            const id = sha('b:' + dir);
            books.set(id, { id, libraryId: lib.id, ...bookName(dir, root), dir, cover: r.cover ? path.join(dir, r.cover) : null,
              tracks: chapters.map((f, n) => ({ n, title: clean(path.basename(f, path.extname(f)), 200), file: path.join(dir, f) })) });
          } else if (chapters.length && dir === root) {
            // Archivos sueltos en la carpeta raíz: cada uno es un libro.
            for (const f of chapters) {
              const file = path.join(dir, f);
              const id = sha('b:' + file);
              const name = bookName(path.join(dir, path.basename(f, path.extname(f))), root);
              books.set(id, { id, libraryId: lib.id, ...name, dir, cover: null, tracks: [{ n: 0, title: name.title, file }] });
            }
          }
          if (depth < 4) for (const d of r.dirs) await walk(path.join(dir, d), depth + 1);
        };
        await walk(root, 0);
      }
    }
    // Duración de cada capítulo (ffprobe, guardada por archivo y fecha).
    for (const b of books.values()) {
      for (const t of b.tracks) {
        let st;
        try { st = await fs.promises.stat(t.file); } catch { continue; }
        t.size = st.size;
        t.mime = AUDIO_EXT[path.extname(t.file).toLowerCase()];
        const key = `${t.file}|${Math.round(st.mtimeMs)}|${st.size}`;
        if (!(key in durations)) durations[key] = await this.probe(t.file);
        t.duration = durations[key];
      }
      b.duration = b.tracks.reduce((s, t) => s + (t.duration || 0), 0) || null;
      b.mtime = Math.max(0, ...await Promise.all(b.tracks.map((t) => fs.promises.stat(t.file).then((s) => s.mtimeMs).catch(() => 0))));
    }
    this.store.set('durations', durations);
    this.books = books;
    this.log(`${books.size} audiolibros`);
    return books.size;
  }
  probe(file) {
    if (!this.ffprobe) return Promise.resolve(null);
    return new Promise((resolve) => {
      execFile(this.ffprobe, ['-v', 'quiet', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { timeout: 30000 }, (e, out) => {
        const d = Number(String(out || '').trim());
        resolve(!e && d > 0 ? Math.round(d) : null);
      });
    });
  }
  bookList() {
    return [...this.books.values()].sort((a, b) => natural(a.author + a.title, b.author + b.title)).map((b) => ({
      id: b.id, title: b.title, author: b.author || null, cover: !!b.cover, duration: b.duration, mtime: b.mtime,
      tracks: b.tracks.map((t) => ({ n: t.n, title: t.title, duration: t.duration || null })) }));
  }
  bookTrack(id, n) {
    const b = this.books.get(id);
    const t = b && b.tracks[Number(n)];
    return t ? { file: t.file, size: t.size, mime: t.mime || 'audio/mpeg' } : null;
  }
  bookCover(id) { const b = this.books.get(id); return b && b.cover; }

  // ---------- Podcasts ----------
  async search(q) {
    q = clean(q, 100);
    if (!q) return [];
    const res = await this.fetch(`${ITUNES}/search?media=podcast&entity=podcast&limit=25&country=CR&term=${encodeURIComponent(q)}`,
      { signal: AbortSignal.timeout(15000), headers: { 'User-Agent': 'TicoVibes/1.0' } });
    if (!res.ok) throw err(`Apple Podcasts respondió ${res.status}`, 502);
    const j = await res.json();
    return (j.results || []).filter((r) => r.feedUrl).map((r) => ({ feedUrl: r.feedUrl, title: r.collectionName || r.trackName,
      author: r.artistName || null, image: r.artworkUrl600 || r.artworkUrl100 || null, genre: r.primaryGenreName || null }));
  }

  feeds() { return this.store.get('feeds') || {}; }
  feed(id) { return this.feeds()[id] || null; }

  // Baja (o vuelve a bajar) un feed, siguiendo redirecciones solo hacia internet.
  async loadFeed(feedUrl) {
    let cur = feedUrl;
    for (let i = 0; i < 6; i++) {
      await checkUrl(cur, this.lookup);
      const res = await this.fetch(cur, { redirect: 'manual', signal: AbortSignal.timeout(25000),
        headers: { 'User-Agent': 'TicoVibes/1.0 (podcasts)', Accept: 'application/rss+xml, application/xml, text/xml, */*' } });
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) { cur = new URL(res.headers.get('location'), cur).toString(); continue; }
      if (!res.ok) throw err(`El podcast respondió ${res.status}`, 502);
      const text = await res.text();
      if (text.length > MAX_FEED_BYTES) throw err('El feed del podcast es demasiado grande', 502);
      const f = parseFeed(text);
      if (!f.title && !f.episodes.length) throw err('Ese enlace no es de un podcast (RSS)');
      return f;
    }
    throw err('Demasiadas redirecciones', 502);
  }
  async refresh(id, force = false) {
    const f = this.feed(id);
    if (!f || (!force && Date.now() - (f.checkedAt || 0) < FEED_TTL)) return f;
    if (this.refreshing.has(id)) return this.refreshing.get(id);
    const p = (async () => {
      try {
        const fresh = await this.loadFeed(f.feedUrl);
        const all = this.feeds();
        all[id] = { ...all[id], ...fresh, feedUrl: f.feedUrl, id, checkedAt: Date.now(), error: null };
        this.store.set('feeds', all);
        return all[id];
      } catch (e) {
        const all = this.feeds();
        if (all[id]) { all[id].checkedAt = Date.now(); all[id].error = e.message; this.store.set('feeds', all); }
        return all[id];
      } finally { this.refreshing.delete(id); }
    })();
    this.refreshing.set(id, p);
    return p;
  }

  subscriptions(userId) { return (this.personal.of(userId).podcasts || []).filter((id) => this.feed(id)); }
  async subscribe(userId, feedUrl) {
    feedUrl = String(feedUrl || '').trim().replace(/^(itpc|pcast|podcast|feed):\/\//i, 'https://');
    const id = sha('f:' + feedUrl);
    if (!this.feed(id)) {
      const f = await this.loadFeed(feedUrl);
      const all = this.feeds();
      all[id] = { ...f, id, feedUrl, checkedAt: Date.now() };
      this.store.set('feeds', all);
    }
    const d = this.personal.of(userId);
    d.podcasts = [id, ...(d.podcasts || []).filter((x) => x !== id)].slice(0, 300);
    this.personal.put(userId, d);
    return this.publicFeed(this.feed(id));
  }
  unsubscribe(userId, id) {
    const d = this.personal.of(userId);
    d.podcasts = (d.podcasts || []).filter((x) => x !== id);
    this.personal.put(userId, d);
  }
  publicFeed(f, limit = MAX_EPISODES) {
    if (!f) return null;
    return { id: f.id, title: f.title, author: f.author || null, description: f.description || null, image: f.image || null, feedUrl: f.feedUrl,
      error: f.error || null, episodes: (f.episodes || []).slice(0, limit).map(({ url, ...e }) => e) };
  }
  async mine(userId) {
    const ids = this.subscriptions(userId);
    // Los viejos se ponen al día sin hacer esperar demasiado.
    await Promise.race([Promise.all(ids.map((id) => this.refresh(id))), new Promise((r) => setTimeout(r, 8000))]);
    return ids.map((id) => this.publicFeed(this.feed(id), 100));
  }
  episodeUrl(feedId, epId) {
    const f = this.feed(feedId);
    const e = f && (f.episodes || []).find((x) => x.id === epId);
    return e ? e.url : null;
  }

  // Pasa el audio del episodio a la app (con Range para adelantar).
  async proxy(feedId, epId, req, res) {
    let cur = this.episodeUrl(feedId, epId);
    if (!cur) { res.writeHead(404, { 'Content-Type': 'application/json' }); return res.end('{"error":"No existe ese episodio"}'); }
    try {
      let up;
      for (let i = 0; i < 8; i++) {
        await checkUrl(cur, this.lookup);
        up = await this.fetch(cur, { redirect: 'manual', headers: { 'User-Agent': 'TicoVibes/1.0 (podcasts)', ...(req.headers.range ? { Range: req.headers.range } : {}) } });
        if (up.status >= 300 && up.status < 400 && up.headers.get('location')) { cur = new URL(up.headers.get('location'), cur).toString(); up = null; continue; }
        break;
      }
      if (!up || !(up.ok || up.status === 206)) throw err(`El podcast respondió ${up ? up.status : 'con demasiadas redirecciones'}`, 502);
      const h = { 'Content-Type': up.headers.get('content-type') || 'audio/mpeg', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
      for (const k of ['content-length', 'content-range']) if (up.headers.get(k)) h[k] = up.headers.get(k);
      res.writeHead(up.status === 206 ? 206 : 200, h);
      if (req.method === 'HEAD' || !up.body) { if (up.body) up.body.cancel().catch(() => {}); return res.end(); }
      const { Readable } = require('stream');
      const body = Readable.fromWeb(up.body);
      req.on('close', () => body.destroy());
      body.on('error', () => res.destroy());
      body.pipe(res);
    } catch (e) {
      if (!res.headersSent) { res.writeHead(e.status || 502, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: e.message })); } else res.destroy();
    }
  }

  // ---------- Progreso y velocidad de cada usuario ----------
  // key: «b:<libro>» o «e:<feed>:<episodio>». { track (libros), pos, dur, done, at }
  progress(userId) { const d = this.personal.of(userId); return { progress: d.listen || {}, speed: d.listenSpeed || 1 }; }
  saveProgress(userId, body = {}) {
    const d = this.personal.of(userId);
    if (body.speed !== undefined) {
      const s = Number(body.speed);
      if ([0.5, 0.75, 0.8, 1, 1.1, 1.2, 1.25, 1.5, 1.75, 2, 2.5, 3].includes(s)) d.listenSpeed = s;
    }
    const key = String(body.key || '');
    if (/^(b:[a-f0-9]{12}|e:[a-f0-9]{12}:[a-f0-9]{12})$/.test(key)) {
      const listen = { ...(d.listen || {}) };
      const pos = Math.max(0, Number(body.pos) || 0);
      const dur = Math.max(0, Number(body.dur) || 0);
      listen[key] = { pos: Math.round(pos), dur: Math.round(dur) || null, done: !!body.done || (dur > 60 && pos >= dur - 30),
        ...(key.startsWith('b:') ? { track: Math.max(0, Math.floor(Number(body.track) || 0)) } : {}), at: Date.now() };
      // Solo los 2000 más recientes.
      const keys = Object.keys(listen);
      if (keys.length > 2000) for (const k of keys.sort((a, b) => listen[a].at - listen[b].at).slice(0, keys.length - 2000)) delete listen[k];
      d.listen = listen;
    }
    this.personal.put(userId, d);
    return this.progress(userId);
  }
}

module.exports = { Escuchar, parseFeed, checkUrl, privateIp, AUDIO_EXT };
