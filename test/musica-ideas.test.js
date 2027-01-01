// Ideas de música: volumen parejo por álbum, seguir en otro aparato, fijados/carpetas/posponer/excluir,
// aleatorio de álbumes, audiolibros (marcadores, meta diaria, descarga automática), resumen semanal/mensual y
// «un día como hoy», playlists inteligentes, fiesta con karaoke (QR, invitados, micrófono) y letras traducidas.
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { albumGainFor } = require('../src/audio');
const { Musica, albumShuffle, smartSongs, cleanSmart } = require('../src/musica');
const { Escuchas, periodSummary, onThisDay } = require('../src/resumen');
const { Escuchar } = require('../src/escuchar');
const { Personal } = require('../src/personal');
const { romanize, kanaToRomaji, hangulToRoman } = require('../src/romanizar');
const { Traducciones, looksSpanish } = require('../src/traducir');
const { Fiestas } = require('../src/fiesta');
const qr = require('../src/qr');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tv-musica-'));
const DAY = 86400000;

test('volumen parejo por álbum: promedio por energía, solo baja y espera a que todo el álbum esté medido', () => {
  assert.strictEqual(albumGainFor([{ lufs: -8, seconds: 200 }, { lufs: -8, seconds: 100 }]), -6);
  // Una canción suave no sube al álbum: manda la energía (la fuerte pesa más que el promedio simple, -13).
  assert.strictEqual(albumGainFor([{ lufs: -6, seconds: 180 }, { lufs: -20, seconds: 180 }]), -5.2);
  assert.strictEqual(albumGainFor([{ lufs: -20, seconds: 180 }]), 0, 'nunca sube');
  assert.strictEqual(albumGainFor([{ lufs: -8, seconds: 180 }, null]), null, 'falta analizar una');
  assert.strictEqual(albumGainFor([{ lufs: -8, seconds: 180 }, { lufs: null }]), -6, 'la dañada no cuenta');
});

test('seguir escuchando: la fila viaja de un aparato a otro y las anteriores quedan en el historial (10)', () => {
  let now = 1e12;
  const m = new Musica({ dataDir: tmp(), now: () => now });
  const ids = (n, c = 'a') => Array.from({ length: n }, (_, i) => c.repeat(15) + i.toString(16));
  assert.throws(() => m.saveQueue('u1', { ids: [] }), /vacía/);
  const c = m.saveQueue('u1', { deviceId: 'iphone-1', device: 'iPhone de Ana', ids: ids(5), index: 2, position: 61.7, playing: true });
  assert.deepStrictEqual([c.index, c.position, c.device], [2, 62, 'iPhone de Ana']);
  // Misma fila, otra canción: no entra al historial.
  m.saveQueue('u1', { deviceId: 'iphone-1', ids: ids(5), index: 3 });
  assert.strictEqual(m.history('u1').length, 0);
  for (let k = 0; k < 12; k++) { now += 1000; m.saveQueue('u1', { deviceId: 'web', ids: ids(3, 'bcdef0123456'[k]), index: 0 }); }
  assert.strictEqual(m.history('u1').length, 10, 'máximo 10');
  assert.strictEqual(m.history('u1')[0].ids[0], ids(3, '5')[0], 'la anterior va primero');
  const restored = m.restoreQueue('u1', 0, { deviceId: 'tele' });
  assert.strictEqual(restored.deviceId, 'tele');
  assert.strictEqual(m.history('u1').length, 10);
  // Filas enormes: se guarda un tramo alrededor de la que suena.
  const big = m.saveQueue('u2', { ids: ids(2000, 'c').map((x, i) => x.slice(0, 12) + i.toString(16).padStart(4, '0')), index: 1500 });
  assert.strictEqual(big.ids.length, 500);
  assert.strictEqual(big.ids[big.index].slice(12), (1500).toString(16).padStart(4, '0'));
});

test('fijados (máximo 6), carpetas (una playlist en una sola carpeta) y posponer 30 días', () => {
  let now = 1e12;
  const m = new Musica({ dataDir: tmp(), now: () => now });
  for (let i = 0; i < 6; i++) m.togglePin('u', { type: 'album', id: `a${i}`, name: `Álbum ${i}` });
  assert.throws(() => m.togglePin('u', { type: 'artista', id: 'x' }), /hasta 6/);
  assert.strictEqual(m.togglePin('u', { type: 'album', id: 'a0' }).length, 5, 'tocar otra vez lo quita');
  assert.strictEqual(m.setPins('u', [{ type: 'raro', id: 'x' }]).length, 0);
  let f = m.saveFolder('u', { name: 'Fiesta', playlists: ['aaaaaaaaaaaa', 'bbbbbbbbbbbb'] });
  const fiesta = f[0].id;
  f = m.saveFolder('u', { name: 'Trabajo', playlists: ['bbbbbbbbbbbb'] });
  assert.deepStrictEqual(f.find((x) => x.id === fiesta).playlists, ['aaaaaaaaaaaa'], 'se movió a la otra carpeta');
  assert.throws(() => m.saveFolder('u', { name: '' }), /nombre/);
  assert.strictEqual(m.deleteFolder('u', fiesta).length, 1);
  const song = '1'.repeat(16);
  m.snooze('u', song);
  assert.ok(m.snoozed('u').has(song));
  now += 31 * DAY;
  assert.ok(!m.snoozed('u').has(song), 'a los 30 días vuelve');
  m.snooze('u', song, 7);
  m.unsnooze('u', song);
  assert.strictEqual(m.snoozeList('u').length, 0);
});

