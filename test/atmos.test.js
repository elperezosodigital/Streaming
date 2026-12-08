// Música en Dolby Atmos: detección, distintivo y envío sin convertir (con copia estéreo para navegadores).
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isAtmos } = require('../src/transcode');

test('reconoce Atmos por el perfil que da ffprobe', () => {
  assert.equal(isAtmos({ codec_name: 'eac3', profile: 'Dolby Digital Plus + Dolby Atmos' }), true);
  assert.equal(isAtmos({ codec_name: 'truehd', profile: 'Dolby TrueHD + Dolby Atmos' }), true);
  assert.equal(isAtmos({ codec_name: 'eac3', profile: 'unknown' }), false);
  assert.equal(isAtmos({ codec_name: 'flac' }), false);
  assert.equal(isAtmos(null), false);
});

let hasFfmpeg = true;
try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); } catch { hasFfmpeg = false; }

let root;
let server;
let base;
let token;

before(async () => {
  if (!hasFfmpeg) return;
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ticovibes-atmos-'));
  const dir = path.join(root, 'Musica', 'Artista', 'Album Atmos');
  fs.mkdirSync(dir, { recursive: true });
  // E-AC-3 5.1 en m4a (ffmpeg no sabe crear Atmos, pero el envío es igual).
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4',
    '-af', 'pan=5.1|c0=c0|c1=c0|c2=c0|c3=c0|c4=c0|c5=c0', '-c:a', 'eac3', '-b:a', '384k', '-f', 'mp4',
    '-metadata', 'title=Espacial', '-metadata', 'artist=Artista', '-metadata', 'album=Album Atmos', path.join(dir, '01 Espacial.m4a')]);
  const port = 21000 + Math.floor(Math.random() * 900);
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD: '', HWACCEL: 'none',
      DATA_DIR: path.join(root, 'data'), MUSIC_DIRS: path.join(root, 'Musica') },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve) => server.stdout.on('data', (d) => { if (String(d).includes('listo')) resolve(); }));
  const r = await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Admin', pin: '123456' }) });
  token = (await r.json()).token;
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

const get = (p) => fetch(base + p, { headers: { Authorization: `Bearer ${token}` } });

async function song() {
  for (let i = 0; i < 50; i++) {
    const lib = await (await get('/api/library')).json();
    const s = lib.items.find((x) => x.kind === 'audio');
    if (s && s.audioCodec) return s;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('no se leyeron las etiquetas');
}

test('la canción trae códec y canales; el archivo va tal cual', { skip: !hasFfmpeg && 'sin ffmpeg' }, async () => {
  const s = await song();
  assert.equal(s.audioCodec, 'eac3');
  assert.equal(s.channels, 6);
  assert.equal(s.atmos, false);
  const r = await get(`/stream/${s.id}`);
  assert.equal(r.status, 200);
  const body = Buffer.from(await r.arrayBuffer());
  assert.equal(body.length, s.size, 'se envía el archivo original, sin convertir');
});

test('Alexa (?stereo=1&alexa=1) recibe MP3 en vivo si la copia todavía no existe', { skip: !hasFfmpeg && 'sin ffmpeg' }, async () => {
  const s = await song();
  const r = await get(`/stream/${s.id}?stereo=1&alexa=1`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'audio/mpeg');
  const file = path.join(root, 'alexa.mp3');
  fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
  const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,channels', '-of', 'json', file]));
  assert.deepEqual(info.streams[0], { codec_name: 'mp3', channels: 2 });
});

test('?stereo=1 da una copia AAC estéreo que se puede adelantar', { skip: !hasFfmpeg && 'sin ffmpeg' }, async () => {
  const s = await song();
  const r = await get(`/stream/${s.id}?stereo=1`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'audio/mp4');
  const file = path.join(root, 'stereo.m4a');
  fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
  const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,channels', '-of', 'json', file]));
  assert.deepEqual(info.streams[0], { codec_name: 'aac', channels: 2 });
  const part = await fetch(`${base}/stream/${s.id}?stereo=1`, { headers: { Authorization: `Bearer ${token}`, Range: 'bytes=100-199' } });
  assert.equal(part.status, 206);
});
