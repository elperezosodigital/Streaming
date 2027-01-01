// Modo fiesta y karaoke en la tele (como Apple Music Sing y el modo fiesta de Music Assistant):
//   - La tele (la web en la tele o la Fire TV) abre la fiesta: muestra un código QR, la fila de la sala,
//     la letra y las reacciones, y toca la música (sin voz si el karaoke ya separó la canción).
//   - Los de la casa (con cuenta) se unen desde la app y agregan canciones, mandan emojis y pueden usar su
//     celular de micrófono. Con la app del Fire TV la voz va directa del celular a la tele por el Wi-Fi de la casa
//     (UDP, sin pasar por aquí): el servidor solo les da la dirección y una llave. Si no se pueden ver, o si la tele
//     es la página web, el celular manda su voz en pedacitos por HTTP.
//   - Los invitados sin cuenta escanean el QR y abren una página sencilla (/fiesta/<código>?k=<llave>): ven la
//     fila, buscan canciones por nombre y agregan hasta un límite por invitado. No ven el resto de la biblioteca.
// Se reutiliza Jams (jam.js): la sesión, su fila, quién la abrió, la espera de cambios y que sobreviva a un
// reinicio del servidor. Es una instancia aparte (data/fiesta.json), así no se mezcla con «Escuchar juntos».
'use strict';

const path = require('path');
const crypto = require('crypto');
const net = require('net');
const { Jams } = require('./jam');

const EMOJIS = ['👏', '❤️', '🔥', '😂', '🎉', '😮', '🙌', '🎤'];
const MAX_REACTIONS = 30;
const MAX_CHUNKS = 60;           // ~15 s de voz guardada en memoria (pedacitos de ~250 ms)
const MAX_CHUNK_BYTES = 64 * 1024;
const MIC_FORMAT = 'pcm16le;16000;1'; // 16 bits, 16 kHz, mono: lo que mandan las apps
// La tele solo anuncia direcciones de la red de la casa: el celular nunca manda la voz a otro lado.
const isLan = (h) => typeof h === 'string' && net.isIPv4(h) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/.test(h);
const isSong = (v) => typeof v === 'string' && /^[a-f0-9]{16}$/.test(v);
const clean = (s, n = 40) => String(s == null ? '' : s).replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const err = (m, status = 400) => Object.assign(new Error(m), { status });
const token = (n = 12) => crypto.randomBytes(n).toString('hex');

class Fiestas {
  // song(id): { id, title, artist } o null (lo da el server con la biblioteca). onAdd(id): p. ej. pedir el karaoke.
  constructor({ dataDir = null, now = () => Date.now(), song = () => null, onAdd = () => {} } = {}) {
    this.jams = new Jams({ now, file: dataDir ? path.join(dataDir, 'fiesta.json') : null });
    this.now = now;
    this.song = song;
    this.onAdd = onAdd;
    this.mics = new Map(); // code -> { seq, chunks: [{ seq, buf }], waiters: [] }
  }

  get(code) {
    const s = this.jams.sessions.get(String(code));
    if (!s || s.kind !== 'fiesta') throw err('Esa fiesta ya terminó', 404);
    return s;
  }

  // ---------- La tele abre la fiesta ----------
  create(user, { limit = 3 } = {}) {
    const old = this.mine(user.id);
    if (old && old.hostId === user.id) this.end(user, old.code);
    const v = this.jams.start(user, { queue: [], kind: 'music', playing: false });
    const s = this.jams.sessions.get(v.code);
    s.kind = 'fiesta';
    s.key = token(8);
    s.limit = Math.max(1, Math.min(20, Math.round(Number(limit) || 3)));
    s.guests = {};
    s.reactions = [];
    s.reactionSeq = 0;
    s.singer = null;
    s.addedBy = {};
    this.jams.bump(s, user);
    return this.view(s, user.id);
  }

  mine(userId) {
    this.jams.clean();
    for (const s of this.jams.sessions.values()) if (s.kind === 'fiesta' && s.members.some((m) => m.userId === userId)) return s;
    return null;
  }

  isMember(s, userId) { return s.members.some((m) => m.userId === userId); }
  isHost(s, userId) { return s.hostId === userId; }

