// Pruebas de extremo a extremo: arranca el servidor con una biblioteca de prueba
// ordenada como en Jellyfin. No necesita ffmpeg (los archivos son falsos).
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 18080 + Math.floor(Math.random() * 1000);
const base = `http://127.0.0.1:${PORT}`;
let server;
let root;

function put(rel, content = 'x') {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ticovibes-test-'));
  put('Peliculas/Matrix (1999)/Matrix (1999).mp4', Buffer.alloc(1000, 1));
  put('Peliculas/Matrix (1999)/Matrix (1999)-trailer.mp4');
  put('Peliculas/Matrix (1999)/extras/Making of.mp4');
  put('Peliculas/Matrix (1999)/poster.jpg', 'JPG');
  put('Peliculas/Matrix (1999)/Matrix (1999).es.srt', '1\r\n00:00:01,000 --> 00:00:02,500\r\nHola se\xf1or\r\n');
  put('Peliculas/Matrix (1999)/movie.nfo', '<movie><title>The Matrix</title><year>1999</year><plot>Neo &amp; Trinity.</plot></movie>');
  put('Peliculas/notas.txt', 'no es video');
  put('Peliculas/.oculto.mp4');
  put('Series/Lost (2004)/tvshow.nfo', '<tvshow><title>Lost</title><plot>Una isla.</plot></tvshow>');
  put('Series/Lost (2004)/Season 01/Lost S01E01 Piloto.mkv');
  put('Series/Lost (2004)/Season 01/Lost S01E02.mkv');
  put('Series/Lost (2004)/Season 02/Lost - 2x01 - Hombre de ciencia.mp4');
  put('Musica/Artista/Album/01 Cancion.mp3', '0123456789');
  put('Musica/Artista/Album/cover.jpg', 'JPG');

  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD: '',
      DATA_DIR: path.join(root, 'data'), FFMPEG_PATH: '/nonexistent/ffmpeg', FFPROBE_PATH: '/nonexistent/ffprobe',
      MOVIE_DIRS: path.join(root, 'Peliculas'), SHOW_DIRS: path.join(root, 'Series'), MUSIC_DIRS: path.join(root, 'Musica') },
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
});

