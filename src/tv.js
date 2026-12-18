// TV en vivo de Costa Rica: canales que transmiten gratis por su propia página o por su canal
// oficial de YouTube. TicoVibes no guarda nada ni usa listas IPTV de terceros: solo la señal que
// cada canal publica.
//  - "hls": la señal .m3u8 que el canal pone en su propia página. Las apps (iPhone, Android, Fire TV)
//    la abren directo con su reproductor; la web la recibe por /tv/:id (ffmpeg la pasa a MP4 sin convertir).
//  - "youtube": el canal oficial (UC…). Si está en vivo, las apps lo muestran con el reproductor de
//    YouTube incrustado, la forma permitida de ver YouTube dentro de otra app.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { JsonStore } = require('./store');
const { liveFromYoutube } = require('./radio');

const CATALOG = require('./tv-cr.json');
const clip = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
const isHttps = (u) => /^https:\/\//i.test(String(u || ''));
const isHttp = (u) => /^https?:\/\//i.test(String(u || ''));
const youtubeId = (v) => { const m = /(UC[\w-]{22})/.exec(String(v || '')); return m ? m[1] : null; };
const hlsUrl = (v) => (isHttps(v) && /\.m3u8(\?|$)/i.test(v) ? clip(v, 2000) : null);
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36';

function err(message, status = 400) { return Object.assign(new Error(message), { status }); }

class Tv {
  constructor({ dataDir, ffmpegPath, fetchImpl } = {}) {
    this.store = new JsonStore(path.join(dataDir, 'tv.json'));
    this.logoDir = path.join(dataDir, 'tv');
    this.ffmpegPath = ffmpegPath || process.env.FFMPEG_PATH || 'ffmpeg';
    this.fetch = fetchImpl || ((...a) => fetch(...a));
    this.liveCache = new Map(); // id -> { at, info }
    // Primera vez: arranca con los canales de Costa Rica ya puestos (el admin quita los que no quiera).
    if (!this.store.get('list')) {
      const now = Date.now();
      this.save(CATALOG.map((c, i) => ({ id: crypto.randomBytes(6).toString('hex'), ...c, addedAt: now + i })));
    }
  }

  list() { return this.store.get('list') || []; }
  save(list) { this.store.set('list', list); this.store.saveNow(); }
  get(id) { return this.list().find((c) => c.id === id) || null; }

  // Lista de canales que trae TicoVibes, marcando los que ya están.
  catalog() {
    const have = new Set(this.list().map((c) => c.name.toLowerCase()));
    return CATALOG.map((c) => ({ ...c, added: have.has(c.name.toLowerCase()) }));
  }

  // Lo que ven la web y las apps.
  public(c) {
    return { id: c.id, name: c.name, number: c.number || null, region: c.region || null, note: c.note || null,
      homepage: c.homepage || null, logo: c.logoUrl ? `/api/tv/${c.id}/logo` : null,
      // 24 h = tiene señal propia (siempre al aire); si no, solo cuando su canal de YouTube está en vivo.
      always: !!c.hls, youtube: !!c.youtube,
      // Grabar: solo si el administrador lo permitió y el canal tiene señal propia (YouTube no se graba).
      grabable: !!(c.grabable && c.hls) };
  }
  publicList() { return this.list().map((c) => this.public(c)); }

  // El administrador también ve los enlaces para poder corregirlos.
  admin(c) { return { ...this.public(c), hls: c.hls || null, youtubeChannel: c.youtube || null, logoUrl: c.logoUrl || null, permitirGrabar: !!c.grabable }; }
  adminList() { return this.list().map((c) => this.admin(c)); }

  check(c) {
    if (!c.name) throw err('Falta el nombre del canal');
    if (!c.hls && !c.youtube) throw err('Ponga la señal .m3u8 (https) de la página del canal o su canal de YouTube (UC…)');
  }

  add(body = {}) {
    const c = {
      id: crypto.randomBytes(6).toString('hex'),
      name: clip(body.name, 80), number: clip(body.number, 6) || null, region: clip(body.region, 40) || null,
      note: clip(body.note, 120) || null,
      hls: hlsUrl(body.hls), youtube: youtubeId(body.youtube),
      homepage: isHttp(body.homepage) ? clip(body.homepage, 500) : null,
      logoUrl: isHttp(body.logoUrl) ? clip(body.logoUrl, 1000) : null,
      grabable: body.grabable === true || body.grabable === 'on' || body.grabable === 'true',
      addedAt: Date.now(),
    };
    if (body.hls && !c.hls) throw err('La señal debe ser un enlace https que termine en .m3u8');
    if (body.youtube && !c.youtube) throw err('El canal de YouTube debe ser un id que empiece con UC (o el enlace youtube.com/channel/UC…)');
    this.check(c);
    this.save([...this.list(), c]);
    return c;
  }

