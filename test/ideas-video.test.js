// Ideas de video: varias versiones de un título con un solo progreso, sagas y películas que faltan,
// «Quitar de Continuar viendo», entrar en una tele con un código, insignias y dos calificaciones,
// subtítulos «solo diálogos» y retraso, y extras en la ficha.
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Library, splitVersion, badgesOf } = require('../src/library');
const { soloDialogos, toVtt } = require('../src/meta');
const { TvCodes, ALPHABET } = require('../src/codigo-tele');
const ninos = require('../src/ninos');

// ---------- Pruebas sin servidor ----------
test('versiones: separa la etiqueta del nombre sin partir títulos con guion', () => {
  assert.deepEqual(splitVersion('Matrix (1999) - 4K'), { base: 'Matrix (1999)', label: '4K' });
  assert.deepEqual(splitVersion('Matrix (1999) [Director\'s Cut]'), { base: 'Matrix (1999)', label: 'Edición del director' });
  assert.deepEqual(splitVersion('Coco (2017) - Doblada'), { base: 'Coco (2017)', label: 'Doblada' });
  assert.deepEqual(splitVersion('Coco (2017) - Versión Mamá'), { base: 'Coco (2017)', label: 'Versión Mamá' });
  assert.equal(splitVersion('Spider-Man - No Way Home (2021)').label, null);
  assert.equal(splitVersion('Spider-Man - No Way Home (2021)').base, 'Spider-Man - No Way Home (2021)');
  assert.equal(splitVersion('Up.2009.2160p.HDR.BluRay').label, '4K · HDR');
  assert.equal(splitVersion('Matrix (1999) [imdbid-tt0133093]').label, null);
});

test('insignias: 4K, HDR o Dolby Vision, Atmos y Nuevo', () => {
  const now = Date.now();
  assert.deepEqual(badgesOf([{ id: 'a', width: 3840, height: 1600, hdr: true, atmos: true }], () => now), ['4K', 'HDR', 'Atmos', 'Nuevo']);
  assert.deepEqual(badgesOf([{ id: 'a', width: 1920, height: 1080, hdr: true, dovi: true }], () => now - 30 * 86400000), ['Dolby Vision']);
  assert.deepEqual(badgesOf([{ id: 'a', versionTag: '4K · Dolby Vision' }], null), ['4K', 'Dolby Vision']);
  assert.deepEqual(badgesOf([{ id: 'a', width: 1280, height: 720 }], () => null), []);
});

test('subtítulos solo diálogos: quita sonidos, música y nombres; deja lo que se habla', () => {
  const srt = [
    '1', '00:00:01,000 --> 00:00:02,000', '[MÚSICA DE SUSPENSO]', '',
    '2', '00:00:03,000 --> 00:00:04,500', '- JUAN: ¿Dónde estabas?', '- (suspira) En la casa.', '',
    '3', '00:00:05,000 --> 00:00:06,000', '♪ Cuando calienta el sol ♪', '',
    '4', '00:00:07,000 --> 00:00:08,000', '<i>(risas)</i>', '- Hola.', '- [puerta se cierra]', '',
    '5', '00:00:09,000 --> 00:00:10,000', '{\\an8}Arriba (en voz baja) de todo', '',
  ].join('\n');
  const out = soloDialogos(toVtt(srt));
  assert.ok(out.startsWith('WEBVTT'));
  assert.ok(!/MÚSICA|suspira|♪|risas|puerta|JUAN/.test(out), out);
  assert.match(out, /- ¿Dónde estabas\?\n- En la casa\./);
  assert.match(out, /00:00:07\.000 --> 00:00:08\.000\nHola\./, 'sin el guion cuando queda uno solo');
  assert.match(out, /\{\\an8\}Arriba de todo/, 'la posición se respeta');
  assert.equal((out.match(/-->/g) || []).length, 3, 'los subtítulos que quedan vacíos desaparecen');
  // El retraso mueve los tiempos (negativo en offset = más tarde).
  assert.match(toVtt(srt, -2), /00:00:03\.000 --> 00:00:04\.000/);
});