const lib = [
  { id: 'a000000000000001', kind: 'audio', title: 'Uno', artist: 'Malpaís', album: 'Historias', track: 1, year: 2002, genres: ['Rock'], bpm: 120, camelot: '8A', key: 'La menor', mtime: 1e12 - 2 * DAY },
  { id: 'a000000000000002', kind: 'audio', title: 'Dos', artist: 'Malpaís', album: 'Historias', track: 2, year: 2002, genres: ['Rock'], bpm: 90, mtime: 1e12 - 100 * DAY },
  { id: 'a000000000000003', kind: 'audio', title: 'Tres', artist: 'Debi Nova', album: 'Soy', track: 1, year: 2010, genres: ['Pop'], bpm: 128, atmos: true, mtime: 1e12 - 1 * DAY },
  { id: 'a000000000000004', kind: 'audio', title: 'Cuatro', artist: 'Debi Nova', album: 'Soy', track: 2, year: 2010, genres: ['Pop'], mtime: 1e12 - 400 * DAY },
  { id: 'a000000000000005', kind: 'audio', title: 'Cinco', artist: 'Editus', album: 'Calypso', track: 1, year: 1995, genres: ['Instrumental'], mtime: 1e12 - 50 * DAY },
];

test('aleatorio de álbumes completos: cada álbum entero y en su orden', () => {
  let seed = 0.3;
  const ids = albumShuffle(lib, { rand: () => { seed = (seed * 9301 + 49297) % 233280 / 233280; return seed; } });
  assert.strictEqual(ids.length, 5);
  assert.ok(ids.indexOf('a000000000000001') + 1 === ids.indexOf('a000000000000002'), 'Historias en orden');
  assert.ok(ids.indexOf('a000000000000003') + 1 === ids.indexOf('a000000000000004'), 'Soy en orden');
  assert.deepStrictEqual(albumShuffle(lib, { onlyIds: new Set(['a000000000000005']) }), ['a000000000000005']);
});

test('playlists inteligentes: reglas, «cualquiera», orden y límite', () => {
  const now = 1e12;
  const mine = { plays: { a000000000000001: { n: 9, at: now - DAY }, a000000000000003: { n: 2, at: now - 90 * DAY } }, ratings: { a000000000000005: 2, a000000000000002: -1 } };
  const run = (b) => smartSongs({ id: 'x', ...cleanSmart({ name: 'P', ...b }) }, { audio: lib, mine, now, userId: 'u' });
  assert.deepStrictEqual(run({ rules: [{ field: 'genero', op: 'es', value: 'rock' }], sort: 'titulo' }), ['a000000000000002', 'a000000000000001']);
  assert.deepStrictEqual(run({ rules: [{ field: 'anio', op: 'entre', value: [2000, 2005] }, { field: 'bpm', op: 'mayor', value: 100 }] }), ['a000000000000001']);
  assert.deepStrictEqual(run({ rules: [{ field: 'agregado', op: 'ultimos_dias', value: 7 }], sort: 'recientes' }), ['a000000000000003', 'a000000000000001']);
  assert.deepStrictEqual(run({ rules: [{ field: 'escuchada', op: 'nunca' }], sort: 'titulo' }).length, 3);
  assert.deepStrictEqual(run({ rules: [{ field: 'escuchada', op: 'no_en_dias', value: 30 }, { field: 'artista', op: 'es', value: 'debi nova' }], sort: 'titulo' }), ['a000000000000004', 'a000000000000003']);
  assert.deepStrictEqual(run({ rules: [{ field: 'calificacion', op: 'me_encanta' }] }), ['a000000000000005']);
  assert.deepStrictEqual(run({ rules: [{ field: 'atmos', op: 'si' }, { field: 'tono', op: 'es', value: '8a' }], match: 'any', sort: 'titulo' }), ['a000000000000003', 'a000000000000001']);
  assert.deepStrictEqual(run({ rules: [{ field: 'artista', op: 'contiene', value: 'a' }], sort: 'mas_escuchadas', limit: 2 }), ['a000000000000001', 'a000000000000003']);
  const r1 = run({ rules: [{ field: 'anio', op: 'despues', value: 1990 }] });
  assert.deepStrictEqual(run({ rules: [{ field: 'anio', op: 'despues', value: 1990 }] }), r1, 'al azar: igual todo el día');
  assert.throws(() => cleanSmart({ name: 'Nada', rules: [{ field: 'inventado', op: 'es', value: 1 }] }), /al menos una regla/);
  assert.throws(() => cleanSmart({ rules: [{ field: 'atmos', op: 'si' }] }), /nombre/);
});

