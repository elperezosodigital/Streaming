// Auditoría de seguridad n.º 1, hallazgo 1 (ticovibes/publico/perfil-sin-pin-tomado-desde-internet).
// Prueba fija con pedidos crudos por socket contra el puerto público (el que sale a internet por Cloudflare):
// un perfil sin PIN no entra ni se le puede poner PIN desde ahí; en la casa sigue igual.
// También: largo mínimo del PIN, bloqueo por perfil y que CF-Connecting-IP solo cuente en el puerto público.
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let root;
let server;
const PORT = 23000 + Math.floor(Math.random() * 900);
const PUB = PORT + 1000;

// Pedido HTTP crudo por socket: así no hay cliente que "arregle" nada en el camino.
function raw(port, method, p, { body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? '' : JSON.stringify(body);
    const lines = [`${method} ${p} HTTP/1.1`, `Host: 127.0.0.1:${port}`, 'Connection: close'];
    if (data) lines.push('Content-Type: application/json', `Content-Length: ${Buffer.byteLength(data)}`);
    for (const [k, v] of Object.entries(headers)) lines.push(`${k}: ${v}`);
    const sock = net.connect(port, '127.0.0.1', () => sock.write(`${lines.join('\r\n')}\r\n\r\n${data}`));
    let buf = '';
    sock.setEncoding('utf8');
    sock.on('data', (d) => { buf += d; });
    sock.on('error', reject);
    sock.on('end', () => {
      const status = Number(/^HTTP\/1\.1 (\d{3})/.exec(buf)?.[1]);
      const text = buf.slice(buf.indexOf('\r\n\r\n') + 4);
      // Puede venir en trozos (chunked): basta con buscar el JSON adentro.
      const m = /\{[\s\S]*\}|\[[\s\S]*\]/.exec(text);
      let json = null;
      try { json = m ? JSON.parse(m[0]) : null; } catch { /* no era JSON */ }
      resolve({ status, json });
    });
  });
}

let adminToken;
let sinPin;
let conPin;

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ticovibes-seg-'));
  fs.mkdirSync(path.join(root, 'Musica', 'Artista', 'Album'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Musica', 'Artista', 'Album', '01 Uno.mp3'), '0123456789');
  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), PUBLIC_PORT: String(PUB), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD: '',
      DATA_DIR: path.join(root, 'data'), FFMPEG_PATH: '/nonexistent/ffmpeg', FFPROBE_PATH: '/nonexistent/ffprobe',
      MUSIC_DIRS: path.join(root, 'Musica') },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let out = '';
  await new Promise((resolve) => server.stdout.on('data', (d) => {
    out += d;
    if (out.includes('listo') && out.includes('Puerto público')) resolve();
  }));
  adminToken = (await raw(PORT, 'POST', '/api/setup', { body: { name: 'Hernan', pin: '246810' } })).json.token;
  const auth = { Authorization: `Bearer ${adminToken}` };
  sinPin = (await raw(PORT, 'POST', '/api/admin/users', { headers: auth, body: { name: 'Abuela' } })).json;
  conPin = (await raw(PORT, 'POST', '/api/admin/users', { headers: auth, body: { name: 'Hijo', pin: '1357' } })).json;
  assert.strictEqual(sinPin.hasPin, false);
  assert.strictEqual(conPin.hasPin, true);
});

