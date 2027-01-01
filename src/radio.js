// Radio en vivo: emisoras de internet que el administrador agrega (buscándolas en Radio Browser,
// un directorio gratis y sin clave, o pegando el enlace). TicoVibes no guarda nada: pasa la señal
// en vivo a la web y a las apps. Así funciona igual en casa, por Tailscale o por Cloudflare, y
// las apps no tienen que lidiar con emisoras http, listas .pls/.m3u ni HLS.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const http = require('http');
const https = require('https');
const net = require('net');
const tls = require('tls');
const { Duplex } = require('stream');
const { JsonStore } = require('./store');

// Radio Browser tiene varios espejos; si uno no contesta se prueba el siguiente.
const MIRRORS = (process.env.RADIO_BROWSER_URL || 'https://de1.api.radio-browser.info,https://fi1.api.radio-browser.info,https://de2.api.radio-browser.info')
  .split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean);
// Emisoras de Costa Rica revisadas (Radio Browser y Online Radio Box, diciembre 2026).
const CATALOG = require('./radio-cr.json');
// Emisoras que cambiaron de servidor: enlace viejo -> el que publica hoy su página oficial.
const MOVED = new Map([
  ['https://alba-cr-momentosreloj-momentosreloj.stream.mediatiquestream.com/index.m3u8', 'https://ddycmnicl95kp.cloudfront.net/live/bvc7sfhf1o5g/master.m3u8'],
  ['https://alba-cr-lamejor-lamejor.stream.mediatiquestream.com/index.m3u8', 'https://ddycmnicl95kp.cloudfront.net/live/7tkjz1kikav2/master.m3u8'],
]);
const USER_AGENT = 'TicoVibes/0.5 (servidor personal de streaming)';
const clip = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
const isHttp = (u) => /^https?:\/\//i.test(String(u || ''));
const isPlaylist = (u, type = '') => /\.(pls|m3u)(\?|$)/i.test(u) || /audio\/(x-)?(scpls|mpegurl)|audio\/x-pn-realaudio/i.test(type);
// Canal de YouTube de una emisora que transmite video: se acepta el id (UC…) o un enlace /channel/UC….
const youtubeId = (v) => { const m = /(UC[\w-]{22})/.exec(String(v || '')); return m ? m[1] : null; };
const isHls = (u, type = '') => /\.m3u8(\?|$)/i.test(u) || /application\/(vnd\.apple\.mpegurl|x-mpegurl)/i.test(type);

// Países que se ofrecen en "Por país" (Costa Rica = la lista de la casa; los demás salen de Radio Browser).
const COUNTRIES = [
  ['CR', 'Costa Rica'], ['MX', 'México'], ['CO', 'Colombia'], ['ES', 'España'], ['AR', 'Argentina'], ['PA', 'Panamá'],
  ['NI', 'Nicaragua'], ['GT', 'Guatemala'], ['SV', 'El Salvador'], ['HN', 'Honduras'], ['VE', 'Venezuela'], ['PE', 'Perú'],
  ['CL', 'Chile'], ['DO', 'República Dominicana'], ['PR', 'Puerto Rico'], ['CU', 'Cuba'], ['US', 'Estados Unidos'], ['BR', 'Brasil'],
].map(([code, name]) => ({ code, name }));
const DIR_MAX = 3000; // emisoras de otros países que el servidor recuerda (para favoritas y recientes)
const DIR_TTL = 6 * 3600000;

function err(message, status = 400) { return Object.assign(new Error(message), { status }); }