after(async () => {
  if (server.exitCode === null) {
    const exited = new Promise((r) => server.once('exit', r));
    server.kill();
    await exited;
  }
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

async function library() {
  return (await fetch(`${base}/api/library`)).json();
}
const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('películas: nombre del .nfo, sin extras ni trailers, con subtítulos', async () => {
  const movies = (await library()).items.filter((i) => i.category === 'movie');
  assert.strictEqual(movies.length, 1);
  assert.strictEqual(movies[0].title, 'The Matrix');
  assert.strictEqual(movies[0].year, 1999);
  assert.strictEqual(movies[0].plot, 'Neo & Trinity.');
  assert.deepStrictEqual(movies[0].subtitles, [{ lang: 'es', label: 'Español' }]);
});

test('series: temporadas y episodios', async () => {
  const data = await library();
  assert.strictEqual(data.shows.length, 1);
  assert.strictEqual(data.shows[0].name, 'Lost');
  const eps = data.items.filter((i) => i.category === 'show')
    .map((i) => `${i.season}x${i.episode} ${i.title}`).sort();
  assert.deepStrictEqual(eps, ['1x1 Piloto', '1x2 Episodio 2', '2x1 Hombre de ciencia']);
});

test('no expone rutas del disco', async () => {
  const text = JSON.stringify(await library());
  assert.ok(!text.includes(root), 'no debe exponer rutas');
});

test('sirve el archivo completo y por rangos', async () => {
  const song = (await library()).items.find((i) => i.kind === 'audio');
  const full = await fetch(`${base}/stream/${song.id}`);
  assert.strictEqual(full.status, 200);
  assert.strictEqual(await full.text(), '0123456789');

  const part = await fetch(`${base}/stream/${song.id}`, { headers: { Range: 'bytes=2-4' } });
  assert.strictEqual(part.status, 206);
  assert.strictEqual(part.headers.get('content-range'), 'bytes 2-4/10');
  assert.strictEqual(await part.text(), '234');

  const tail = await fetch(`${base}/stream/${song.id}`, { headers: { Range: 'bytes=-3' } });
  assert.strictEqual(await tail.text(), '789');

  const bad = await fetch(`${base}/stream/${song.id}`, { headers: { Range: 'bytes=50-' } });
  assert.strictEqual(bad.status, 416);
});

test('carátulas: póster de la película y cover.jpg del álbum', async () => {
  const data = await library();
  for (const it of data.items.filter((i) => i.category !== 'show')) {
    const r = await fetch(`${base}/art/${it.id}`);
    assert.strictEqual(r.status, 200, it.title);
    assert.strictEqual(await r.text(), 'JPG');
  }
});

test('subtítulos .srt en latin1 se convierten a WebVTT', async () => {
  const movie = (await library()).items.find((i) => i.category === 'movie');
  const vtt = await (await fetch(`${base}/api/subs/${movie.id}/0`)).text();
  assert.match(vtt, /^WEBVTT/);
  assert.match(vtt, /00:00:01\.000 --> 00:00:02\.500/);
  assert.match(vtt, /Hola señor/);
});

test('guarda el minuto donde quedaste', async () => {
  const movie = (await library()).items.find((i) => i.category === 'movie');
  await fetch(`${base}/api/progress/${movie.id}`, json('POST', { t: 125.4, duration: 8000 }));
  const progress = await (await fetch(`${base}/api/progress`)).json();
  assert.strictEqual(progress[movie.id].t, 125);
  await fetch(`${base}/api/progress/${movie.id}`, json('POST', { t: 7990, duration: 8000 }));
  const after2 = await (await fetch(`${base}/api/progress`)).json();
  assert.strictEqual(after2[movie.id].finished, true);
});

test('no sirve archivos fuera de la biblioteca', async () => {
  assert.strictEqual((await fetch(`${base}/stream/0000000000000000`)).status, 404);
  assert.strictEqual((await fetch(`${base}/..%2F..%2Fetc%2Fpasswd`)).status, 404);
});

test('bibliotecas: crear, escanear y eliminar desde la API', async () => {
  put('Otra/Up (2009).mp4');
  let r = await fetch(`${base}/api/libraries`, json('POST', { name: 'Disco 2', type: 'movies', paths: ['/no/existe'] }));
  assert.strictEqual(r.status, 400);

  r = await fetch(`${base}/api/libraries`, json('POST', { name: 'Disco 2', type: 'movies', paths: [path.join(root, 'Otra')] }));
  assert.strictEqual(r.status, 201);
  const lib = await r.json();
  await fetch(`${base}/api/libraries/${lib.id}/scan`, { method: 'POST' });
  let titles = (await library()).items.map((i) => i.title);
  assert.ok(titles.includes('Up'));

  const list = await (await fetch(`${base}/api/libraries`)).json();
  assert.strictEqual(list.libraries.length, 4);

  await fetch(`${base}/api/libraries/${lib.id}`, { method: 'DELETE' });
  titles = (await library()).items.map((i) => i.title);
  assert.ok(!titles.includes('Up'));
  assert.ok(titles.includes('The Matrix'), 'las otras bibliotecas se conservan');
});

test('actualizar un solo álbum: canciones nuevas y quitadas, sin tocar lo demás', async () => {
  const song = (await library()).items.find((i) => i.kind === 'audio' && i.folder === 'Artista / Album');
  put('Musica/Artista/Album/02 Otra.mp3', 'abc');
  put('Musica/Artista/Otro Album/01 Nueva.mp3', 'abc'); // otra carpeta: no se debe agregar
  let r = await fetch(`${base}/api/admin/music/refresh`, json('POST', { ids: [song.id] }));
  assert.strictEqual(r.status, 200);
  let out = await r.json();
  assert.strictEqual(out.songs, 2);
  assert.strictEqual(out.added, 1);
  assert.strictEqual(out.removed, 0);
  assert.strictEqual(out.cover, 'local', 'tiene cover.jpg');
  let items = (await library()).items;
  const songs = items.filter((i) => i.folder === 'Artista / Album');
  assert.deepStrictEqual(songs.map((i) => i.title).sort(), ['Cancion', 'Otra']);
  assert.ok(songs.every((i) => i.libraryName === 'Música'));
  assert.ok(!items.some((i) => i.title === 'Nueva'), 'solo se lee la carpeta del álbum');
  assert.ok(items.some((i) => i.title === 'The Matrix'), 'lo demás se conserva');

  fs.unlinkSync(path.join(root, 'Musica/Artista/Album/02 Otra.mp3'));
  out = await (await fetch(`${base}/api/admin/music/refresh`, json('POST', { ids: songs.map((i) => i.id) }))).json();
  assert.strictEqual(out.songs, 1);
  assert.strictEqual(out.removed, 1);
  assert.deepStrictEqual(out.ids, [song.id], 'la canción que sigue conserva su id');

  r = await fetch(`${base}/api/admin/music/refresh`, json('POST', { ids: ['0000000000000000'] }));
  assert.strictEqual(r.status, 404);
  fs.rmSync(path.join(root, 'Musica/Artista/Otro Album'), { recursive: true });
});

test('explorador de carpetas', async () => {
  const data = await (await fetch(`${base}/api/fs?path=${encodeURIComponent(root)}`)).json();
  const names = data.dirs.map((d) => d.name);
  assert.ok(names.includes('Peliculas') && names.includes('Series'));
});

test('sigue enlaces y junctions (p. ej. un SSD montado como carpeta)', async () => {
  // El "disco" vive fuera y se ve como un acceso directo de tipo enlace dentro de otra carpeta.
  put('DiscoMac/Peliculas/Dune (2021)/Dune (2021).mp4');
  put('Enlaces/leeme.txt');
  fs.symlinkSync(path.join(root, 'DiscoMac'), path.join(root, 'Enlaces', 'SSD Mac'), 'junction');
  fs.symlinkSync(path.join(root, 'Enlaces'), path.join(root, 'DiscoMac', 'bucle'), 'junction');
  const data = await (await fetch(`${base}/api/fs?path=${encodeURIComponent(path.join(root, 'Enlaces'))}`)).json();
  assert.deepStrictEqual(data.dirs.map((d) => d.name), ['SSD Mac']);

  const r = await fetch(`${base}/api/libraries`, json('POST', { name: 'SSD Mac', type: 'movies', paths: [path.join(root, 'Enlaces', 'SSD Mac')] }));
  assert.strictEqual(r.status, 201);
  const lib = await r.json();
  await fetch(`${base}/api/libraries/${lib.id}/scan`, { method: 'POST' });
  assert.ok((await library()).items.some((i) => i.title === 'Dune'));
  await fetch(`${base}/api/libraries/${lib.id}`, { method: 'DELETE' });
});

test('estado para la actualización nocturna y APK de Android', async () => {
  let st = await (await fetch(`${base}/api/status`, { headers: { Authorization: 'x' } })).json();
  assert.strictEqual(st.watching, 0);
  let r = await fetch(`${base}/api/app/android`, { headers: { Authorization: 'x' } });
  assert.strictEqual(r.status, 404);
  const dir = path.join(root, 'data', 'apps', 'android');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'TicoVibes.apk'), 'APK!');
  fs.writeFileSync(path.join(dir, 'version.json'), '\uFEFF{"versionCode": 7, "versionName": "1.2.0"}');
  const info = await (await fetch(`${base}/api/app/android`, { headers: { Authorization: 'x' } })).json();
  assert.deepStrictEqual(info, { versionCode: 7, versionName: '1.2.0', size: 4, url: '/app/android.apk' });
  r = await fetch(`${base}/app/android.apk`, { headers: { Authorization: 'x' } });
  assert.strictEqual(r.headers.get('content-type'), 'application/vnd.android.package-archive');
  assert.strictEqual(await r.text(), 'APK!');
});