test('código para la tele: 6 letras claras, se aprueba una vez y vence a los 10 minutos', () => {
  let now = 1e12;
  const codes = new TvCodes({ now: () => now });
  const a = codes.create({ device: 'Fire TV de la sala', ip: '1.1.1.1' });
  assert.match(a.code, new RegExp(`^[${ALPHABET}]{6}$`));
  assert.equal(a.expiresIn, 600);
  assert.equal(codes.status(a.secret).status, 'esperando');
  assert.equal(codes.status('x'.repeat(48)).status, 'vencido');
  const ana = { id: 'aaaaaaaaaaaa' };
  assert.ok(codes.approve('zzzzzz', ana, () => 'tok').error, 'un código inventado no sirve');
  const ok = codes.approve(a.code.toLowerCase().replace(/(...)/, '$1 '), ana, (id, device) => `tok-${id}-${device}`);
  assert.deepEqual(ok, { ok: true, device: 'Fire TV de la sala' });
  assert.ok(codes.approve(a.code, ana, () => 'otro').error, 'no se aprueba dos veces');
  assert.deepEqual(codes.status(a.secret), { status: 'aprobado', token: 'tok-aaaaaaaaaaaa-Fire TV de la sala', userId: ana.id });
  assert.equal(codes.status(a.secret).status, 'vencido', 'el token se entrega una sola vez');

  const b = codes.create({ ip: '1.1.1.1' });
  now += 10 * 60 * 1000 + 1;
  assert.equal(codes.status(b.secret).status, 'vencido');
  assert.ok(codes.approve(b.code, ana, () => 'tok').error);
  for (let i = 0; i < 5; i++) assert.ok(codes.create({ ip: '2.2.2.2' }).code);
  assert.ok(codes.create({ ip: '2.2.2.2' }).error, 'un mismo aparato no acapara códigos');
});

test('perfil infantil: los extras y las otras versiones siguen a su película', () => {
  const peli = { id: 'p', file: '/x', kind: 'video', category: 'movie', age: 13 };
  const tierna = { id: 't', file: '/y', kind: 'video', category: 'movie', age: 0 };
  const get = (id) => ({ p: peli, t: tierna }[id]);
  assert.equal(ninos.allowedItem({ kind: 'video', category: 'extra', extraOf: 'p' }, get, 7), false);
  assert.equal(ninos.allowedItem({ kind: 'video', category: 'extra', extraOf: 't' }, get, 7), true);
  assert.equal(ninos.allowedItem({ kind: 'video', category: 'movie', versionOf: 'p' }, get, 7), false);
  assert.equal(ninos.allowedItem({ kind: 'video', category: 'extra' }, get, 7), false, 'un extra suelto no se ve');
});