test('resumen de la semana y del mes, excluir una escucha y «un día como hoy»', () => {
  const e = new Escuchas(tmp());
  const items = new Map(lib.map((x) => [x.id, { ...x, duration: 200 }]));
  const at = (y, mo, d, h = 12) => new Date(y, mo - 1, d, h).getTime();
  // Miércoles 16 de diciembre de 2026.
  const now = at(2026, 12, 16);
  e.song('u', items.get('a000000000000001'), { at: at(2026, 12, 14) }); // lunes
  e.song('u', items.get('a000000000000001'), { at: at(2026, 12, 15) });
  e.song('u', items.get('a000000000000003'), { at: at(2026, 12, 16) });
  e.song('u', items.get('a000000000000005'), { at: at(2026, 12, 2) }); // otra semana, mismo mes
  e.song('u', items.get('a000000000000002'), { at: at(2025, 12, 16) }); // hace un año, este día
  e.song('u', items.get('a000000000000002'), { at: at(2024, 12, 16, 9) });
  const w = periodSummary({ escuchas: e, userId: 'u', kind: 'semana', items, now });
  assert.strictEqual(w.from, '2026-12-14');
  assert.strictEqual(w.to, '2026-12-20');
  assert.strictEqual(w.plays, 3);
  assert.strictEqual(w.topSongs[0].title, 'Uno');
  assert.strictEqual(w.topArtists[0].name, 'Malpaís');
  assert.strictEqual(w.days.length, 7);
  assert.match(w.title, /Semana del 14 de diciembre al 20 de diciembre/);
  const prev = periodSummary({ escuchas: e, userId: 'u', kind: 'semana', offset: 2, items, now });
  assert.strictEqual(prev.plays, 1);
  const mo = periodSummary({ escuchas: e, userId: 'u', kind: 'mes', items, now });
  assert.strictEqual(mo.plays, 4);
  assert.strictEqual(mo.title, 'Diciembre 2026');
  assert.strictEqual(mo.days.length, 31);
  // Excluir la última de «Tres»: ya no cuenta en la semana ni en el año.
  assert.ok(e.unsong('u', items.get('a000000000000003'), at(2026, 12, 16, 13)));
  assert.strictEqual(periodSummary({ escuchas: e, userId: 'u', kind: 'semana', items, now }).plays, 2);
  assert.strictEqual(e.year('u', 2026).s.a000000000000003, undefined);
  assert.strictEqual(e.unsong('u', items.get('a000000000000004'), now), false);
  // Un día como hoy: lo de años anteriores y los álbumes que cumplen años hoy.
  items.set('a000000000000004', { ...items.get('a000000000000004'), released: '2006-12-16' });
  const t = onThisDay({ escuchas: e, userId: 'u', items, now });
  assert.deepStrictEqual(t.years.map((y) => [y.year, y.ago, y.songs[0].title]), [[2025, 1, 'Dos'], [2024, 2, 'Dos']]);
  assert.deepStrictEqual(t.albums.map((a) => [a.album, a.years]), [['Soy', 20]]);
});

test('audiolibros: meta diaria con racha, marcadores con notas y capítulos', () => {
  const dir = tmp();
  let now = new Date(2026, 11, 10, 20).getTime();
  const personal = new Personal(dir);
  const e = new Escuchar({ dataDir: dir, personal, ffprobe: null, log() {}, now: () => now });
  const key = 'b:' + 'c'.repeat(12);
  assert.throws(() => e.setGoal('u', 9999), /600/);
  e.setGoal('u', 10);
  // Tres días seguidos escuchando 12 minutos cada día (avisos cada minuto).
  for (let d = 0; d < 3; d++) {
    let pos = 0;
    e.saveProgress('u', { key, pos, dur: 36000, track: 0 });
    for (let i = 0; i < 12; i++) { now += 60000; pos += 60; e.saveProgress('u', { key, pos, dur: 36000, track: 0 }); }
    if (d < 2) now += DAY - 12 * 60000;
  }
  let g = e.goal('u');
  assert.strictEqual(g.today, 12);
  assert.strictEqual(g.streak, 3);
  assert.strictEqual(g.week.filter((x) => x.done).length, 3);
  // Un salto para adelante (adelantar 1 hora) no cuenta como escuchado.
  now += 60000;
  e.saveProgress('u', { key, pos: 720 + 3600, dur: 36000, track: 0 });
  assert.strictEqual(e.goal('u').today, 12);
  // Al día siguiente sin escuchar todavía: la racha sigue viva.
  now += DAY;
  g = e.goal('u');
  assert.deepStrictEqual([g.today, g.streak, g.doneToday], [0, 3, false]);
  now += DAY;
  assert.strictEqual(e.goal('u').streak, 0, 'un día sin cumplir corta la racha');

  assert.throws(() => e.addBookmark('u', { key: 'x' }), /no válido/);
  const b = e.addBookmark('u', { key, t: 125.4, track: 3, note: 'Aquí aparece el coronel' });
  e.addBookmark('u', { key, t: 10, track: 1, note: '' });
  assert.deepStrictEqual(e.bookmarks('u', key).map((x) => x.track), [1, 3]);
  assert.strictEqual(e.editBookmark('u', b.id, { note: 'Otra nota' }).note, 'Otra nota');
  e.deleteBookmark('u', b.id);
  assert.strictEqual(e.bookmarks('u').length, 1);
  assert.ok(e.progress('u').progress[key], 'el progreso sigue guardado');
});

