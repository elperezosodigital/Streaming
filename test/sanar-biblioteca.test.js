// Canciones de «Mi biblioteca» y de las playlists que cambiaron de nombre o de carpeta no se pierden.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Personal } = require('../src/personal');
const { SanarBiblioteca } = require('../src/sanar-biblioteca');

const song = (id, title, extra = {}) => ({ id, kind: 'audio', title, artist: 'Debi Nova', album: 'Soy', track: 1, disc: 1, ...extra });
const lib = (items) => ({ items: new Map(items.map((it) => [it.id, it])) });

test('un id viejo pasa al id nuevo en la biblioteca, las playlists y las escuchas', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-sanar-'));
  const personal = new Personal(dir);
  const tags = new Map();
  const meta = { tags: { get: (id) => tags.get(id) } };
  const sanar = new SanarBiblioteca({ dataDir: dir, personal, meta });

  // Antes: dos canciones agregadas, en una playlist y escuchadas.
  personal.changeSongs('u1', { add: ['aaaaaaaaaaaaaaa1', 'aaaaaaaaaaaaaaa2'] });
  personal.createPlaylist('u1', { name: 'Fiesta', songs: ['aaaaaaaaaaaaaaa1'] }, 'p1');
  personal.played('u1', 'aaaaaaaaaaaaaaa1');
  sanar.run(lib([song('aaaaaaaaaaaaaaa1', 'Drummer Boy', { track: 3 }), song('aaaaaaaaaaaaaaa2', 'Emergencia', { track: 5 })]));
  assert.deepStrictEqual(sanar.store.get('aaaaaaaaaaaaaaa1'), ['debi nova', 'soy', 'drummer boy', 1, 3]);

  // Se ordenó la música: los archivos cambiaron de nombre (ids nuevos) y apareció otra canción.
  const fixed = sanar.run(lib([song('bbbbbbbbbbbbbbb1', 'Drummer Boy', { track: 3 }), song('bbbbbbbbbbbbbbb2', 'Emergencia', { track: 5 }),
    song('bbbbbbbbbbbbbbb3', 'Otra', { track: 7 })]));
  assert.strictEqual(fixed, 2);
  const d = personal.of('u1');
  assert.deepStrictEqual(d.songs, ['bbbbbbbbbbbbbbb1', 'bbbbbbbbbbbbbbb2']);
  assert.deepStrictEqual(d.playlists[0].songs, ['bbbbbbbbbbbbbbb1']);
  assert.strictEqual(d.plays.bbbbbbbbbbbbbbb1.n, 1);
  assert.strictEqual(d.plays.aaaaaaaaaaaaaaa1, undefined);
  // Las huellas viejas se olvidan; quedan las de hoy.
  assert.strictEqual(sanar.store.get('aaaaaaaaaaaaaaa1'), undefined);
  assert.ok(sanar.store.get('bbbbbbbbbbbbbbb1'));
});

test('lo que se perdió antes se recupera con las etiquetas del caché', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-sanar-'));
  const personal = new Personal(dir);
  const tags = new Map([['ccccccccccccccc1', { tags: { title: 'Púrpura', artist: 'Malpaís', album: 'Historias', track: 2 } }]]);
  const sanar = new SanarBiblioteca({ dataDir: dir, personal, meta: { tags: { get: (id) => tags.get(id) } } });
  personal.changeSongs('u1', { add: ['ccccccccccccccc1', 'ccccccccccccccc9'] });
  sanar.run(lib([song('ddddddddddddddd1', 'Purpura', { artist: 'Malpais', album: 'Historias', track: 2 })]));
  // La que no tiene datos se queda como estaba (puede ser un disco desconectado).
  assert.deepStrictEqual(personal.of('u1').songs, ['ddddddddddddddd1', 'ccccccccccccccc9']);
});

test('si dos canciones distintas se parecen, no se adivina', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-sanar-'));
  const personal = new Personal(dir);
  const tags = new Map([['eeeeeeeeeeeeeee1', { tags: { title: 'Intro', artist: 'X' } }]]);
  const sanar = new SanarBiblioteca({ dataDir: dir, personal, meta: { tags: { get: (id) => tags.get(id) } } });
  personal.changeSongs('u1', { add: ['eeeeeeeeeeeeeee1'] });
  sanar.run(lib([song('fffffffffffffff1', 'Intro', { artist: 'X', album: 'A' }), song('fffffffffffffff2', 'Intro', { artist: 'X', album: 'B' })]));
  assert.deepStrictEqual(personal.of('u1').songs, ['eeeeeeeeeeeeeee1']);
});
