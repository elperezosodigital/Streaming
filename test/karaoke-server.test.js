// Karaoke por HTTP: pedir que se separe una canción, ver cómo va y tocar la música y la voz (con un "python" falso).
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 25000 + Math.floor(Math.random() * 900);
const PUB = PORT + 1000;
let root; let server; let auth;

const FAKE = `#!${process.execPath}
const fs = require('fs'); const path = require('path');
const a = process.argv.slice(2); const salida = a[a.indexOf('--salida') + 1];
for (const f of ['instrumental', 'voz']) fs.writeFileSync(path.join(salida, f + '.m4a'), Buffer.alloc(1000, f === 'voz' ? 1 : 2));
console.log('LISTO ' + JSON.stringify({ duracion: 200, segundos: 60 }));
`;

const get = (port, p, opts = {}) => fetch(`http://127.0.0.1:${port}${p}`, { ...opts, headers: { ...auth, ...(opts.headers || {}) } });

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ticovibes-kar-'));
  fs.mkdirSync(path.join(root, 'Musica', 'Artista', 'Album'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Musica', 'Artista', 'Album', '01 Uno.mp3'), '0123456789');
  const py = path.join(root, 'python-falso');
  fs.writeFileSync(py, FAKE, { mode: 0o755 });
  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), PUBLIC_PORT: String(PUB), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD: '',
      DATA_DIR: path.join(root, 'data'), FFMPEG_PATH: '/nonexistent/ffmpeg', FFPROBE_PATH: '/nonexistent/ffprobe',
      MUSIC_DIRS: path.join(root, 'Musica'), TICOVIBES_KARAOKE_PYTHON: py, TICOVIBES_KARAOKE_MODELO: 'falso' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let out = '';
  await new Promise((resolve) => server.stdout.on('data', (d) => { out += d; if (out.includes('listo') && out.includes('Puerto público')) resolve(); }));
  assert.match(out, /Karaoke: Demucs listo/);
  const r = await fetch(`http://127.0.0.1:${PORT}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Hernan', pin: '246810' }) });
  auth = { Authorization: `Bearer ${(await r.json()).token}` };
});
after(async () => {
  const exited = server.exitCode !== null ? null : new Promise((r) => server.once('exit', r));
  server.kill(); await exited;
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test('pedir, esperar y tocar instrumental y voz', { skip: process.platform === 'win32' }, async () => {
  const lib = await (await get(PORT, '/api/library')).json();
  const song = lib.items.find((i) => i.kind === 'audio');
  assert.ok(song);
  let s = await (await get(PORT, `/api/karaoke/${song.id}`)).json();
  assert.deepStrictEqual([s.available, s.state], [true, 'none']);
  assert.strictEqual((await get(PORT, `/karaoke/${song.id}/voz.m4a`)).status, 404, 'todavía no hay');
  s = await (await get(PORT, `/api/karaoke/${song.id}`, { method: 'POST' })).json();
  assert.ok(['queued', 'working', 'ready'].includes(s.state));
  for (let i = 0; i < 100 && s.state !== 'ready'; i++) {
    await new Promise((r) => setTimeout(r, 50));
    s = await (await get(PORT, `/api/karaoke/${song.id}`)).json();
  }
  assert.strictEqual(s.state, 'ready');
  const voz = await get(PORT, `/karaoke/${song.id}/voz.m4a`, { headers: { Range: 'bytes=0-9' } });
  assert.strictEqual(voz.status, 206);
  assert.strictEqual(voz.headers.get('content-type'), 'audio/mp4');
  assert.strictEqual((await voz.arrayBuffer()).byteLength, 10);
  const ins = await get(PORT, `/karaoke/${song.id}/instrumental.m4a`);
  assert.strictEqual(ins.status, 200);
  assert.strictEqual(Buffer.from(await ins.arrayBuffer())[0], 2);
  // Sin sesión no se toca nada.
  assert.strictEqual((await fetch(`http://127.0.0.1:${PORT}/karaoke/${song.id}/voz.m4a`)).status, 401);
  // Por internet la ruta existe para canciones (pide sesión), pero no para lo que no es canción.
  assert.strictEqual((await fetch(`http://127.0.0.1:${PUB}/karaoke/${song.id}/voz.m4a`)).status, 401);
  assert.strictEqual((await fetch(`http://127.0.0.1:${PUB}/karaoke/${'f'.repeat(16)}/voz.m4a`)).status, 404);
  // Administrador: resumen. Ya no se marcan álbumes para la noche.
  const sum = await (await get(PORT, '/api/admin/karaoke')).json();
  assert.strictEqual(sum.ready, 1);
  assert.strictEqual((await get(PORT, '/api/admin/karaoke/night', { method: 'POST' })).status, 404);
});