test('podcasts: el server baja solo el episodio más nuevo, guarda 2 y borra lo que nadie sigue', async () => {
  const dir = tmp();
  const personal = new Personal(dir);
  const rss = (eps) => `<rss><channel><title>P</title>${eps.map((n) => `<item><title>Ep ${n}</title><guid>g${n}</guid><pubDate>${new Date(2026, 0, n).toUTCString()}</pubDate><enclosure url="https://cdn.example.com/${n}.mp3" type="audio/mpeg"/></item>`).join('')}</channel></rss>`;
  let eps = [1, 2];
  const fetched = [];
  const fetchImpl = async (u) => {
    if (u.startsWith('https://feeds.example.com')) return { ok: true, status: 200, headers: { get: () => null }, text: async () => rss(eps) };
    fetched.push(u);
    const body = Buffer.from('audio-' + u);
    return { ok: true, status: 200, headers: { get: (k) => (k === 'content-length' ? String(body.length) : k === 'content-type' ? 'audio/mpeg' : null) }, arrayBuffer: async () => body };
  };
  const e = new Escuchar({ dataDir: dir, personal, ffprobe: null, log() {}, fetchImpl, lookup: async () => [{ address: '93.184.216.34' }] });
  const f = await e.subscribe('u1', 'https://feeds.example.com/rss');
  await e.autoDownload();
  assert.deepStrictEqual(fetched, ['https://cdn.example.com/2.mp3']);
  const newest = f.episodes[0].id;
  const local = e.localEpisode(f.id, newest);
  assert.ok(local && fs.readFileSync(local.file, 'utf8') === 'audio-https://cdn.example.com/2.mp3');
  assert.deepStrictEqual((await e.mine('u1'))[0].downloaded, [newest]);
  // Sale otro episodio: se baja ese y se quedan los 2 más nuevos.
  eps = [1, 2, 3];
  await e.refresh(f.id, true);
  await e.autoDownload();
  assert.strictEqual(fetched.length, 2);
  assert.strictEqual(e.downloaded(f.id).length, 2, 'Ep 3 y Ep 2');
  eps = [1, 2, 3, 4];
  await e.refresh(f.id, true);
  await e.autoDownload();
  const fresh = (await e.mine('u1'))[0];
  assert.deepStrictEqual(fresh.downloaded.sort(), fresh.episodes.slice(0, 2).map((x) => x.id).sort(), 'solo los 2 más nuevos');
  // Apagar la descarga automática: lo bajado se borra porque nadie más lo quiere.
  e.setAuto('u1', f.id, false);
  assert.strictEqual((await e.mine('u1'))[0].auto, false);
  await e.autoDownload();
  assert.deepStrictEqual(e.downloaded(f.id), []);
});

test('pronunciación: kana a romaji y hangul a letras latinas; lo demás queda igual', () => {
  assert.strictEqual(kanaToRomaji('ありがとう'), 'arigatou');
  assert.strictEqual(kanaToRomaji('ちょっと まって'), 'chotto matte');
  assert.strictEqual(kanaToRomaji('コーヒー'), 'koohii');
  assert.strictEqual(kanaToRomaji('ファイト'), 'faito');
  assert.strictEqual(hangulToRoman('사랑해요'), 'saranghaeyo');
  assert.strictEqual(hangulToRoman('한국어'), 'hangugeo');
  const r = romanize(['君の名は', 'Hello']);
  assert.deepStrictEqual([r.lang, r.lines[1], r.kanji], ['ja', 'Hello', true]);
  assert.strictEqual(romanize(['Pura vida']), null);
});

test('traducción: una sola vez por canción, al español o al inglés si ya está en español', async () => {
  const calls = [];
  const online = { lyricsTranslator: 'deepl', translateLines: async (texts, to) => { calls.push(to); return { ok: true, texts: texts.map((t) => `[${to}] ${t}`), from: 'en' }; } };
  const t = new Traducciones({ dataDir: tmp(), online });
  const item = { id: 'f'.repeat(16) };
  const ly = { synced: [{ t: 0, text: 'Hello my love' }, { t: 1, text: '' }, { t: 2, text: 'You and me' }] };
  const r = await t.translate(item, ly);
  assert.deepStrictEqual(r.lines, ['[es] Hello my love', '', '[es] You and me']);
  assert.strictEqual((await t.translate(item, ly)).cached, true);
  assert.strictEqual(calls.length, 1, 'la segunda vez sale del caché');
  assert.ok(looksSpanish(['Te quiero con todo mi corazón', 'y no me voy']));
  const es = await t.translate({ id: 'e'.repeat(16) }, { plain: 'Te quiero con todo mi corazón\ny no me voy de aquí' });
  assert.strictEqual(es.to, 'en');
  const bad = new Traducciones({ dataDir: tmp(), online: { translateLines: async () => ({ ok: false, error: 'Sin clave' }) } });
  await assert.rejects(bad.translate(item, ly), /Sin clave/);
});

