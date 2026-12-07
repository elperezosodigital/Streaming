// Si un archivo desaparece después de escanear, el servidor responde 404 y sigue vivo.
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let root, server, base, token;

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ticovibes-falta-'));
  const dir = path.join(root, 'Musica', 'Artista', 'Mañana');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '01 Canción.mp3'), Buffer.alloc(4096, 1));
  const port = 22000 + Math.floor(Math.random() * 900);
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD: '', HWACCEL: 'none',
      DATA_DIR: path.join(root, 'data'), MUSIC_DIRS: path.join(root, 'Musica') },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  await new Promise((resolve) => server.stdout.on('data', (d) => { if (String(d).includes('listo')) resolve(); }));
  const r = await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Admin', pin: '123456' }) });
  token = (await r.json()).token;
});

after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((r) => server.once('exit', r));
    server.kill();
    await exited;
  }
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test('un archivo que ya no existe da 404 y no tumba el servidor', async () => {
  const auth = { headers: { Authorization: `Bearer ${token}` } };
  let lib;
  for (let i = 0; i < 50; i++) {
    lib = await (await fetch(`${base}/api/library`, auth)).json();
    if ((lib.items || []).length) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const song = lib.items.find((i) => i.kind === 'audio');
  assert.ok(song, 'la canción aparece en la biblioteca');
  fs.rmSync(path.join(root, 'Musica', 'Artista', 'Mañana', '01 Canción.mp3'));

  const r = await fetch(`${base}/stream/${song.id}`, auth);
  assert.equal(r.status, 404);
  const ranged = await fetch(`${base}/stream/${song.id}`, { headers: { ...auth.headers, Range: 'bytes=0-99' } });
  assert.equal(ranged.status, 404);
  // La web pregunta con HEAD si el archivo sigue ahí antes de pedir la copia estéreo.
  assert.equal((await fetch(`${base}/stream/${song.id}`, { ...auth, method: 'HEAD' })).status, 404);
  // La copia estéreo tampoco intenta convertir un archivo que no está (sin ffmpeg responde 415).
  const stereo = await fetch(`${base}/stream/${song.id}?stereo=1`, auth);
  assert.ok([404, 415].includes(stereo.status), `estéreo da ${stereo.status}`);
  assert.equal(server.exitCode, null, 'el servidor sigue corriendo');
  assert.equal((await fetch(`${base}/api/status`)).status, 200);
});