test('mkv: ?direct=1 manda el original; elegir calidad sin ffmpeg avisa', async () => {
  const ep = (await library()).items.find((i) => i.ext === 'mkv');
  const direct = await fetch(`${base}/stream/${ep.id}?direct=1`, { headers: { Range: 'bytes=0-0' } });
  assert.strictEqual(direct.status, 206);
  const q = await fetch(`${base}/stream/${ep.id}?q=720`);
  assert.strictEqual(q.status, 415);
});

test('campos para la app de Android/Fire TV', async () => {
  const data = await library();
  const ep = data.items.find((i) => i.category === 'show');
  assert.strictEqual(ep.series, 'Lost');
  assert.strictEqual(ep.poster, `/art/${ep.id}`);
  const movie = data.items.find((i) => i.category === 'movie');
  assert.strictEqual(movie.overview, 'Neo & Trinity.');
});

test('versiones livianas: sin ffmpeg se rechaza y no hay versión lista', async () => {
  const movie = (await library()).items.find((i) => i.category === 'movie');
  const r = await fetch(`${base}/api/optimize`, json('POST', { ids: [movie.id] }));
  assert.strictEqual(r.status, 415);
  assert.strictEqual((await fetch(`${base}/stream/${movie.id}?v=liviana`)).status, 404);
});