test('código QR: tamaño, esquinas y PNG válido', () => {
  const m = qr.matrix('http://192.168.1.50:8080/fiesta/1234?k=0123456789abcdef');
  assert.strictEqual(m.length, 33, 'versión 4');
  for (const [x, y] of [[0, 0], [m.length - 7, 0], [0, m.length - 7]]) {
    assert.ok(m[y][x] && m[y + 6][x + 6] && m[y + 3][x + 3] && !m[y + 1][x + 1], 'buscador en la esquina');
  }
  assert.ok(m[m.length - 8][8], 'módulo oscuro fijo');
  assert.strictEqual(qr.png('hola').subarray(1, 4).toString(), 'PNG');
  assert.match(qr.svg('hola'), /^<svg/);
  assert.throws(() => qr.matrix('x'.repeat(400)), /muy largo/);
});

test('fiesta: QR con llave, invitados con límite, reacciones, fila y micrófono', async () => {
  const songs = { a000000000000001: 'Uno', a000000000000002: 'Dos', a000000000000003: 'Tres', a000000000000004: 'Cuatro' };
  const added = [];
  const f = new Fiestas({ song: (id) => (songs[id] ? { id, title: songs[id], artist: 'X' } : null), onAdd: (id) => added.push(id) });
  const tele = { id: 'tttttttttttt', name: 'Tele' };
  const ana = { id: 'aaaaaaaaaaaa', name: 'Ana' };
  const v = f.create(tele, { limit: 2 });
  assert.ok(v.isHost && v.key && v.current === null);
  assert.throws(() => f.guestJoin(v.code, 'mala', 'Pepe'), /no sirve/);
  const g = f.guestJoin(v.code, v.key, 'Pepe <b>');
  assert.strictEqual(g.name, 'Pepe b');
  f.guestAdd(v.code, g.guest, 'a000000000000001');
  assert.strictEqual(f.view(f.get(v.code), tele.id).current, 'a000000000000001', 'la primera suena de una vez');
  f.guestAdd(v.code, g.guest, 'a000000000000002');
  assert.throws(() => f.guestAdd(v.code, g.guest, 'a000000000000003'), /Ya tienes 2/);
  assert.throws(() => f.guestAdd(v.code, g.guest, 'a000000000000002'), /ya está/);
  assert.throws(() => f.guestAdd(v.code, 'otro', 'a000000000000003'), /escanear/);
  // El invitado solo ve nombres, no ids ni la biblioteca.
  const gv = f.guestView(f.get(v.code), g.guest);
  assert.deepStrictEqual([gv.current.title, gv.next[0].title, gv.mine], ['Uno', 'Dos', 2]);
  assert.ok(!JSON.stringify(gv).includes('a000000000000001'));
  // Sigue la siguiente: ya puede pedir otra.
  f.control(tele, v.code, { next: true });
  f.guestAdd(v.code, g.guest, 'a000000000000003');
  assert.deepStrictEqual(added, ['a000000000000001', 'a000000000000002', 'a000000000000003']);
  // Ana se une (con la llave), agrega, reacciona y canta.
  f.join(ana, v.code);
  f.add(ana, v.code, 'a000000000000004');
  assert.throws(() => f.control(ana, v.code, { next: true }), /Solo la tele/);
  f.react(f.get(v.code), '🔥', 'Ana');
  assert.throws(() => f.react(f.get(v.code), '💩', 'Ana'), /no se puede/);
  assert.strictEqual(f.view(f.get(v.code), ana.id).reactions[0].emoji, '🔥');
  assert.strictEqual(f.view(f.get(v.code), ana.id).key, undefined, 'la llave solo la ve la tele');
  assert.throws(() => f.micChunk(ana, v.code, Buffer.alloc(320)), /micrófono/);
  f.takeMic(ana, v.code, true);
  const waiting = f.micRead(tele, v.code, 0, 2000);
  f.micChunk(ana, v.code, Buffer.alloc(320, 1));
  const got = await waiting;
  assert.deepStrictEqual([got.seq, got.buf.length], [1, 320]);
  f.micChunk(ana, v.code, Buffer.alloc(320, 2));
  assert.strictEqual((await f.micRead(tele, v.code, 1)).buf[0], 2);
  assert.strictEqual(await f.micRead(tele, v.code, 2, 50), null, 'nada nuevo');
  await assert.rejects(f.micRead(ana, v.code, 0, 10), /Solo la tele/);
  assert.throws(() => f.micChunk(ana, v.code, Buffer.alloc(3)), /no válido/);
  // Quitar: solo quien la pidió o la tele.
  const q = f.view(f.get(v.code), tele.id).queue;
  assert.throws(() => f.remove(ana, v.code, q.indexOf('a000000000000003')), /Solo quien la pidió/);
  f.remove(ana, v.code, q.indexOf('a000000000000004'));
  assert.ok(!f.view(f.get(v.code), tele.id).queue.includes('a000000000000004'));
  // La tele cierra: se acabó para todos.
  assert.throws(() => f.end(ana, v.code), /Solo quien abrió/);
  f.end(tele, v.code);
  assert.throws(() => f.get(v.code), /terminó/);
});