// Las emisoras Shoutcast viejas contestan "ICY 200 OK" en vez de "HTTP/1.0 200 OK", y Node lo rechaza.
// Este socket cambia esa primera palabra para que el resto se lea como HTTP normal.
function icySocket(u) {
  const port = Number(u.port) || (u.protocol === 'https:' ? 443 : 80);
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const raw = u.protocol === 'https:' ? tls.connect({ host, port, servername: net.isIP(host) ? undefined : host }) : net.connect({ host, port });
  let first = true;
  const d = new Duplex({
    read() { raw.resume(); },
    write(chunk, enc, cb) { raw.write(chunk, enc, cb); },
    final(cb) { raw.end(); cb(); },
    destroy(e, cb) { raw.destroy(); cb(e); },
  });
  raw.on('data', (c) => {
    if (first) { first = false; if (c.subarray(0, 4).toString() === 'ICY ') c = Buffer.concat([Buffer.from('HTTP/1.0 '), c.subarray(4)]); }
    if (!d.push(c)) raw.pause();
  });
  raw.on('end', () => d.push(null));
  raw.on('error', (e) => d.destroy(e));
  raw.on('close', () => d.destroy());
  for (const k of ['setTimeout', 'setNoDelay', 'setKeepAlive', 'ref', 'unref']) d[k] = (...a) => (raw[k] && raw[k](...a), d);
  return d;
}

// GET que sigue redirecciones y acepta servidores ICY. Devuelve la respuesta (un stream) con .url.
function get(url, { headers = {}, signal, redirects = 5 } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch { return reject(err('Enlace no válido', 502)); }
    if (!/^https?:$/.test(u.protocol)) return reject(err('Enlace no válido', 502));
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(u, { method: 'GET', headers: { 'User-Agent': USER_AGENT, ...headers }, signal,
      createConnection: () => icySocket(u) }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects > 0) {
        res.resume();
        return resolve(get(new URL(res.headers.location, u).href, { headers, signal, redirects: redirects - 1 }));
      }
      res.url = u.href;
      resolve(res);
    });
    req.on('error', (e) => reject(signal && signal.aborted ? e : err(e.message, 502)));
    req.setTimeout(10000, () => req.destroy(new Error('la emisora no contesta')));
    req.end();
  });
}
const readText = (res, max = 65536) => new Promise((resolve, reject) => {
  let out = '';
  res.setEncoding('utf8');
  res.on('data', (c) => { out += c; if (out.length > max) res.destroy(); });
  res.on('end', () => resolve(out));
  res.on('close', () => resolve(out));
  res.on('error', reject);
});

// Primer enlace http(s) dentro de una lista .pls o .m3u.
function firstUrlIn(text) {
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^(?:File\d+=)?\s*(https?:\/\/\S+)/i.exec(line.trim());
    if (m) return m[1];
  }
  return null;
}

// "StreamTitle='Artista - Canción';" -> "Artista - Canción"
function parseIcyTitle(block) {
  const m = /StreamTitle='(.*?)';/s.exec(block);
  const title = m ? m[1].trim() : '';
  return title && title !== '-' ? title : null;
}

// Lo que se guarda de una emisora de Radio Browser.
function fromDirectory(s) {
  return {
    name: clip(s.name, 120),
    url: s.url_resolved || s.url,
    homepage: isHttp(s.homepage) ? s.homepage : null,
    logoUrl: isHttp(s.favicon) ? s.favicon : null,
    country: clip(s.countrycode, 4).toUpperCase() || null,
    tags: clip(s.tags, 200).split(',').map((t) => t.trim()).filter(Boolean).slice(0, 6),
    codec: clip(s.codec, 20) || null,
    bitrate: Number(s.bitrate) || null,
    directoryId: s.stationuuid || null,
  };
}

// Lee la página youtube.com/channel/<id>/live: si hay una transmisión en vivo que se puede
// incrustar, devuelve su video. Si el canal solo tiene una "próxima transmisión", no cuenta.
function liveFromYoutube(html) {
  const canon = /<link rel="canonical" href="https:\/\/www\.youtube\.com\/watch\?v=([\w-]{11})"/.exec(html);
  if (!canon) return null;
  const live = html.includes('"isLive":true') && html.includes('"status":"OK"') && !html.includes('"isUpcoming":true');
  if (!live) return null;
  if (html.includes('"playableInEmbed":false')) return { live: false, reason: 'La emisora no permite ver su video fuera de YouTube' };
  const videoId = canon[1];
  return { live: true, videoId, embed: `https://www.youtube.com/embed/${videoId}?autoplay=1&playsinline=1&rel=0&modestbranding=1` };
}

