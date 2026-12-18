// Trivia en la tele con los celulares como controles (como los juegos de Netflix): la tele (web o Fire TV)
// abre un juego y muestra un código de 4 números; cada quien entra desde su celular (iPhone, Android o la web)
// con ese código y contesta. Las preguntas se arman con la biblioteca y los datos de TMDB ya guardados:
// año, director, reparto y sinopsis. Nada sale a internet.
// Igual que Escuchar juntos (src/jam.js): código de 4 números, el server guarda el estado y cada aparato lo
// sigue preguntando; el juego se cierra solo si nadie lo toca en un rato.
'use strict';

const crypto = require('crypto');

const QUESTION_MS = 20000; // tiempo para contestar
const REVEAL_MS = 6000; // tiempo mostrando la respuesta antes de pasar sola a la siguiente
const IDLE_MS = 2 * 3600000;
const MAX_PLAYERS = 12;
const KINDS = ['anio', 'director', 'reparto', 'sinopsis'];

function err(message, status = 400) { return Object.assign(new Error(message), { status }); }
const norm = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

function rng(seed) {
  let h = crypto.createHash('sha256').update(String(seed)).digest().readUInt32LE(0) || 1;
  return () => { h ^= h << 13; h >>>= 0; h ^= h >>> 17; h ^= h << 5; h >>>= 0; return h / 4294967296; };
}
function shuffle(a, rnd) { const b = [...a]; for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; }
const label = (t) => `${t.title || t.name}${t.year ? ` (${t.year})` : ''}`;

// La sinopsis sin el nombre de la película (si no, es muy fácil).
function hideTitle(plot, title) {
  let out = String(plot || '');
  for (const w of String(title || '').split(/[:\-–]/).map((x) => x.trim()).filter((x) => x.length >= 4)) {
    out = out.replace(new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '«…»');
  }
  return out.length > 320 ? `${out.slice(0, 317)}…` : out;
}

// Arma `count` preguntas de opción múltiple (4 opciones) con los títulos que hay.
function buildQuestions(titles, { count = 10, seed = Date.now(), kinds = KINDS } = {}) {
  const rnd = rng(seed);
  const pool = titles.filter((t) => t.title || t.name);
  const withYear = pool.filter((t) => t.year);
  const withDir = pool.filter((t) => t.director);
  const withCast = pool.filter((t) => Array.isArray(t.cast) && t.cast.length);
  const withPlot = pool.filter((t) => t.plot && t.plot.length > 40);
  const directors = [...new Set(withDir.map((t) => t.director))];
  const actors = [...new Set(withCast.flatMap((t) => t.cast.slice(0, 4)))];
  const make = {
    anio: (t) => {
      const opts = new Set([t.year]);
      for (const d of shuffle([-12, -8, -5, -3, -2, -1, 1, 2, 3, 5, 8], rnd)) { if (opts.size >= 4) break; const y = t.year + d; if (y > 1900 && y <= new Date().getFullYear() + 1) opts.add(y); }
      return opts.size === 4 ? { text: `¿En qué año salió «${t.title || t.name}»?`, answer: String(t.year), options: [...opts].map(String) } : null;
    },
    director: (t) => {
      const others = shuffle(directors.filter((d) => d !== t.director), rnd).slice(0, 3);
      return others.length === 3 ? { text: `¿Quién dirigió «${t.title}»?`, answer: t.director, options: [t.director, ...others] } : null;
    },
    reparto: (t) => {
      const cast = new Set(t.cast.map(norm));
      const real = t.cast[Math.floor(rnd() * Math.min(3, t.cast.length))];
      const others = shuffle(actors.filter((a) => !cast.has(norm(a))), rnd).slice(0, 3);
      return others.length === 3 ? { text: `¿Quién actúa en «${t.title || t.name}»?`, answer: real, options: [real, ...others] } : null;
    },
    sinopsis: (t) => {
      const others = shuffle(pool.filter((x) => x.id !== t.id), rnd).slice(0, 3).map(label);
      return others.length === 3 ? { text: 'Esta sinopsis, ¿de cuál es?', detail: hideTitle(t.plot, t.title || t.name), answer: label(t), options: [label(t), ...others] } : null;
    },
  };
  const sources = { anio: withYear, director: withDir, reparto: withCast, sinopsis: withPlot };
  const out = [];
  const used = new Set();
  for (let tries = 0; out.length < count && tries < count * 20; tries++) {
    const kind = kinds[Math.floor(rnd() * kinds.length)];
    const src = sources[kind];
    if (!src || !src.length) continue;
    const t = src[Math.floor(rnd() * src.length)];
    if (used.has(`${kind}:${t.id}`)) continue;
    const q = make[kind](t);
    if (!q || new Set(q.options).size !== 4) continue;
    used.add(`${kind}:${t.id}`);
    out.push({ kind, itemId: t.id, ...q, options: shuffle(q.options, rnd) });
  }
  return out;
}

class Trivia {
  constructor({ now = () => Date.now() } = {}) {
    this.now = now;
    this.games = new Map();
  }

  clean() { const t = this.now(); for (const [c, g] of this.games) if (t - g.touchedAt > IDLE_MS) this.games.delete(c); }

  newCode() {
    for (let i = 0; i < 50; i++) { const c = String(crypto.randomInt(1000, 10000)); if (!this.games.has(c)) return c; }
    throw err('No hay códigos libres', 503);
  }

