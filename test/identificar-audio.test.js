// Identificar por audio: permiso de ShazamKit para Android y diálogo → Whisper → Wikiquote → TMDB.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { Shazam, makeToken } = require('../src/shazam');
const { cleanTranscript, queryFrom } = require('../src/dialogo');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tv-audio-'));

test('ShazamKit: el permiso es un JWT ES256 válido y la llave nunca sale', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const sz = new Shazam({ dataDir: tmpDir() });
  assert.throws(() => sz.token(), /Falta la llave/);
  assert.throws(() => sz.saveSettings({ keyId: 'corto', teamId: 'ABCDE12345', key: pem }), /Key ID/);
  assert.throws(() => sz.saveSettings({ keyId: 'ABCDE12345', teamId: 'ABCDE12345', key: 'basura' }), /no es válida/);
  const pub = sz.saveSettings({ keyId: 'abcde12345', teamId: 'TEAM123456', key: pem });
  assert.deepStrictEqual(pub, { configured: true, keyId: 'ABCDE12345', teamId: 'TEAM123456' });
  const { token } = sz.token();
  const [h, p, s] = token.split('.');
  const header = JSON.parse(Buffer.from(h, 'base64url'));
  const payload = JSON.parse(Buffer.from(p, 'base64url'));
  assert.deepStrictEqual(header, { alg: 'ES256', kid: 'ABCDE12345', typ: 'JWT' });
  assert.strictEqual(payload.iss, 'TEAM123456');
  assert.ok(payload.exp > payload.iat);
  assert.ok(crypto.verify('sha256', Buffer.from(`${h}.${p}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')));
  assert.strictEqual(sz.token().token, token); // se reusa
  assert.ok(!JSON.stringify(sz.publicSettings()).includes('PRIVATE'));
  assert.strictEqual(typeof makeToken, 'function');
});

test('texto de Whisper: sin marcas y con las palabras que importan', () => {
  assert.strictEqual(cleanTranscript(' [Música] Hasta el infinito (risas) y más allá ♪ '), 'Hasta el infinito y más allá');
  assert.strictEqual(queryFrom('Hasta el infinito y más allá'), 'Hasta infinito más allá');
});

test('servidor: diálogo grabado → Whisper (falso) → Wikiquote (falso) → TMDB (falso)', async (t) => {
  const root = tmpDir();
  const data = path.join(root, 'data');
  fs.mkdirSync(path.join(data, 'bin', 'whisper'), { recursive: true });
  fs.mkdirSync(path.join(data, 'models'), { recursive: true });
  fs.writeFileSync(path.join(data, 'models', 'ggml-base.bin'), 'x');
  const fake = path.join(data, 'bin', 'whisper', 'whisper-cli');
  fs.writeFileSync(fake, '#!/bin/sh\nif [ "$1" = "--help" ]; then echo usage; exit 0; fi\necho " [Música] Hasta el infinito y más allá, dijo el guardián espacial"\n');
  fs.chmodSync(fake, 0o755);
  // Un segundo de sonido para subir.
  const clip = path.join(root, 'clip.m4a');
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-c:a', 'aac', clip]);
  const seen = [];
  const mock = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    seen.push(u.pathname + u.search);
    const j = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (u.pathname === '/wq/w/api.php') return j({ query: { search: [{ title: 'Categoría:Películas' }, { title: 'Toy Story (película)' }] } });
    if (u.pathname === '/tmdb/search/movie') return j({ results: u.searchParams.get('query') === 'Toy Story' ? [{ id: 862, title: 'Toy Story', release_date: '1995-11-22', poster_path: '/ts.jpg' }] : [] });
    if (u.pathname === '/tmdb/search/tv') return j({ results: [] });
    res.writeHead(404); res.end();
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const m = `http://127.0.0.1:${mock.address().port}`;
  const port = 19900 + Math.floor(Math.random() * 90);
  const base = `http://127.0.0.1:${port}`;
  const { spawn } = require('node:child_process');
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD: '', DATA_DIR: data,
      FFPROBE_PATH: '/nonexistent/ffprobe', TMDB_API_KEY: 'k', TMDB_API_URL: `${m}/tmdb`, YOUTUBE_URL: `${m}/yt`, TMDB_IMAGE_URL: `${m}/img`, WIKIQUOTE_URLS: `${m}/wq` },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  // Esperar a que el servidor termine de guardar al cerrarse antes de borrar la carpeta.
  t.after(async () => {
    const exited = server.exitCode === null ? new Promise((r) => server.once('exit', r)) : null;
    server.kill(); mock.close(); await exited;
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  await new Promise((resolve) => server.stdout.on('data', (d) => { if (String(d).includes('listo')) resolve(); }));
  const setup = await (await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Admin', pin: '123456' }) })).json();
  const auth = { Authorization: `Bearer ${setup.token}` };

  const caps = await (await fetch(`${base}/api/identify/capabilities`, { headers: auth })).json();
  assert.deepStrictEqual(caps, { dialogue: true, shazamAndroid: false });

  const r = await fetch(`${base}/api/identify/audio?type=pelicula`, { method: 'POST', headers: { ...auth, 'Content-Type': 'audio/mp4' }, body: fs.readFileSync(clip) });
  const out = await r.json();
  assert.strictEqual(r.status, 200, JSON.stringify(out));
  assert.strictEqual(out.text, 'Hasta el infinito y más allá, dijo el guardián espacial');
  assert.strictEqual(out.results.length, 1);
  assert.strictEqual(out.results[0].title, 'Toy Story');
  assert.strictEqual(out.results[0].fromQuote, 'Toy Story');
  assert.ok(seen.some((s) => s.startsWith('/wq/w/api.php') && s.includes('infinito')));

  const empty = await fetch(`${base}/api/identify/audio`, { method: 'POST', headers: auth, body: 'x' });
  assert.strictEqual(empty.status, 400);
  const tok = await fetch(`${base}/api/identify/shazam-token`, { headers: auth });
  assert.strictEqual(tok.status, 409);
});
