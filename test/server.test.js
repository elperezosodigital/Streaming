// Pruebas de extremo a extremo: arranca el servidor con una biblioteca de prueba.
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

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'streaming-test-'));
  fs.mkdirSync(path.join(root, 'Videos', 'Peliculas'), { recursive: true });
  fs.mkdirSync(path.join(root, 'Musica', 'Artista', 'Album'), { recursive: true });
  // Archivos falsos: el contenido no importa para listar y servir por rangos.
  fs.writeFileSync(path.join(root, 'Videos', 'Peliculas', 'Mi_pelicula.mp4'), Buffer.alloc(1000, 1));
  fs.writeFileSync(path.join(root, 'Videos', 'notas.txt'), 'no es video');
  fs.writeFileSync(path.join(root, 'Videos', '.oculto.mp4'), 'x');
  fs.writeFileSync(path.join(root, 'Musica', 'Artista', 'Album', '01 Cancion.mp3'), Buffer.from('0123456789'));

  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', CONFIG: '/nonexistent',
      VIDEO_DIRS: path.join(root, 'Videos'), MUSIC_DIRS: path.join(root, 'Musica'), PASSWORD: '' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve) => server.stdout.on('data', (d) => { if (String(d).includes('Listo')) resolve(); }));
});

after(() => {
  server.kill();
  fs.rmSync(root, { recursive: true, force: true });
});

async function library() {
  return (await fetch(`${base}/api/library`)).json();
}

test('lista solo videos y música, sin rutas del disco', async () => {
  const data = await library();
  const titles = data.items.map((i) => i.title).sort();
  assert.deepStrictEqual(titles, ['01 Cancion', 'Mi pelicula']);
  const song = data.items.find((i) => i.kind === 'audio');
  assert.strictEqual(song.folder, 'Artista / Album');
  assert.ok(!JSON.stringify(data).includes(root), 'no debe exponer rutas');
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

test('no sirve archivos fuera de la biblioteca', async () => {
  assert.strictEqual((await fetch(`${base}/stream/0000000000000000`)).status, 404);
  assert.strictEqual((await fetch(`${base}/..%2F..%2Fetc%2Fpasswd`)).status, 404);
});

test('re-escanea y encuentra archivos nuevos', async () => {
  fs.writeFileSync(path.join(root, 'Musica', 'nueva.flac'), 'x');
  const r = await fetch(`${base}/api/rescan`, { method: 'POST' });
  assert.strictEqual((await r.json()).total, 3);
});

test('sirve el reproductor web', async () => {
  const r = await fetch(`${base}/`);
  assert.strictEqual(r.status, 200);
  assert.match(await r.text(), /Mi Streaming/);
});