class Radio {
  constructor({ dataDir, ffmpegPath } = {}) {
    this.store = new JsonStore(path.join(dataDir, 'radio.json'));
    this.logoDir = path.join(dataDir, 'radio');
    this.ffmpegPath = ffmpegPath || process.env.FFMPEG_PATH || 'ffmpeg';
    this.ffmpeg = false; // server.js lo enciende si hay ffmpeg (para emisoras en HLS)
    this.nowCache = new Map(); // id -> { at, title }
    // Primera vez: arranca con las emisoras de Costa Rica ya puestas (el admin quita las que no quiera).
    if (!this.store.get('list')) {
      const now = Date.now();
      this.save(CATALOG.map((c, i) => ({ id: crypto.randomBytes(6).toString('hex'), ...c, codec: null, bitrate: null, directoryId: null, addedAt: now + i })));
    }
    // Servidores que ya tenían la lista: las emisoras de la casa que transmiten video reciben su canal
    // de YouTube (solo si nunca se tocó; si el administrador lo quitó queda en null y no vuelve).
    const withVideo = new Map(CATALOG.filter((c) => c.youtube).map((c) => [c.url, c.youtube]));
    const list = this.list();
    let changed = false;
    for (const st of list) if (st.youtube === undefined && withVideo.has(st.url)) { st.youtube = withVideo.get(st.url); changed = true; }
    // Las que cambiaron de servidor pasan solas al enlace nuevo, con el mismo id (no se pierden favoritas).
    for (const st of list) if (MOVED.has(st.url)) { st.url = MOVED.get(st.url); changed = true; }
    if (changed) this.save(list);
    this.videoCache = new Map(); // id -> { at, info }
  }

  // Lista de emisoras de Costa Rica que trae TicoVibes, marcando las que ya están.
  catalog() {
    const added = new Set(this.list().map((s) => s.url));
    return CATALOG.map((c) => ({ ...c, added: added.has(c.url) }));
  }

  list() { return this.store.get('list') || []; }
  save(list) { this.store.set('list', list); this.store.saveNow(); }
  get(id) { return this.list().find((s) => s.id === id) || (this.store.get('dir') || {})[id] || null; }

  // Emisoras de otros países: se guardan con un id fijo (sale del id de Radio Browser) para que
  // las favoritas y las recientes de cada usuario sigan sonando después de reiniciar.
  remember(st) {
    const key = st.directoryId || st.url;
    const id = crypto.createHash('sha1').update('rb:' + key).digest('hex').slice(0, 12);
    const own = this.list().find((s) => s.url === st.url);
    if (own) return own;
    const dir = { ...(this.store.get('dir') || {}) };
    dir[id] = { id, ...st, seenAt: Date.now() };
    const keys = Object.keys(dir);
    if (keys.length > DIR_MAX) keys.sort((a, b) => dir[a].seenAt - dir[b].seenAt).slice(0, keys.length - DIR_MAX).forEach((k) => delete dir[k]);
    this.store.set('dir', dir);
    return dir[id];
  }

  countries() { return COUNTRIES; }

  // Emisoras de un país. Costa Rica = la lista de la casa (la que arma el administrador).
  async byCountry(code) {
    code = clip(code, 2).toUpperCase();
    if (code === 'CR') return this.publicList();
    if (!COUNTRIES.some((c) => c.code === code)) throw err('País no disponible', 404);
    this.countryCache = this.countryCache || new Map();
    const hit = this.countryCache.get(code);
    if (hit && Date.now() - hit.at < DIR_TTL) return hit.list;
    const found = await this.search({ country: code, limit: 60 });
    const list = found.map((st) => this.public(this.remember(st)));
    this.countryCache.set(code, { at: Date.now(), list });
    return list;
  }

  // Buscador de las apps: primero lo de la casa, luego Radio Browser (si contesta).
  async find(q) {
    q = clip(q, 80);
    if (!q) return [];
    const low = q.toLowerCase();
    const own = this.publicList().filter((s) => s.name.toLowerCase().includes(low) || (s.tags || []).some((t) => t.toLowerCase().includes(low)));
    let more = [];
    try { more = (await this.search({ q, limit: 30 })).filter((st) => !st.added).map((st) => this.public(this.remember(st))); } catch {}
    const seen = new Set();
    return [...own, ...more].filter((s) => (seen.has(s.id) ? false : seen.add(s.id))).slice(0, 60);
  }