// ---------- Escaneo ----------
let root;
function put(rel, content = 'x') {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

test('escaneo: junta versiones de películas y episodios, y lee los extras', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-versiones-'));
  const w = (rel, size = 10) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.alloc(size)); };
  w('P/Matrix (1999)/Matrix (1999) - 1080p.mkv', 50);
  w('P/Matrix (1999)/Matrix (1999) - 4K.mkv', 20);
  w('P/Matrix (1999)/Matrix (1999) [Director\'s Cut].mkv', 30);
  w('P/Matrix (1999)/Extras/Así se hizo.mp4');
  w('P/Matrix (1999)/Deleted Scenes/Escena del metro.mp4');
  w('P/Matrix (1999)/Matrix (1999)-interview.mp4');
  w('P/Matrix (1999)/Trailers/Matrix-trailer.mp4');
  w('P4K/Up (2009)/Up (2009).mkv', 99);
  w('P/Up (2009)/Up (2009) - Doblada.mp4', 5);
  w('P/Spider-Man - No Way Home (2021)/Spider-Man - No Way Home (2021).mkv');
  w('S/Lost (2004)/Season 01/Lost S01E01 - 1080p.mkv');
  w('S/Lost (2004)/Season 01/Lost S01E01 - 4K.mkv');
  w('S/Lost (2004)/Season 01/Lost S01E02.mkv');
  w('S/Lost (2004)/Behind The Scenes/La isla.mkv');
  const lib = new Library({ libraries: [
    { id: 'p', name: 'Películas', type: 'movies', paths: [path.join(dir, 'P')] },
    { id: 'k', name: 'Películas 4K', type: 'movies', paths: [path.join(dir, 'P4K')] },
    { id: 's', name: 'Series', type: 'shows', paths: [path.join(dir, 'S')] },
  ] });
  await lib.scan();
  const out = lib.toJSON();
  const movies = out.items.filter((i) => i.category === 'movie');
  assert.deepEqual(movies.map((m) => m.title).sort(), ['Matrix', 'Spider-Man - No Way Home', 'Up']);
  const matrix = movies.find((m) => m.title === 'Matrix');
  assert.deepEqual(matrix.versions.map((v) => v.versionLabel), ['4K', '1080p', 'Edición del director'], 'la de mejor calidad primero');
  assert.equal(matrix.versions[0].id, matrix.id);
  assert.deepEqual(matrix.extras.map((e) => `${e.extraType}: ${e.title}`),
    ['Entrevistas: Matrix (1999)', 'Escenas eliminadas: Escena del metro', 'Extras: Así se hizo']);
  assert.ok(matrix.extras.every((e) => !e.file && e.poster), 'sin rutas del disco');
  assert.deepEqual(matrix.badges, ['4K']);
  const up = movies.find((m) => m.title === 'Up');
  assert.deepEqual(up.versions.map((v) => v.versionLabel), ['Versión 1', 'Doblada'], 'se juntan aunque estén en bibliotecas distintas');
  assert.equal(out.items.filter((i) => i.category === 'extra').length, 0, 'los extras no salen sueltos');
  const eps = out.items.filter((i) => i.category === 'show');
  assert.equal(eps.length, 2);
  assert.deepEqual(eps.find((e) => e.episode === 1).versions.map((v) => v.versionLabel), ['4K', '1080p']);
  assert.deepEqual(out.shows[0].extras.map((e) => e.title), ['La isla']);
  // Todas las versiones de cualquiera de ellas.
  const other = matrix.versions[2].id;
  assert.deepEqual(lib.versionsOf(other).map((i) => i.id), matrix.versions.map((v) => v.id));
  // Cuando ffprobe lee la resolución, la principal pasa a ser la de mejor calidad de verdad.
  lib.items.get(matrix.versions[1].id).width = 3840; lib.items.get(matrix.versions[1].id).height = 2160;
  lib.items.get(matrix.versions[0].id).width = 1920; lib.items.get(matrix.versions[0].id).height = 1080;
  lib.items.get(matrix.versions[1].id).versionTag = undefined;
  lib.regroup();
  assert.equal(lib.toJSON().items.find((i) => i.title === 'Matrix').id, matrix.versions[1].id);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------- Con el servidor de verdad y un TMDB falso ----------
let mock;
let server;
let base;
const seenReq = [];
function startMock() {
  return new Promise((resolve) => {
    mock = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://x');
      const p = url.pathname;
      seenReq.push(p);
      const json = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (p.startsWith('/img/')) { res.writeHead(200, { 'Content-Type': 'image/jpeg' }); return res.end(`IMG${p}`); }
      if (p === '/tmdb/search/movie') {
        const q = url.searchParams.get('query');
        if (/recargado/i.test(q)) return json({ results: [{ id: 604, title: 'Matrix Recargado', release_date: '2003-05-15' }] });
        if (/matrix/i.test(q)) return json({ results: [{ id: 603, title: 'Matrix', release_date: '1999-03-31', poster_path: '/m.jpg' }] });
        return json({ results: [] });
      }
      if (p === '/tmdb/movie/603') return json({ title: 'Matrix', release_date: '1999-03-31', vote_average: 8.2, belongs_to_collection: { id: 2344, name: 'Matrix: la saga' } });
      if (p === '/tmdb/movie/604') return json({ title: 'Matrix Recargado', release_date: '2003-05-15', vote_average: 7, belongs_to_collection: { id: 2344, name: 'Matrix: la saga' } });
      if (p === '/tmdb/collection/2344') {
        return json({ name: 'Matrix: la saga', overview: 'Neo y compañía.', poster_path: '/saga.jpg', parts: [
          { id: 603, title: 'Matrix', release_date: '1999-03-31' },
          { id: 604, title: 'Matrix Recargado', release_date: '2003-05-15' },
          { id: 605, title: 'Matrix Revoluciones', release_date: '2003-11-05', poster_path: '/rev.jpg' },
          { id: 999, title: 'Matrix 5', release_date: '' },
        ] });
      }
      res.writeHead(404); res.end();
    }).listen(0, '127.0.0.1', () => resolve(mock.address().port));
  });
}

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-ideas-video-'));
  put('Peliculas/Matrix (1999)/Matrix (1999) - 4K.mkv', 'xxxxxxxxxx');
  put('Peliculas/Matrix (1999)/Matrix (1999) - 1080p.mp4', 'xxxxx');
  put('Peliculas/Matrix (1999)/Matrix (1999) - 1080p.es.srt',
    '1\n00:00:01,000 --> 00:00:02,000\n[TRUENOS]\n\n2\n00:00:03,000 --> 00:00:04,000\nNEO: Hola, Trinity.\n');
  put('Peliculas/Matrix (1999)/Extras/Así se hizo.mp4');
  put('Peliculas/Matrix Recargado (2003)/Matrix Recargado (2003).mp4');
  const m = `http://127.0.0.1:${await startMock()}`;
  const port = 20000 + Math.floor(Math.random() * 900);
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD: '',
      DATA_DIR: path.join(root, 'data'), FFMPEG_PATH: '/nonexistent/ffmpeg', FFPROBE_PATH: '/nonexistent/ffprobe',
      MOVIE_DIRS: path.join(root, 'Peliculas'), TMDB_API_KEY: 'clave123', TMDB_API_URL: `${m}/tmdb`,
      TMDB_IMAGE_URL: `${m}/img`, YOUTUBE_URL: `${m}/yt`, DEEPL_API_KEY: '' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve) => server.stdout.on('data', (d) => { if (String(d).includes('listo')) resolve(); }));
});

