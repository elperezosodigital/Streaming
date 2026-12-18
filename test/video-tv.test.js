// Video y TV en vivo (ideas 8 a 19): guía XMLTV, canales 24/7, filas de temporada, escenas, modo cine,
// trivia, grabar TV, Trakt/Letterboxd y el realce de diálogos. Pruebas de cada módulo (sin el servidor).
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const zlib = require('node:zlib');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { Guia, parseXmltv, xmltvTime } = require('../src/guia');
const { Canales, choices, ANCHOR } = require('../src/canales');
const { Filas, easter, activeSeasons, seasonTitles, SEASONS } = require('../src/filas');
const { Escenas, clipsFeed } = require('../src/escenas');
const { cinemaTrailers } = require('../src/cine');
const { Trivia, buildQuestions, hideTitle } = require('../src/trivia');
const { Grabador, crStamp } = require('../src/grabar');
const { Trakt, letterboxdCsv } = require('../src/trakt');
const { Tv } = require('../src/tv');
const { buildArgs, voiceFilter, probe } = require('../src/transcode');
const { buildHlsArgs } = require('../src/hls');
const { videoPrefs } = require('../src/users');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tv-videob-'));
let hasFfmpeg = true;
try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); } catch { hasFfmpeg = false; }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function serve(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer(handler);
    srv.listen(0, '127.0.0.1', () => resolve({ srv, base: `http://127.0.0.1:${srv.address().port}` }));
  });
}

