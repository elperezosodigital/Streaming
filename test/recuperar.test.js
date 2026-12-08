// Recuperar la contraseña por correo (Resend falso): link de un solo uso, que vence, sin revelar quién existe
// y que nunca sale de la cabecera Host.
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let root;
let server;
let resend;
const sent = [];
const PORT = 24000 + Math.floor(Math.random() * 900);
const PUB = PORT + 1000;
const home = `http://127.0.0.1:${PORT}`;
const pub = `http://127.0.0.1:${PUB}`;

const call = async (base, method, p, { token, body, headers = {} } = {}) => {
  const h = { 'Content-Type': 'application/json', ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  const r = await fetch(base + p, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let data = text;
  try { data = JSON.parse(text); } catch { /* texto */ }
  return { status: r.status, data };
};
const waitMail = async (n) => {
  for (let i = 0; i < 50 && sent.length < n; i++) await new Promise((r) => setTimeout(r, 40));
  return sent[n - 1];
};

let admin;
let hijo;

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ticovibes-recuperar-'));
  resend = http.createServer((req, res) => {
    let b = '';
    req.on('data', (d) => { b += d; });
    req.on('end', () => {
      sent.push({ path: req.url, auth: req.headers.authorization, body: JSON.parse(b) });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"id":"falso"}');
    });
  });
  await new Promise((r) => resend.listen(0, '127.0.0.1', r));
  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), PUBLIC_PORT: String(PUB), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD: '',
      PUBLIC_URL: 'https://ticovibes.example', RESEND_API_URL: `http://127.0.0.1:${resend.address().port}`,
      DATA_DIR: path.join(root, 'data'), FFMPEG_PATH: '/nonexistent/ffmpeg', FFPROBE_PATH: '/nonexistent/ffprobe' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let out = '';
  await new Promise((resolve) => server.stdout.on('data', (d) => {
    out += d;
    if (out.includes('listo') && out.includes('Puerto público')) resolve();
  }));
  admin = (await call(home, 'POST', '/api/setup', { body: { name: 'Hernan', pin: '246810' } })).data.token;
  hijo = (await call(home, 'POST', '/api/admin/users', { token: admin, body: { name: 'Hijo', pin: '1357', email: 'Hijo@Correo.cr' } })).data;
});