after(async () => {
  if (server.exitCode === null) { const exited = new Promise((r) => server.once('exit', r)); server.kill(); await exited; }
  mock.close();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const call = async (method, p, { token, body } = {}) => {
  const h = { 'Content-Type': 'application/json' };
  if (token) h.Authorization = `Bearer ${token}`;
  const r = await fetch(base + p, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let data = text;
  try { data = JSON.parse(text); } catch { /* texto */ }
  return { status: r.status, data };
};

test('servidor: versiones, progreso compartido, sagas, código de la tele, subtítulos y calificaciones', async () => {
  const admin = (await call('POST', '/api/setup', { body: { name: 'Admin', pin: '246810' } })).data.token;
  // Esperar a TMDB (y las sagas, que van al final).
  for (let i = 0; i < 80; i++) {
    const st = (await call('GET', '/api/metadata', { token: admin })).data;
    if (!st.status.running && st.status.done > 0) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const lib = (await call('GET', '/api/library', { token: admin })).data;
  const matrix = lib.items.find((i) => i.title === 'Matrix');
  assert.ok(matrix, JSON.stringify(lib.items.map((i) => i.title)));
  assert.equal(lib.items.filter((i) => i.category === 'movie').length, 2, 'una sola ficha por película');
  assert.deepEqual(matrix.versions.map((v) => v.versionLabel), ['4K', '1080p']);
  assert.equal(matrix.collectionId, 2344);
  assert.equal(matrix.extras.length, 1);
  const [v4k, v1080] = matrix.versions.map((v) => v.id);

  // Un solo progreso para todas las versiones.
  assert.equal((await call('POST', `/api/progress/${v1080}`, { token: admin, body: { t: 600, duration: 8000 } })).status, 200);
  let prog = (await call('GET', '/api/progress', { token: admin })).data;
  assert.equal(prog[v4k].t, 600, 'la 4K sigue donde quedó la 1080p');
  assert.equal(prog[v1080].t, 600);
  // Quitar de «Continuar viendo» sin perder el minuto.
  await call('POST', `/api/progress/${v4k}`, { token: admin, body: { hide: true } });
  prog = (await call('GET', '/api/progress', { token: admin })).data;
  assert.equal(prog[v4k].hidden, true);
  assert.equal(prog[v4k].t, 600, 'el minuto se guarda');
  await call('POST', `/api/progress/${v4k}`, { token: admin, body: { t: 700, duration: 8000 } });
  prog = (await call('GET', '/api/progress', { token: admin })).data;
  assert.equal(prog[v1080].hidden, undefined, 'si lo vuelve a ver, regresa a la fila');
  assert.equal(prog[v1080].t, 700);

  // Sagas: la que hay, en orden, y las que faltan (ya estrenadas) para pedirlas.
  let sagas = (await call('GET', '/api/sagas', { token: admin })).data.sagas;
  assert.equal(sagas.length, 1);
  assert.equal(sagas[0].name, 'Matrix: la saga');
  assert.equal(sagas[0].items[0], matrix.id);
  assert.equal(sagas[0].items.length, 2);
  assert.deepEqual(sagas[0].missing.map((x) => x.title), ['Matrix Revoluciones']);
  assert.match(sagas[0].missing[0].image, /\/img\/w342\/rev\.jpg$/);
  assert.equal((await call('GET', sagas[0].poster, { token: admin })).data, 'IMG/img/w500/saga.jpg');
  const miss = sagas[0].missing[0];
  const pedido = await call('POST', '/api/requests', { token: admin, body: { kind: 'pelicula', title: miss.title, year: miss.year, extId: `tmdb:movie:${miss.tmdbId}`, image: miss.image } });
  assert.equal(pedido.status, 201);
  sagas = (await call('GET', '/api/sagas', { token: admin })).data.sagas;
  assert.deepEqual(sagas[0].missing[0].request, { id: pedido.data.id, status: 'pendiente' });

  // Subtítulos solo diálogos (preferencia del perfil) y retraso.
  let vtt = (await call('GET', `/api/subs/${v1080}/0`, { token: admin })).data;
  assert.match(vtt, /TRUENOS/);
  await call('PUT', '/api/me', { token: admin, body: { video: { soloDialogos: true } } });
  const me = (await call('GET', '/api/library', { token: admin })).data.me;
  assert.equal(me.video.soloDialogos, true);
  vtt = (await call('GET', `/api/subs/${v1080}/0`, { token: admin })).data;
  assert.ok(!/TRUENOS|NEO/.test(vtt), vtt);
  assert.match(vtt, /Hola, Trinity\./);
  vtt = (await call('GET', `/api/subs/${v1080}/0?retraso=1.5&dialogos=0`, { token: admin })).data;
  assert.match(vtt, /00:00:02\.500 --> 00:00:03\.500\n\[TRUENOS\]/);

  // Entrar en una tele con un código aprobado desde el celular.
  const hijoId = (await call('POST', '/api/admin/users', { token: admin, body: { name: 'Hijo', pin: '1234' } })).data.id;
  const hijo = (await call('POST', '/api/login', { body: { name: 'Hijo', pin: '1234' } })).data.token;
  const tele = (await call('POST', '/api/tele/codigo', { body: { device: 'Fire TV de la sala' } })).data;
  assert.match(tele.code, /^[A-Z0-9]{6}$/);
  assert.equal((await call('POST', '/api/tele/codigo/estado', { body: { secret: tele.secret } })).data.status, 'esperando');
  assert.equal((await call('POST', '/api/tele/aprobar', { body: { code: tele.code } })).status, 401, 'aprobar pide sesión');
  assert.equal((await call('POST', '/api/tele/aprobar', { token: hijo, body: { code: 'AAAAAA' } })).status, 404);
  const ok = await call('POST', '/api/tele/aprobar', { token: hijo, body: { code: tele.code.toLowerCase() } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.device, 'Fire TV de la sala');
  const done = (await call('POST', '/api/tele/codigo/estado', { body: { secret: tele.secret } })).data;
  assert.equal(done.status, 'aprobado');
  assert.equal(done.user.id, hijoId);
  const meTele = (await call('GET', '/api/me', { token: done.token })).data;
  assert.equal(meTele.name, 'Hijo', 'la tele quedó con la sesión del hijo');
  const sesiones = (await call('GET', '/api/me/sesiones', { token: hijo })).data.sessions;
  assert.ok(sesiones.some((x) => x.device === 'Fire TV de la sala'), 'aparece en sus aparatos para cerrarla');
  assert.equal((await call('POST', '/api/tele/codigo/estado', { body: { secret: tele.secret } })).data.status, 'vencido');

  // Dos calificaciones: la de TMDB y la de la familia (la persona y sus amigos).
  await call('PUT', `/api/me/ratings/${matrix.id}`, { token: admin, body: { value: 2 } });
  const withFam = (await call('GET', '/api/library', { token: admin })).data.items.find((i) => i.id === matrix.id);
  assert.equal(withFam.rating, 8.2);
  assert.deepEqual(withFam.familia, { pct: 100, n: 1 });
  const hijoLib = (await call('GET', '/api/library', { token: hijo })).data.items.find((i) => i.id === matrix.id);
  assert.equal(hijoLib.familia, undefined, 'quien no es amigo no ve los votos');

  // Los extras se pueden ver (son videos de la biblioteca).
  const extra = matrix.extras[0];
  assert.equal((await call('GET', `/stream/${extra.id}`, { token: admin })).status, 200);
});
