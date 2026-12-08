// Descargas sin conexión, pedidos de música y progreso guardado sin internet.
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let hasFfmpeg = true;
try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); } catch { hasFfmpeg = false; }
const skip = !hasFfmpeg && 'sin ffmpeg';

let root;
let server;
let base;
let admin;
let ana;

const ff = (...args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args]);
const src = ['-f', 'lavfi', '-i', 'testsrc=size=1280x720:rate=24:duration=4', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=4'];

before(async () => {
  if (!hasFfmpeg) return;
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ticovibes-dl-'));
  const mk = (name) => { const d = path.join(root, 'Peliculas', name); fs.mkdirSync(d, { recursive: true }); return path.join(d, `${name}`); };
  ff(...src, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', `${mk('Directa (2001)')}.mp4`);
  ff(...src, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'libmp3lame', '-shortest', `${mk('Matroska (2002)')}.mkv`);
  ff(...src, '-c:v', 'libx265', '-x265-params', 'log-level=error', '-pix_fmt', 'yuv420p', '-c:a', 'ac3', '-shortest', `${mk('Hevc (2003)')}.mkv`);
  const port = 22000 + Math.floor(Math.random() * 900);
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD: '', HWACCEL: 'none',
      DATA_DIR: path.join(root, 'data'), MOVIE_DIRS: path.join(root, 'Peliculas') },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve) => server.stdout.on('data', (d) => { if (String(d).includes('listo')) resolve(); }));
  admin = (await (await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Admin', pin: '123456' }) })).json()).token;
  const u = await call('POST', '/api/admin/users', { token: admin, body: { name: 'Ana' } });
  ana = (await call('POST', '/api/login', { body: { userId: u.data.id } })).data.token;
});

after(async () => {
  if (!server) return;
  if (server.exitCode === null) {
    const exited = new Promise((r) => server.once('exit', r));
    server.kill();
    await exited;
  }
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

async function call(method, p, { token, body, headers = {} } = {}) {
  const h = { 'Content-Type': 'application/json', ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  const r = await fetch(base + p, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let data = text;
  try { data = JSON.parse(text); } catch { /* binario */ }
  return { status: r.status, data, headers: r.headers };
}
async function movie(title) {
  for (let i = 0; i < 50; i++) {
    const lib = (await call('GET', '/api/library', { token: ana })).data;
    const it = lib.items.find((x) => x.title === title);
    if (it && it.duration) return it;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`no aparece ${title}`);
}
async function waitReady(id, q) {
  for (let i = 0; i < 150; i++) {
    const st = (await call('GET', `/api/download/${id}/status?q=${q}`, { token: ana })).data;
    if (st.ready || st.status === 'error') return st;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('no terminó');
}
const probe = (file) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,codec_tag_string,width', '-of', 'json', file])).streams;

test('un mp4 original está listo al instante y se baja con Range', { skip }, async () => {
  const m = await movie('Directa');
  const st = (await call('POST', `/api/download/${m.id}?q=original`, { token: ana })).data;
  assert.equal(st.ready, true);
  const r = await fetch(`${base}/download/${m.id}?q=original&token=${ana}`);
  assert.equal(r.status, 200);
  assert.equal(Number(r.headers.get('content-length')), m.size);
  assert.match(r.headers.get('content-disposition'), /Directa \(2001\)\.mp4/);
  const part = await fetch(`${base}/download/${m.id}?q=original&token=${ana}`, { headers: { Range: 'bytes=0-99' } });
  assert.equal(part.status, 206);
});

test('un mkv se prepara en MP4 (original y 480p) para cualquier usuario', { skip }, async () => {
  const m = await movie('Matroska');
  const before = await call('GET', `/download/${m.id}?q=480&token=${ana}`);
  assert.equal(before.status, 409, 'no está listo todavía');
  assert.equal((await call('POST', `/api/download/${m.id}?q=original`, { token: ana })).status, 200);
  assert.equal((await call('POST', `/api/download/${m.id}?q=480`, { token: ana })).status, 200);
  for (const [q, width, audio] of [['original', 1280, 'mp3'], ['480', 854, 'aac']]) {
    const st = await waitReady(m.id, q);
    assert.equal(st.ready, true, st.error || '');
    const r = await fetch(`${base}/download/${m.id}?q=${q}&token=${ana}`);
    const file = path.join(root, `m-${q}.mp4`);
    fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
    assert.equal(fs.statSync(file).size, st.size);
    const streams = probe(file);
    const v = streams.find((s) => s.codec_type === 'video');
    assert.equal(v.codec_name, 'h264');
    assert.equal(v.width, width);
    assert.equal(streams.find((s) => s.codec_type === 'audio').codec_name, audio);
  }
});

test('HEVC se copia con la etiqueta hvc1 y AC-3 se conserva', { skip }, async () => {
  const m = await movie('Hevc');
  await call('POST', `/api/download/${m.id}?q=original`, { token: ana });
  const st = await waitReady(m.id, 'original');
  assert.equal(st.ready, true, st.error || '');
  const r = await fetch(`${base}/download/${m.id}?q=original&token=${ana}`);
  const file = path.join(root, 'h.mp4');
  fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
  const streams = probe(file);
  const v = streams.find((s) => s.codec_type === 'video');
  assert.equal(v.codec_name, 'hevc');
  assert.equal(v.codec_tag_string, 'hvc1');
  assert.equal(streams.find((s) => s.codec_type === 'audio').codec_name, 'ac3');
});

test('por Cloudflare las películas no se descargan', { skip }, async () => {
  const m = await movie('Directa');
  const a = await call('POST', `/api/download/${m.id}?q=original`, { token: ana, headers: { 'CF-Connecting-IP': '1.2.3.4' } });
  assert.equal(a.status, 403);
  assert.equal(a.data.error, 'Las películas solo se descargan en la casa o por Tailscale');
  const b = await call('GET', `/download/${m.id}?q=original&token=${ana}`, { headers: { 'CF-Connecting-IP': '1.2.3.4' } });
  assert.equal(b.status, 403);
});

test('el progreso visto sin conexión no pisa uno más nuevo', { skip }, async () => {
  const m = await movie('Directa');
  const now = Date.now();
  await call('POST', `/api/progress/${m.id}`, { token: ana, body: { t: 3, duration: 100, updatedAt: now - 1000 } });
  await call('POST', `/api/progress/${m.id}`, { token: ana, body: { t: 2, duration: 100, updatedAt: now - 60000 } });
  const p = (await call('GET', '/api/progress', { token: ana })).data[m.id];
  assert.equal(p.t, 3);
  assert.equal(p.updatedAt, now - 1000);
});

test('pedidos de música: el usuario pide, el admin atiende', { skip }, async () => {
  const bad = await call('POST', '/api/requests', { token: ana, body: { kind: 'album', artist: 'Debi Nova' } });
  assert.equal(bad.status, 400);
  const r = await call('POST', '/api/requests', { token: ana, body: { kind: 'album', artist: 'Debi Nova', title: 'Gran Ola', note: 'en Atmos si hay' } });
  assert.equal(r.status, 201);
  assert.equal(r.data.status, 'pendiente');
  assert.equal(r.data.userName, 'Ana');
  await call('POST', '/api/requests', { token: admin, body: { kind: 'artista', artist: 'Malpaís' } });
  assert.equal((await call('GET', '/api/requests', { token: ana })).data.length, 1, 'Ana ve solo lo suyo');
  assert.equal((await call('GET', '/api/requests', { token: admin })).data.length, 2, 'el admin ve todo');
  assert.equal((await call('GET', '/api/library', { token: admin })).data.requestsPending, 2);
  assert.equal((await call('PUT', `/api/requests/${r.data.id}`, { token: ana, body: { status: 'agregado' } })).status, 403);
  const done = await call('PUT', `/api/requests/${r.data.id}`, { token: admin, body: { status: 'agregado', adminNote: 'Ya está' } });
  assert.equal(done.data.status, 'agregado');
  const mine = (await call('GET', '/api/requests', { token: ana })).data[0];
  assert.equal(mine.status, 'agregado');
  assert.equal(mine.adminNote, 'Ya está');
  assert.equal((await call('DELETE', `/api/requests/${r.data.id}`, { token: ana })).status, 403, 'ya atendido');
  assert.equal((await call('DELETE', `/api/requests/${r.data.id}`, { token: admin })).status, 200);
});

test('Cancelar quita la preparación del servidor (DELETE)', { skip }, async () => {
  const m = await movie('Hevc');
  assert.equal((await call('POST', `/api/download/${m.id}?q=720`, { token: ana })).status, 200);
  const r = await call('DELETE', `/api/download/${m.id}?q=720`, { token: ana });
  assert.equal(r.status, 200);
  // Si alcanzó a terminar antes de cancelar, queda lista; si no, desaparece sin error.
  const st = (await call('GET', `/api/download/${m.id}/status?q=720`, { token: ana })).data;
  if (r.data.cancelled) assert.equal(st.status, 'none');
  await new Promise((res) => setTimeout(res, 300));
  const after = (await call('GET', `/api/download/${m.id}/status?q=720`, { token: ana })).data;
  assert.notEqual(after.status, 'error');
});