  // Unirse con cuenta: hace falta la llave del QR o ser amigo de quien la abrió (lo revisa el server).
  join(user, code) {
    const s = this.get(code);
    if (!this.isMember(s, user.id)) s.members.push({ userId: user.id, name: user.name, joinedAt: this.now() });
    this.jams.bump(s, user);
    return this.view(s, user.id);
  }
  leave(user, code) {
    const s = this.jams.sessions.get(String(code));
    if (!s) return { ok: true };
    if (s.hostId === user.id) return this.end(user, code);
    s.members = s.members.filter((m) => m.userId !== user.id);
    if (s.singer && s.singer.id === user.id) s.singer = null;
    this.jams.bump(s, user);
    return { ok: true };
  }
  end(user, code) {
    const s = this.get(code);
    if (s.hostId !== user.id) throw err('Solo quien abrió la fiesta la puede terminar', 403);
    this.jams.end(s.code);
    const mic = this.mics.get(s.code);
    if (mic) { for (const w of mic.waiters) w(); this.mics.delete(s.code); }
    return { ok: true, ended: true };
  }

  // ---------- La fila de la sala ----------
  // Las canciones van al final, en el orden en que llegan. by: quién la pidió (nombre).
  addSong(s, id, by, guestId = null) {
    if (!isSong(id) || !this.song(id)) throw err('Esa canción no existe', 404);
    if (s.queue.length >= 300) throw err('La fila ya está llena');
    if (s.queue.slice(Math.max(0, s.index)).includes(id)) throw err('Esa canción ya está en la fila');
    if (guestId) {
      const g = s.guests[guestId];
      const pending = s.queue.map((q, i) => i).filter((i) => i >= s.index && s.addedBy[i] && s.addedBy[i].guest === guestId).length;
      if (pending >= s.limit) throw err(`Ya tienes ${s.limit} canciones en la fila. Cuando suene una, puedes pedir otra.`, 429);
      g.added = (g.added || 0) + 1;
    }
    s.queue.push(id);
    s.addedBy[s.queue.length - 1] = { name: by, ...(guestId ? { guest: guestId } : {}) };
    // Si la tele estaba esperando (ya sonó todo), esta es la que sigue.
    if (s.index >= s.queue.length) s.index = s.queue.length - 1;
    this.jams.bump(s, null);
    try { this.onAdd(id); } catch { /* el karaoke es opcional */ }
  }
  add(user, code, id) {
    const s = this.get(code);
    if (!this.isMember(s, user.id)) throw err('No estás en esta fiesta', 403);
    this.addSong(s, id, user.name);
    return this.view(s, user.id);
  }
  remove(user, code, index) {
    const s = this.get(code);
    const i = Number(index);
    if (!Number.isInteger(i) || i <= s.index || i >= s.queue.length) throw err('Esa canción ya no está en la fila', 404);
    const by = s.addedBy[i] || {};
    if (!this.isHost(s, user.id) && by.name !== user.name) throw err('Solo quien la pidió o quien abrió la fiesta la puede quitar', 403);
    s.queue.splice(i, 1);
    const moved = {};
    for (const [k, v] of Object.entries(s.addedBy)) { const n = Number(k); if (n < i) moved[n] = v; else if (n > i) moved[n - 1] = v; }
    s.addedBy = moved;
    this.jams.bump(s, user);
    return this.view(s, user.id);
  }
  // La tele dice qué pasa: siguiente canción, pausa, por dónde va.
  control(user, code, body = {}) {
    const s = this.get(code);
    if (!this.isHost(s, user.id)) throw err('Solo la tele que abrió la fiesta controla la música', 403);
    if (body.direct !== undefined) {
      // La app de la tele dice por dónde recibe la voz directa (null = ya no la recibe).
      const d = body.direct;
      const hosts = d && Array.isArray(d.hosts) ? d.hosts.filter(isLan).slice(0, 4) : [];
      const port = d ? Number(d.port) : 0;
      s.direct = hosts.length && Number.isInteger(port) && port > 1023 && port < 65536 ? { hosts, port } : null;
      this.jams.bump(s, user);
      return this.view(s, user.id);
    }
    if (body.next) {
      s.index = Math.min(s.index + 1, s.queue.length); // queue.length = no hay más: la tele espera
      s.position = 0;
      s.playing = s.index < s.queue.length;
      s.updatedAt = this.now();
      this.jams.bump(s, user);
    } else {
      this.jams.apply(s, user, { position: body.position, playing: body.playing });
    }
    return this.view(s, user.id);
  }

