'use strict';
// Netflix 2/3: me gusta, «Porque viste…», edad (perfil infantil) y tráileres.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { ageOf, trailerOf, pickLatino } = require('../src/online');
const { recommend } = require('../src/recomendar');
const ninos = require('../src/ninos');

test('edad y tráiler salen de TMDB', () => {
  assert.equal(ageOf({ release_dates: { results: [{ iso_3166_1: 'US', release_dates: [{ certification: '' }, { certification: 'PG-13' }] }] } }, 'movie'), 13);
  assert.equal(ageOf({ content_ratings: { results: [{ iso_3166_1: 'MX', rating: 'B' }] } }, 'tv'), 12);
  assert.equal(ageOf({}, 'movie'), null);
  const t = trailerOf({ videos: { results: [
    { site: 'YouTube', type: 'Teaser', iso_639_1: 'es', key: 'teaser-es' },
    { site: 'YouTube', type: 'Trailer', iso_639_1: 'en', key: 'trailer-en', official: true },
    { site: 'YouTube', type: 'Trailer', iso_639_1: 'es', key: 'trailer-es' },
    { site: 'Vimeo', type: 'Trailer', iso_639_1: 'es', key: 'nope' },
  ] } });
  assert.equal(t, 'trailer-es');
  const lat = trailerOf({ videos: { results: [
    { site: 'YouTube', type: 'Trailer', iso_639_1: 'es', iso_3166_1: 'ES', key: 'espana', official: true },
    { site: 'YouTube', type: 'Trailer', iso_639_1: 'es', iso_3166_1: 'MX', key: 'latino' },
  ] } });
  assert.equal(lat, 'latino');
  const soloEspana = trailerOf({ videos: { results: [
    { site: 'YouTube', type: 'Trailer', iso_639_1: 'es', name: 'Tráiler oficial en castellano', key: 'castellano', official: true },
    { site: 'YouTube', type: 'Trailer', iso_639_1: 'en', key: 'ingles', official: true },
  ] } });
  assert.equal(soloEspana, 'ingles');
  const page = (vids) => '<script>var ytInitialData = ' + JSON.stringify({ contents: { list: vids.map(([id, t]) => ({ videoRenderer: { videoId: id, title: { runs: [{ text: t }] } } })) } }) + ';</script>';
  const html = page([
    ['otra', 'Shrek 2 tráiler español latino'],
    ['espana', 'Coyote vs. Acme - Tráiler oficial (castellano)'],
    ['bueno', 'COYOTE VS. ACME | Tráiler Oficial Español Latino'],
  ]);
  assert.equal(pickLatino(html, ['Coyote vs. Acme', 'Coyote vs. Acme']), 'bueno');
  assert.equal(pickLatino(page([['x', 'Coyote vs. Acme trailer oficial']]), ['Coyote vs. Acme']), null);
  assert.equal(pickLatino('<html>nada</html>', ['Coyote vs. Acme']), null);
});

test('clasificación del .nfo y filtro infantil', () => {
  assert.equal(ninos.certAge('US:PG-13'), 13);
  assert.equal(ninos.certAge('TV-Y7'), 7);
  assert.equal(ninos.certAge('FSK 16'), 16);
  assert.equal(ninos.certAge(''), null);
  const items = [
    { id: 'a', kind: 'video', category: 'movie', age: 0 },
    { id: 'b', kind: 'video', category: 'movie', age: 17 },
    { id: 'c', kind: 'video', category: 'movie', genres: ['Animación'] },
    { id: 'd', kind: 'video', category: 'movie', genres: ['Drama'] },
    { id: 'e', kind: 'video', category: 'show', showId: 's1' },
    { id: 'f', kind: 'video', category: 'show', showId: 's2' },
    { id: 'g', kind: 'audio' },
  ];
  const shows = [{ id: 's1', age: 7 }, { id: 's2', age: 14 }];
  const r = ninos.filterLibrary({ items, shows }, 12);
  assert.deepEqual(r.items.map((i) => i.id), ['a', 'c', 'e', 'g']);
  assert.deepEqual(r.shows.map((s) => s.id), ['s1']);
  assert.equal(ninos.filterLibrary({ items, shows }, 0).items.length, items.length);
});

test('«Porque viste…» y «Recomendado para ti»', () => {
  const mk = (id, genres, extra = {}) => ({ id, kind: 'video', category: 'movie', title: id, genres, cast: [], ...extra });
  const items = [
    mk('ciencia1', ['Ciencia ficción', 'Aventura'], { tmdbId: 1, tmdbRecs: [2, 3] }),
    mk('ciencia2', ['Ciencia ficción'], { tmdbId: 2 }),
    mk('ciencia3', ['Ciencia ficción', 'Aventura'], { tmdbId: 3 }),
    mk('aventura', ['Aventura'], { tmdbId: 4 }),
    mk('drama1', ['Drama'], { tmdbId: 5 }),
    mk('drama2', ['Drama', 'Romance'], { tmdbId: 6 }),
    mk('terror', ['Terror'], { tmdbId: 7 }),
  ];
  const progress = { ciencia1: { t: 0, duration: 6000, finished: true, updatedAt: 100 } };
  const rows = recommend({ items, shows: [], progress, ratings: { terror: -1 } });
  const because = rows.find((r) => r.kind === 'because');
  assert.equal(because.title, 'Porque viste ciencia1');
  assert.deepEqual(because.titles.slice(0, 2).map((t) => t.id).sort(), ['ciencia2', 'ciencia3']);
  assert.ok(!because.titles.some((t) => t.id === 'ciencia1' || t.id === 'terror'));
  const forYou = rows.find((r) => r.kind === 'foryou');
  assert.ok(forYou && forYou.titles[0].id.startsWith('ciencia'));
  assert.ok(!forYou.titles.some((t) => t.id === 'terror'));
  // Sin nada visto ni calificado no hay filas.
  assert.deepEqual(recommend({ items, shows: [] }), []);
});