  // Destacadas: las que marca el administrador; si no marcó ninguna, las primeras de la lista.
  featured() {
    const list = this.list();
    const marked = list.filter((s) => s.featured);
    return (marked.length ? marked : list.slice(0, 8)).map((s) => this.public(s));
  }

  // Para favoritas y recientes: devuelve las emisoras que todavía existen, en el mismo orden.
  pick(ids = []) { return ids.map((id) => this.get(id)).filter(Boolean).map((s) => this.public(s)); }

  // Lo que ven la web y las apps: sin enlaces de afuera (todo pasa por el servidor).
  public(s) {
    return { id: s.id, name: s.name, country: s.country, tags: s.tags || [], codec: s.codec, bitrate: s.bitrate,
      homepage: s.homepage, featured: !!s.featured, hasLogo: !!s.logoUrl, stream: `/radio/${s.id}`, logo: s.logoUrl ? `/api/radio/${s.id}/logo` : null,
      video: !!s.youtube, youtube: s.youtube || null };
  }
  publicList() { return this.list().map((s) => this.public(s)); }

  add(body = {}) {
    const st = body.stationuuid ? fromDirectory(body) : {
      name: clip(body.name, 120), url: clip(body.url, 2000), homepage: isHttp(body.homepage) ? body.homepage : null,
      logoUrl: isHttp(body.logoUrl) ? body.logoUrl : null, country: clip(body.country, 4).toUpperCase() || null,
      tags: Array.isArray(body.tags) ? body.tags.map((t) => clip(t, 30)).filter(Boolean).slice(0, 6) : [],
      codec: clip(body.codec, 20) || null, bitrate: Number(body.bitrate) || null, directoryId: clip(body.directoryId, 64) || null,
      youtube: youtubeId(body.youtube),
    };
    if (!st.name) throw err('Escribe el nombre de la emisora');
    if (!isHttp(st.url)) throw err('El enlace de la emisora debe empezar con http:// o https://');
    const list = this.list();
    if (list.some((s) => s.url === st.url)) throw err('Esa emisora ya está en la lista', 409);
    if (list.length >= 300) throw err('Ya hay demasiadas emisoras');
    const station = { id: crypto.randomBytes(6).toString('hex'), ...st, addedAt: Date.now() };
    this.save([...list, station]);
    return station;
  }

  update(id, body = {}) {
    const list = this.list();
    const s = list.find((x) => x.id === id);
    if (!s) throw err('No existe esa emisora', 404);
    if (body.name !== undefined) { const n = clip(body.name, 120); if (!n) throw err('Escribe el nombre de la emisora'); s.name = n; }
    if (body.url !== undefined) { if (!isHttp(body.url)) throw err('El enlace debe empezar con http:// o https://'); s.url = clip(body.url, 2000); }
    if (body.featured !== undefined) s.featured = !!body.featured;
    if (body.youtube !== undefined) {
      const y = youtubeId(body.youtube);
      if (body.youtube && !y) throw err('El canal de YouTube debe ser un id que empiece con UC (o el enlace youtube.com/channel/UC…)');
      s.youtube = y; this.videoCache.delete(id);
    }
    if (body.logoUrl !== undefined) { s.logoUrl = isHttp(body.logoUrl) ? body.logoUrl : null; this.dropLogo(id); }
    this.save(list);
    return s;
  }

  // Cambia el orden: recibe la lista de ids en el orden nuevo.
  reorder(ids = []) {
    const list = this.list();
    const pos = new Map(ids.map((id, i) => [id, i]));
    list.sort((a, b) => (pos.has(a.id) ? pos.get(a.id) : 1e9) - (pos.has(b.id) ? pos.get(b.id) : 1e9));
    this.save(list);
    return list;
  }

  remove(id) {
    const list = this.list();
    if (!list.some((s) => s.id === id)) throw err('No existe esa emisora', 404);
    this.save(list.filter((s) => s.id !== id));
    this.dropLogo(id);
  }

