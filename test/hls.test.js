// HLS para la app de iPhone: lista completa (VOD) y trozos convertidos a pedido.
// Usa el ffmpeg real; si no está instalado, se salta.
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { playlist } = require('../src/hls');

let hasFfmpeg = true;
try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); } catch { hasFfmpeg = false; }

test('la lista cubre toda la duración con trozos de 6 s', () => {
  const m3u = playlist(20, '?token=abc');
  assert.match(m3u, /#EXT-X-PLAYLIST-TYPE:VOD/);
  assert.match(m3u, /#EXT-X-ENDLIST/);
  assert.deepStrictEqual(m3u.match(/seg-\d+\.ts\?token=abc/g), ['seg-0.ts?token=abc', 'seg-1.ts?token=abc', 'seg-2.ts?token=abc', 'seg-3.ts?token=abc']);
  assert.match(m3u, /#EXTINF:2\.000,\nseg-3/);
});

const PORT = 19080 + Math.floor(Math.random() * 800);
const base = `http://127.0.0.1:${PORT}`;
let server, root, token, movieId;

before(async () => {
  if (!hasFfmpeg) return;
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ticovibes-hls-'));
  const dir = path.join(root, 'Peliculas', 'Prueba (2020)');
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=s=640x360:r=24:d=20',
    '-f', 'lavfi', '-i', 'sine=d=20', '-c:v', 'mpeg4', '-c:a', 'mp2', '-shortest', path.join(dir, 'Prueba (2020).mkv')]);
  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD: '',
      DATA_DIR: path.join(root, 'data'), MOVIE_DIRS: path.join(root, 'Peliculas'), SHOW_DIRS: '', MUSIC_DIRS: '' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve) => server.stdout.on('data', (d) => { if (String(d).includes('listo')) resolve(); }));
  token = (await (await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Admin', pin: '123456' }) })).json()).token;
  const lib = await (await fetch(`${base}/api/library?token=${token}`)).json();
  movieId = lib.items[0].id;
});

after(async () => {
  if (!server) return;
  const exited = new Promise((r) => server.once('exit', r));
  server.kill();
  await exited;
  fs.rmSync(root, { recursive: true, force: true });
});

test('Quick Sync de punta a punta: 4K HDR se achica y pasa a SDR en la GPU; si no, camino normal', () => {
  const { buildHlsArgs } = require('../src/hls');
  const { caps } = require('../src/transcode');
  const saved = { ...caps };
  try {
    Object.assign(caps, { encoder: 'h264_qsv', hwaccel: true, decoder: 'd3d11va', tonemap: true, qsvFull: true, qsvTonemap: true });
    const item = { kind: 'video', file: 'x.mkv' };
    const hdr = { video: 'hevc', width: 3840, hdr: true };
    let a = buildHlsArgs(item, hdr, '1080', 0, '/tmp/x').join(' ');
    assert.match(a, /-hwaccel qsv -hwaccel_output_format qsv/);
    assert.match(a, /vpp_qsv=w=1920:format=nv12:tonemap=1/);
    assert.doesNotMatch(a, /zscale/);
    a = buildHlsArgs(item, hdr, '1080', 0, '/tmp/x', true).join(' ');
    assert.match(a, /-hwaccel d3d11va /);
    assert.match(a, /scale=1920:-2,zscale/, 'en el camino normal se achica antes del tonemap');
    caps.qsvTonemap = false;
    assert.doesNotMatch(buildHlsArgs(item, hdr, '1080', 0, '/tmp/x').join(' '), /vpp_qsv/);
    assert.match(buildHlsArgs(item, { video: 'hevc', width: 1280 }, '1080', 0, '/tmp/x').join(' '), /vpp_qsv=w=1280:format=nv12 /);
  } finally { Object.assign(caps, saved); }
});

test('sin token no hay HLS', { skip: !hasFfmpeg }, async () => {
  const r = await fetch(`${base}/hls/${movieId}/720/index.m3u8`);
  assert.strictEqual(r.status, 401);
});

test('un MKV se ve en el iPhone como HLS, y se puede saltar al final', { skip: !hasFfmpeg, timeout: 60000 }, async () => {
  const r = await fetch(`${base}/hls/${movieId}/720/index.m3u8?token=${token}`);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.headers.get('content-type'), 'application/vnd.apple.mpegurl');
  const m3u = await r.text();
  const segs = m3u.match(/seg-\d+\.ts\?token=[^\n]+/g);
  assert.strictEqual(segs.length, 4);
  // Saltar directo al último trozo: ffmpeg arranca ahí.
  const last = await fetch(`${base}/hls/${movieId}/720/${segs[3]}`);
  assert.strictEqual(last.status, 200);
  const buf = Buffer.from(await last.arrayBuffer());
  assert.strictEqual(buf[0], 0x47, 'es MPEG-TS');
  const first = await fetch(`${base}/hls/${movieId}/720/${segs[0]}`);
  assert.strictEqual(first.status, 200);
  assert.ok((await first.arrayBuffer()).byteLength > 10000);
});

test('GPU: se decodifica con lo que se probó (D3D11 primero en Windows), nunca con "-hwaccel auto"', () => {
  const { buildHlsArgs } = require('../src/hls');
  const { caps, buildArgs, decoderCandidates } = require('../src/transcode');
  assert.deepEqual(decoderCandidates('h264_qsv', 'win32'), ['d3d11va', 'dxva2']);
  assert.deepEqual(decoderCandidates('h264_nvenc', 'win32'), ['cuda', 'd3d11va', 'dxva2']);
  const saved = { ...caps };
  try {
    const item = { kind: 'video', file: 'T:\\Movies\\Venom.mkv', title: 'Venom' };
    const hevc = { video: 'hevc', width: 3840, hdr: true };
    Object.assign(caps, { encoder: 'h264_qsv', hwaccel: true, decoder: 'd3d11va', qsvFull: false });
    assert.match(buildHlsArgs(item, hevc, '720', 0, '/tmp/x').join(' '), /-hwaccel d3d11va /);
    assert.match(buildArgs(item.file, hevc, 0, '720').join(' '), /-hwaccel d3d11va /);
    caps.decoder = null; // ninguna forma de decodificar en la GPU funcionó: con el procesador, sin errores
    assert.doesNotMatch(buildHlsArgs(item, hevc, '720', 0, '/tmp/x').join(' '), /-hwaccel/);
    assert.doesNotMatch(buildArgs(item.file, hevc, 0, '720').join(' '), /-hwaccel/);
  } finally { Object.assign(caps, saved); }
});