after(async () => {
  if (server.exitCode === null) { const e = new Promise((r) => server.once('exit', r)); server.kill(); await e; }
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test('hallazgo 1: por el puerto público un perfil sin PIN no entra (ni por id ni por nombre)', async () => {
  const byId = await raw(PUB, 'POST', '/api/login', { body: { userId: sinPin.id } });
  assert.strictEqual(byId.status, 403);
  assert.match(byId.json.error, /necesita contraseña para entrar desde fuera de casa/);
  assert.strictEqual(byId.json.token, undefined);
  assert.strictEqual((await raw(PUB, 'POST', '/api/login', { body: { name: 'abuela' } })).status, 403);
  // Basic auth tampoco sirve de puerta trasera.
  const basic = Buffer.from('Abuela:').toString('base64');
  assert.strictEqual((await raw(PUB, 'GET', '/api/me', { headers: { Authorization: `Basic ${basic}` } })).status, 401);
});

test('hallazgo 1: por el puerto público no se le puede crear un PIN a un perfil que no tenía', async () => {
  // La Abuela tiene una sesión abierta desde la casa (su tele); aun con ella, por internet no se pone PIN.
  const token = (await raw(PORT, 'POST', '/api/login', { body: { userId: sinPin.id } })).json.token;
  const r = await raw(PUB, 'PUT', '/api/me', { headers: { Authorization: `Bearer ${token}` }, body: { pin: '9999' } });
  assert.strictEqual(r.status, 403);
  const me = (await raw(PORT, 'GET', '/api/me', { headers: { Authorization: `Bearer ${token}` } })).json;
  assert.strictEqual(me.hasPin, false, 'el perfil sigue sin PIN');
});

test('control: con PIN entra por internet; sin PIN entra igual en la casa', async () => {
  const pub = await raw(PUB, 'POST', '/api/login', { body: { userId: conPin.id, pin: '1357' } });
  assert.strictEqual(pub.status, 200);
  assert.ok(pub.json.token);
  const casa = await raw(PORT, 'POST', '/api/login', { body: { userId: sinPin.id } });
  assert.strictEqual(casa.status, 200);
  assert.ok(casa.json.token);
});

test('PIN mínimo: 4 números para todos y 6 para administradores', async () => {
  const auth = { Authorization: `Bearer ${adminToken}` };
  assert.strictEqual((await raw(PORT, 'POST', '/api/admin/users', { headers: auth, body: { name: 'Corto', pin: '1' } })).status, 400);
  assert.strictEqual((await raw(PORT, 'POST', '/api/admin/users', { headers: auth, body: { name: 'Jefa', pin: '1234', isAdmin: true } })).status, 400);
  const ok = await raw(PORT, 'POST', '/api/admin/users', { headers: auth, body: { name: 'Jefa', pin: '123456', isAdmin: true } });
  assert.strictEqual(ok.status, 201);
  assert.strictEqual((await raw(PORT, 'PUT', '/api/me', { headers: auth, body: { pin: '1234', currentPin: '246810' } })).status, 400);
  assert.strictEqual((await raw(PORT, 'PUT', `/api/admin/users/${conPin.id}`, { headers: auth, body: { pin: '12' } })).status, 400);
});

test('bloqueo por perfil: 10 fallos lo frenan aunque cada intento venga de otra IP', async () => {
  const victim = (await raw(PORT, 'POST', '/api/admin/users', { headers: { Authorization: `Bearer ${adminToken}` },
    body: { name: 'Tia', pin: '4321' } })).json;
  // Por el puerto público cada intento trae otra IP de Cloudflare: el bloqueo por conexión no lo frena.
  for (let i = 0; i < 10; i++) {
    const r = await raw(PUB, 'POST', '/api/login', { headers: { 'CF-Connecting-IP': `203.0.113.${i + 1}` },
      body: { userId: victim.id, pin: '0000' } });
    assert.strictEqual(r.status, 401, `intento ${i + 1}`);
  }
  const locked = await raw(PUB, 'POST', '/api/login', { headers: { 'CF-Connecting-IP': '203.0.113.200' },
    body: { userId: victim.id, pin: '4321' } });
  assert.strictEqual(locked.status, 429, 'hasta con el PIN correcto espera');
  // Otros perfiles siguen entrando.
  assert.strictEqual((await raw(PUB, 'POST', '/api/login', { headers: { 'CF-Connecting-IP': '203.0.113.201' },
    body: { userId: conPin.id, pin: '1357' } })).status, 200);
});

test('en el puerto de la casa CF-Connecting-IP no cuenta: no se salta el bloqueo cambiándola', async () => {
  const auth = { Authorization: `Bearer ${adminToken}` };
  const a = (await raw(PORT, 'POST', '/api/admin/users', { headers: auth, body: { name: 'Primo', pin: '1111' } })).json;
  const b = (await raw(PORT, 'POST', '/api/admin/users', { headers: auth, body: { name: 'Prima', pin: '2222' } })).json;
  // 5 fallos (a distintos perfiles para no tocar el bloqueo por perfil), cada uno con otra cabecera inventada.
  for (let i = 0; i < 5; i++) {
    const r = await raw(PORT, 'POST', '/api/login', { headers: { 'CF-Connecting-IP': `198.51.100.${i + 1}` },
      body: { userId: i % 2 ? a.id : b.id, pin: '0000' } });
    assert.strictEqual(r.status, 401);
  }
  const r = await raw(PORT, 'POST', '/api/login', { headers: { 'CF-Connecting-IP': '198.51.100.99' },
    body: { userId: a.id, pin: '1111' } });
  assert.strictEqual(r.status, 429, 'la conexión real (127.0.0.1) quedó bloqueada');
});

test('pregunta 1 (A): por internet se inicia sesión con usuario y contraseña, sin lista ni fotos', async () => {
  assert.strictEqual((await raw(PUB, 'GET', '/api/setup')).json.loginForm, true);
  // Desde 2026-12-13 tampoco hay lista en la casa: todos entran con correo (o usuario) y PIN.
  assert.strictEqual((await raw(PORT, 'GET', '/api/setup')).json.loginForm, true);
  assert.strictEqual((await raw(PUB, 'GET', '/api/users')).status, 404);
  assert.strictEqual((await raw(PORT, 'GET', '/api/users')).status, 404);
  // Foto de perfil: por internet solo con sesión.
  const auth = { Authorization: `Bearer ${adminToken}` };
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
  const up = await fetch(`http://127.0.0.1:${PORT}/api/admin/users/${conPin.id}/avatar`, { method: 'PUT',
    headers: { ...auth, 'Content-Type': 'image/png' }, body: png });
  assert.strictEqual(up.status, 200);
  const avatar = `/api/users/${conPin.id}/avatar`;
  assert.strictEqual((await raw(PUB, 'GET', avatar)).status, 404);
  assert.strictEqual((await raw(PUB, 'GET', avatar, { headers: auth })).status, 200);
  assert.strictEqual((await raw(PORT, 'GET', avatar)).status, 404, 'sin sesión tampoco en la casa');
  assert.strictEqual((await raw(PORT, 'GET', avatar, { headers: auth })).status, 200);
  // Usuario que no existe o contraseña mala: el mismo mensaje, para no revelar quién existe.
  const noExiste = await raw(PUB, 'POST', '/api/login', { headers: { 'CF-Connecting-IP': '192.0.2.10' }, body: { name: 'Nadie', pin: '1234' } });
  const mala = await raw(PUB, 'POST', '/api/login', { headers: { 'CF-Connecting-IP': '192.0.2.11' }, body: { name: 'Hijo', pin: '9999' } });
  assert.strictEqual(noExiste.status, 401);
  assert.strictEqual(mala.status, 401);
  assert.strictEqual(noExiste.json.error, mala.json.error);
  const ok = await raw(PUB, 'POST', '/api/login', { headers: { 'CF-Connecting-IP': '192.0.2.12' }, body: { name: 'hijo', pin: '1357' } });
  assert.strictEqual(ok.status, 200);
});

test('foto de perfil: por el puerto público cada quien cambia y quita la suya; la de otros no', async () => {
  // Jessi no podía cambiar su foto fuera de casa: el puerto público respondía 404 («No existe.»).
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const auth = { Authorization: `Bearer ${adminToken}` };
  const pub = `http://127.0.0.1:${PUB}`;
  const put = await fetch(`${pub}/api/me/avatar`, { method: 'PUT', headers: { ...auth, 'Content-Type': 'image/png' }, body: png });
  assert.strictEqual(put.status, 200);
  const me = await put.json();
  assert.match(me.avatar, /^\/api\/users\/[a-f0-9]{12}\/avatar\?v=\d+$/);
  assert.strictEqual((await fetch(pub + me.avatar, { headers: auth })).status, 200);
  assert.strictEqual((await fetch(pub + me.avatar)).status, 404, 'sin sesión la foto no sale a internet');
  const del = await fetch(`${pub}/api/me/avatar`, { method: 'DELETE', headers: auth });
  assert.strictEqual(del.status, 200);
  assert.strictEqual((await del.json()).avatar, null);
  // Sin sesión no entra, y la foto de otro usuario sigue siendo solo desde casa.
  assert.strictEqual((await fetch(`${pub}/api/me/avatar`, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: png })).status, 401);
  const other = await fetch(`${pub}/api/admin/users/${conPin.id}/avatar`, { method: 'PUT', headers: { ...auth, 'Content-Type': 'image/png' }, body: png });
  assert.strictEqual(other.status, 404);
});
