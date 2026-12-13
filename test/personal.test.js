// Biblioteca de música de cada usuario, emisoras favoritas y recientes, "Por país" y Explorar.
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 20080 + Math.floor(Math.random() * 500);
const PUB = PORT + 600;
const base = `http://127.0.0.1:${PORT}`;
const pub = `http://127.0.0.1:${PUB}`;
let server, fake, root, admin, hijo, ids;

function put(rel, content = 'x') {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}
const call = (tok, u, opts = {}) => fetch(u, { ...opts, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}`, ...(opts.headers || {}) } });
const post = (tok, u, body) => call(tok, u, { method: 'POST', body: JSON.stringify(body) });

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ticovibes-personal-'));
  put('Peliculas/Matrix (1999)/Matrix (1999).mp4', Buffer.alloc(1000, 1));
  put('Musica/Artista/Album/01 Uno.mp3', '0123456789');
  put('Musica/Artista/Album/02 Dos.mp3', '0123456789');
  put('Musica/Otra/Disco/01 Tres.mp3', '0123456789');
  fake = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    const u = new URL(req.url, 'http://x');
    res.end(JSON.stringify([{ stationuuid: `uuid-${u.searchParams.get('countrycode') || u.searchParams.get('name')}`, name: 'W Radio',
      url: 'http://127.0.0.1:1/w.mp3', countrycode: u.searchParams.get('countrycode') || 'MX', tags: 'noticias' }]));
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), PUBLIC_PORT: String(PUB), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD: '',
      DATA_DIR: path.join(root, 'data'), FFMPEG_PATH: '/nonexistent/ffmpeg', FFPROBE_PATH: '/nonexistent/ffprobe',
      RADIO_BROWSER_URL: `http://127.0.0.1:${fake.address().port}`,
      MOVIE_DIRS: path.join(root, 'Peliculas'), MUSIC_DIRS: path.join(root, 'Musica') },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve) => server.stdout.on('data', (d) => { if (String(d).includes('listo')) resolve(); }));
  admin = (await (await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Hernan', pin: '123456' }) })).json()).token;
  const h = await (await post(admin, `${base}/api/admin/users`, { name: 'Hijo' })).json();
  hijo = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId: h.id }) })).json()).token;
  const lib = await (await call(admin, `${base}/api/library`)).json();
  ids = Object.fromEntries(lib.items.map((i) => [i.title, i.id]));
});

