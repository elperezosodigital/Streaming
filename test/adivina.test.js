// Adivina la canción: rondas con 4 opciones, solo o en grupo, puntos por acertar y por rapidez.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { Adivina, buildRounds, points, ROUND_MS } = require('../src/adivina');
const { seeded } = require('../src/mixes');

const song = (n, extra = {}) => ({ id: String(n).padStart(16, '0'), kind: 'audio', title: `Canción ${n}`, artist: `Artista ${n % 3}`, duration: 200, genres: [n % 2 ? 'Rock' : 'Pop'], ...extra });
const songs = Array.from({ length: 12 }, (_, i) => song(i + 1));

test('rondas: sin títulos repetidos, 4 opciones distintas, la buena entre ellas y un pedazo del medio', () => {
  const rounds = buildRounds([...songs, song(99, { title: 'Canción 1 (En vivo)' })], 8, seeded('x'));
  assert.equal(rounds.length, 8);
  assert.equal(new Set(rounds.map((r) => r.id)).size, 8);
  for (const r of rounds) {
    assert.equal(r.options.length, 4);
    assert.equal(new Set(r.labels).size, 4);
    assert.equal(r.options[r.correct], r.id);
    assert.ok(r.start >= 50 && r.start <= 189, `inicio ${r.start}`);
  }
  assert.throws(() => buildRounds(songs.slice(0, 3), 5), /al menos 4/);
});

test('puntos: 100 por acertar y hasta 50 por rapidez', () => {
  assert.equal(points(false, 10), 0);
  assert.equal(points(true, 0), 150);
  assert.equal(points(true, ROUND_MS), 100);
});

test('partida en grupo: unirse, contestar, no se sopla la respuesta, siguiente y final', async () => {
  let now = 1e12;
  const g = new Adivina({ now: () => now, rand: seeded('juego') });
  const tele = { id: 'aaaaaaaaaaaa', name: 'Tele' };
  const ana = { id: 'bbbbbbbbbbbb', name: 'Ana' };
  const beto = { id: 'cccccccccccc', name: 'Beto' };
  const v0 = g.create(tele, { modo: 'grupo', rondas: 3 }, songs);
  assert.match(v0.code, /^\d{4}$/);
  assert.equal(v0.phase, 'lobby');
  g.join(ana, v0.code);
  g.join(beto, v0.code);
  assert.throws(() => g.startGame(ana, v0.code), /Solo quien/);
  assert.throws(() => g.clip(ana, v0.code, 0), /todavía no empieza/);

  // Quien espera cambios se entera al empezar.
  const waiting = g.wait(ana, v0.code, g.view(g.get(v0.code), ana.id).version);
  let v = g.startGame(tele, v0.code);
  assert.equal((await waiting).phase, 'sonando');
  assert.equal(v.correct, null, 'mientras suena no se dice cuál es');
  assert.equal(v.song, null);
  assert.equal(v.options.length, 4);
  const real = g.get(v0.code).rounds[0];
  assert.deepEqual(g.clip(ana, v0.code, 0), { id: real.id, start: real.start, seconds: 10 });
  assert.throws(() => g.clip(ana, v0.code, 1), /todavía no empieza/, 'no se puede adelantar la próxima');

  now += 2000;
  v = g.answer(ana, v0.code, { ronda: 0, opcion: real.correct });
  assert.equal(v.mine.ok, true);
  assert.equal(v.phase, 'sonando', 'falta Beto (la tele no juega)');
  assert.equal(g.view(g.get(v0.code), tele.id).players.length, 2);
  now += 8000;
  assert.throws(() => g.answer({ id: 'dddddddddddd', name: 'X' }, v0.code, { ronda: 0, opcion: 0 }), /No está/);
  g.answer(beto, v0.code, { ronda: 0, opcion: (real.correct + 1) % 4 });
  v = g.view(g.get(v0.code), tele.id); // contestaron todos: se cierra sola
  assert.equal(v.phase, 'resultado');
  assert.equal(v.correct, real.correct);
  assert.equal(v.song, real.id);
  assert.equal(v.players[0].name, 'Ana');
  assert.ok(v.players[0].score > 140);
  assert.equal(v.players.find((p) => p.name === 'Beto').score, 0);
  assert.throws(() => g.answer(beto, v0.code, { ronda: 0, opcion: real.correct }), /se cerró/);

  g.next(tele, v0.code); g.next(tele, v0.code); g.next(tele, v0.code);
  v = g.next(tele, v0.code); g.next(tele, v0.code);
  v = g.view(g.get(v0.code), tele.id);
  assert.equal(v.round, 2);
  assert.equal(v.phase, 'final');
  assert.equal(g.leave(tele, v0.code).ended, true);
  assert.throws(() => g.get(v0.code), /terminó/);
});

test('partida sola: empieza de una y pasa a resultado al contestar', () => {
  const g = new Adivina({ rand: seeded('solo') });
  const ana = { id: 'bbbbbbbbbbbb', name: 'Ana' };
  const v = g.create(ana, { modo: 'solo', rondas: 3 }, songs);
  assert.equal(v.phase, 'sonando');
  assert.throws(() => g.join({ id: 'cccccccccccc', name: 'B' }, v.code), /una sola persona/);
  const r = g.answer(ana, v.code, { ronda: 0, opcion: 0 });
  assert.equal(r.phase, 'resultado');
  clearTimeout(g.get(v.code).timer);
});
