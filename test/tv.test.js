// TV en vivo de Costa Rica (src/tv.js y sus rutas).
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Tv } = require('../src/tv');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ticovibes-tv-'));
const page = (body) => ({ ok: true, headers: new Map(), text: async () => body });
const LIVE = '<link rel="canonical" href="https://www.youtube.com/watch?v=abcdefghijk">"isLive":true "status":"OK"';

test('arranca con los canales de Costa Rica y solo publica lo necesario', () => {
  const tv = new Tv({ dataDir: tmp() });
  const list = tv.publicList();
  assert.ok(list.length >= 10);
  const ucr = list.find((c) => c.name === 'Quince UCR');
  assert.strictEqual(ucr.always, true);
  assert.ok(!('hls' in ucr), 'la lista pública no lleva enlaces');
  assert.ok(tv.adminList().find((c) => c.name === 'Quince UCR').hls.startsWith('https://'));
  // Todas las señales propias son https (el iPhone no abre http).
  for (const c of require('../src/tv-cr.json')) if (c.hls) assert.match(c.hls, /^https:\/\/.+\.m3u8$/);
});

test('señal propia: se ve siempre; YouTube: solo si está en vivo', async () => {
  let body = LIVE;
  const tv = new Tv({ dataDir: tmp(), fetchImpl: async () => page(body) });
  const ucr = tv.list().find((c) => c.name === 'Quince UCR');
  assert.deepStrictEqual(await tv.live(ucr.id), { live: true, type: 'hls', url: ucr.hls, web: `/tv/${ucr.id}` });
  const trece = tv.list().find((c) => c.name === 'Trece (SINART)');
  const yt = await tv.live(trece.id);
  assert.strictEqual(yt.type, 'youtube');
  assert.strictEqual(yt.videoId, 'abcdefghijk');
  assert.ok(yt.embed.startsWith('https://www.youtube.com/embed/abcdefghijk'));
  body = '<html>sin transmisión</html>';
  const tele = tv.list().find((c) => c.name === 'Teletica');
  const off = await tv.live(tele.id);
  assert.strictEqual(off.live, false);
  assert.match(off.reason, /no está transmitiendo/);
  assert.strictEqual(off.homepage, 'https://www.teletica.com/vivo');
});

test('el administrador agrega, cambia y quita canales; se valida la señal', () => {
  const tv = new Tv({ dataDir: tmp() });
  assert.throws(() => tv.add({ name: 'Sin señal' }), /m3u8|YouTube/);
  assert.throws(() => tv.add({ name: 'Http', hls: 'http://x.cr/a.m3u8' }), /https/);
  assert.throws(() => tv.add({ name: 'Lista', hls: 'https://x.cr/lista.txt' }), /m3u8/);
  const c = tv.add({ name: 'Canal Prueba', hls: 'https://x.cr/live/index.m3u8', youtube: 'https://www.youtube.com/channel/UCOC6n5gbktagxIUrQrp42yw' });
  assert.strictEqual(c.youtube, 'UCOC6n5gbktagxIUrQrp42yw');
  assert.throws(() => tv.update(c.id, { hls: '', youtube: '' }), /m3u8|YouTube/);
  tv.update(c.id, { name: 'Canal Nuevo', number: '99' });
  assert.strictEqual(tv.get(c.id).name, 'Canal Nuevo');
  const ids = tv.list().map((x) => x.id);
  tv.reorder([c.id, ...ids.filter((x) => x !== c.id)]);
  assert.strictEqual(tv.list()[0].id, c.id);
  tv.remove(c.id);
  assert.strictEqual(tv.get(c.id), null);
});

// ---------- Rutas del servidor ----------
const PORT = 19800 + Math.floor(Math.random() * 300);
const base = `http://127.0.0.1:${PORT}`;
let server; let root; let token;
const startServer = (port, extra = {}) => {
  const dir = tmp();
  const proc = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD: '',
      DATA_DIR: path.join(dir, 'data'), FFMPEG_PATH: '/nonexistent/ffmpeg', FFPROBE_PATH: '/nonexistent/ffprobe', ...extra },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  return { proc, dir, ready: new Promise((resolve) => proc.stdout.on('data', (d) => { if (String(d).includes('listo')) resolve(); })) };
};
const stop = async (s) => {
  if (s.proc.exitCode === null) { const e = new Promise((r) => s.proc.once('exit', r)); s.proc.kill(); await e; }
  fs.rmSync(s.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
};
const auth = (t) => ({ headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' } });

before(async () => {
  server = startServer(PORT);
  await server.ready;
  root = server.dir;
  const r = await (await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Admin', pin: '123456' }) })).json();
  token = r.token;
});
after(() => stop(server));

test('rutas: lista para todos, cambios solo el admin, perfil infantil sin TV', async () => {
  const list = await (await fetch(`${base}/api/tv`, auth(token))).json();
  assert.ok(list.channels.length >= 10);
  const ucr = list.channels.find((c) => c.name === 'Quince UCR');
  const live = await (await fetch(`${base}/api/tv/${ucr.id}/live`, auth(token))).json();
  assert.strictEqual(live.type, 'hls');
  // Sin ffmpeg la web no puede pasar la señal a MP4.
  assert.strictEqual((await fetch(`${base}/tv/${ucr.id}`, auth(token))).status, 503);
  // Admin agrega un canal.
  const add = await fetch(`${base}/api/tv`, { method: 'POST', ...auth(token), body: JSON.stringify({ name: 'Canal X', hls: 'https://x.cr/a.m3u8' }) });
  assert.strictEqual(add.status, 201);
  // Un perfil normal ve la lista pero no cambia nada; uno infantil no ve canales.
  const kid = await (await fetch(`${base}/api/admin/users`, { method: 'POST', ...auth(token), body: JSON.stringify({ name: 'Peque', kids: 7 }) })).json();
  const lk = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userId: kid.id }) })).json();
  assert.ok(lk.token, 'el perfil infantil entra');
  assert.deepStrictEqual((await (await fetch(`${base}/api/tv`, auth(lk.token))).json()).channels, []);
  assert.strictEqual((await fetch(`${base}/api/tv/${ucr.id}/live`, auth(lk.token))).status, 404);
  const adult = await (await fetch(`${base}/api/admin/users`, { method: 'POST', ...auth(token), body: JSON.stringify({ name: 'Ana' }) })).json();
  const la = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userId: adult.id }) })).json();
  assert.ok((await (await fetch(`${base}/api/tv`, auth(la.token))).json()).channels.length >= 11);
  assert.strictEqual((await fetch(`${base}/api/tv`, { method: 'POST', ...auth(la.token), body: JSON.stringify({ name: 'Y', hls: 'https://y.cr/a.m3u8' }) })).status, 403);
});

test('TV=0 la apaga (server demo para Apple)', async () => {
  const s = startServer(PORT + 400, { TV: '0' });
  await s.ready;
  const b = `http://127.0.0.1:${PORT + 400}`;
  const setup = await (await fetch(`${b}/api/setup`)).json();
  assert.strictEqual(setup.tv, false);
  const r = await (await fetch(`${b}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Admin', pin: '123456' }) })).json();
  assert.strictEqual((await fetch(`${b}/api/tv`, auth(r.token))).status, 404);
  await stop(s);
});
