// Metadatos de internet con servidores falsos de TMDB, MusicBrainz y Cover Art Archive.
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let root;
let mock;
let server;
let base;
const seen = [];

function put(rel, content = 'x') {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

const deeplSeen = [];
function startMock() {
  return new Promise((resolve) => {
    mock = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://x');
      seen.push({ path: url.pathname, query: Object.fromEntries(url.searchParams), ua: req.headers['user-agent'], auth: req.headers.authorization });
      const json = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      const p = url.pathname;
      if (p.startsWith('/img/')) { res.writeHead(200, { 'Content-Type': 'image/jpeg' }); return res.end(`IMG${p}`); }
      if (p === '/tmdb/search/movie') {
        if (url.searchParams.get('api_key') !== 'clave123') { res.writeHead(401); return res.end(); }
        return json({ results: [{ id: 603, title: 'Matrix', release_date: '1999-03-31', overview: 'Un hacker…', poster_path: '/p.jpg', backdrop_path: '/b.jpg' }] });
      }
      if (p === '/tmdb/movie/603') return json({ title: 'Matrix', release_date: '1999-03-31', overview: 'Un hacker descubre la verdad.', genres: [{ name: 'Acción' }, { name: 'Ciencia ficción' }], vote_average: 8.24, runtime: 136,
        tagline: '', translations: { translations: [{ iso_639_1: 'es', iso_3166_1: 'ES', data: { tagline: 'Lema de España' } }, { iso_639_1: 'en', iso_3166_1: 'US', data: { tagline: 'Free your mind' } }] } });
      if (p === '/deepl/v2/translate' && req.method === 'POST') {
        let body = ''; req.on('data', (d) => { body += d; });
        return req.on('end', () => { const b = JSON.parse(body); deeplSeen.push({ ...b, auth: req.headers.authorization });
          json({ translations: [{ text: b.text[0] === 'Free your mind' ? 'Libera tu mente' : '?' }] }); });
      }
      if (p === '/tmdb/search/tv') return json({ results: [{ id: 4607, name: 'Lost', first_air_date: '2004-09-22', overview: 'Sobrevivientes en una isla.', poster_path: '/lost.jpg' }] });
      if (p === '/tmdb/tv/4607') return json({ name: 'Lost', first_air_date: '2004-09-22', overview: 'Sobrevivientes en una isla.', genres: [{ name: 'Misterio' }], vote_average: 7.9, tagline: 'Perdidos en la isla', seasons: [{ season_number: 1, name: 'Temporada 1', poster_path: '/s1.jpg' }] });
      if (p === '/tmdb/tv/4607/season/1') return json({ episodes: [{ episode_number: 1, name: 'Piloto (1)', overview: 'El avión cae.', still_path: '/e1.jpg' }, { episode_number: 2, name: 'Piloto (2)', overview: 'Siguen.', still_path: '/e2.jpg' }] });
      if (p === '/mb/release-group/') return json({ 'release-groups': [{ id: 'rg-1', score: 100, 'first-release-date': '2004-05-01' }] });
      if (p === '/caa/release-group/rg-1/front-500') { res.writeHead(302, { Location: '/img/cover-rg-1.jpg' }); return res.end(); }
      res.writeHead(404); res.end();
    }).listen(0, '127.0.0.1', () => resolve(mock.address().port));
  });
}

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ticovibes-online-'));
  put('Peliculas/The.Matrix.1999.1080p/The.Matrix.1999.1080p.mp4');
  put('Series/Lost (2004)/Season 01/Lost S01E01.mkv');
  put('Series/Lost (2004)/Season 01/Lost S01E02.mkv');
  put('Musica/Artista/Disco/01.mp3');
  const mockPort = await startMock();
  const m = `http://127.0.0.1:${mockPort}`;
  const port = 19000 + Math.floor(Math.random() * 900);
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD: '',
      DATA_DIR: path.join(root, 'data'), FFMPEG_PATH: '/nonexistent/ffmpeg', FFPROBE_PATH: '/nonexistent/ffprobe',
      MOVIE_DIRS: path.join(root, 'Peliculas'), SHOW_DIRS: path.join(root, 'Series'), MUSIC_DIRS: path.join(root, 'Musica'),
      TMDB_API_KEY: 'clave123', DEEPL_API_KEY: 'llave:fx', DEEPL_API_URL: `${m}/deepl`, TMDB_API_URL: `${m}/tmdb`, YOUTUBE_URL: `${m}/yt`, TMDB_IMAGE_URL: `${m}/img`, MB_API_URL: `${m}/mb`, CAA_URL: `${m}/caa` },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve) => server.stdout.on('data', (d) => { if (String(d).includes('listo')) resolve(); }));
  // Crear el administrador y mandar su token en todas las consultas de las pruebas.
  const setup = await (await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Admin', pin: '123456' }) })).json();
  const realFetch = globalThis.fetch;
  globalThis.fetch = (u, opts = {}) => (String(u).startsWith(base) && !(opts.headers || {}).Authorization
    ? realFetch(u, { ...opts, headers: { ...(opts.headers || {}), Authorization: `Bearer ${setup.token}` } })
    : realFetch(u, opts));
  // Esperar a que termine la descarga en segundo plano.
  for (let i = 0; i < 50; i++) {
    const st = await (await fetch(`${base}/api/metadata`)).json();
    if (!st.status.running && st.status.done > 0) break;
    await new Promise((r) => setTimeout(r, 100));
  }
});