test('fiesta: la voz directa a la tele (dirección de la casa, llave solo para quien canta y la tele)', () => {
  let now = 1e12;
  const f = new Fiestas({ now: () => now, song: () => null });
  const tele = { id: 'tttttttttttt', name: 'Tele' };
  const ana = { id: 'aaaaaaaaaaaa', name: 'Ana' };
  const beto = { id: 'bbbbbbbbbbbb', name: 'Beto' };
  const { code } = f.create(tele);
  f.join(ana, code); f.join(beto, code);
  assert.throws(() => f.control(ana, code, { direct: { hosts: ['192.168.1.9'], port: 5000 } }), /Solo la tele/);
  assert.strictEqual(f.control(tele, code, { direct: { hosts: ['8.8.8.8', 'casa.com'], port: 5000 } }).direct, null, 'nada de afuera');
  assert.strictEqual(f.control(tele, code, { direct: { hosts: ['192.168.1.9'], port: 80 } }).direct, null);
  f.control(tele, code, { direct: { hosts: ['192.168.1.9', '8.8.8.8'], port: 50123 } });
  const a = f.takeMic(ana, code, true);
  assert.deepStrictEqual(a.direct, { hosts: ['192.168.1.9'], port: 50123 });
  assert.match(a.micKey, /^[a-f0-9]{16}$/);
  const s = f.get(code);
  assert.strictEqual(f.view(s, tele.id).micKey, a.micKey, 'la tele la ocupa para reconocer la voz');
  assert.strictEqual(f.view(s, beto.id).micKey, undefined);
  // «Sigo cantando» no despierta a los demás y evita que otro le quite el micrófono.
  const version = s.version;
  now += 14000; f.takeMic(ana, code, true, a.micKey);
  assert.strictEqual(s.version, version);
  now += 14000;
  assert.throws(() => f.takeMic(beto, code, true), /está cantando/);
  now += 2000;
  const b = f.takeMic(beto, code, true);
  assert.notStrictEqual(b.micKey, a.micKey);
  assert.throws(() => f.takeMic(ana, code, true, a.micKey), /Otra persona/);
  f.takeMic(ana, code, false, a.micKey);
  assert.strictEqual(f.view(s, tele.id).singer.name, 'Beto', 'soltar tarde no le quita el micrófono a otro');
  assert.strictEqual(f.control(tele, code, { direct: null }).direct, null);
});