after(async () => {
  if (server.exitCode === null) { const e = new Promise((r) => server.once('exit', r)); server.kill(); await e; }
  fake.close();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test('cada usuario tiene su propia biblioteca de música', async () => {
  assert.deepStrictEqual((await (await call(hijo, `${base}/api/me/music`)).json()).songs, []);
  const r = await (await post(hijo, `${base}/api/me/music`, { add: [ids.Uno, ids.Dos, 'malo'] })).json();
  assert.deepStrictEqual(r.songs.sort(), [ids.Uno, ids.Dos].sort());
  const r2 = await (await post(hijo, `${base}/api/me/music`, { remove: [ids.Dos] })).json();
  assert.deepStrictEqual(r2.songs, [ids.Uno]);
  assert.deepStrictEqual((await (await call(admin, `${base}/api/me/music`)).json()).songs, []);
});

test('emisoras: favoritas, recientes, destacadas y por país', async () => {
  const cr = (await (await call(hijo, `${base}/api/radio/country/CR`)).json()).stations;
  assert.ok(cr.length > 50, 'la lista de la casa trae las emisoras de Costa Rica');
  const featured = (await (await call(hijo, `${base}/api/radio/featured`)).json()).stations;
  assert.strictEqual(featured.length, 8);
  const countries = (await (await call(hijo, `${base}/api/radio/countries`)).json()).countries;
  assert.strictEqual(countries[0].code, 'CR');
  const mx = (await (await call(hijo, `${base}/api/radio/country/MX`)).json()).stations;
  assert.strictEqual(mx.length, 1);
  assert.match(mx[0].stream, /^\/radio\/[a-f0-9]{12}$/);
  let r = await (await post(hijo, `${base}/api/me/radio/favorite`, { id: mx[0].id })).json();
  assert.deepStrictEqual(r.favorites.map((s) => s.name), ['W Radio']);
  r = await (await post(hijo, `${base}/api/me/radio/played`, { id: cr[0].id })).json();
  r = await (await post(hijo, `${base}/api/me/radio/played`, { id: mx[0].id })).json();
  assert.deepStrictEqual(r.recent.map((s) => s.id), [mx[0].id, cr[0].id]);
  r = await (await post(hijo, `${base}/api/me/radio/favorite`, { id: mx[0].id, on: false })).json();
  assert.deepStrictEqual(r.favorites, []);
  assert.strictEqual((await post(hijo, `${base}/api/me/radio/favorite`, { id: 'abcdefabcdef' })).status, 404);
  // Destacar una emisora (solo el administrador).
  assert.strictEqual((await call(hijo, `${base}/api/radio/${cr[3].id}`, { method: 'PUT', body: JSON.stringify({ featured: true }) })).status, 403);
  await call(admin, `${base}/api/radio/${cr[3].id}`, { method: 'PUT', body: JSON.stringify({ featured: true }) });
  assert.deepStrictEqual((await (await call(hijo, `${base}/api/radio/featured`)).json()).stations.map((s) => s.id), [cr[3].id]);
  const found = (await (await call(hijo, `${base}/api/radio/find?q=w%20radio`)).json()).stations;
  assert.ok(found.some((s) => s.name === 'W Radio'));
});

test('Explorar: lo más escuchado, lo que tiene la familia, lo que ven los demás', async () => {
  await post(admin, `${base}/api/played/${ids.Tres}`, {});
  await post(admin, `${base}/api/played/${ids.Tres}`, {});
  await post(hijo, `${base}/api/played/${ids.Uno}`, {});
  await post(admin, `${base}/api/progress/${ids.Matrix}`, { t: 60, duration: 6000 });
  // Sin ser amigos, nada de lo de Hernan le aparece al hijo.
  const solo = await (await call(hijo, `${base}/api/explore`)).json();
  assert.deepStrictEqual(solo.topMusic, [ids.Uno]);
  assert.deepStrictEqual(solo.topVideo, []);
  assert.deepStrictEqual(solo.watching, []);
  // Se hacen amigos: el hijo manda la solicitud por correo y Hernan la acepta.
  await call(admin, `${base}/api/me`, { method: 'PUT', body: JSON.stringify({ email: 'hernan@example.com', currentPin: '123456' }) });
  assert.strictEqual((await post(hijo, `${base}/api/me/completar`, { email: 'hijo@example.com', pin: '4321' })).status, 200);
  await post(hijo, `${base}/api/me/friends`, { email: 'hernan@example.com' });
  const pend = await (await call(admin, `${base}/api/me/friends`)).json();
  assert.strictEqual((await post(admin, `${base}/api/me/friends/requests/${pend.incoming[0].id}/accept`, {})).status, 200);
  const ex = await (await call(hijo, `${base}/api/explore`)).json();
  assert.deepStrictEqual(ex.topMusic, [ids.Tres, ids.Uno]);
  assert.deepStrictEqual(ex.topVideo, [ids.Matrix]);
  assert.deepStrictEqual(ex.watching.map((w) => [w.name, w.id]), [['Hernan', ids.Matrix]]);
  assert.ok(ex.newest.length >= 4);
  // Lo que la familia tiene en su biblioteca y yo no.
  await post(admin, `${base}/api/me/music`, { add: [ids.Uno, ids.Tres] });
  const ex2 = await (await call(hijo, `${base}/api/explore`)).json();
  assert.deepStrictEqual(ex2.family, [{ user: ex2.family[0].user, name: 'Hernan', songs: [ids.Tres] }]);
  // Sorpréndeme: solo canciones (nada de video) y nada de lo que la persona ya tiene en su biblioteca.
  const exAdmin = await (await call(admin, `${base}/api/explore`)).json();
  assert.deepStrictEqual(exAdmin.surprise, [ids.Dos]);
  assert.strictEqual(ex2.surprise.length, 2);
  assert.ok(!ex2.surprise.includes(ids.Uno) && !ex2.surprise.includes(ids.Matrix));
  // Por internet no sale nada de video.
  const exPub = await (await call(hijo, `${pub}/api/explore`)).json();
  assert.deepStrictEqual(exPub.topVideo, []);
  assert.deepStrictEqual(exPub.watching, []);
  assert.ok(!exPub.newest.includes(ids.Matrix));
  assert.strictEqual((await post(hijo, `${pub}/api/played/${ids.Matrix}`, {})).status, 404);
  assert.strictEqual((await call(hijo, `${pub}/api/me/music`)).status, 200);
});

test('Tu año en TicoVibes: cuenta las reproducciones de cada persona y arma su resumen', async () => {
  const year = new Date().getFullYear();
  await post(admin, `${base}/api/played/${ids.Tres}`, { seconds: 120 });
  await post(hijo, `${base}/api/played/${ids.Dos}`, { seconds: 30 });
  const r = await (await call(admin, `${base}/api/me/resumen`)).json();
  assert.strictEqual(r.year, year);
  assert.ok(r.years.includes(year));
  assert.strictEqual(r.plays, 3); // las dos del test de Explorar + esta
  assert.strictEqual(r.topSongs[0].id, ids.Tres);
  assert.strictEqual(r.topSongs[0].plays, 3);
  assert.strictEqual(r.topArtists[0].name, 'Otra');
  assert.strictEqual(r.songs, 1);
  assert.ok(r.firstSong && r.firstSong.id === ids.Tres);
  assert.strictEqual(r.house.people, 2);
  assert.strictEqual(r.house.topFan, true);
  assert.ok(r.style && r.style.name);
  // Lo de otra persona no se mezcla.
  const h = await (await call(hijo, `${base}/api/me/resumen`)).json();
  assert.deepStrictEqual(h.topSongs.map((s) => s.id).sort(), [ids.Dos, ids.Uno].sort());
  // Por internet también se puede ver (solo la música, sin películas ni series).
  const p = await call(admin, `${pub}/api/me/resumen`);
  assert.strictEqual(p.status, 200);
  assert.strictEqual((await p.json()).video, null);
  assert.strictEqual((await call(admin, `${base}/api/me/resumen?year=1999`)).status, 400);
});

test('playlists de cada usuario: crear, agregar, ordenar, renombrar y borrar', async () => {
  assert.deepStrictEqual((await (await call(admin, `${base}/api/me/playlists`)).json()).playlists, []);
  assert.strictEqual((await post(admin, `${base}/api/me/playlists`, { name: '   ' })).status, 400);
  // Solo entran canciones (la película no) y sin repetir.
  const pl = await (await post(admin, `${base}/api/me/playlists`, { name: 'Para el carro', songs: [ids.Uno, ids.Uno, ids.Matrix] })).json();
  assert.match(pl.id, /^[a-f0-9]{12}$/);
  assert.deepStrictEqual(pl.songs, [ids.Uno]);
  // Lo que entra a una playlist también queda en Mi biblioteca.
  assert.ok((await (await call(admin, `${base}/api/me/music`)).json()).songs.includes(ids.Uno));
  const u = `${base}/api/me/playlists/${pl.id}`;
  let r = await (await call(admin, u, { method: 'PUT', body: JSON.stringify({ add: [ids.Tres, ids.Dos, ids.Uno] }) })).json();
  assert.deepStrictEqual(r.songs, [ids.Uno, ids.Tres, ids.Dos]);
  r = await (await call(admin, u, { method: 'PUT', body: JSON.stringify({ songs: [ids.Dos, ids.Uno, ids.Tres], remove: [ids.Uno], name: 'Viaje' }) })).json();
  assert.deepStrictEqual(r.songs, [ids.Dos, ids.Tres]);
  assert.strictEqual(r.name, 'Viaje');
  // Cada quien ve solo las suyas; por internet también se pueden usar.
  assert.deepStrictEqual((await (await call(hijo, `${base}/api/me/playlists`)).json()).playlists, []);
  assert.strictEqual((await call(hijo, u)).status, 404);
  assert.strictEqual((await call(hijo, u, { method: 'DELETE' })).status, 404);
  assert.strictEqual((await (await call(admin, `${pub}/api/me/playlists`)).json()).playlists[0].name, 'Viaje');
  assert.strictEqual((await call(admin, `${pub}/api/me/playlists/${pl.id}`)).status, 200);
  assert.strictEqual((await call(admin, u, { method: 'DELETE' })).status, 200);
  assert.deepStrictEqual((await (await call(admin, `${base}/api/me/playlists`)).json()).playlists, []);
});
