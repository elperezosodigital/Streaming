// Uso de recursos del server: un trabajo de fondo a la vez, miniaturas que retoman tras un reinicio,
// la biblioteca comprimida y con ETag, y la pantalla Recursos del admin.
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Fondo } = require('../src/fondo');

let hasFfmpeg = false;
try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); hasFfmpeg = true; } catch {}

test('turno de fondo: uno a la vez, y nadie mientras hay algo más importante o está en pausa', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-fondo-'));
  const f = new Fondo({ dataDir: dir });
  let busy = null;
  f.busy = () => busy;
  assert.equal(f.take('miniaturas'), true);
  assert.equal(f.take('miniaturas'), true, 'quien ya tiene el turno lo sigue teniendo');
  assert.equal(f.take('audio'), false, 'el análisis espera a las miniaturas');
  f.free('audio'); // soltar un turno ajeno no hace nada
  assert.equal(f.take('marcas'), false);
  f.free('miniaturas');
  assert.equal(f.take('audio'), true);
  f.free('audio');
  busy = 'alguien está viendo video';
  assert.equal(f.take('audio'), false);
  assert.equal(f.status().waiting, 'alguien está viendo video');
  busy = null;
  f.setPaused(true);
  assert.equal(f.take('audio'), false);
  assert.equal(new Fondo({ dataDir: dir }).paused, true, 'la pausa se guarda');
  f.setPaused(false);
  assert.equal(f.take('audio'), true);
});

test('miniaturas: una hoja por cada 1000 s y siguen donde iban si se cortó', { skip: !hasFfmpeg }, async () => {
  const { Trickplay } = require('../src/trickplay');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-trick-'));
  const file = path.join(dir, 'peli.mp4');
  // 35 minutos de video diminuto, un cuadro por segundo y un cuadro clave cada 10.
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=1', '-t', '2100', '-g', '10',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', file]);
  const st = fs.statSync(file);
  const item = { id: 'peli1', kind: 'video', title: 'Peli', file, size: st.size, mtime: st.mtimeMs, duration: 2100 };
  const t = new Trickplay({ dataDir: path.join(dir, 'data') });
  t.enabled = true;
  t.lib = { items: new Map([[item.id, item]]) };

  // Como si el server se hubiera reiniciado con la primera hoja ya hecha: la deja y hace solo las otras dos.
  const tmp = path.join(dir, 'data', 'trickplay', `${item.id}.tmp`);
  fs.mkdirSync(tmp, { recursive: true });
  fs.writeFileSync(path.join(tmp, `.v2-${item.size}-${item.mtime}`), '');
  fs.writeFileSync(path.join(tmp, '0.jpg'), 'HOJA-VIEJA');
  await t.make(item);
  const info = t.info(item);
  assert.ok(info, 'quedaron hechas');
  assert.equal(info.sheets, 3);
  assert.equal(info.count, 210);
  const out = path.join(dir, 'data', 'trickplay', item.id);
  assert.equal(fs.readFileSync(path.join(out, '0.jpg'), 'utf8'), 'HOJA-VIEJA', 'no repitió la hoja que ya estaba');
  assert.ok(fs.statSync(path.join(out, '2.jpg')).size > 500, 'la última hoja es una foto de verdad');

  // Carpeta a medias de la versión anterior (sin la marca): se empieza de cero.
  const item2 = { ...item, id: 'peli2' };
  t.lib.items.set(item2.id, item2);
  const tmp2 = path.join(dir, 'data', 'trickplay', `${item2.id}.tmp`);
  fs.mkdirSync(tmp2, { recursive: true });
  fs.writeFileSync(path.join(tmp2, '0.jpg'), 'ROTA');
  await t.make(item2);
  assert.notEqual(fs.readFileSync(path.join(dir, 'data', 'trickplay', item2.id, '0.jpg'), 'utf8').slice(0, 4), 'ROTA');

  // De la cola de fondo: si no le toca el turno, la devuelve a la cola sin hacer nada.
  const item3 = { ...item, id: 'peli3' };
  t.lib.items.set(item3.id, item3);
  t.fondo = { take: () => false, free: () => {} };
  await t.make(item3, true);
  assert.equal(t.info(item3), null);
  assert.deepEqual(t.queue, ['peli3']);
});