after(async () => {
  if (server.exitCode === null) { const e = new Promise((r) => server.once('exit', r)); server.kill(); await e; }
  resend.close();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test('sin Resend configurado, avisa que se lo pidan al administrador', async () => {
  const r = await call(pub, 'POST', '/api/password/forgot', { body: { user: 'Hijo' } });
  assert.strictEqual(r.status, 503);
  assert.match(r.data.error, /administrador/);
});

test('el administrador guarda la clave de Resend y nunca se devuelve', async () => {
  assert.strictEqual(hijo.email, 'hijo@correo.cr');
  assert.strictEqual((await call(home, 'PUT', '/api/admin/mail', { token: admin, body: { from: 'no es correo' } })).status, 400);
  const r = await call(home, 'PUT', '/api/admin/mail', { token: admin,
    body: { resendKey: 're_secreto123', from: 'TicoVibes <no-responder@ticovibes.example>' } });
  assert.deepStrictEqual(r.data, { configured: true, keySaved: true, from: 'TicoVibes <no-responder@ticovibes.example>' });
  const libs = await call(home, 'GET', '/api/libraries', { token: admin });
  assert.strictEqual(libs.data.mail.configured, true);
  assert.ok(!JSON.stringify(libs.data).includes('re_secreto123'));
  // El correo de cada uno no sale en la lista pública de perfiles.
  assert.ok(!JSON.stringify((await call(home, 'GET', '/api/users')).data).includes('correo.cr'));
});

test('olvidé mi contraseña: el link va a la dirección pública aunque inventen el Host, y no revela quién existe', async () => {
  const r = await call(pub, 'POST', '/api/password/forgot', { headers: { Host: 'malo.example', 'CF-Connecting-IP': '203.0.113.1' }, body: { user: 'hijo' } });
  assert.strictEqual(r.status, 200);
  const m = await waitMail(1);
  assert.strictEqual(m.path, '/emails');
  assert.strictEqual(m.auth, 'Bearer re_secreto123');
  assert.deepStrictEqual(m.body.to, ['hijo@correo.cr']);
  assert.match(m.body.text, /^Hola, Hijo:/);
  assert.match(m.body.text, /https:\/\/ticovibes\.example\/#\/recuperar\/[a-f0-9]{64}\n/);
  assert.ok(!m.body.text.includes('malo.example'));
  // Usuario que no existe: la misma respuesta y ningún correo.
  const nadie = await call(pub, 'POST', '/api/password/forgot', { headers: { 'CF-Connecting-IP': '203.0.113.2' }, body: { user: 'Nadie' } });
  assert.deepStrictEqual(nadie.data, r.data);
  // Pedirlo otra vez enseguida: misma respuesta, pero no manda otro correo (máximo uno cada 2 minutos).
  await call(pub, 'POST', '/api/password/forgot', { headers: { 'CF-Connecting-IP': '203.0.113.3' }, body: { user: 'hijo@correo.cr' } });
  await new Promise((res) => setTimeout(res, 300));
  assert.strictEqual(sent.length, 1);
});

test('el link sirve una vez, revisa el largo y cierra las sesiones abiertas', async () => {
  const token = /recuperar\/([a-f0-9]{64})/.exec(sent[0].body.text)[1];
  const vieja = (await call(home, 'POST', '/api/login', { body: { userId: hijo.id, pin: '1357' } })).data.token;
  const info = await call(pub, 'GET', `/api/password/reset?token=${token}`);
  assert.deepStrictEqual(info.data, { name: 'Hijo', isAdmin: false });
  assert.strictEqual((await call(pub, 'POST', '/api/password/reset', { body: { token, pin: '12' } })).status, 400);
  const ok = await call(pub, 'POST', '/api/password/reset', { body: { token, pin: 'nueva-clave' } });
  assert.strictEqual(ok.status, 200);
  assert.strictEqual((await call(pub, 'POST', '/api/password/reset', { headers: { 'CF-Connecting-IP': '203.0.113.9' }, body: { token, pin: 'otra-clave' } })).status, 400, 'ya se usó');
  assert.strictEqual((await call(home, 'GET', '/api/me', { token: vieja })).status, 401, 'la sesión vieja se cerró');
  assert.strictEqual((await call(pub, 'POST', '/api/login', { headers: { 'CF-Connecting-IP': '203.0.113.10' }, body: { name: 'Hijo', pin: 'nueva-clave' } })).status, 200);
});

test('cambiar el correo pide la contraseña actual, y por internet un perfil sin contraseña no lo puede poner', async () => {
  const t = (await call(home, 'POST', '/api/login', { body: { name: 'Hijo', pin: 'nueva-clave' } })).data.token;
  assert.strictEqual((await call(home, 'PUT', '/api/me', { token: t, body: { email: 'otro@correo.cr' } })).status, 403);
  const ok = await call(home, 'PUT', '/api/me', { token: t, body: { email: 'otro@correo.cr', currentPin: 'nueva-clave' } });
  assert.strictEqual(ok.status, 200);
  assert.strictEqual(ok.data.email, 'otro@correo.cr');
  assert.strictEqual((await call(home, 'PUT', '/api/me', { token: t, body: { email: 'malo', currentPin: 'nueva-clave' } })).status, 400);
  const abuela = (await call(home, 'POST', '/api/admin/users', { token: admin, body: { name: 'Abuela' } })).data;
  const ta = (await call(home, 'POST', '/api/login', { body: { userId: abuela.id } })).data.token;
  assert.strictEqual((await call(pub, 'PUT', '/api/me', { token: ta, body: { email: 'abuela@correo.cr' } })).status, 403);
  assert.strictEqual((await call(home, 'PUT', '/api/me', { token: ta, body: { email: 'abuela@correo.cr' } })).status, 200);
});
