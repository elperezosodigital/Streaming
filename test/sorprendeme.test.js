// Sorpréndeme: mezcla de canciones fuera de la biblioteca de la persona, de varios artistas, parecida a lo que escucha.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { surpriseMix } = require('../src/personal');

const hex = (n) => n.toString(16).padStart(16, '0');
function song(n, artist, genres) { return { id: hex(n), kind: 'audio', artist, folder: `${artist} / Disco`, genres }; }

test('no repite lo de su biblioteca, mezcla artistas y prefiere lo que escucha', () => {
  const audio = [];
  let n = 1;
  for (const a of ['Rock1', 'Rock2', 'Rock3', 'Rock4']) for (let i = 0; i < 10; i++) audio.push(song(n++, a, ['Rock']));
  for (const a of ['Salsa1', 'Salsa2', 'Salsa3', 'Salsa4']) for (let i = 0; i < 10; i++) audio.push(song(n++, a, ['Salsa']));
  const mine = { songs: [audio[0].id, audio[1].id], plays: { [audio[0].id]: { n: 15 }, [audio[11].id]: { n: 8 } } };
  let rockWins = 0;
  for (let round = 0; round < 30; round++) {
    const out = surpriseMix({ audio, mine, all: [], userId: 'u', size: 12 });
    assert.strictEqual(out.length, 12);
    assert.ok(!out.includes(audio[0].id) && !out.includes(audio[1].id), 'nada de su biblioteca');
    const byId = new Map(audio.map((s) => [s.id, s]));
    const artists = out.map((id) => byId.get(id).artist);
    const per = artists.reduce((m, a) => m.set(a, (m.get(a) || 0) + 1), new Map());
    assert.ok(per.size >= 4, 'varios artistas');
    assert.ok([...per.values()].every((c) => c <= 3), 'máximo 3 por artista');
    for (let i = 1; i < artists.length; i++) assert.notStrictEqual(artists[i], artists[i - 1], 'sin dos seguidas del mismo artista');
    if (artists.filter((a) => a.startsWith('Rock')).length > 6) rockWins++;
  }
  assert.ok(rockWins > 20, `lo que escucha sale más (${rockWins}/30)`);
});

test('sin historial igual arma una mezcla', () => {
  const audio = Array.from({ length: 20 }, (_, i) => song(i + 1, `A${i % 5}`, []));
  const out = surpriseMix({ audio, mine: { songs: [], plays: {} }, all: [], userId: 'u' });
  assert.strictEqual(out.length, 15);
});