  // ---------- Reacciones ----------
  react(s, emoji, by) {
    if (!EMOJIS.includes(emoji)) throw err('Ese emoji no se puede mandar');
    s.reactionSeq = (s.reactionSeq || 0) + 1;
    s.reactions = [...(s.reactions || []), { n: s.reactionSeq, emoji, by, at: this.now() }].slice(-MAX_REACTIONS);
    this.jams.bump(s, null);
  }

  // ---------- Invitados sin cuenta ----------
  checkKey(s, key) {
    if (!key || typeof key !== 'string' || key.length !== s.key.length || !crypto.timingSafeEqual(Buffer.from(key), Buffer.from(s.key))) {
      throw err('Ese enlace de la fiesta no sirve. Escanea otra vez el código de la tele.', 403);
    }
  }
  guestJoin(code, key, name) {
    const s = this.get(code);
    this.checkKey(s, key);
    const n = clean(name, 30);
    if (!n) throw err('Escribe tu nombre');
    if (Object.keys(s.guests).length >= 60) throw err('La fiesta ya está llena', 429);
    const id = token(12);
    s.guests[id] = { name: n, joinedAt: this.now(), added: 0 };
    this.jams.bump(s, null);
    return { guest: id, name: n, ...this.guestView(s, id) };
  }
  guest(code, id) {
    const s = this.get(code);
    if (typeof id !== 'string' || !s.guests[id]) throw err('Vuelve a escanear el código de la tele', 403);
    return { s, g: s.guests[id] };
  }
  guestAdd(code, id, songId) {
    const { s, g } = this.guest(code, id);
    this.addSong(s, songId, g.name, id);
    return this.guestView(s, id);
  }
  guestReact(code, id, emoji) {
    const { s, g } = this.guest(code, id);
    this.react(s, emoji, g.name);
    return { ok: true };
  }
  // Lo que ve el invitado: la fila con nombres (sin nada más de la biblioteca), lo que suena y sus reacciones.
  guestView(s, guestId) {
    const pending = s.queue.map((q, i) => i).filter((i) => i >= s.index && s.addedBy[i] && s.addedBy[i].guest === guestId).length;
    return {
      code: s.code, version: s.version, ended: !!s.ended, host: s.hostName, limit: s.limit, mine: pending,
      current: s.index < s.queue.length ? this.songInfo(s, s.index) : null,
      next: s.queue.slice(s.index + 1).map((_, k) => this.songInfo(s, s.index + 1 + k)).slice(0, 30),
      reactions: (s.reactions || []).slice(-10), emojis: EMOJIS,
    };
  }
  songInfo(s, i) {
    const x = this.song(s.queue[i]) || {};
    const by = s.addedBy[i] || {};
    return { title: x.title || 'Canción', artist: x.artist || '', by: by.name || null };
  }