test('sirve el reproductor web', async () => {
  const r = await fetch(`${base}/`);
  assert.strictEqual(r.status, 200);
  assert.match(await r.text(), /TicoVibes/);
});

test('/tv lleva a la app de Android más nueva publicada en GitHub', async () => {
  const r = await fetch(base + '/tv', { redirect: 'manual' });
  assert.strictEqual(r.status, 302);
  assert.match(r.headers.get('location'), /^https:\/\/github\.com\/elperezosodigital\/Streaming\/releases\/latest\/download\/TicoVibes\.apk$/);
  assert.strictEqual(r.headers.get('cache-control'), 'no-store');
});

test('biblioteca paginada y huella ligera: compatibilidad y límites', async () => {
  const full = await fetch(base + '/api/library');
  assert.strictEqual(full.status, 200);
  const catalog = await full.json();
  assert.ok(catalog.items.length > 0);
  const tag = full.headers.get('X-Tico-Catalog-Tag');
  assert.ok(tag);
  // Cliente nuevo: no manda ETag completo para comprobar expresamente el camino ligero.
  // Si el escáner cambió en ese instante, el servidor debe responder con un catálogo completo.
  let current = tag;
  let light;
  for (let i = 0; i < 5; i++) {
    const r = await fetch(base + '/api/library', { headers: {'X-Tico-Catalog-Tag': current} });
    assert.strictEqual(r.status,200);
    light = await r.json();
    if (light.catalogUnchanged) { assert.ok(r.headers.get('X-Tico-Full-ETag')); break; }
    assert.ok(Array.isArray(light.items));current = r.headers.get('X-Tico-Catalog-Tag');
  }
  assert.strictEqual(light.catalogUnchanged,true);
  assert.strictEqual(light.items,undefined);
  const stale = await (await fetch(base + '/api/library', {headers:{'X-Tico-Catalog-Tag':'obsoleto'}})).json();
  assert.ok(Array.isArray(stale.items));
  const p = await (await fetch(base+'/api/library?limit=1&offset=0&showOffset=0')).json();
  assert.strictEqual(p.items.length,1);
  assert.ok(p.page.totalItems>=catalog.items.length);
  assert.ok(p.page.catalogTag);
  assert.strictEqual((await fetch(base+'/api/library?limit=2001')).status,400);
});

test('paginación rechaza una instantánea obsoleta y conserva los clientes antiguos', async () => {
  const r = await fetch(base + '/api/library?limit=1&snapshot=obsoleto');
  assert.strictEqual(r.status, 409);
  const opt = await fetch(base + '/api/library', { headers: {'X-Tico-Catalog-Delta':'1','X-Tico-Catalog-Tag':'obsoleto'} });
  assert.strictEqual(opt.status,200);
  assert.ok(Array.isArray((await opt.json()).items));
});

test('primera página expone la huella completa para sincronización incremental', async () => {
  const first = await fetch(base+'/api/library?limit=1', {headers:{'X-Tico-Catalog-Delta':'1'}});
  assert.equal(first.status,200);
  const data = await first.json();
  const tag = first.headers.get('X-Tico-Catalog-Tag');
  assert.equal(tag,data.page.catalogTag);
  assert.ok(first.headers.get('X-Tico-Full-ETag'));
  const offset = data.page.nextOffset === null ? data.page.totalItems : data.page.nextOffset;
  const showOffset = data.page.nextShowOffset === null ? data.page.totalShows : data.page.nextShowOffset;
  const next = await fetch(base+'/api/library?limit=1&offset='+offset+'&showOffset='+showOffset+'&snapshot='+encodeURIComponent(tag));
  assert.ok(next.status===200 || next.status===409); // un escaneo concurrente obliga a reiniciar, nunca mezclar
  if(next.status===200){
    const page = (await next.json()).page;
    assert.equal(page.catalogTag,tag);
    assert.equal(page.offset,offset);
    assert.equal(page.showOffset,showOffset);
  }
});

