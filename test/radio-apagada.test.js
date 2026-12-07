// Server con la radio apagada (RADIO=0), como el server demo para la revisión de Apple.
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 19200 + Math.floor(Math.random() * 500);
const base = `http://127.0.0.1:${PORT}`;
let server;
let root;
let token;

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ticovibes-noradio-'));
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
  if (server.exitCode === null) {
    const exited = new Promise((r) => server.once('exit', r));
    server.kill();
    await exited;
  }
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test('radio apagada: /api/setup lo anuncia y las rutas de radio no existen', async () => {
  const setup = await (await fetch(`${base}/api/setup`)).json();
  assert.strictEqual(setup.radio, false);
  const auth = { headers: { Authorization: `Bearer ${token}` } };
  for (const p of ['/api/radio', '/api/radio/countries', '/api/radio/featured', '/api/me/radio']) {
    const res = await fetch(base + p, auth);
    assert.strictEqual(res.status, 404, p);
  }
  // Lo demás sigue funcionando.
  assert.strictEqual((await fetch(`${base}/api/library`, auth)).status, 200);
});