  // ---------- Micrófono desde el celular ----------
  // Una persona canta a la vez. La tele (quien abrió) le puede quitar el micrófono.
  // Con `key` (la que recibió al tomarlo) solo avisa que sigue cantando: no cambia nada para los demás.
  takeMic(user, code, on, key = null) {
    const s = this.get(code);
    if (!this.isMember(s, user.id)) throw err('No estás en esta fiesta', 403);
    if (key) {
      const mine = !!s.singer && s.singer.key === key;
      if (on) {
        if (!mine) throw err('Otra persona tomó el micrófono', 409);
        s.singer.at = this.now();
        return this.view(s, user.id);
      }
      if (!mine) return this.view(s, user.id); // ya canta otra persona: no se le quita
    }
    if (on) {
      if (s.singer && s.singer.id !== user.id && !this.isHost(s, user.id) && this.now() - (s.singer.at || 0) < 15000) {
        throw err(`${s.singer.name} está cantando. Espera a que suelte el micrófono.`, 409);
      }
      s.singer = { id: user.id, name: user.name, at: this.now(), key: token(8) };
    } else if (s.singer && (s.singer.id === user.id || this.isHost(s, user.id))) s.singer = null;
    this.jams.bump(s, user);
    return this.view(s, user.id);
  }
  // Un pedacito de voz (PCM de 16 bits, 16 kHz, mono).
  micChunk(user, code, buf) {
    const s = this.get(code);
    if (!s.singer || s.singer.id !== user.id) throw err('Primero toma el micrófono', 409);
    if (!buf || !buf.length || buf.length > MAX_CHUNK_BYTES || buf.length % 2) throw err('Pedazo de audio no válido');
    s.singer.at = this.now();
    const mic = this.mics.get(s.code) || { seq: 0, chunks: [], waiters: [] };
    mic.seq++;
    mic.chunks.push({ seq: mic.seq, buf });
    if (mic.chunks.length > MAX_CHUNKS) mic.chunks.splice(0, mic.chunks.length - MAX_CHUNKS);
    this.mics.set(s.code, mic);
    const w = mic.waiters; mic.waiters = [];
    for (const f of w) f();
    return { seq: mic.seq };
  }
  // La tele pide lo que llegó después de `after`. Si no hay nada nuevo, espera un poco (hasta `ms`).
  async micRead(user, code, after, ms = 4000) {
    const s = this.get(code);
    if (!this.isHost(s, user.id)) throw err('Solo la tele de la fiesta oye el micrófono', 403);
    const pick = () => {
      const mic = this.mics.get(s.code);
      if (!mic) return null;
      // Si la tele se quedó muy atrás (o es la primera vez), solo lo último: mejor saltar que atrasarse.
      let list = mic.chunks.filter((c) => c.seq > after);
      if (after <= 0 || list.length > 8) list = list.slice(-2);
      return list.length ? { seq: list[list.length - 1].seq, buf: Buffer.concat(list.map((c) => c.buf)) } : null;
    };
    const now = pick();
    if (now) return now;
    await new Promise((resolve) => {
      const mic = this.mics.get(s.code) || { seq: 0, chunks: [], waiters: [] };
      this.mics.set(s.code, mic);
      const t = setTimeout(resolve, ms);
      mic.waiters.push(() => { clearTimeout(t); resolve(); });
    });
    return pick();
  }

  // ---------- Lo que ven la tele y los de la casa ----------
  view(s, userId) {
    const base = this.jams.view(s);
    return {
      code: s.code, kind: 'fiesta', version: s.version, ended: !!s.ended, hostId: s.hostId, hostName: s.hostName,
      isHost: s.hostId === userId, key: s.hostId === userId ? s.key : undefined,
      members: base.members, guests: Object.values(s.guests || {}).map((g) => g.name),
      queue: s.queue, index: s.index, current: s.queue[s.index] || null, position: base.position, playing: s.playing,
      addedBy: Object.fromEntries(Object.entries(s.addedBy || {}).map(([k, v]) => [k, v.name])),
      limit: s.limit, reactions: (s.reactions || []).slice(-10), emojis: EMOJIS,
      singer: s.singer ? { id: s.singer.id, name: s.singer.name } : null, direct: s.direct || null,
      // La llave de la voz directa: solo para quien canta y para la tele.
      micKey: s.singer && (s.singer.id === userId || s.hostId === userId) ? s.singer.key : undefined, micFormat: MIC_FORMAT, serverTime: base.serverTime,
    };
  }
  // Espera un cambio (como Escuchar juntos) y devuelve la vista para esa persona o invitado.
  async wait(code, version, viewer) {
    const out = await this.jams.wait(code, version);
    if (out.ended) return { code: String(code), ended: true };
    const s = this.jams.sessions.get(String(code));
    if (!s) return { code: String(code), ended: true };
    return viewer.guest ? this.guestView(s, viewer.guest) : this.view(s, viewer.userId);
  }
}

module.exports = { Fiestas, EMOJIS, MIC_FORMAT };
