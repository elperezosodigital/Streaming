// Guardar y compartir una escena dentro de la familia (como «Momentos» de Netflix): mientras ve, la persona
// marca inicio y fin (máximo 60 segundos), el server corta ese pedazo con ffmpeg y se lo manda a los amigos
// que elija (src/amigos.js). Ellos lo ven en la fila «Escenas compartidas». Solo en casa o por Tailscale:
// nada de esto pasa por el puerto público.
// El corte se copia sin convertir cuando el video ya es H.264 con audio AAC/MP3 (lo que abre cualquier aparato);
// si no, se convierte ese pedacito (60 s como mucho), que tarda poco.
// También arma el feed vertical de clips (pestaña opcional «Clips» del celular): escenas compartidas y
// pedazos de los tráileres propios de la biblioteca.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { JsonStore } = require('./store');

const MAX_LEN = 60;
const MIN_LEN = 2;
const MAX_PER_USER = 200;
const clip = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
function err(message, status = 400) { return Object.assign(new Error(message), { status }); }

class Escenas {
  // probe: (file) => info de ffprobe. ffmpegPath para pruebas.
  constructor({ dataDir, probe, ffmpegPath, now = () => Date.now() } = {}) {
    this.store = new JsonStore(path.join(dataDir, 'escenas.json'));
    this.dir = path.join(dataDir, 'escenas');
    this.probe = probe || (async () => null);
    this.ffmpeg = ffmpegPath || process.env.FFMPEG_PATH || 'ffmpeg';
    this.now = now;
    this.queue = [];
    this.current = null;
    this.enabled = true;
    // Lo que quedó a medias si el server se apagó: se vuelve a cortar.
    for (const s of this.list()) if (s.status === 'cortando' || s.status === 'pendiente') this.queue.push(s.id);
  }

  list() { return this.store.get('list') || []; }
  save(list) { this.store.set('list', list); this.store.saveNow(); }
  get(id) { return this.list().find((s) => s.id === id) || null; }
  file(s) { return path.join(this.dir, `${s.id}.mp4`); }
  patch(id, changes) { this.save(this.list().map((s) => (s.id === id ? { ...s, ...changes } : s))); }