// ---------- Con el servidor ----------
const PORT = 19080 + Math.floor(Math.random() * 900);
const base = `http://127.0.0.1:${PORT}`;
let server; let root; let token;

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-recursos-'));
  const put = (rel, content = 'x') => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, content); };
  for (let i = 1; i <= 60; i++) put(`Musica/Artista ${i}/Album ${i}/01 Cancion numero ${i}.mp3`, '0123456789');
  put('Peliculas/Matrix (1999)/Matrix (1999).mp4', Buffer.alloc(1000, 1));
  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD: '',
      DATA_DIR: path.join(root, 'data'), FFMPEG_PATH: '/nonexistent/ffmpeg', FFPROBE_PATH: '/nonexistent/ffprobe',
      MOVIE_DIRS: path.join(root, 'Peliculas'), MUSIC_DIRS: path.join(root, 'Musica') },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve) => server.stdout.on('data', (d) => { if (String(d).includes('listo')) resolve(); }));
  const setup = await (await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Admin', pin: '123456' }) })).json();
  token = setup.token;
});

after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((r) => server.once('exit', r));
    server.kill();
    await exited;
  }
});

const auth = (h = {}) => ({ headers: { Authorization: `Bearer ${token}`, ...h } });

test('la biblioteca va comprimida y, si no cambió, no se vuelve a mandar', async () => {
  const http = require('node:http');
  const raw = (headers) => new Promise((resolve, reject) => {
    http.get(`${base}/api/library`, { headers: { Authorization: `Bearer ${token}`, ...headers } }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => resolve({ res, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
  const plain = await raw({});
  assert.equal(plain.res.statusCode, 200);
  assert.equal(plain.res.headers['content-encoding'], undefined, 'sin pedirlo no se comprime');
  const gz = await raw({ 'Accept-Encoding': 'gzip, deflate' });
  assert.equal(gz.res.headers['content-encoding'], 'gzip');
  assert.ok(gz.body.length < plain.body.length / 2, `comprimida pesa mucho menos (${gz.body.length} de ${plain.body.length})`);
  const lib = JSON.parse(require('node:zlib').gunzipSync(gz.body));
  assert.equal(lib.items.filter((i) => i.kind === 'audio').length, 60);
  const etag = gz.res.headers.etag;
  assert.ok(etag);
  const again = await raw({ 'If-None-Match': etag });
  assert.equal(again.res.statusCode, 304);
  assert.equal(again.body.length, 0);
});

test('pantalla Recursos: procesador, memoria, discos y trabajos de fondo; pausa', async () => {
  const r = await (await fetch(`${base}/api/admin/recursos`, auth())).json();
  assert.ok(r.cpu.threads >= 1);
  assert.ok(r.memory.total > r.memory.free);
  assert.ok(r.disks.length >= 1 && r.disks[0].uses.includes('TicoVibes'));
  assert.ok(r.jobs.find((j) => j.key === 'miniaturas'));
  assert.equal(r.fondo.paused, false);
  const p = await (await fetch(`${base}/api/admin/recursos`, { method: 'POST', ...auth({ 'Content-Type': 'application/json' }), body: JSON.stringify({ paused: true }) })).json();
  assert.equal(p.fondo.paused, true);
  const r2 = await (await fetch(`${base}/api/admin/recursos`, auth())).json();
  assert.equal(r2.fondo.paused, true);
  assert.equal(r2.fondo.waiting, 'pausado');
  // Solo el admin.
  const anon = await fetch(`${base}/api/admin/recursos`);
  assert.ok([401, 403].includes(anon.status));
});