test('consulta de pantalla real: búsqueda, detalle y cursor inválido', async () => {
  const page = await fetch(base + '/api/library?view=movies&q=matrix&limit=1');
  assert.strictEqual(page.status, 200);
  const data = await page.json();
  assert.strictEqual(data.page.total, 1);
  assert.strictEqual(data.rows[0].title, 'The Matrix');
  assert.strictEqual(data.items, undefined);
  const detail = await fetch(base + '/api/library?view=detail&id=' + data.rows[0].id);
  assert.strictEqual(detail.status, 200);
  assert.strictEqual((await detail.json()).row.id, data.rows[0].id);
  const boot = await fetch(base + '/api/library?view=detail&boot=1&id=' + data.rows[0].id);
  assert.strictEqual(boot.status, 200);
  const bootBody = await boot.json();
  assert.ok(bootBody.context.me.id);
  assert.strictEqual(bootBody.row.id, data.rows[0].id);
  assert.strictEqual(bootBody.items, undefined);
  assert.strictEqual((await fetch(base + '/api/library?view=detail&id=missing')).status, 404);
  assert.strictEqual((await fetch(base + '/api/library?view=music&snapshot=' + data.page.snapshot)).status, 409);
  assert.strictEqual((await fetch(base + '/api/library?view=movies&offset=1')).status, 400);
});

test('inicio acotado y navegación remota de audio, series y favoritos via HTTP', async () => {
  const startup = await fetch(base + '/api/library?view=home&boot=1');
  assert.strictEqual(startup.status, 200);
  const h = await startup.json();
  assert.ok(h.context.me.id);
  assert.strictEqual(h.items, undefined);
  assert.strictEqual(h.counts.movies, 1);
  assert.strictEqual(h.counts.shows, 1);
  assert.strictEqual(h.counts.music, 1);
  assert.strictEqual(h.albums.length, 1);
  const albums = await (await fetch(base + '/api/library?view=albums&limit=1')).json();
  assert.strictEqual(albums.rows[0].id, h.albums[0].id);
  const tracks = await (await fetch(base + '/api/library?view=tracks&id=' + albums.rows[0].id)).json();
  assert.strictEqual(tracks.rows.length, 1);
  assert.strictEqual(tracks.rows[0].id, h.albums[0].coverId);
  const artists = await (await fetch(base + '/api/library?view=artists')).json();
  const artistAlbums = await (await fetch(base + '/api/library?view=albums&id=' + artists.rows[0].id)).json();
  assert.strictEqual(artistAlbums.rows[0].id, albums.rows[0].id);
  const eps = await (await fetch(base + '/api/library?view=episodes&id=' + h.shows[0].id)).json();
  assert.strictEqual(eps.rows.length, 3);
  const batch = await (await fetch(base + '/api/library?view=details&ids=' + [h.movies[0].id, 'missing', eps.rows[0].id].join(','))).json();
  assert.deepStrictEqual(batch.rows.map(x => x.id), [h.movies[0].id, eps.rows[0].id]);
  assert.ok(!JSON.stringify({ h, tracks, batch }).includes(root));
});

test('consultas de música personal y continuar viendo usan la identidad HTTP actual', async () => {
  const songs = await (await fetch(base + '/api/library?view=music')).json();
  const song = songs.rows[0];
  const previous = await (await fetch(base + '/api/me/music')).json();
  try {
    await fetch(base + '/api/me/music',json('POST',{remove:[song.id]}));
    const before = await (await fetch(base + '/api/library?view=music&mine=1')).json();
    assert.ok(!before.rows.some(row=>row.id===song.id));
    await fetch(base + '/api/me/music',json('POST',{add:[song.id]}));
    const after = await (await fetch(base + '/api/library?view=music&mine=1')).json();
    assert.ok(after.rows.some(row=>row.id===song.id));
    assert.strictEqual((await fetch(base + '/api/library?view=music&mine=1&snapshot='+before.page.snapshot)).status,409);
  } finally {
    await fetch(base+'/api/me/music',json('POST',previous.songs.includes(song.id)?{add:[song.id]}:{remove:[song.id]}));
  }
  const resume = await fetch(base + '/api/library?view=continue');
  assert.strictEqual(resume.status,200);
  const view = await resume.json();
  assert.ok(view.movies.length<=20 && view.shows.length<=20);
  assert.strictEqual(view.items,undefined);
});