  // userId guarda una escena de `item` para `to` (ids de amigos; puede ir vacío: queda solo para la persona).
  create({ userId, item, start, end, note, to = [], isFriend = () => false }) {
    if (!item || item.kind !== 'video') throw err('Solo se guardan escenas de películas y series', 404);
    const a = Math.max(0, Math.floor(Number(start) * 10) / 10);
    const b = Math.floor(Number(end) * 10) / 10;
    if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) throw err('Marque primero el inicio y después el final');
    if (b - a > MAX_LEN) throw err(`La escena puede durar ${MAX_LEN} segundos como mucho`);
    if (b - a < MIN_LEN) throw err('La escena es demasiado corta');
    if (item.duration && a >= item.duration) throw err('El inicio está después del final del video');
    const ids = [...new Set((Array.isArray(to) ? to : []).filter((x) => typeof x === 'string'))];
    const bad = ids.filter((id) => !isFriend(id));
    if (bad.length) throw err('Solo se puede compartir con amigos', 403);
    const mine = this.list().filter((s) => s.owner === userId);
    if (mine.length >= MAX_PER_USER) throw err('Ya tiene demasiadas escenas guardadas: borre algunas', 429);
    const s = { id: crypto.randomBytes(6).toString('hex'), owner: userId, itemId: item.id, start: a, end: b,
      note: clip(note, 140) || null, to: ids, at: this.now(), status: 'pendiente' };
    this.save([...this.list(), s]);
    this.queue.push(s.id);
    this.next();
    return s;
  }

  // Compartir una escena ya hecha con más amigos (o quitarlos).
  share(userId, id, to = [], isFriend = () => false) {
    const s = this.get(id);
    if (!s || s.owner !== userId) throw err('No existe esa escena', 404);
    const ids = [...new Set((Array.isArray(to) ? to : []).filter((x) => typeof x === 'string'))];
    if (ids.some((x) => !isFriend(x))) throw err('Solo se puede compartir con amigos', 403);
    this.patch(id, { to: ids });
    return this.get(id);
  }

  remove(userId, id, admin = false) {
    const s = this.get(id);
    if (!s || (s.owner !== userId && !admin)) throw err('No existe esa escena', 404);
    this.save(this.list().filter((x) => x.id !== id));
    try { fs.rmSync(this.file(s), { force: true }); } catch { /* ya no estaba */ }
  }

  // ¿Puede esta persona ver la escena? La dueña, o alguien a quien se la mandó y que todavía es su amigo.
  canSee(s, userId, areFriends) {
    if (!s) return false;
    if (s.owner === userId) return true;
    return s.to.includes(userId) && areFriends(s.owner, userId);
  }

  // ---------- Cortar ----------
  argsFor(item, info, s) {
    const len = (s.end - s.start).toFixed(1);
    const vcodec = info && info.video;
    const acodec = info && info.audio;
    const copy = vcodec === 'h264' && (!acodec || acodec === 'aac' || acodec === 'mp3');
    const base = ['-hide_banner', '-loglevel', 'error', '-y', '-ss', String(s.start), '-i', item.file, '-t', len,
      '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn', '-map_metadata', '-1'];
    if (copy) return { copy: true, args: [...base, '-c', 'copy', '-avoid_negative_ts', 'make_zero', '-movflags', '+faststart'] };
    const scale = info && info.width > 1920 ? ['-vf', 'scale=1920:-2,format=yuv420p'] : ['-vf', 'format=yuv420p'];
    return { copy: false, args: [...base, ...scale, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21',
      '-c:a', 'aac', '-b:a', '160k', '-ac', '2', '-movflags', '+faststart'] };
  }

  async next() {
    if (this.current || !this.enabled) return;
    const id = this.queue.shift();
    if (!id) return;
    const s = this.get(id);
    const item = s && this.itemOf ? this.itemOf(s.itemId) : null;
    if (!s) return this.next();
    if (!item || !item.file) { this.patch(id, { status: 'error', error: 'El video ya no está en la biblioteca' }); return this.next(); }
    this.current = id;
    this.patch(id, { status: 'cortando' });
    try {
      const info = (await this.probe(item.file)) || {};
      fs.mkdirSync(this.dir, { recursive: true });
      const out = this.file(s);
      const tmp = `${out}.tmp.mp4`;
      let plan = this.argsFor(item, info, s);
      let ok = await this.run([...plan.args, tmp]);
      // Si copiar sin convertir no funcionó (archivo raro), se convierte el pedacito.
      if (!ok && plan.copy) { plan = this.argsFor(item, { ...info, video: 'otro' }, s); ok = await this.run([...plan.args, tmp]); }
      if (!ok) throw new Error('ffmpeg no pudo cortar la escena');
      fs.renameSync(tmp, out);
      this.patch(id, { status: 'lista', copy: plan.copy, size: fs.statSync(out).size, error: null });
    } catch (e) {
      this.patch(id, { status: 'error', error: e.message });
    } finally {
      this.current = null;
      setImmediate(() => this.next());
    }
  }

  run(args) {
    return new Promise((resolve) => {
      let p;
      try { p = spawn(this.ffmpeg, args, { stdio: ['ignore', 'ignore', 'pipe'] }); } catch { return resolve(false); }
      let errText = '';
      p.stderr.on('data', (d) => { errText += d; });
      p.on('error', () => resolve(false));
      p.on('close', (code) => { if (code) console.warn(`[escenas] ${errText.trim().slice(0, 300)}`); resolve(code === 0); });
    });
  }

  // ---------- Lo que ven las apps ----------
  // label(itemId) => { title, sub } ; name(userId) => nombre del amigo
  view(s, { label, name, me }) {
    const l = label(s.itemId) || {};
    return { id: s.id, itemId: s.itemId, title: l.title || 'Escena', sub: l.sub || null, start: s.start, end: s.end,
      length: Math.round(s.end - s.start), note: s.note, at: s.at, status: s.status, error: s.status === 'error' ? s.error : undefined,
      mine: s.owner === me, from: s.owner === me ? null : name(s.owner), to: s.owner === me ? s.to : undefined,
      url: s.status === 'lista' ? `/escena/${s.id}.mp4` : null, poster: `/art/${s.itemId}` };
  }

  // Mis escenas y las que me compartieron (de amigos), lo más nuevo primero.
  forUser(userId, { areFriends, label, name, visible = () => true }) {
    const all = this.list().filter((s) => visible(s.itemId)).sort((a, b) => b.at - a.at);
    const ctx = { label, name, me: userId };
    return {
      mine: all.filter((s) => s.owner === userId).map((s) => this.view(s, ctx)),
      shared: all.filter((s) => s.owner !== userId && this.canSee(s, userId, areFriends) && s.status === 'lista').map((s) => this.view(s, ctx)),
    };
  }
}

// Feed vertical de clips: escenas compartidas conmigo + un pedazo de cada tráiler propio (orden del día).
function clipsFeed({ scenes = [], trailers = [], day = Math.floor(Date.now() / 86400000), max = 60 }) {
  const rnd = (() => { let h = (day * 2654435761) >>> 0 || 1; return () => { h ^= h << 13; h >>>= 0; h ^= h >>> 17; h ^= h << 5; h >>>= 0; return h / 4294967296; }; })();
  const tr = [...trailers];
  for (let i = tr.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [tr[i], tr[j]] = [tr[j], tr[i]]; }
  const out = [];
  // Primero lo que mandaron los amigos (es lo más personal); después tráileres, intercalando si hay más escenas.
  const sc = scenes.filter((s) => s.url);
  let i = 0, j = 0;
  while (out.length < max && (i < sc.length || j < tr.length)) {
    if (i < sc.length && (out.length % 3 !== 2 || j >= tr.length)) {
      const s = sc[i++];
      out.push({ kind: 'escena', id: s.id, itemId: s.itemId, title: s.title, sub: s.from ? `De ${s.from}${s.note ? ` · ${s.note}` : ''}` : (s.note || 'Tu escena'),
        url: s.url, start: 0, length: s.length, poster: s.poster });
    } else if (j < tr.length) {
      const t = tr[j++];
      out.push({ kind: 'trailer', id: t.id, itemId: t.id, title: t.title, sub: [t.year, (t.genres || []).slice(0, 2).join(', ')].filter(Boolean).join(' · ') || 'Tráiler',
        url: `/trailer/${t.id}`, start: 0, length: 45, poster: `/art/${t.id}` });
    }
  }
  return out;
}

module.exports = { Escenas, clipsFeed, MAX_LEN };
