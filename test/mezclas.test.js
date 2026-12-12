// Mezclas «Para ti» y autoplay (canciones parecidas al terminar la fila).
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { autoplay, forYou, similarity } = require('../src/mixes');

const hex = (n) => n.toString(16).padStart(16, '0');
function song(n, artist, genres, extra = {}) { return { id: hex(n), kind: 'audio', artist, folder: `${artist} / Disco`, genres, ...extra }; }
function lib() {
  const audio = [];
  let n = 1;
  for (const a of ['Rock1', 'Rock2', 'Rock3', 'Rock4']) for (let i = 0; i < 10; i++) audio.push(song(n++, a, ['Rock'], { year: 1990 + i, bpm: 120 }));
  for (const a of ['Salsa1', 'Salsa2', 'Salsa3', 'Salsa4']) for (let i = 0; i < 10; i++) audio.push(song(n++, a, ['Salsa'], { year: 2015, bpm: 95 }));
  return audio;
}

test('autoplay sigue con música parecida, sin repetir lo que ya sonó', () => {
  const audio = lib();
  const seeds = [audio[0].id, audio[1].id];
  const out = autoplay({ seeds, exclude: [audio[2].id], audio, size: 15 });
  assert.strictEqual(out.length, 15);
  const byId = new Map(audio.map((s) => [s.id, s]));
  assert.ok(!out.includes(audio[0].id) && !out.includes(audio[2].id));
  const rock = out.filter((id) => byId.get(id).genres[0] === 'Rock').length;
  assert.ok(rock >= 12, `casi todo rock (${rock})`);
  const per = out.reduce((m, id) => m.set(byId.get(id).artist, (m.get(byId.get(id).artist) || 0) + 1), new Map());
  assert.ok(per.size >= 4 && [...per.values()].every((c) => c <= 4), 'varios artistas');
});

test('autoplay sin canción conocida no inventa nada', () => {
  assert.deepStrictEqual(autoplay({ seeds: ['ffffffffffffffff'], audio: lib() }), []);
});

test('parecido: mismo artista y género suman más que algo distinto', () => {
  const a = song(1, 'X', ['Rock'], { bpm: 120, camelot: '8A' });
  assert.ok(similarity(a, song(2, 'X', ['Rock'], { bpm: 121, camelot: '9A' })) > similarity(a, song(3, 'Y', ['Salsa'], { bpm: 90, camelot: '2B' })));
});

test('Para ti: diarias por gusto, descubrimiento sin lo ya escuchado, olvidadas y en repetición', () => {
  const audio = lib();
  const now = Date.UTC(2026, 11, 12, 18);
  const plays = {};
  for (let i = 0; i < 12; i++) plays[audio[i].id] = { n: 5, at: now - 2 * 86400000 };
  for (const i of [20, 21, 22, 30, 31, 32, 40, 41, 42]) plays[audio[i].id] = { n: 4, at: now - 60 * 86400000 };
  const mine = { songs: [audio[0].id], plays };
  const mixes = forYou({ userId: 'u', audio, mine, now });
  const by = Object.fromEntries(mixes.map((m) => [m.id, m]));
  assert.ok(by['diaria-1'], 'hay mezcla diaria');
  assert.ok(by.descubrimiento, 'hay descubrimiento');
  assert.ok(by.descubrimiento.songs.every((id) => !plays[id] && id !== audio[0].id), 'descubrimiento: nada escuchado');
  assert.ok(by.repeticion.songs.every((id) => plays[id].at > now - 30 * 86400000));
  assert.ok(by.olvidadas.songs.every((id) => plays[id].at < now - 30 * 86400000));
  // El mismo día da la misma mezcla (en todos los aparatos).
  assert.deepStrictEqual(forYou({ userId: 'u', audio, mine, now: now + 3600000 })[0].songs, mixes[0].songs);
  for (const m of mixes) assert.ok(m.cover.length >= 1 && m.name);
});

test('Para ti sin historial: solo lo que se puede armar', () => {
  const mixes = forYou({ userId: 'u', audio: lib(), mine: { songs: [], plays: {} } });
  assert.ok(mixes.some((m) => m.id === 'descubrimiento'));
  assert.ok(!mixes.some((m) => m.id === 'repeticion'));
});