// ---------- Servidor de verdad ----------
const PORT = 19900 + Math.floor(Math.random() * 90);
const base = `http://127.0.0.1:${PORT}`;
let server; let root; let admin;
const call = (tok, u, opts = {}) => fetch(`${base}${u}`, { ...opts, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}`, ...(opts.headers || {}) } });

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ticovibes-descubrir-'));
  const movie = (name, nfo) => {
    const dir = path.join(root, 'Peliculas', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${name}.mp4`), Buffer.alloc(2048));
    fs.writeFileSync(path.join(dir, `${name}.nfo`), `<movie><title>${name.replace(/ \(\d+\)/, '')}</title>${nfo}</movie>`);
    return dir;
  };
  const d = movie('Dibujos (2020)', '<mpaa>G</mpaa><genre>Animación</genre>');
  fs.writeFileSync(path.join(d, 'Dibujos (2020)-trailer.mp4'), Buffer.from('tráiler de prueba'));
  movie('Miedo (2019)', '<mpaa>R</mpaa><genre>Terror</genre>');
  movie('Familia (2021)', '<genre>Familia</genre>');
  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD: '',
      DATA_DIR: path.join(root, 'data'), MOVIE_DIRS: path.join(root, 'Peliculas'), HWACCEL: 'none' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let log = '';
  server.stdout.on('data', (x) => { log += x; });
  await new Promise((resolve) => { const t = setInterval(() => { if (log.includes('listo')) { clearInterval(t); resolve(); } }, 50); });
  admin = (await (await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Admin', pin: '123456' }) })).json()).token;
  for (let i = 0; i < 100; i++) {
    const lib = await (await call(admin, '/api/library')).json();
    if (lib.items && lib.items.length >= 3) break;
    await new Promise((r) => setTimeout(r, 100));
  }
});

after(async () => {
  if (!server) return;
  if (server.exitCode === null) { const exited = new Promise((r) => server.once('exit', r)); server.kill(); await exited; }
  fs.rmSync(root, { recursive: true, force: true });
});

test('perfil infantil, me gusta y tráiler propio en el servidor', async () => {
  const lib = await (await call(admin, '/api/library')).json();
  const byTitle = Object.fromEntries(lib.items.map((i) => [i.title, i]));
  assert.equal(byTitle.Dibujos.age, 0);
  assert.equal(byTitle.Miedo.age, 17);
  assert.equal(byTitle.Dibujos.trailerExt, 'mp4');
  assert.equal(byTitle.Dibujos.trailerFile, undefined); // la ruta del disco no sale
  const tr = await call(admin, `/trailer/${byTitle.Dibujos.id}`);
  assert.equal(tr.status, 200);
  assert.equal(await tr.text(), 'tráiler de prueba');

  // Me gusta / no es para mí.
  let r = await call(admin, `/api/me/ratings/${byTitle.Miedo.id}`, { method: 'PUT', body: JSON.stringify({ value: -1 }) });
  assert.deepEqual(await r.json(), { [byTitle.Miedo.id]: -1 });
  r = await call(admin, `/api/me/ratings/${byTitle.Dibujos.id}`, { method: 'PUT', body: JSON.stringify({ value: 2 }) });
  assert.equal((await r.json())[byTitle.Dibujos.id], 2);
  assert.equal((await call(admin, `/api/me/ratings/${'0'.repeat(16)}`, { method: 'PUT', body: '{"value":1}' })).status, 404);
  const recs = await (await call(admin, '/api/me/recommendations')).json();
  assert.ok(Array.isArray(recs.rows));

  // Perfil infantil de 7: no ve la de terror ni puede pedirla por su id.
  r = await call(admin, '/api/admin/users', { method: 'POST', body: JSON.stringify({ name: 'Nena', kids: 7 }) });
  const kid = await r.json();
  assert.equal(kid.kids, 7);
  assert.equal((await call(admin, `/api/admin/users/${kid.id}`, { method: 'PUT', body: JSON.stringify({ isAdmin: true, pin: '654321' }) })).status, 400);
  const login = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId: kid.id }) })).json();
  const klib = await (await call(login.token, '/api/library')).json();
  assert.deepEqual(klib.items.map((i) => i.title).sort(), ['Dibujos', 'Familia']);
  assert.equal(klib.me.kids, 7);
  assert.equal((await call(login.token, `/stream/${byTitle.Miedo.id}?direct=1`)).status, 404);
  assert.equal((await call(login.token, `/art/${byTitle.Miedo.id}`)).status, 404);
});