  dropLogo(id) { try { fs.unlinkSync(path.join(this.logoDir, id)); } catch {} }

  // ---------- Buscar en Radio Browser ----------
  async search({ q = '', country = '', limit = 40 } = {}) {
    const params = new URLSearchParams({ hidebroken: 'true', order: 'clickcount', reverse: 'true', limit: String(Math.min(Number(limit) || 40, 100)) });
    if (q) params.set('name', clip(q, 80));
    if (country) params.set('countrycode', clip(country, 2).toUpperCase());
    if (!q && !country) params.set('countrycode', 'CR');
    let lastErr;
    for (const mirror of MIRRORS) {
      try {
        const res = await fetch(`${mirror}/json/stations/search?${params}`, {
          headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const added = new Set(this.list().map((s) => s.url));
        return (await res.json()).filter((s) => isHttp(s.url_resolved || s.url)).map((s) => {
          const st = fromDirectory(s);
          return { ...st, added: added.has(st.url) };
        });
      } catch (e) { lastErr = e; }
    }
    throw err(`No se pudo consultar el directorio de emisoras (${lastErr ? lastErr.message : 'sin respuesta'})`, 502);
  }

  // ---------- Logo (se baja una vez y se guarda) ----------
  async logo(id) {
    const s = this.get(id);
    if (!s || !s.logoUrl) return null;
    const file = path.join(this.logoDir, id);
    if (fs.existsSync(file)) return file;
    try {
      const res = await get(s.logoUrl, { signal: AbortSignal.timeout(8000) });
      const type = res.headers['content-type'] || '';
      if (res.statusCode !== 200 || !/^image\//.test(type)) { res.destroy(); return null; }
      const chunks = [];
      let size = 0;
      for await (const c of res) { size += c.length; if (size > 2 * 1024 * 1024) { res.destroy(); return null; } chunks.push(c); }
      fs.mkdirSync(this.logoDir, { recursive: true });
      fs.writeFileSync(file + '.type', type);
      fs.writeFileSync(file, Buffer.concat(chunks));
      return file;
    } catch { return null; }
  }
  logoType(file) { try { return fs.readFileSync(file + '.type', 'utf8'); } catch { return 'image/png'; } }

  // ---------- Señal en vivo ----------
  // Abre la emisora (siguiendo listas .pls/.m3u) y devuelve la respuesta de la fuente.
  async open(url, { depth = 0, signal, icy = false } = {}) {
    const res = await get(url, { headers: { 'Icy-MetaData': icy ? '1' : '0' }, signal });
    if (res.statusCode >= 400) { res.destroy(); throw err(`La emisora respondió ${res.statusCode}`, 502); }
    const type = res.headers['content-type'] || '';
    if (isHls(url, type) || isHls(res.url, type)) { res.destroy(); return { hls: res.url }; }
    if (isPlaylist(url, type) && depth < 3) {
      const next = firstUrlIn(await readText(res));
      if (!next) throw err('La lista de la emisora no trae ningún enlace', 502);
      return this.open(next, { depth: depth + 1, signal, icy });
    }
    return { res, type };
  }

  async stream(id, req, res) {
    const s = this.get(id);
    if (!s) return res.writeHead(404, { 'Content-Type': 'application/json' }), res.end('{"error":"No existe esa emisora"}');
    const ctrl = new AbortController();
    req.on('close', () => ctrl.abort());
    let src;
    // Las apps (ExoPlayer, AVPlayer) piden el título de la canción dentro de la señal ("Icy-MetaData: 1"):
    // se pasa tal cual. Los navegadores no lo piden y reciben audio limpio.
    const icy = req.headers['icy-metadata'] === '1';
    try { src = await this.open(s.url, { signal: ctrl.signal, icy }); }
    catch (e) {
      if (ctrl.signal.aborted) return res.end();
      res.writeHead(e.status || 502, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: `No se pudo sintonizar ${s.name}: ${e.message}` }));
    }
    if (src.hls) return this.streamHls(src.hls, s, req, res);
    let type = src.type.split(';')[0].trim();
    if (!/^(audio|video)\//.test(type) && type !== 'application/ogg') type = 'audio/mpeg';
    const headers = { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Access-Control-Allow-Origin': '*' };
    const metaint = src.res.headers['icy-metaint'];
    if (icy && metaint) headers['icy-metaint'] = metaint;
    res.writeHead(200, headers);
    if (req.method === 'HEAD') { ctrl.abort(); return res.end(); }
    src.res.pipe(res);
    src.res.on('error', () => res.end());
    res.on('close', () => ctrl.abort());
  }

  // Emisoras en HLS (.m3u8): ffmpeg las une en un solo chorro AAC que entiende cualquier reproductor.
  streamHls(url, s, req, res) {
    if (!this.ffmpeg) {
      res.writeHead(415, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: `${s.name} transmite en HLS y eso necesita ffmpeg en el servidor` }));
    }
    res.writeHead(200, { 'Content-Type': 'audio/aac', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' });
    if (req.method === 'HEAD') return res.end();
    const ff = spawn(this.ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-user_agent', USER_AGENT,
      '-i', url, '-vn', '-c:a', 'aac', '-b:a', '160k', '-f', 'adts', 'pipe:1'], { stdio: ['ignore', 'pipe', 'ignore'] });
    ff.stdout.pipe(res);
    ff.on('close', () => res.end());
    req.on('close', () => ff.kill('SIGKILL'));
  }

  // ---------- Qué está sonando (título ICY que mandan muchas emisoras) ----------
  // ¿La emisora está transmitiendo video ahora? Mira la página /live de su canal de YouTube.
  // Devuelve { live, videoId, embed } para que las apps la muestren con el reproductor de YouTube
  // (iframe), que es la forma permitida de mostrar videos de YouTube dentro de otra app.
  async video(id) {
    const s = this.get(id);
    if (!s) throw err('No existe esa emisora', 404);
    if (!s.youtube) return { live: false, reason: 'Esta emisora no transmite video' };
    const hit = this.videoCache.get(id);
    if (hit && Date.now() - hit.at < 60000) return hit.info;
    let info = { live: false, reason: 'La emisora no está transmitiendo video en este momento' };
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8000);
      const res = await fetch(`https://www.youtube.com/channel/${s.youtube}/live`, { signal: ctrl.signal,
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36',
          'Accept-Language': 'es-CR,es;q=0.9', Cookie: 'SOCS=CAI; CONSENT=YES+' } }).finally(() => clearTimeout(timer));
      info = liveFromYoutube(await res.text()) || info;
    } catch { info = { live: false, reason: 'No se pudo revisar el video de la emisora' }; }
    this.videoCache.set(id, { at: Date.now(), info });
    return info;
  }

  async nowPlaying(id) {
    const s = this.get(id);
    if (!s) throw err('No existe esa emisora', 404);
    const cached = this.nowCache.get(id);
    if (cached && Date.now() - cached.at < 15000) return { title: cached.title };
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6000);
    let title = null;
    try {
      const src = await this.open(s.url, { signal: ctrl.signal, icy: true });
      const metaint = src.res ? Number(src.res.headers['icy-metaint']) : 0;
      if (metaint > 0 && metaint < 1e6) {
        title = await new Promise((resolve) => {
          let buf = Buffer.alloc(0);
          src.res.on('data', (c) => {
            buf = Buffer.concat([buf, c]);
            if (buf.length <= metaint) return;
            const len = buf[metaint] * 16;
            if (!len) return resolve(null);
            if (buf.length >= metaint + 1 + len) resolve(parseIcyTitle(buf.subarray(metaint + 1, metaint + 1 + len).toString('utf8')));
          });
          src.res.on('close', () => resolve(null));
          src.res.on('error', () => resolve(null));
        });
      }
    } catch {} finally { clearTimeout(timer); ctrl.abort(); }
    this.nowCache.set(id, { at: Date.now(), title });
    return { title };
  }
}

module.exports = { Radio, firstUrlIn, parseIcyTitle, fromDirectory, liveFromYoutube };