// ---------- 8. Guía de programación ----------
const XML = (t0) => {
  const f = (ms) => { const d = new Date(ms - 6 * 3600000); const p = (n) => String(n).padStart(2, '0'); return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}00 -0600`; };
  return `<?xml version="1.0" encoding="UTF-8"?><tv>
  <channel id="trece.cr"><display-name>Trece (SINART)</display-name></channel>
  <channel id="otro.cr"><display-name>Canal Otro</display-name></channel>
  <programme start="${f(t0 - 1800000)}" stop="${f(t0 + 1800000)}" channel="trece.cr"><title lang="en">News</title><title lang="es">Noticias &amp; más</title><desc>Las noticias del día</desc><category>Noticias</category></programme>
  <programme start="${f(t0 + 1800000)}" stop="${f(t0 + 5400000)}" channel="trece.cr"><title><![CDATA[Cine <clásico>]]></title></programme>
  <programme start="${f(t0)}" stop="${f(t0 + 3600000)}" channel="otro.cr"><title>Otro programa</title></programme>
</tv>`;
};

test('XMLTV: horas con zona, títulos en español, CDATA y entidades', () => {
  assert.equal(xmltvTime('20261218200000 -0600'), Date.UTC(2026, 11, 19, 2, 0, 0));
  assert.equal(xmltvTime('20261218200000 +0000'), Date.UTC(2026, 11, 18, 20, 0, 0));
  assert.equal(xmltvTime('202612182000'), Date.UTC(2026, 11, 19, 2, 0, 0), 'sin zona = hora de Costa Rica');
  const t0 = Date.UTC(2026, 11, 18, 20, 0, 0);
  const x = parseXmltv(XML(t0));
  assert.equal(x.channels.length, 2);
  assert.deepEqual(x.channels[0], { id: 'trece.cr', names: ['Trece (SINART)'] });
  assert.equal(x.programmes[0].title, 'Noticias & más');
  assert.equal(x.programmes[1].title, 'Cine <clásico>');
  assert.equal(x.programmes[0].category, 'Noticias');
});

test('guía: baja la fuente (también .gz), la reparte por nombre o por id y da ahora / a continuación', async () => {
  const dir = tmp();
  const tv = new Tv({ dataDir: dir });
  const trece = tv.list().find((c) => c.name === 'Trece (SINART)');
  const extra = tv.add({ name: 'Mi canal', hls: 'https://ejemplo.cr/vivo.m3u8' });
  const t0 = Date.now();
  let hits = 0;
  const { srv, base } = await serve((req, res) => {
    hits++;
    if (req.url === '/guia.xml.gz') { res.writeHead(200); return res.end(zlib.gzipSync(XML(t0))); }
    if (req.url === '/mal') { res.writeHead(500); return res.end(); }
    res.writeHead(404); res.end();
  });
  try {
    const g = new Guia({ dataDir: dir, tv });
    assert.equal(g.configured(), false);
    assert.throws(() => g.saveSettings({ url: 'ftp://x' }), /http/);
    g.saveSettings({ url: `${base}/guia.xml.gz`, channels: { [extra.id]: { xmltvId: 'otro.cr' } } });
    const st = await g.refresh();
    assert.equal(st.error, null);
    assert.equal(st.matched, 2);
    const nn = g.nowNext(trece.id);
    assert.equal(nn.now.title, 'Noticias & más');
    assert.equal(nn.next.title, 'Cine <clásico>');
    assert.equal(g.nowNext(extra.id).now.title, 'Otro programa');
    assert.equal(g.nowNext(tv.list()[0].id), null, 'Teletica no tiene guía: la app sigue igual');
    const grid = g.grid([trece.id, extra.id], 3);
    assert.equal(grid.channels.length, 2);
    assert.ok(grid.to - grid.from === 3 * 3600000);
    // Se guarda: otro arranque la tiene sin bajarla.
    const g2 = new Guia({ dataDir: dir, tv });
    assert.equal(g2.nowNext(trece.id).now.title, 'Noticias & más');
    // Una fuente que falla no borra el server ni rompe nada.
    g.saveSettings({ url: `${base}/mal` });
    const st2 = await g.refresh();
    assert.match(st2.error, /500/);
    assert.ok(hits >= 2);
  } finally { srv.close(); }
});

// ---------- 12. Canales propios 24/7 ----------
function fakeLibrary() {
  const items = new Map();
  const shows = new Map([['s1', { id: 's1', name: 'Isla', genres: ['Comedia'] }]]);
  const add = (it) => items.set(it.id, { kind: 'video', ...it });
  for (let e = 1; e <= 4; e++) add({ id: `ep${e}`.padEnd(16, '0'), category: 'show', showId: 's1', showName: 'Isla', season: 1, episode: e, title: `Cap ${e}`, duration: 1800 });
  add({ id: 'm1'.padEnd(16, '0'), category: 'movie', title: 'Robots', year: 1994, genres: ['Acción'], duration: 5400, collection: 'Robots' });
  add({ id: 'm2'.padEnd(16, '0'), category: 'movie', title: 'Robots 2', year: 1998, genres: ['Acción'], duration: 6000, collection: 'Robots' });
  add({ id: 'm3'.padEnd(16, '0'), category: 'movie', title: 'Amor en la playa', year: 2005, genres: ['Romance'], duration: 6000 });
  return { items, shows };
}

test('canales 24/7: el mismo minuto da lo mismo para todos y avanza con la hora', () => {
  const lib = fakeLibrary();
  let now = ANCHOR + 45 * 60000; // 45 min después del inicio del horario
  const c = new Canales({ dataDir: tmp(), now: () => now });
  assert.throws(() => c.add({ rule: 'nada', value: 'x' }), /serie, un género/);
  assert.throws(() => c.add({ rule: 'decada', value: '199' }), /1990/);
  const isla = c.add({ name: 'Isla 24/7', rule: 'serie', value: 's1', shuffle: false });
  const items = c.itemsOf(isla, lib);
  assert.deepEqual(items.map((i) => i.episode), [1, 2, 3, 4]);
  const a = c.at(isla, items);
  assert.equal(a.item.episode, 2, 'a los 45 minutos va por el segundo episodio');
  assert.equal(a.offset, 15 * 60);
  assert.equal(a.endsAt, ANCHOR + 60 * 60000);
  now += 4 * 3600000; // 4 h 45 min: la vuelta dura 2 h, así que es otra vez el segundo
  assert.equal(c.at(isla, items).item.episode, 2);
  const sched = c.schedule(isla, items, 3);
  assert.deepEqual(sched.map((x) => x.item.episode), [2, 3, 4]);
  // Barajado: igual para la misma vuelta (determinístico).
  const acc = c.add({ rule: 'genero', value: 'acción' });
  const accItems = c.itemsOf(acc, lib);
  assert.equal(accItems.length, 2);
  assert.equal(c.at(acc, accItems).item.id, c.at(acc, accItems).item.id);
  const dec = c.add({ rule: 'decada', value: '1990' });
  assert.equal(c.itemsOf(dec, lib).length, 2);
  const saga = c.add({ rule: 'saga', value: 'Robots' });
  assert.deepEqual(c.itemsOf(saga, lib).map((i) => i.year), [1994, 1998]);
  const v = c.view(isla, items);
  assert.ok(v.now && v.next && v.now.title.startsWith('Isla'));
  const ch = choices(lib);
  assert.deepEqual(ch.decadas, ['1990', '2000']);
  assert.deepEqual(ch.sagas, ['Robots']);
  c.update(isla.id, { name: 'Isla siempre' });
  assert.equal(c.get(isla.id).name, 'Isla siempre');
  c.remove(isla.id);
  assert.equal(c.get(isla.id), null);
});

// ---------- 11. Filas de temporada y de Inicio ----------
test('temporadas: fechas de Costa Rica (Semana Santa, Día de la Madre 15 de agosto, Navidad)', () => {
  assert.equal(new Date(easter(2027)).toISOString().slice(0, 10), '2027-03-28');
  assert.equal(new Date(easter(2026)).toISOString().slice(0, 10), '2026-04-05');
  const at = (s) => activeSeasons(Date.parse(`${s}T12:00:00-06:00`)).map((x) => x.key);
  assert.ok(at('2026-12-18').includes('navidad'));
  assert.ok(at('2027-01-05').includes('navidad'));
  assert.ok(at('2026-08-15').includes('madre'));
  assert.ok(!at('2026-08-16').includes('madre'));
  assert.ok(at('2027-03-25').includes('semanasanta'));
  assert.ok(at('2026-10-31').includes('halloween'));
  assert.deepEqual(at('2026-03-10'), []);
});

test('filas: títulos que calzan por palabra clave, género o sinopsis; el admin ordena, apaga y crea filas', () => {
  const lib = {
    items: [
      { id: 'a', kind: 'video', category: 'movie', title: 'El Grinch', keywords: ['christmas'], rating: 7 },
      { id: 'b', kind: 'video', category: 'movie', title: 'Solo en casa', plot: 'Un niño se queda solo en Navidad', rating: 8 },
      { id: 'c', kind: 'video', category: 'movie', title: 'Polar', plot: 'Un tren al polo norte', rating: 6 },
      { id: 'd', kind: 'video', category: 'movie', title: 'Duro de matar', genres: ['Acción'], year: 1988, rating: 8 },
    ],
    shows: [{ id: 's', name: 'Casa de brujas', genres: ['Terror'] }],
  };
  const nav = SEASONS.find((s) => s.key === 'navidad');
  assert.deepEqual(seasonTitles(nav, lib).map((x) => x.id), ['a', 'b', 'c']);
  const hw = SEASONS.find((s) => s.key === 'halloween');
  assert.deepEqual(seasonTitles(hw, lib).map((x) => x.id), ['s']);
  const f = new Filas({ dataDir: tmp(), now: () => Date.parse('2026-12-18T12:00:00-06:00') });
  let rows = f.home(lib);
  assert.deepEqual(rows.map((r) => r.key), ['continuar', 'temporada:navidad', 'canales', 'escenas', 'recomendadas', 'recientes']);
  assert.equal(rows[1].title, 'Navidad en familia');
  assert.throws(() => f.save({ custom: [{ rule: 'decada', value: '88' }] }), /1990/);
  f.save({ custom: [{ title: 'Acción ochentera', rule: 'decada', value: '1980' }] });
  const key = f.config().custom[0].key;
  f.save({ rows: [{ key, on: true }, { key: 'temporada', on: true }, { key: 'continuar', on: false }], seasons: { navidad: 'off', halloween: 'on' } });
  rows = f.home(lib);
  assert.equal(rows[0].key, key);
  assert.deepEqual(rows[0].items, [{ id: 'd', type: 'movie' }]);
  assert.ok(!rows.some((r) => r.key === 'continuar'), 'apagada');
  assert.ok(!rows.some((r) => r.key === 'temporada:navidad'), 'Navidad apagada por el admin');
  assert.ok(!rows.some((r) => r.key === 'temporada:halloween'), 'Halloween «siempre», pero con menos de 3 títulos no sale');
  assert.ok(rows.some((r) => r.key === 'canales'), 'las que no estaban en la lista siguen al final');
  const admin = f.adminView(lib);
  assert.equal(admin.seasonList.find((s) => s.key === 'navidad').mode, 'off');
  assert.equal(admin.seasonList.find((s) => s.key === 'navidad').count, 3);
});

// ---------- 14. Modo cine ----------
test('modo cine: tráilers propios de otras películas, primero lo no visto y parecido', () => {
  const movie = { id: 'x', category: 'movie', genres: ['Acción'] };
  const movies = [movie,
    { id: 'a', category: 'movie', title: 'A', genres: ['Acción'], trailerFile: '/a-trailer.mp4' },
    { id: 'b', category: 'movie', title: 'B', genres: ['Drama'], trailerFile: '/b-trailer.mp4' },
    { id: 'c', category: 'movie', title: 'C', genres: ['Acción'], trailerFile: '/c-trailer.mp4' },
    { id: 'd', category: 'movie', title: 'D', genres: ['Acción'] }];
  const t = cinemaTrailers({ movie, movies, progress: { c: { finished: true } }, count: 2 });
  assert.deepEqual(t.map((x) => x.id), ['a', 'b']);
  assert.equal(t[0].url, '/trailer/a');
  assert.equal(cinemaTrailers({ movie, movies, count: 9 }).length, 3, 'tres como mucho');
  assert.deepEqual(cinemaTrailers({ movie: { id: 'e', category: 'show' }, movies }), []);
  const p = videoPrefs({ cinema: true, cinemaCount: 3, dialogBoost: true, clipsFeed: 'si' });
  assert.equal(p.cinema, true); assert.equal(p.cinemaCount, 3); assert.equal(p.dialogBoost, true); assert.equal(p.clipsFeed, false);
  assert.equal(videoPrefs({}).clipsFeed, false, 'el feed de clips viene apagado');
});

// ---------- 15. Trivia ----------
const TITLES = [
  { id: '1', title: 'Matrix', year: 1999, director: 'Lana Wachowski', cast: ['Keanu Reeves', 'Carrie-Anne Moss'], plot: 'Un programador descubre que Matrix es una simulación creada por máquinas.' },
  { id: '2', title: 'Titanic', year: 1997, director: 'James Cameron', cast: ['Leonardo DiCaprio', 'Kate Winslet'], plot: 'Un joven pobre y una joven rica se enamoran en un barco que se hunde.' },
  { id: '3', title: 'Coco', year: 2017, director: 'Lee Unkrich', cast: ['Anthony Gonzalez', 'Gael García Bernal'], plot: 'Un niño que sueña con ser músico viaja a la tierra de los muertos.' },
  { id: '4', title: 'Up', year: 2009, director: 'Pete Docter', cast: ['Ed Asner', 'Jordan Nagai'], plot: 'Un anciano ata miles de globos a su casa para volar hasta Sudamérica.' },
  { id: '5', title: 'Shrek', year: 2001, director: 'Andrew Adamson', cast: ['Mike Myers', 'Eddie Murphy'], plot: 'Un ogro rescata a una princesa para recuperar su pantano.' },
];

test('trivia: preguntas con 4 opciones distintas y la sinopsis sin el nombre', () => {
  const qs = buildQuestions(TITLES, { count: 10, seed: 7 });
  assert.equal(qs.length, 10);
  for (const q of qs) {
    assert.equal(new Set(q.options).size, 4);
    assert.ok(q.options.includes(q.answer));
  }
  assert.ok(new Set(qs.map((q) => q.kind)).size >= 3);
  assert.doesNotMatch(hideTitle('Un programador descubre que Matrix es…', 'Matrix'), /Matrix/);
  // Con dos películas solo se puede preguntar el año (las otras preguntas necesitan opciones de otras películas).
  assert.ok(buildQuestions(TITLES.slice(0, 2), { count: 5 }).every((q) => q.kind === 'anio'));
});

test('trivia: la tele abre, los celulares entran y contestan, puntaje por acierto y rapidez', () => {
  let now = 1e12;
  const t = new Trivia({ now: () => now });
  const tele = { id: 'tele00000000', name: 'Sala' };
  const ana = { id: 'ana000000000', name: 'Ana' };
  const beto = { id: 'beto00000000', name: 'Beto' };
  assert.throws(() => t.create(tele, TITLES.slice(0, 2)), /más películas/);
  const g = t.create(tele, TITLES, { count: 3, seed: 1 });
  assert.match(g.code, /^\d{4}$/);
  assert.equal(g.state, 'espera');
  assert.throws(() => t.control(tele, g.code, 'empezar'), /nadie/);
  t.join(ana, g.code); t.join(beto, g.code);
  assert.throws(() => t.control(ana, g.code, 'empezar'), /Solo la tele/);
  let v = t.control(tele, g.code, 'empezar');
  assert.equal(v.state, 'pregunta');
  assert.equal(v.question.answer, null, 'la respuesta no sale antes de tiempo');
  const real = t.games.get(g.code).questions[0];
  const right = real.options.indexOf(real.answer);
  now += 2000;
  v = t.answer(ana, g.code, { q: 0, choice: right });
  assert.equal(v.state, 'pregunta');
  now += 8000;
  v = t.answer(beto, g.code, { q: 0, choice: (right + 1) % 4 });
  assert.equal(v.state, 'respuesta', 'todos contestaron: se muestra la respuesta');
  assert.equal(v.question.answer, right);
  const anaP = v.players.find((p) => p.name === 'Ana');
  assert.ok(anaP.score > 900 && anaP.score <= 1000, `rápido = más puntos (${anaP.score})`);
  assert.equal(v.players.find((p) => p.name === 'Beto').score, 0);
  assert.throws(() => t.answer(ana, g.code, { q: 0, choice: right }), /cerró/);
  now += 7000; // pasa sola a la siguiente
  v = t.view(t.games.get(g.code), ana.id);
  assert.equal(v.index, 1);
  now += 21000; // nadie contestó a tiempo
  assert.equal(t.view(t.games.get(g.code), ana.id).state, 'respuesta');
  t.control(tele, g.code, 'siguiente');
  t.control(tele, g.code, 'siguiente');
  v = t.control(tele, g.code, 'siguiente');
  assert.equal(v.state, 'fin');
  v = t.control(tele, g.code, 'otra');
  assert.equal(v.state, 'espera');
  assert.equal(v.players.every((p) => p.score === 0), true);
});

// ---------- 13 y 19. Escenas y clips ----------
test('escenas: solo amigos, 60 s como mucho, se corta sin convertir y se ve en «Escenas compartidas»', { skip: !hasFfmpeg }, async () => {
  const dir = tmp();
  const file = path.join(dir, 'peli.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:d=12:r=10', '-f', 'lavfi', '-i', 'sine=f=440:d=12',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '10', '-c:a', 'aac', '-shortest', file]);
  const other = path.join(dir, 'peli.mkv');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', file, '-c:v', 'mpeg4', '-c:a', 'mp2', other]);
  const items = { ['1'.repeat(16)]: { id: '1'.repeat(16), kind: 'video', category: 'movie', title: 'Peli', file, duration: 12 },
    ['2'.repeat(16)]: { id: '2'.repeat(16), kind: 'video', category: 'movie', title: 'Otra', file: other, duration: 12 } };
  const e = new Escenas({ dataDir: dir, probe });
  e.itemOf = (id) => items[id];
  const friends = new Set(['ana000000000|yo0000000000']);
  const areFriends = (a, b) => friends.has(`${a}|${b}`) || friends.has(`${b}|${a}`);
  const isFriend = (id) => areFriends('yo0000000000', id);
  const it = items['1'.repeat(16)];
  assert.throws(() => e.create({ userId: 'yo0000000000', item: it, start: 0, end: 61, to: [], isFriend }), /60 segundos/);
  assert.throws(() => e.create({ userId: 'yo0000000000', item: it, start: 5, end: 4, to: [], isFriend }), /inicio/);
  assert.throws(() => e.create({ userId: 'yo0000000000', item: it, start: 1, end: 5, to: ['beto00000000'], isFriend }), /amigos/);
  const s = e.create({ userId: 'yo0000000000', item: it, start: 2, end: 6, note: '¡Qué risa!', to: ['ana000000000'], isFriend });
  const s2 = e.create({ userId: 'yo0000000000', item: items['2'.repeat(16)], start: 1, end: 4, to: [], isFriend });
  for (let i = 0; i < 100 && [e.get(s.id).status, e.get(s2.id).status].some((x) => x !== 'lista' && x !== 'error'); i++) await wait(100);
  assert.equal(e.get(s.id).status, 'lista', e.get(s.id).error);
  assert.equal(e.get(s.id).copy, true, 'H.264 + AAC: se copia sin convertir');
  assert.equal(e.get(s2.id).status, 'lista', e.get(s2.id).error);
  assert.equal(e.get(s2.id).copy, false, 'MPEG-4 + MP2: se convierte el pedacito');
  const info = await probe(e.file(e.get(s.id)));
  assert.ok(info.duration >= 3 && info.duration <= 6, `dura ${info.duration}`);
  const ctx = { areFriends, label: (id) => ({ title: items[id].title }), name: () => 'Yo' };
  const forAna = e.forUser('ana000000000', ctx);
  assert.equal(forAna.shared.length, 1);
  assert.equal(forAna.shared[0].from, 'Yo');
  assert.equal(forAna.shared[0].url, `/escena/${s.id}.mp4`);
  assert.equal(e.forUser('beto00000000', ctx).shared.length, 0, 'quien no es amigo no ve nada');
  friends.clear();
  assert.equal(e.forUser('ana000000000', ctx).shared.length, 0, 'si dejan de ser amigos, ya no la ve');
  const feed = clipsFeed({ scenes: forAna.shared.concat(e.forUser('yo0000000000', ctx).mine), trailers: [{ id: 't', title: 'Tráiler', year: 2020 }] });
  assert.equal(feed[0].kind, 'escena');
  assert.ok(feed.some((x) => x.kind === 'trailer' && x.url === '/trailer/t'));
  e.remove('yo0000000000', s.id);
  assert.equal(fs.existsSync(e.file(s)), false);
});

// ---------- 10. Realce de diálogos y volumen parejo ----------
test('realce de diálogos: el filtro va en /stream y en HLS, copia el video y ffmpeg lo acepta (estéreo y 5.1)', { skip: !hasFfmpeg }, () => {
  const info = { video: 'h264', width: 1280, audio: 'aac', channels: 6, audioTracks: [{ codec: 'aac', channels: 6 }, { codec: 'ac3', channels: 2 }] };
  const a = buildArgs('/x.mp4', info, 0, 'original', 0, true);
  assert.ok(a.includes('-af'));
  assert.match(a[a.indexOf('-af') + 1], /c2.*dynaudnorm/);
  assert.equal(a[a.indexOf('-c:v') + 1], 'copy', 'el video se copia: solo se rearma el audio');
  assert.equal(a[a.indexOf('-c:a') + 1], 'aac');
  assert.match(buildArgs('/x.mp4', info, 0, 'original', 1, true).join(' '), /dialoguenhance/);
  assert.ok(!buildArgs('/x.mp4', info, 0, 'original', 0, false).includes('-af'));
  const h = buildHlsArgs({ kind: 'video', file: '/x.mkv' }, info, '720', 0, '/tmp/x', true, 0, true);
  assert.ok(h.indexOf('-af') > 0 && h.indexOf('-af') < h.indexOf('-c:a'));
  for (const [layout, ch] of [['stereo', 2], ['5.1', 6], ['mono', 1]]) {
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `sine=f=300:d=2,aformat=channel_layouts=${layout}`, '-af', voiceFilter(ch), '-ac', '2', '-f', 'null', '-']);
  }
});

// ---------- 17. Grabar TV ----------
test('grabar TV: solo canales marcados con señal propia; copia sin convertir y queda en MP4', { skip: !hasFfmpeg }, async () => {
  const dir = tmp();
  const hlsDir = path.join(dir, 'senal');
  fs.mkdirSync(hlsDir);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:d=8:r=10', '-f', 'lavfi', '-i', 'sine=f=440:d=8',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '10', '-c:a', 'aac', '-shortest', '-f', 'hls', '-hls_time', '2', '-hls_list_size', '0',
    path.join(hlsDir, 'vivo.m3u8')]);
  const { srv, base } = await serve((req, res) => {
    const f = path.join(hlsDir, path.basename(req.url));
    if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200); res.end(fs.readFileSync(f));
  });
  try {
    const tv = new Tv({ dataDir: dir });
    const yt = tv.list().find((c) => c.youtube && !c.hls);
    const c = tv.add({ name: 'Canal Prueba', hls: 'https://x.invalid/vivo.m3u8' });
    // Para la prueba la señal sale de aquí (http local).
    tv.save(tv.list().map((x) => (x.id === c.id ? { ...x, hls: `${base}/vivo.m3u8`, grabable: true } : x)));
    let shift = 0;
    const g = new Grabador({ dataDir: dir, tv, now: () => Date.now() + shift, tickMs: 200 });
    const user = { id: 'ana000000000', name: 'Ana' };
    assert.throws(() => g.schedule(user, { channelId: tv.list()[0].id, end: Date.now() + 3600000 }), /no marcó/);
    tv.save(tv.list().map((x) => (x.id === yt.id ? { ...x, grabable: true } : x)));
    assert.throws(() => g.schedule(user, { channelId: yt.id, end: Date.now() + 3600000 }), /YouTube/);
    assert.throws(() => g.schedule(user, { channelId: c.id, end: Date.now() + 7 * 3600000 }), /6 horas/);
    const r = g.schedule(user, { channelId: c.id, title: 'Noticias: edición', start: Date.now() + 3600000, end: Date.now() + 3600000 + 61000 });
    assert.equal(r.status, 'programada');
    assert.throws(() => g.schedule(user, { channelId: c.id, start: Date.now() + 3600000, end: Date.now() + 3700000 }), /ya tiene/);
    let done = null;
    g.onDone = (x) => { done = x; };
    shift = 3600000 + 58000; // faltan 3 segundos para el final
    g.start();
    for (let i = 0; i < 150 && !done; i++) await wait(100);
    g.stop();
    assert.ok(done, `no terminó: ${JSON.stringify(g.get(r.id))}`);
    assert.equal(done.status, 'lista');
    assert.match(path.basename(done.file), /^Noticias edición - Canal Prueba \d{4}-\d{2}-\d{2} \d{2}\.\d{2}\.mp4$/);
    const info = await probe(done.file);
    assert.equal(info.video, 'h264', 'el video se copió tal cual');
    assert.ok(info.duration > 1);
    assert.equal(g.forUser({ id: 'otro', admin: false }).length, 0);
    assert.equal(g.forUser({ id: 'otro', admin: true }).length, 1);
    assert.equal(crStamp(Date.UTC(2026, 11, 19, 2, 5)), '2026-12-18 20.05');
  } finally { srv.close(); }
});

// ---------- 18. Trakt y Letterboxd ----------
test('Trakt: conectar con código, renovar y mandar lo visto; Letterboxd en CSV', async () => {
  const seen = [];
  let polls = 0;
  const { srv, base } = await serve((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const b = body ? JSON.parse(body) : {};
      seen.push({ path: req.url, body: b, key: req.headers['trakt-api-key'], auth: req.headers.authorization });
      const json = (status, o) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(o ? JSON.stringify(o) : ''); };
      if (req.url === '/oauth/device/code') return json(200, { device_code: 'dev1', user_code: 'ABCD1234', verification_url: 'https://trakt.tv/activate', expires_in: 600, interval: 1 });
      if (req.url === '/oauth/device/token') return ++polls < 2 ? json(400) : json(200, { access_token: 'tok1', refresh_token: 'ref1', expires_in: 10 });
      if (req.url === '/oauth/token') return json(200, { access_token: 'tok2', refresh_token: 'ref2', expires_in: 7776000 });
      if (req.url === '/users/settings') return json(200, { user: { username: 'ana_cr' } });
      if (req.url === '/sync/history') return json(201, { added: { movies: 1 } });
      json(404);
    });
  });
  process.env.TRAKT_API_URL = base;
  try {
    const t = new Trakt({ dataDir: tmp() });
    await assert.rejects(t.connect('u1'), /no configuró/);
    t.saveSettings({ clientId: 'cid', clientSecret: 'secreto' });
    assert.equal(t.adminSettings().configured, true);
    assert.doesNotMatch(JSON.stringify(t.adminSettings()), /secreto/);
    const st = await t.connect('u1');
    assert.equal(st.pending.code, 'ABCD1234');
    clearTimeout(t.polls.get('u1'));
    assert.equal((await t.poll('u1')).connected, false);
    clearTimeout(t.polls.get('u1'));
    const ok = await t.poll('u1');
    assert.equal(ok.connected, true);
    assert.equal(ok.name, 'ana_cr');
    const movie = { id: 'm', category: 'movie', title: 'Coco', year: 2017, tmdbId: 354912 };
    const ep = { id: 'e', category: 'show', season: 2, episode: 3, showId: 's' };
    await t.watched('u1', movie, null, Date.UTC(2026, 11, 1));
    const hist = seen.find((x) => x.path === '/sync/history');
    assert.ok(seen.some((x) => x.path === '/oauth/token'), 'el token vencía pronto: se renovó');
    assert.equal(hist.auth, 'Bearer tok2');
    assert.equal(hist.key, 'cid');
    assert.deepEqual(hist.body.movies, [{ ids: { tmdb: 354912 }, watched_at: '2026-12-01T00:00:00.000Z' }]);
    const body = Trakt.body([{ item: ep, show: { id: 's', name: 'Isla', tmdbId: 9 }, at: 0 }]);
    assert.deepEqual(body.shows[0].seasons, [{ number: 2, episodes: [{ number: 3, watched_at: '1970-01-01T00:00:00.000Z' }] }]);
    assert.equal(t.status('u1').sent, 1);
    t.disconnect('u1');
    assert.equal(t.status('u1').connected, false);
    const csv = letterboxdCsv([{ item: movie, at: Date.UTC(2026, 11, 2, 3), rating: 2 }, { item: { category: 'movie', title: 'Hola, "mundo"', year: 2000 }, at: 0 }, { item: ep, at: 0 }]);
    const lines = csv.replace(/^\ufeff/, '').trim().split('\r\n');
    assert.equal(lines[0], 'Title,Year,tmdbID,WatchedDate,Rating');
    assert.equal(lines[1], 'Coco,2017,354912,2026-12-01,5');
    assert.equal(lines[2], '"Hola, ""mundo""",2000,,1969-12-31,');
    assert.equal(lines.length, 3, 'los episodios no van a Letterboxd');
  } finally { delete process.env.TRAKT_API_URL; srv.close(); }
});