after(async () => {
  if (server.exitCode === null) {
    const exited = new Promise((r) => server.once('exit', r));
    server.kill();
    await exited;
  }
  mock.close();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const library = async () => (await fetch(`${base}/api/library`)).json();

test('película: datos y póster de TMDB, en el idioma elegido', async () => {
  const movie = (await library()).items.find((i) => i.category === 'movie');
  assert.strictEqual(movie.title, 'Matrix');
  assert.strictEqual(movie.plot, 'Un hacker descubre la verdad.');
  assert.deepStrictEqual(movie.genres, ['Acción', 'Ciencia ficción']);
  assert.strictEqual(movie.rating, 8.2);
  assert.strictEqual(await (await fetch(`${base}/art/${movie.id}`)).text(), 'IMG/img/w500/p.jpg');
  assert.strictEqual(await (await fetch(`${base}${movie.backdrop}`)).text(), 'IMG/img/w1280/b.jpg');
  const search = seen.find((s) => s.path === '/tmdb/search/movie');
  assert.strictEqual(search.query.query, 'The Matrix');
  assert.strictEqual(search.query.year, '1999');
  assert.strictEqual(search.query.language, 'es-MX');
});

test('serie: póster, temporada y nombres de episodios', async () => {
  const data = await library();
  const show = data.shows[0];
  assert.strictEqual(show.plot, 'Sobrevivientes en una isla.');
  assert.strictEqual(await (await fetch(`${base}/art/${show.id}`)).text(), 'IMG/img/w500/lost.jpg');
  assert.strictEqual(await (await fetch(`${base}/art/${show.id}?season=1`)).text(), 'IMG/img/w342/s1.jpg');
  const eps = data.items.filter((i) => i.category === 'show').sort((a, b) => a.episode - b.episode);
  assert.deepStrictEqual(eps.map((e) => e.title), ['Piloto (1)', 'Piloto (2)']);
  assert.strictEqual(await (await fetch(`${base}/art/${eps[0].id}`)).text(), 'IMG/img/w300/e1.jpg');
});

test('la clave nunca se devuelve al navegador', async () => {
  const st = await (await fetch(`${base}/api/metadata`)).json();
  assert.strictEqual(st.tmdbConfigured, true);
  assert.ok(!JSON.stringify(st).includes('clave123'));
  assert.ok(!JSON.stringify(await library()).includes('clave123'));
});

test('música: portada de MusicBrainz + Cover Art Archive, con User-Agent propio', async () => {
  const m = `http://127.0.0.1:${mock.address().port}`;
  Object.assign(process.env, { MB_API_URL: `${m}/mb`, CAA_URL: `${m}/caa` });
  delete require.cache[require.resolve('../src/online')];
  const { Online } = require('../src/online');
  const o = new Online({ dataDir: path.join(root, 'data2') });
  o.lastMb = 0;
  await o.fetchAlbum('k1', 'Artista', 'Disco "Uno"');
  const entry = o.store.get('album:k1');
  assert.strictEqual(entry.mbid, 'rg-1');
  assert.strictEqual(entry.year, 2004);
  assert.strictEqual(fs.readFileSync(entry.cover, 'utf8'), 'IMG/img/cover-rg-1.jpg');
  const q = seen.find((x) => x.path === '/mb/release-group/');
  assert.match(q.ua, /^TicoVibes\//);
  assert.strictEqual(q.query.query, 'releasegroup:"Disco Uno" AND artist:"Artista"');
});

test('actualizar álbum: olvida la búsqueda vieja (incluso "no encontrado") y vuelve a bajar la portada', async () => {
  const { Online } = require('../src/online');
  const o = new Online({ dataDir: path.join(root, 'data3') });
  o.lastMb = 0;
  const song = { id: 's1', kind: 'audio', album: 'Disco', artist: 'Artista' };
  const lib = { items: new Map([['s1', song]]), shows: new Map() };
  // Antes no se encontró (y no se reintentaría hasta dentro de un mes).
  const key = require('node:crypto').createHash('sha1').update('artista|disco').digest('hex').slice(0, 16);
  o.store.set(`album:${key}`, { notFound: true, fetchedAt: Date.now() });
  const before = seen.filter((x) => x.path === '/mb/release-group/').length;
  const r = await o.refreshAlbums(lib, [song], [song]);
  assert.deepStrictEqual(r, { cover: 'internet', error: null });
  assert.strictEqual(seen.filter((x) => x.path === '/mb/release-group/').length, before + 1);
  assert.strictEqual(fs.readFileSync(song.onlineImage, 'utf8'), 'IMG/img/cover-rg-1.jpg');
  // Con portada propia (cover.jpg) no se busca en internet.
  const local = { ...song, id: 's2', imageFile: '/x/cover.jpg' };
  assert.deepStrictEqual(await o.refreshAlbums(lib, [local], [local]), { cover: 'local', error: null });
});

test('Identificar: /api/identify busca en TMDB y avisa que Matrix ya está', async () => {
  const r = await (await fetch(`${base}/api/identify?type=pelicula&q=matrix`)).json();
  assert.strictEqual(r.results[0].title, 'Matrix');
  assert.strictEqual(r.results[0].have, true);
  assert.strictEqual(r.results[0].extId, 'tmdb:movie:603');
  const bad = await fetch(`${base}/api/identify?type=pelicula&q=m`);
  assert.strictEqual(bad.status, 400);
});

test('lema: es-MX si TMDB lo tiene; si no, el de inglés traducido con DeepL (no el de España)', async () => {
  const data = await library();
  assert.strictEqual(data.shows[0].tagline, 'Perdidos en la isla');
  const movie = data.items.find((i) => i.category === 'movie');
  assert.strictEqual(movie.tagline, 'Libera tu mente');
  assert.strictEqual(deeplSeen[0].target_lang, 'ES');
  assert.strictEqual(deeplSeen[0].auth, 'DeepL-Auth-Key llave:fx');
  assert.ok(seen.find((x) => x.path === '/tmdb/movie/603').query.append_to_response.includes('translations'));
});

test('probar DeepL: dice si la clave sirve', async () => {
  const r = await (await fetch(`${base}/api/metadata/deepl-test`, { method: 'POST' })).json();
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.text, 'Libera tu mente');
});
