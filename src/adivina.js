// Adivina la canción (como el juego de Music Assistant), con la música de la familia.
// Suena un pedacito de 10 segundos y hay 4 opciones. Se juega solo o en grupo con un código de 4 números:
// la tele (o la compu) muestra el juego y cada quien contesta desde su celular. Más rápido, más puntos.
//
// Rutas:
//   POST /api/adivina                     {modo: 'solo'|'grupo', rondas, de: 'familia'|'mia'} -> partida nueva
//   GET  /api/adivina/:code?v=N           -> estado (espera hasta 25 s a que cambie algo si v es la versión actual)
//   POST /api/adivina/:code/unirse        -> entrar a la partida
//   POST /api/adivina/:code/empezar       -> (quien la creó) primera ronda
//   POST /api/adivina/:code/responder     {ronda, opcion}
//   POST /api/adivina/:code/siguiente     -> (quien la creó) siguiente ronda o final
//   POST /api/adivina/:code/salir
//   GET  /api/adivina/:code/fragmento/:n  -> los 10 s de la ronda n, en MP3 (sin decir qué canción es)
'use strict';

const crypto = require('crypto');

const CLIP_S = 10;
const ROUND_MS = 20000; // 10 s de música y un ratito más para contestar
const IDLE_MS = 2 * 3600000;
const MAX_PLAYERS = 16;
const err = (status, message) => Object.assign(new Error(message), { status });
const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\(.*?\)|\[.*?\]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const artistOf = (it) => String(it.artist || it.albumArtist || '').trim();
const label = (it) => (artistOf(it) ? `${it.title} — ${artistOf(it)}` : it.title);

function shuffle(arr, rand) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

// Arma las rondas: una canción por ronda (sin repetir título) y 3 opciones falsas con otros títulos,
// de preferencia del mismo género (así no es tan fácil) y de otros artistas.
function buildRounds(songs, n, rand = Math.random) {
  const usable = songs.filter((s) => s && s.kind === 'audio' && s.title && (!s.duration || s.duration >= 25));
  const byTitle = new Map();
  for (const s of shuffle(usable, rand)) { const k = norm(s.title); if (k && !byTitle.has(k)) byTitle.set(k, s); }
  const pool = [...byTitle.values()];
  if (pool.length < 4) throw err(409, 'Hacen falta al menos 4 canciones distintas para jugar');
  const answers = pool.slice(0, Math.min(n, pool.length));
  return answers.map((song) => {
    const others = pool.filter((s) => s !== song && norm(s.title) !== norm(song.title));
    const g = new Set(song.genres || []);
    const scored = shuffle(others, rand).map((s) => ({ s, k: ((s.genres || []).some((x) => g.has(x)) ? 1 : 0) + (norm(artistOf(s)) !== norm(artistOf(song)) ? 0.5 : 0) + rand() * 0.8 }));
    scored.sort((a, b) => b.k - a.k);
    const options = shuffle([song, ...scored.slice(0, 3).map((x) => x.s)], rand);
    const dur = song.duration || 0;
    // Un pedazo del medio (ni el principio, que es muy fácil, ni el final).
    const start = dur > 40 ? Math.round(dur * (0.25 + rand() * 0.35)) : Math.max(0, Math.round(dur / 3));
    return { id: song.id, start: Math.min(start, Math.max(0, dur - CLIP_S - 1)), options: options.map((o) => o.id), labels: options.map(label), correct: options.indexOf(song) };
  });
}

// Puntos: 100 por acertar y hasta 50 más por rapidez.
function points(correct, ms) {
  if (!correct) return 0;
  return 100 + Math.round(50 * Math.max(0, 1 - ms / ROUND_MS));
}

class Adivina {
  constructor({ now = () => Date.now(), rand = Math.random } = {}) {
    this.now = now;
    this.rand = rand;
    this.games = new Map();
    this.waiters = new Map();
  }

  newCode() {
    for (let i = 0; i < 50; i++) {
      const c = String(crypto.randomInt(1000, 10000));
      if (!this.games.has(c)) return c;
    }
    throw err(503, 'No hay códigos libres');
  }

  clean() {
    const t = this.now();
    for (const [c, g] of this.games) if (t - g.touchedAt > IDLE_MS) { this.games.delete(c); clearTimeout(g.timer); }
  }