  update(id, body = {}) {
    const list = this.list();
    const i = list.findIndex((x) => x.id === id);
    if (i < 0) throw err('No existe ese canal', 404);
    const c = { ...list[i] }; // se cambia una copia: si algo no vale, el canal queda como estaba
    if (body.name !== undefined) c.name = clip(body.name, 80);
    for (const k of ['number', 'region', 'note']) if (body[k] !== undefined) c[k] = clip(body[k], k === 'note' ? 120 : 40) || null;
    if (body.hls !== undefined) {
      if (body.hls && !hlsUrl(body.hls)) throw err('La señal debe ser un enlace https que termine en .m3u8');
      c.hls = hlsUrl(body.hls);
    }
    if (body.youtube !== undefined) {
      if (body.youtube && !youtubeId(body.youtube)) throw err('El canal de YouTube debe ser un id que empiece con UC (o el enlace youtube.com/channel/UC…)');
      c.youtube = youtubeId(body.youtube);
    }
    if (body.grabable !== undefined) c.grabable = body.grabable === true || body.grabable === 'on' || body.grabable === 'true';
    if (body.homepage !== undefined) c.homepage = isHttp(body.homepage) ? clip(body.homepage, 500) : null;
    const newLogo = body.logoUrl !== undefined;
    if (newLogo) c.logoUrl = isHttp(body.logoUrl) ? clip(body.logoUrl, 1000) : null;
    this.check(c);
    if (newLogo) this.dropLogo(id);
    this.liveCache.delete(id);
    this.save(list.map((x, k) => (k === i ? c : x)));
    return c;
  }

  remove(id) {
    const list = this.list();
    if (!list.some((c) => c.id === id)) throw err('No existe ese canal', 404);
    this.save(list.filter((c) => c.id !== id));
    this.dropLogo(id);
  }

  reorder(ids = []) {
    const list = this.list();
    const pos = new Map((Array.isArray(ids) ? ids : []).map((id, i) => [id, i]));
    list.sort((a, b) => (pos.has(a.id) ? pos.get(a.id) : 1e9) - (pos.has(b.id) ? pos.get(b.id) : 1e9));
    this.save(list);
  }

  // ---------- ¿Qué se puede ver ahora? ----------
  // { live: true, type: 'hls', url, web } -> señal propia del canal (apps: url directo; web: /tv/:id)
  // { live: true, type: 'youtube', videoId, embed } -> transmisión en vivo de su canal de YouTube
  // { live: false, reason, homepage } -> no está al aire; las apps ofrecen abrir su página
  async live(id) {
    const c = this.get(id);
    if (!c) throw err('No existe ese canal', 404);
    if (c.hls) return { live: true, type: 'hls', url: c.hls, web: `/tv/${c.id}` };
    const hit = this.liveCache.get(id);
    if (hit && Date.now() - hit.at < 60000) return hit.info;
    let info = { live: false, reason: `${c.name} no está transmitiendo en este momento`, homepage: c.homepage || null };
    try {
      const res = await this.fetch(`https://www.youtube.com/channel/${c.youtube}/live`, { signal: AbortSignal.timeout(8000),
        headers: { 'User-Agent': BROWSER_UA, 'Accept-Language': 'es-CR,es;q=0.9', Cookie: 'SOCS=CAI; CONSENT=YES+' } });
      const yt = liveFromYoutube(await res.text());
      if (yt && yt.live) info = { live: true, type: 'youtube', videoId: yt.videoId, embed: yt.embed };
      else if (yt) info = { ...info, reason: `${c.name} no permite ver su transmisión fuera de YouTube` };
    } catch { info = { ...info, reason: 'No se pudo revisar si el canal está en vivo' }; }
    this.liveCache.set(id, { at: Date.now(), info });
    return info;
  }

  // Para la web: la señal HLS del canal pasada a MP4 fragmentado (sin convertir el video), así se ve
  // en cualquier navegador. Las apps no usan esto: abren la señal directo.
  stream(id, req, res) {
    const c = this.get(id);
    if (!c || !c.hls) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Este canal no tiene señal propia'); }
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store' });
    const ff = spawn(this.ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-user_agent', BROWSER_UA,
      '-i', c.hls, '-map', '0:v:0?', '-map', '0:a:0?', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k',
      '-f', 'mp4', '-movflags', 'frag_keyframe+empty_moov+default_base_moof', 'pipe:1'], { stdio: ['ignore', 'pipe', 'ignore'] });
    ff.stdout.pipe(res);
    ff.on('error', () => res.end());
    ff.on('close', () => res.end());
    req.on('close', () => ff.kill('SIGKILL'));
  }

  // ---------- Logo (se baja una vez y se guarda) ----------
  dropLogo(id) { try { fs.unlinkSync(path.join(this.logoDir, id)); } catch {} try { fs.unlinkSync(path.join(this.logoDir, id + '.type')); } catch {} }
  async logo(id) {
    const c = this.get(id);
    if (!c || !c.logoUrl) return null;
    const file = path.join(this.logoDir, id);
    if (fs.existsSync(file)) return file;
    try {
      const res = await this.fetch(c.logoUrl, { signal: AbortSignal.timeout(8000) });
      const type = res.headers.get('content-type') || '';
      if (!res.ok || !/^image\//.test(type)) return null;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > 2 * 1024 * 1024) return null;
      fs.mkdirSync(this.logoDir, { recursive: true });
      fs.writeFileSync(file + '.type', type);
      fs.writeFileSync(file, buf);
      return file;
    } catch { return null; }
  }
  logoType(file) { try { return fs.readFileSync(file + '.type', 'utf8'); } catch { return 'image/jpeg'; } }
}

module.exports = { Tv };
