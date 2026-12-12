// Pausa al actualizar: actualizar.ps1 avisa con POST /api/maintenance y los reproductores lo ven en /api/ping.
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 19080 + Math.floor(Math.random() * 800);
const base = `http://127.0.0.1:${PORT}`;
let server;
let root;

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ticovibes-pausa-'));
  fs.mkdirSync(path.join(root, 'Peliculas'));
  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD: '',
      DATA_DIR: path.join(root, 'data'), FFMPEG_PATH: '/nonexistent/ffmpeg', FFPROBE_PATH: '/nonexistent/ffprobe',
      MOVIE_DIRS: path.join(root, 'Peliculas') },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve) => server.stdout.on('data', (d) => { if (String(d).includes('listo')) resolve(); }));
});

after(async () => {
  if (server.exitCode === null) {
    const exited = new Promise((r) => server.once('exit', r));
    server.kill();
    await exited;
  }
  fs.rmSync(root, { recursive: true, force: true });
});

const ping = async () => (await fetch(`${base}/api/ping`)).json();
const avisar = async (seconds) => (await fetch(`${base}/api/maintenance`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ seconds }) })).json();

test('ping responde sin sesión y sin aviso', async () => {
  const r = await ping();
  assert.equal(r.ok, true);
  assert.equal(r.maintenance, false);
  assert.match(r.boot, /^[a-f0-9]{12}$/);
});

test('el aviso de actualización se ve en el ping y se puede quitar', async () => {
  const a = await avisar(60);
  assert.equal(a.maintenance, true);
  assert.equal(typeof a.watching, 'number');
  assert.equal((await ping()).maintenance, true);
  await avisar(0);
  assert.equal((await ping()).maintenance, false);
});

test('el aviso vence solo', async () => {
  await avisar(1);
  assert.equal((await ping()).maintenance, true);
  await new Promise((r) => setTimeout(r, 1100));
  assert.equal((await ping()).maintenance, false);
});