  create(user, { modo = 'grupo', rondas = 10, juega = false } = {}, songs = []) {
    this.clean();
    const n = Math.max(3, Math.min(20, Number(rondas) || 10));
    const code = this.newCode();
    const t = this.now();
    const g = {
      code, mode: modo === 'solo' ? 'solo' : 'grupo', hostId: user.id, hostName: user.name, createdAt: t, touchedAt: t, version: 0,
      rounds: buildRounds(songs, n, this.rand), round: -1, phase: 'lobby', roundAt: 0, timer: null,
      // En grupo, quien la crea suele ser la tele (muestra el juego y no contesta); puede unirse si quiere jugar.
      players: new Map(modo === 'solo' || juega ? [[user.id, { userId: user.id, name: user.name, score: 0, answers: {} }]] : []),
    };
    this.games.set(code, g);
    if (g.mode === 'solo') this.startGame(user, code);
    return this.view(g, user.id);
  }

  get(code) {
    const g = this.games.get(String(code));
    if (!g) throw err(404, 'Esa partida ya terminó');
    return g;
  }

  join(user, code) {
    const g = this.get(code);
    if (!g.players.has(user.id)) {
      if (g.mode === 'solo') throw err(409, 'Esa partida es de una sola persona');
      if (g.players.size >= MAX_PLAYERS) throw err(409, 'La partida está llena');
      g.players.set(user.id, { userId: user.id, name: user.name, score: 0, answers: {} });
    }
    this.bump(g);
    return this.view(g, user.id);
  }

  leave(user, code) {
    const g = this.games.get(String(code));
    if (!g) return { ok: true };
    if (g.hostId === user.id) { g.phase = 'final'; g.ended = true; this.bump(g); this.games.delete(g.code); clearTimeout(g.timer); return { ok: true, ended: true }; }
    g.players.delete(user.id);
    this.bump(g);
    return { ok: true };
  }

  host(user, g) { if (g.hostId !== user.id) throw err(403, 'Solo quien creó la partida la maneja'); }

  startGame(user, code) {
    const g = this.get(code);
    this.host(user, g);
    if (g.phase !== 'lobby') return this.view(g, user.id);
    this.openRound(g, 0);
    return this.view(g, user.id);
  }

  openRound(g, i) {
    g.round = i;
    g.phase = 'sonando';
    g.roundAt = this.now();
    clearTimeout(g.timer);
    // Se acaba el tiempo aunque no hayan contestado todos.
    g.timer = setTimeout(() => { if (g.round === i && g.phase === 'sonando') { this.closeRound(g); this.bump(g); } }, ROUND_MS);
    if (g.timer.unref) g.timer.unref();
    this.bump(g);
  }

  closeRound(g) {
    clearTimeout(g.timer);
    g.phase = g.round >= g.rounds.length - 1 ? 'final' : 'resultado';
  }

  answer(user, code, { ronda, opcion } = {}) {
    const g = this.get(code);
    const p = g.players.get(user.id);
    if (!p) throw err(403, 'No está en esta partida');
    if (g.phase !== 'sonando' || ronda !== g.round) throw err(409, 'Esa ronda ya se cerró');
    if (p.answers[g.round]) return this.view(g, user.id);
    const choice = Number(opcion);
    if (!Number.isInteger(choice) || choice < 0 || choice > 3) throw err(400, 'Opción no válida');
    const ms = Math.max(0, this.now() - g.roundAt);
    const ok = choice === g.rounds[g.round].correct;
    const pts = points(ok, ms);
    p.answers[g.round] = { choice, ms, points: pts, ok };
    p.score += pts;
    if ([...g.players.values()].every((x) => x.answers[g.round])) this.closeRound(g); // ya contestaron todos
    this.bump(g);
    return this.view(g, user.id);
  }

  next(user, code) {
    const g = this.get(code);
    this.host(user, g);
    if (g.phase === 'sonando') this.closeRound(g);
    else if (g.phase === 'resultado') this.openRound(g, g.round + 1);
    this.bump(g);
    return this.view(g, user.id);
  }

  bump(g) {
    g.version++;
    g.touchedAt = this.now();
    const list = this.waiters.get(g.code) || [];
    this.waiters.delete(g.code);
    for (const f of list) f();
  }

