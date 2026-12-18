// App de tele (Samsung, LG, Vega): la sirve el server en /tele/ y los envoltorios solo la abren.
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 19700 + Math.floor(Math.random() * 300);
const base = `http://127.0.0.1:${PORT}`;
const ROOT = path.join(__dirname, '..');
let server;
let root;

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ticovibes-tele-'));
  server = spawn(process.execPath, [path.join(ROOT, 'src', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD: '',
      DATA_DIR: path.join(root, 'data'), FFMPEG_PATH: '/nonexistent/ffmpeg', FFPROBE_PATH: '/nonexistent/ffprobe' },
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
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test('/tele abre la app de tele y conserva ?app=', async () => {
  const r = await fetch(`${base}/tele?app=samsung`, { redirect: 'manual' });
  assert.strictEqual(r.status, 302);
  assert.strictEqual(r.headers.get('location'), '/tele/?app=samsung');
  const page = await fetch(`${base}/tele/?app=lg`);
  assert.strictEqual(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.match(await page.text(), /tele\.js/);
  const js = await fetch(`${base}/tele/tele.js`);
  assert.strictEqual(js.status, 200);
  assert.match(js.headers.get('content-type'), /javascript/);
  // Una carpeta sin index.html sigue dando 404 (no lista archivos).
  assert.strictEqual((await fetch(`${base}/skins/`)).status, 404);
});

test('tele.js no usa sintaxis que las teles de 2018 no entienden', () => {
  const src = fs.readFileSync(path.join(ROOT, 'public', 'tele', 'tele.js'), 'utf8')
    .replace(/\/\/.*$/gm, '').replace(/'(?:[^'\\\n]|\\.)*'/g, "''");
  assert.doesNotMatch(src, /\basync\b|\bawait\b/, 'async/await');
  assert.doesNotMatch(src, /\?\.|\?\?/, '?. o ??');
  assert.doesNotMatch(src, /\{\s*\.\.\.|,\s*\.\.\.\w+\s*\}/, 'spread de objetos');
});

test('envoltorios de Samsung y LG', () => {
  const xml = fs.readFileSync(path.join(ROOT, 'tv-apps', 'samsung', 'config.xml'), 'utf8');
  assert.match(xml, /<tizen:allow-navigation>\*<\/tizen:allow-navigation>/);
  assert.match(xml, /package="[0-9A-Za-z]{10}"/);
  const info = JSON.parse(fs.readFileSync(path.join(ROOT, 'tv-apps', 'lg', 'appinfo.json'), 'utf8'));
  assert.strictEqual(info.main, 'index.html');
  assert.strictEqual(info.disableBackHistoryAPI, true);
  const html = fs.readFileSync(path.join(ROOT, 'tv-apps', 'comun', 'index.html'), 'utf8');
  assert.match(html, /\/tele\/\?app=/);
});
