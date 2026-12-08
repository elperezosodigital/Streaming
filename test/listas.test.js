// Pedidos pendientes -> lista en TicoVibes Listas (servidor falso que imita /listas/<nombre>).
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { toItems } = require('../src/listas');

const PORT = 19800 + Math.floor(Math.random() * 400);
const base = `http://127.0.0.1:${PORT}`;
let server, fake, fakeUrl, root, token;
const received = [];

before(async () => {
  fake = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => { b += c; });
    req.on('end', () => { received.push({ method: req.method, url: decodeURIComponent(req.url), body: JSON.parse(b || 'null') });
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"ok":true}'); });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  fakeUrl = `http://127.0.0.1:${fake.address().port}`;
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ticovibes-listas-'));
  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD: '', RADIO: '0',
      DATA_DIR: path.join(root, 'data'), FFMPEG_PATH: '/nonexistent/ffmpeg', FFPROBE_PATH: '/nonexistent/ffprobe' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve) => server.stdout.on('data', (d) => { if (String(d).includes('listo')) resolve(); }));
  const r = await (await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Admin', pin: '123456' }) })).json();
  token = r.token;
});

after(async () => {
  if (server.exitCode === null) { const exited = new Promise((r) => server.once('exit', r)); server.kill(); await exited; }
  fake.close();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const api = (method, p, body) => fetch(`${base}${p}`, { method,
  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
const waitFor = async (fn, ms = 6000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return; await new Promise((r) => setTimeout(r, 100)); } throw new Error('no llegó'); };

test('toItems: solo pendientes, sin repetidos, artista como título', () => {
  const items = toItems([
    { kind: 'cancion', artist: 'Debi Nova', title: 'Drummer Boy', status: 'pendiente' },
    { kind: 'cancion', artist: 'Débi Nova', title: 'drummer boy', status: 'pendiente' },
    { kind: 'album', artist: 'Malpaís', title: 'Uno', status: 'pendiente' },
    { kind: 'artista', artist: 'Editus', title: null, status: 'pendiente' },
    { kind: 'album', artist: 'X', title: 'Y', status: 'agregado' },
  ]);
  assert.deepStrictEqual(items, [{ t: 'Drummer Boy', a: 'Debi Nova' }, { t: 'Uno', a: 'Malpaís' }, { t: 'Editus', a: '' }]);
});

test('ajustes: valida dirección y nombre', async () => {
  assert.strictEqual((await api('PUT', '/api/admin/listas', { url: 'ftp://x' })).status, 400);
  assert.strictEqual((await api('PUT', '/api/admin/listas', { name: 'mal/nombre' })).status, 400);
  const d = await (await api('GET', '/api/admin/listas')).json();
  assert.strictEqual(d.enabled, true);
  assert.strictEqual(d.name, 'Pedidos TicoVibes');
});

test('cada cambio en los pedidos reescribe la lista con los pendientes', async () => {
  const s = await (await api('PUT', '/api/admin/listas', { url: fakeUrl + '/', name: 'Pedidos casa' })).json();
  assert.strictEqual(s.url, fakeUrl);
  const a = await (await api('POST', '/api/requests', { kind: 'album', artist: 'Malpaís', title: 'Uno' })).json();
  await api('POST', '/api/requests', { kind: 'cancion', artist: 'Debi Nova', title: 'Drummer Boy' });
  await waitFor(() => received.some((x) => x.body && x.body.length === 2));
  const last = received[received.length - 1];
  assert.strictEqual(last.method, 'POST');
  assert.strictEqual(last.url, '/listas/Pedidos casa');
  assert.deepStrictEqual(last.body, [{ t: 'Uno', a: 'Malpaís' }, { t: 'Drummer Boy', a: 'Debi Nova' }]);

  await api('PUT', `/api/requests/${a.id}`, { status: 'agregado' });
  await waitFor(() => { const l = received[received.length - 1]; return l.body.length === 1; });
  assert.deepStrictEqual(received[received.length - 1].body, [{ t: 'Drummer Boy', a: 'Debi Nova' }]);

  const st = await (await api('POST', '/api/admin/listas/sync')).json();
  assert.strictEqual(st.status.ok, true);
  assert.strictEqual(st.status.count, 1);
});

test('si Listas no contesta, lo dice y no rompe los pedidos', async () => {
  await api('PUT', '/api/admin/listas', { url: 'http://127.0.0.1:1' });
  const st = await (await api('POST', '/api/admin/listas/sync')).json();
  assert.strictEqual(st.status.ok, false);
  assert.match(st.status.error, /No se pudo conectar/);
  assert.strictEqual((await api('POST', '/api/requests', { kind: 'artista', artist: 'Editus' })).status, 201);
});

test('apagado: no manda nada', async () => {
  await api('PUT', '/api/admin/listas', { enabled: false, url: fakeUrl });
  const n = received.length;
  await api('POST', '/api/requests', { kind: 'cancion', artist: 'A', title: 'B' });
  await new Promise((r) => setTimeout(r, 2200));
  assert.strictEqual(received.length, n);
});