  // Lo que ven las pantallas. Mientras suena no se dice cuál es la buena (ni qué canción es).
  view(g, userId) {
    const r = g.rounds[g.round];
    const open = g.phase === 'resultado' || g.phase === 'final';
    const me = g.players.get(userId);
    const players = [...g.players.values()].map((p) => ({ userId: p.userId, name: p.name, score: p.score,
      answered: g.round >= 0 && !!p.answers[g.round], last: open && p.answers[g.round] ? p.answers[g.round] : null }))
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'es'));
    return {
      code: g.code, mode: g.mode, hostId: g.hostId, hostName: g.hostName, isHost: g.hostId === userId, version: g.version, ended: !!g.ended,
      phase: g.phase, round: g.round, rounds: g.rounds.length, clipSeconds: CLIP_S, roundMs: ROUND_MS,
      leftMs: g.phase === 'sonando' ? Math.max(0, ROUND_MS - (this.now() - g.roundAt)) : 0,
      options: r ? r.labels : [], correct: r && open ? r.correct : null, song: r && open ? r.id : null,
      clip: r ? `/api/adivina/${g.code}/fragmento/${g.round}` : null,
      mine: me && g.round >= 0 ? me.answers[g.round] || null : null, myScore: me ? me.score : 0, joined: !!me, players,
    };
  }

  // Espera a que cambie algo (o 25 s): así las pantallas se enteran al instante sin preguntar a cada rato.
  wait(user, code, version, ms = 25000) {
    const g = this.get(code);
    if (Number(version) !== g.version) return Promise.resolve(this.view(g, user.id));
    return new Promise((resolve) => {
      const done = () => { clearTimeout(timer); const cur = this.games.get(g.code); resolve(cur ? this.view(cur, user.id) : { code: g.code, ended: true }); };
      const timer = setTimeout(() => { this.waiters.set(g.code, (this.waiters.get(g.code) || []).filter((f) => f !== done)); done(); }, ms);
      const list = this.waiters.get(g.code) || [];
      list.push(done);
      this.waiters.set(g.code, list);
    });
  }

  // La canción y el segundo del fragmento (solo de rondas que ya empezaron: no se adelanta nada).
  clip(user, code, n) {
    const g = this.get(code);
    if (!g.players.has(user.id) && g.hostId !== user.id) throw err(403, 'No está en esta partida');
    if (!Number.isInteger(n) || n < 0 || n > g.round) throw err(404, 'Esa ronda todavía no empieza');
    const r = g.rounds[n];
    return { id: r.id, start: r.start, seconds: CLIP_S };
  }
}

// ---------- Rutas ----------
// deps: { sendJSON, readBody, songsFor(user, de) -> canciones, sendClip(item, start, seconds, req, res), itemOf(id) }
Adivina.prototype.route = async function route(req, res, url, user, deps) {
  const p = url.pathname;
  const m = req.method;
  if (!p.startsWith('/api/adivina')) return false;
  const { sendJSON, readBody } = deps;
  const body = async () => (m === 'POST' ? await readBody(req).catch(() => ({})) : {});
  try {
    if (p === '/api/adivina' && m === 'POST') {
      const b = await body();
      sendJSON(res, 201, this.create(user, { modo: b.modo, rondas: b.rondas, juega: !!b.juega }, deps.songsFor(user, b.de === 'mia' ? 'mia' : 'familia')));
      return true;
    }
    const x = /^\/api\/adivina\/(\d{4})(?:\/(unirse|empezar|responder|siguiente|salir|fragmento\/(\d{1,2})))?$/.exec(p);
    if (!x) return false;
    const [, code, act, n] = x;
    if (!act && m === 'GET') {
      const v = url.searchParams.get('v');
      sendJSON(res, 200, v == null ? this.view(this.get(code), user.id) : await this.wait(user, code, v));
      return true;
    }
    if (n != null && (m === 'GET' || m === 'HEAD')) {
      const c = this.clip(user, code, Number(n));
      const item = deps.itemOf(c.id);
      if (!item) throw err(404, 'Esa canción ya no está');
      await deps.sendClip(item, c.start, c.seconds, req, res);
      return true;
    }
    if (m !== 'POST') return false;
    const b = await body();
    const out = act === 'unirse' ? this.join(user, code) : act === 'empezar' ? this.startGame(user, code)
      : act === 'responder' ? this.answer(user, code, b) : act === 'siguiente' ? this.next(user, code) : this.leave(user, code);
    sendJSON(res, 200, out);
  } catch (e) { sendJSON(res, e.status || 500, { error: e.message }); }
  return true;
};

module.exports = { Adivina, buildRounds, points, CLIP_S, ROUND_MS };