  // La tele abre el juego. titles: lo que la persona de la tele puede ver.
  create(host, titles, { count = 10, seed } = {}) {
    this.clean();
    const n = Math.min(20, Math.max(3, Number(count) || 10));
    const questions = buildQuestions(titles, { count: n, seed: seed ?? `${host.id}:${this.now()}` });
    if (questions.length < 3) throw err('Hacen falta más películas con datos de internet (año, director, reparto) para armar la trivia', 409);
    const code = this.newCode();
    const t = this.now();
    const g = { code, hostId: host.id, hostName: host.name, createdAt: t, touchedAt: t, version: 1,
      state: 'espera', index: -1, questions, startedAt: 0, revealAt: 0, players: [] };
    this.games.set(code, g);
    return this.view(g, host.id);
  }

  get(code) {
    const g = this.games.get(String(code));
    if (!g) throw err('Ese juego ya terminó', 404);
    return g;
  }

  // El juego avanza solo con el tiempo: se revisa cada vez que alguien pregunta.
  tick(g) {
    const t = this.now();
    if (g.state === 'pregunta') {
      const all = g.players.length && g.players.every((p) => p.answers[g.index] != null);
      if (all || t - g.startedAt >= QUESTION_MS) { g.state = 'respuesta'; g.revealAt = t; g.version++; }
    } else if (g.state === 'respuesta' && t - g.revealAt >= REVEAL_MS) {
      this.advance(g);
    }
  }

  advance(g) {
    if (g.index + 1 >= g.questions.length) { g.state = 'fin'; }
    else { g.index++; g.state = 'pregunta'; g.startedAt = this.now(); }
    g.version++;
  }

  join(user, code) {
    const g = this.get(code);
    if (!g.players.some((p) => p.userId === user.id)) {
      if (g.players.length >= MAX_PLAYERS) throw err('El juego ya está lleno', 409);
      g.players.push({ userId: user.id, name: user.name, score: 0, answers: [], joinedAt: this.now() });
      g.version++;
    }
    g.touchedAt = this.now();
    return this.view(g, user.id);
  }

  leave(user, code) {
    const g = this.get(code);
    g.players = g.players.filter((p) => p.userId !== user.id);
    g.version++;
    if (user.id === g.hostId) this.games.delete(g.code);
  }

  // Solo la tele (quien abrió el juego) empieza, pasa a la siguiente o vuelve a jugar.
  control(user, code, action) {
    const g = this.get(code);
    if (user.id !== g.hostId) throw err('Solo la tele que abrió el juego puede hacer eso', 403);
    this.tick(g);
    if (action === 'empezar' && g.state === 'espera') {
      if (!g.players.length) throw err('Todavía no hay nadie: entren con el código desde el celular', 409);
      this.advance(g);
    } else if (action === 'siguiente' && (g.state === 'respuesta' || g.state === 'pregunta')) {
      if (g.state === 'pregunta') { g.state = 'respuesta'; g.revealAt = this.now(); g.version++; } else this.advance(g);
    } else if (action === 'otra' && g.state === 'fin') {
      g.questions = shuffle(g.questions, rng(this.now()));
      g.players.forEach((p) => { p.score = 0; p.answers = []; });
      g.index = -1; g.state = 'espera'; g.version++;
    }
    g.touchedAt = this.now();
    return this.view(g, user.id);
  }

  answer(user, code, { q, choice }) {
    const g = this.get(code);
    this.tick(g);
    const p = g.players.find((x) => x.userId === user.id);
    if (!p) throw err('Primero entre al juego con el código', 403);
    if (g.state !== 'pregunta' || Number(q) !== g.index) throw err('Esa pregunta ya se cerró', 409);
    if (p.answers[g.index] != null) return this.view(g, user.id);
    const qq = g.questions[g.index];
    const i = Number(choice);
    if (!Number.isInteger(i) || i < 0 || i >= qq.options.length) throw err('Respuesta no válida');
    const ok = qq.options[i] === qq.answer;
    // Más puntos por contestar rápido: 500 por acertar y hasta 500 más según la rapidez.
    const left = Math.max(0, QUESTION_MS - (this.now() - g.startedAt));
    const pts = ok ? 500 + Math.round(500 * left / QUESTION_MS) : 0;
    p.answers[g.index] = { choice: i, ok, pts };
    p.score += pts;
    g.version++;
    g.touchedAt = this.now();
    this.tick(g);
    return this.view(g, user.id);
  }

  // Lo que ve cada aparato. La respuesta correcta solo sale cuando se cierra la pregunta.
  view(g, userId) {
    this.tick(g);
    const q = g.index >= 0 && g.state !== 'espera' && g.state !== 'fin' ? g.questions[g.index] : null;
    const reveal = g.state === 'respuesta';
    const me = g.players.find((p) => p.userId === userId);
    const now = this.now();
    return {
      code: g.code, state: g.state, version: g.version, isHost: userId === g.hostId, hostName: g.hostName,
      index: g.index, total: g.questions.length,
      question: q ? { text: q.text, detail: q.detail || null, options: q.options, itemId: q.itemId, kind: q.kind,
        answer: reveal ? q.options.indexOf(q.answer) : null,
        endsAt: g.state === 'pregunta' ? g.startedAt + QUESTION_MS : null } : null,
      timeLeft: g.state === 'pregunta' ? Math.max(0, Math.ceil((g.startedAt + QUESTION_MS - now) / 1000)) : null,
      players: [...g.players].sort((a, b) => b.score - a.score).map((p) => ({ name: p.name, score: p.score, me: p.userId === userId,
        answered: g.index >= 0 && p.answers[g.index] != null,
        ok: reveal && p.answers[g.index] ? p.answers[g.index].ok : null })),
      me: me ? { joined: true, score: me.score, answered: g.index >= 0 && me.answers[g.index] != null ? me.answers[g.index].choice : null } : { joined: false },
    };
  }
}

module.exports = { Trivia, buildQuestions, hideTitle, QUESTION_MS, REVEAL_MS };
