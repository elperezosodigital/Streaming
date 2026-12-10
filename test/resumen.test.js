// Resumen anual: minutos, artistas, racha, hora favorita, estilo y películas/series del año.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Escuchas, summary } = require('../src/resumen');

const song = (id, title, artist, album, extra = {}) => ({ id, kind: 'audio', title, artist, album, duration: 200, genres: ['Pop'], ...extra });

test('suma minutos, ordena artistas y álbumes, racha de días y hora favorita', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-resumen-'));
  const e = new Escuchas(dir);
  const a = song('aaaaaaaaaaaaaaaa', 'Uno', 'Malpaís', 'Uno'), b = song('bbbbbbbbbbbbbbbb', 'Dos', 'Malpaís', 'Uno'),
    c = song('cccccccccccccccc', 'Tres', 'Debi Nova', 'Soy', { genres: ['Latin'] });
  const items = new Map([a, b, c].map((i) => [i.id, i]));
  const at = (m, d, h) => new Date(2026, m - 1, d, h).getTime();
  e.song('u1', a, { at: at(3, 1, 8) });
  e.song('u1', a, { at: at(3, 2, 8) });
  e.song('u1', a, { at: at(3, 3, 7), seconds: 50 });
  e.song('u1', b, { at: at(3, 5, 8) });
  e.song('u1', c, { at: at(7, 10, 15), seconds: 9999 }); // no pasa de lo que dura
  e.song('u2', c, { at: at(7, 11, 15) });
  e.song('u1', a, { at: at(1, 1, 8) - 365 * 86400000 }); // otro año
  const r = summary({ escuchas: e, userId: 'u1', year: 2026, items, now: at(12, 10, 12) });
  assert.strictEqual(r.plays, 5);
  assert.strictEqual(r.minutes, Math.round((200 * 4 + 50) / 60));
  assert.strictEqual(r.topSongs[0].title, 'Uno');
  assert.deepStrictEqual(r.topArtists.map((x) => x.name), ['Malpaís', 'Debi Nova']);
  assert.deepStrictEqual(r.topAlbums.map((x) => [x.name, x.artist]), [['Uno', 'Malpaís'], ['Soy', 'Debi Nova']]);
  assert.strictEqual(r.streak, 3);
  assert.strictEqual(r.bestDay.date, '2026-03-01');
  assert.strictEqual(r.favoriteTime.part, 'mañana');
  assert.strictEqual(r.favoriteTime.hour, 8);
  assert.strictEqual(r.months[2], Math.round((200 * 3 + 50) / 60));
  assert.strictEqual(r.firstSong.title, 'Uno');
  assert.strictEqual(r.complete, false);
  assert.strictEqual(r.topGenres[0].name, 'Pop');
  assert.deepStrictEqual(r.house, { people: 2, listenedMoreThan: 1, topFan: true });
  assert.deepStrictEqual(e.years('u1'), [2026, 2025]);
  e.forget('u1');
  assert.deepStrictEqual(e.years('u1'), []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('películas y series terminadas en el año; lo escuchado antes del resumen se cuenta una vez', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-resumen-'));
  const e = new Escuchas(dir);
  const a = song('aaaaaaaaaaaaaaaa', 'Uno', 'X', 'Y');
  const m = { id: 'dddddddddddddddd', kind: 'video', title: 'Peli' };
  const ep1 = { id: 'eeeeeeeeeeeeeeee', kind: 'video', showId: 'ssssssssssss', showName: 'La serie' };
  const ep2 = { id: 'ffffffffffffffff', kind: 'video', showId: 'ssssssssssss', showName: 'La serie' };
  const items = new Map([a, m, ep1, ep2].map((i) => [i.id, i]));
  const when = new Date(2026, 5, 1, 13).getTime();
  e.seed('u1', { [a.id]: { n: 4, at: when } }, items);
  e.seed('u1', { [a.id]: { n: 4, at: when } }, items); // la segunda vez no suma
  const progress = { [m.id]: { finished: true, updatedAt: when }, [ep1.id]: { finished: true, updatedAt: when }, [ep2.id]: { t: 30, updatedAt: when } };
  const r = summary({ escuchas: e, userId: 'u1', year: 2026, items, progress });
  assert.strictEqual(r.plays, 4);
  assert.deepStrictEqual(r.video, { movies: 1, episodes: 1, topShow: { name: 'La serie', episodes: 2, showId: 'ssssssssssss' } });
  assert.strictEqual(r.style.id, 'puravida');
  fs.rmSync(dir, { recursive: true, force: true });
});