// ---------- Con el servidor de verdad ----------
let server; let base; let pub; let root; let fake; let deeplCalls = 0;
before(async () => {
  root = tmp();
  const album = path.join(root, 'Musica', 'Malpaís', 'Historias');
  fs.mkdirSync(album, { recursive: true });
  fs.writeFileSync(path.join(album, '01 Contigo.mp3'), Buffer.alloc(2048, 1));
  fs.writeFileSync(path.join(album, '01 Contigo.lrc'), '[00:01.00]You are my sunshine\n[00:03.00]My only sunshine\n');
  fs.writeFileSync(path.join(album, '02 Otra.mp3'), Buffer.alloc(2048, 2));
  // DeepL falso.
  fake = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => { b += c; });
    req.on('end', () => {
      deeplCalls++;
      const j = JSON.parse(b);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ translations: j.text.map((t) => ({ detected_source_language: 'EN', text: `ES: ${t}` })) }));
    });
  }).listen(0, '127.0.0.1');
  await new Promise((r) => fake.once('listening', r));
  const port = 5100 + Math.floor(Math.random() * 300);
  const pport = port + 400;
  base = `http://127.0.0.1:${port}`;
  pub = `http://127.0.0.1:${pport}`;
  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), PUBLIC_PORT: String(pport), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD: '',
      DATA_DIR: path.join(root, 'data'), FFMPEG_PATH: '/nonexistent/ffmpeg', FFPROBE_PATH: '/nonexistent/ffprobe',
      MUSIC_DIRS: path.join(root, 'Musica'), DEEPL_API_KEY: 'llave:fx', DEEPL_API_URL: `http://127.0.0.1:${fake.address().port}`, LISTAS_URL: '' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let out = '';
  await new Promise((resolve) => server.stdout.on('data', (d) => { out += d; if (out.includes('listo') && out.includes('Puerto público')) resolve(); }));
});
after(async () => {
  if (server.exitCode === null) { const exited = new Promise((r) => server.once('exit', r)); server.kill(); await exited; }
  fake.close();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const call = async (method, p, { token, body, at = base } = {}) => {
  const h = { 'Content-Type': 'application/json' };
  if (token) h.Authorization = `Bearer ${token}`;
  const r = await fetch(at + p, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let data = text;
  try { data = JSON.parse(text); } catch { /* texto */ }
  return { status: r.status, data, headers: r.headers };
};

test('servidor: fila en otro aparato, playlists inteligentes, letras, posponer y fiesta con invitados', async () => {
  const admin = (await call('POST', '/api/setup', { body: { name: 'Admin', pin: '246810' } })).data.token;
  await call('POST', '/api/admin/users', { token: admin, body: { name: 'Ana', pin: '1234' } });
  const ana = (await call('POST', '/api/login', { body: { name: 'Ana', pin: '1234' } })).data.token;
  let lib = (await call('GET', '/api/library', { token: admin })).data;
  for (let i = 0; i < 20 && lib.items.length < 2; i++) { await new Promise((r) => setTimeout(r, 200)); lib = (await call('GET', '/api/library', { token: admin })).data; }
  const songs = lib.items.filter((i) => i.kind === 'audio').sort((a, b) => a.title.localeCompare(b.title));
  assert.strictEqual(songs.length, 2);
  const [contigo, otra] = [songs.find((s) => /Contigo/.test(s.title)), songs.find((s) => /Otra/.test(s.title))];

  // Seguir escuchando: lo guarda el iPhone y la tele lo ve.
  await call('PUT', '/api/me/cola', { token: ana, body: { deviceId: 'iphone', device: 'iPhone de Ana', ids: [contigo.id, otra.id], index: 1, position: 33 } });
  let c = (await call('GET', '/api/me/cola?aparato=tele', { token: ana })).data;
  assert.deepStrictEqual([c.otroAparato, c.cola.device, c.cola.title, c.cola.position, c.cola.count], [true, 'iPhone de Ana', otra.title, 33, 2]);
  assert.strictEqual((await call('GET', '/api/me/cola?aparato=iphone', { token: ana })).data.otroAparato, false);
  await call('PUT', '/api/me/cola', { token: ana, body: { deviceId: 'tele', ids: [otra.id], index: 0 } });
  c = (await call('GET', '/api/me/cola', { token: ana })).data;
  assert.strictEqual(c.colas.length, 1);
  assert.strictEqual((await call('POST', '/api/me/cola/historial/0', { token: ana, body: { deviceId: 'web' } })).data.ids.length, 2);
  assert.strictEqual((await call('GET', '/api/me/cola', { token: admin })).data.cola, null, 'cada quien tiene la suya');

  // Aleatorio de álbumes, fijados y carpetas.
  assert.deepStrictEqual((await call('GET', '/api/me/albumes-aleatorio', { token: ana })).data.ids, [contigo.id, otra.id]);
  assert.strictEqual((await call('POST', '/api/me/fijados/alternar', { token: ana, body: { type: 'artista', id: 'Malpaís', name: 'Malpaís' } })).data.pins.length, 1);
  assert.strictEqual((await call('POST', '/api/me/carpetas', { token: ana, body: { name: 'Fiesta' } })).data.folders[0].name, 'Fiesta');

  // Posponer: no sale en el autoplay.
  await call('POST', `/api/me/pospuestas/${otra.id}`, { token: ana });
  const ap = (await call('GET', `/api/me/autoplay?seed=${contigo.id}&exclude=${contigo.id}`, { token: ana })).data.songs;
  assert.ok(!ap.includes(otra.id));
  assert.strictEqual((await call('GET', '/api/me/pospuestas', { token: ana })).data.songs[0].id, otra.id);

  // Excluir una escucha: se deshace lo que contó.
  await call('POST', `/api/played/${contigo.id}`, { token: ana, body: {} });
  assert.strictEqual((await call('POST', `/api/me/excluir/${contigo.id}`, { token: ana })).data.undone, true);
  const week = (await call('GET', '/api/me/resumen/periodo?tipo=semana', { token: ana })).data;
  assert.strictEqual(week.plays, 0);
  assert.ok((await call('GET', '/api/me/un-dia-como-hoy', { token: ana })).data.date);

  // Playlist inteligente: se calcula sola.
  const opts = (await call('GET', '/api/me/inteligentes/opciones', { token: ana })).data;
  assert.ok(opts.fields.some((f) => f.id === 'bpm') && opts.sorts.length);
  const sp = (await call('POST', '/api/me/inteligentes', { token: ana, body: { name: 'Malpaís', rules: [{ field: 'artista', op: 'contiene', value: 'malp' }], sort: 'titulo' } })).data;
  assert.strictEqual((await call('GET', `/api/me/inteligentes/${sp.id}`, { token: ana })).data.songs.length, 2);
  assert.strictEqual((await call('GET', '/api/me/inteligentes', { token: ana })).data.playlists[0].count, 2);
  assert.strictEqual((await call('POST', '/api/me/inteligentes/probar', { token: ana, body: { name: 'x', rules: [{ field: 'atmos', op: 'si' }] } })).data.count, 0);

  // Audiolibros: meta y marcadores.
  assert.strictEqual((await call('PUT', '/api/me/meta-escucha', { token: ana, body: { minutes: 20 } })).data.goal, 20);
  assert.ok((await call('POST', '/api/me/marcadores', { token: ana, body: { key: 'b:' + 'a'.repeat(12), t: 30, note: 'Ojo' } })).data.id);

  // Calificar canciones (no solo películas) desde «⋯» de Reproduciendo.
  assert.strictEqual((await call('PUT', `/api/me/ratings/${contigo.id}`, { token: ana, body: { value: 2 } })).status, 200);
  assert.strictEqual((await call('GET', '/api/me/ratings', { token: ana })).data[contigo.id], 2);
  // La letra avisa si hay con qué traducir (para no mostrar el botón de balde).
  assert.strictEqual((await call('GET', `/api/lyrics/${contigo.id}`, { token: ana })).data.canTranslate, true);

  // Letra traducida (DeepL falso), una sola vez; y pronunciación (no hay japonés ni coreano).
  const tr = (await call('GET', `/api/lyrics/${contigo.id}/traduccion`, { token: ana })).data;
  assert.deepStrictEqual(tr.lines, ['ES: You are my sunshine', 'ES: My only sunshine']);
  await call('GET', `/api/lyrics/${contigo.id}/traduccion`, { token: ana });
  assert.strictEqual(deeplCalls, 1);
  assert.strictEqual((await call('GET', `/api/lyrics/${contigo.id}/pronunciacion`, { token: ana })).data.found, false);
  assert.strictEqual((await call('GET', `/api/lyrics/${otra.id}/traduccion`, { token: ana })).status, 404);

  // Fiesta: la tele abre, el QR sale, un invitado sin cuenta pide una canción.
  const tele = admin;
  const f = (await call('POST', '/api/fiesta', { token: tele, body: { limit: 1 } })).data;
  assert.match(f.joinUrl, new RegExp(`/fiesta/${f.code}\\?k=${f.key}$`));
  const svg = await call('GET', `/api/fiesta/${f.code}/qr.svg`, { token: tele });
  assert.match(String(svg.data), /^<svg/);
  assert.strictEqual((await call('GET', `/api/fiesta/${f.code}/qr.svg`, { token: ana })).status, 404, 'quien no está en la fiesta no la ve');
  const page = await fetch(`${base}/fiesta/${f.code}?k=${f.key}`);
  assert.match(await page.text(), /<html/);
  assert.strictEqual((await call('POST', `/api/fiesta/${f.code}/invitado`, { body: { k: 'malamalamala1234', name: 'Pepe' } })).status, 403);
  // Por internet también (puerto público): el invitado entra y busca.
  const g = (await call('POST', `/api/fiesta/${f.code}/invitado`, { body: { k: f.key, name: 'Pepe' }, at: pub })).data;
  assert.ok(g.guest);
  const found = (await call('GET', `/api/fiesta/${f.code}/invitado/buscar?g=${g.guest}&q=conti`, { at: pub })).data.results;
  assert.deepStrictEqual(found.map((x) => x.id), [contigo.id]);
  assert.strictEqual((await call('POST', `/api/fiesta/${f.code}/invitado/cola`, { body: { g: g.guest, id: contigo.id } })).status, 200);
  assert.strictEqual((await call('POST', `/api/fiesta/${f.code}/invitado/cola`, { body: { g: g.guest, id: otra.id } })).status, 429, 'límite de 1');
  assert.strictEqual((await call('GET', `/api/fiesta/${f.code}/invitado?g=nadie`)).status, 403);
  // Ana se une con la llave, canta y la tele oye su voz.
  assert.strictEqual((await call('POST', `/api/fiesta/${f.code}/unirse`, { token: ana, body: { k: f.key } })).status, 200);
  await call('POST', `/api/fiesta/${f.code}/microfono`, { token: ana, body: { on: true } });
  const r = await fetch(`${base}/api/fiesta/${f.code}/mic`, { method: 'POST', headers: { Authorization: `Bearer ${ana}`, 'Content-Type': 'application/octet-stream' }, body: Buffer.alloc(640, 7) });
  assert.strictEqual(r.status, 200);
  const heard = await fetch(`${base}/api/fiesta/${f.code}/mic?despues=0`, { headers: { Authorization: `Bearer ${tele}` } });
  assert.strictEqual(heard.headers.get('x-seq'), '1');
  assert.strictEqual(Buffer.from(await heard.arrayBuffer()).length, 640);
  const state = (await call('GET', `/api/fiesta/${f.code}`, { token: ana })).data;
  assert.deepStrictEqual([state.current, state.singer.name, state.isHost], [contigo.id, 'Ana', false]);
  assert.strictEqual((await call('DELETE', `/api/fiesta/${f.code}`, { token: tele })).data.ended, true);

  // Por internet: lo de música sí; lo demás sigue cerrado.
  const pubTok = (await call('POST', '/api/login', { body: { name: 'Ana', pin: '1234' }, at: pub })).data.token;
  assert.strictEqual((await call('GET', '/api/me/cola', { token: pubTok, at: pub })).status, 200);
  assert.strictEqual((await call('GET', `/api/lyrics/${contigo.id}/traduccion`, { token: pubTok, at: pub })).status, 200);
  assert.strictEqual((await call('GET', '/api/admin/users', { token: pubTok, at: pub })).status, 404);
});
