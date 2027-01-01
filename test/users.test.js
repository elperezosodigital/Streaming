// Usuarios: primer arranque, PIN, permisos, tema y progreso por persona.
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let root;
let server;
let base;

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ticovibes-users-'));
  fs.mkdirSync(path.join(root, 'Peliculas', 'Up (2009)'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Peliculas', 'Up (2009)', 'Up (2009).mp4'), '0123456789');
  const port = 20000 + Math.floor(Math.random() * 900);
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD: '',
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
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const call = async (method, p, { token, body } = {}) => {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const r = await fetch(base + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let data = text;
  try { data = JSON.parse(text); } catch { /* texto */ }
  return { status: r.status, data, headers: r.headers };
};

let adminToken;
let hijoToken;
let hijo;

test('primer arranque: hay que crear el administrador', async () => {
  assert.strictEqual((await call('GET', '/api/setup')).data.needsSetup, true);
  assert.strictEqual((await call('GET', '/api/library')).status, 401);
  assert.strictEqual((await call('POST', '/api/setup', { body: { name: 'Hernan' } })).status, 400, 'el admin necesita PIN');
  const r = await call('POST', '/api/setup', { body: { name: 'Hernan', pin: '246810' } });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.user.isAdmin, true);
  assert.match(r.headers.get('set-cookie'), /tv_session=.*HttpOnly/);
  adminToken = r.data.token;
  assert.strictEqual((await call('POST', '/api/setup', { body: { name: 'Otro', pin: '1' } })).status, 409);
});

test('el administrador crea usuarios; ya no hay lista pública de usuarios', async () => {
  const r = await call('POST', '/api/admin/users', { token: adminToken, body: { name: 'Sofía', theme: 'guaria' } });
  assert.strictEqual(r.status, 201);
  hijo = r.data;
  assert.strictEqual(hijo.hasPin, false);
  await call('POST', '/api/admin/users', { token: adminToken, body: { name: 'Abuela', pin: '1111', theme: 'ola' } });
  // Nadie ve qué usuarios existen: se entra con correo y PIN.
  assert.strictEqual((await call('GET', '/api/users')).status, 404);
  assert.strictEqual((await call('GET', '/api/setup')).data.loginForm, true);
  const list = (await call('GET', '/api/admin/users', { token: adminToken })).data;
  assert.deepStrictEqual(list.map((u) => u.name), ['Hernan', 'Sofía', 'Abuela']);
  assert.ok(!JSON.stringify(list).match(/hash|salt|2468|1111/));
  assert.strictEqual((await call('POST', '/api/admin/users', { token: adminToken, body: { name: 'sofía' } })).status, 400, 'nombre repetido');
});

test('entrar con y sin PIN', async () => {
  assert.strictEqual((await call('POST', '/api/login', { body: { userId: hijo.id } })).status, 200);
  const abuela = (await call('GET', '/api/admin/users', { token: adminToken })).data.find((u) => u.name === 'Abuela');
  assert.strictEqual((await call('POST', '/api/login', { body: { userId: abuela.id, pin: '0000' } })).status, 401);
  assert.strictEqual((await call('POST', '/api/login', { body: { userId: abuela.id, pin: '1111' } })).status, 200);
  hijoToken = (await call('POST', '/api/login', { body: { userId: hijo.id } })).data.token;
});

test('solo el administrador maneja bibliotecas y usuarios', async () => {
  assert.strictEqual((await call('GET', '/api/library', { token: hijoToken })).status, 200);
  assert.strictEqual((await call('GET', '/api/libraries', { token: hijoToken })).status, 403);
  assert.strictEqual((await call('GET', '/api/fs', { token: hijoToken })).status, 403);
  assert.strictEqual((await call('POST', '/api/admin/users', { token: hijoToken, body: { name: 'X' } })).status, 403);
  assert.strictEqual((await call('GET', '/api/libraries', { token: adminToken })).status, 200);
});

test('cada usuario guarda su tema', async () => {
  const r = await call('PUT', '/api/me', { token: hijoToken, body: { theme: 'yiguirro' } });
  assert.strictEqual(r.data.theme, 'yiguirro');
  assert.strictEqual((await call('GET', '/api/me', { token: hijoToken })).data.theme, 'yiguirro');
  assert.strictEqual((await call('PUT', '/api/me', { token: hijoToken, body: { theme: 'otro' } })).status, 400);
});

test('el progreso es de cada usuario', async () => {
  const movie = (await call('GET', '/api/library', { token: adminToken })).data.items[0];
  await call('POST', `/api/progress/${movie.id}`, { token: adminToken, body: { t: 300, duration: 5000 } });
  assert.strictEqual((await call('GET', '/api/progress', { token: adminToken })).data[movie.id].t, 300);
  assert.deepStrictEqual((await call('GET', '/api/progress', { token: hijoToken })).data, {});
});

test('video con ?token= y clientes con Basic auth', async () => {
  const movie = (await call('GET', '/api/library', { token: adminToken })).data.items[0];
  assert.strictEqual((await fetch(`${base}/stream/${movie.id}`)).status, 401);
  assert.strictEqual(await (await fetch(`${base}/stream/${movie.id}?token=${hijoToken}`)).text(), '0123456789');
  const basic = Buffer.from('Abuela:1111').toString('base64');
  assert.strictEqual((await fetch(`${base}/api/me`, { headers: { Authorization: `Basic ${basic}` } })).status, 200);
});

test('no se puede quedar sin administrador; salir cierra la sesión', async () => {
  const me = (await call('GET', '/api/me', { token: adminToken })).data;
  assert.strictEqual((await call('PUT', `/api/admin/users/${me.id}`, { token: adminToken, body: { isAdmin: false } })).status, 400);
  assert.strictEqual((await call('DELETE', `/api/admin/users/${me.id}`, { token: adminToken })).status, 400);
  await call('POST', '/api/logout', { token: hijoToken });
  assert.strictEqual((await call('GET', '/api/me', { token: hijoToken })).status, 401);
});

test('la página carga sin haber entrado', async () => {
  assert.strictEqual((await fetch(`${base}/`)).status, 200);
  assert.strictEqual((await fetch(`${base}/app.js`)).status, 200);
});

test('foto de perfil: subir, verla con sesión, cambiarla y quitarla', async () => {
  const token = (await call('POST', '/api/login', { body: { userId: hijo.id } })).data.token;
  const put = (body, t = token, url = '/api/me/avatar') => fetch(base + url, { method: 'PUT', headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'image/jpeg' }, body });
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]);
  assert.strictEqual((await put(Buffer.from('no soy una foto, soy texto'))).status, 400);
  const r = await put(jpg);
  assert.strictEqual(r.status, 200);
  const me = await r.json();
  assert.match(me.avatar, new RegExp(`^/api/users/${hijo.id}/avatar\\?v=\\d+$`));
  // Sin sesión ya no se ve (no hay "¿Quién está viendo?"); con la propia sesión sí.
  assert.strictEqual((await fetch(base + me.avatar)).status, 404);
  const img = await fetch(base + me.avatar, { headers: { Authorization: `Bearer ${token}` } });
  assert.strictEqual(img.status, 200);
  assert.strictEqual(img.headers.get('content-type'), 'image/jpeg');
  assert.deepStrictEqual(Buffer.from(await img.arrayBuffer()), jpg);
  // Un usuario no puede cambiar la foto de otro; el administrador sí.
  const other = (await call('GET', '/api/admin/users', { token: adminToken })).data.find((u) => u.name === 'Hernan');
  assert.strictEqual((await put(jpg, token, `/api/admin/users/${other.id}/avatar`)).status, 403);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100, 1)]);
  const byAdmin = await (await put(png, adminToken, `/api/admin/users/${hijo.id}/avatar`)).json();
  assert.notStrictEqual(byAdmin.avatar, me.avatar, 'la URL cambia con la foto nueva');
  assert.strictEqual((await fetch(base + byAdmin.avatar, { headers: { Authorization: `Bearer ${adminToken}` } })).headers.get('content-type'), 'image/png');
  const del = await call('DELETE', '/api/me/avatar', { token });
  assert.strictEqual(del.data.avatar, null);
  assert.strictEqual((await fetch(base + byAdmin.avatar, { headers: { Authorization: `Bearer ${adminToken}` } })).status, 404);
});

test('consultas de catálogo aíslan usuarios, respetan revocación de biblioteca y de token', async () => {
  const created = await call('POST', '/api/admin/users', { token: adminToken, body: { name: 'Consulta', pin: '7284' } });
  assert.strictEqual(created.status, 201);
  const id = created.data.id;
  const login = await call('POST', '/api/login', { body: { userId: id, pin: '7284' } });
  const token = login.data.token;
  const path = '/api/library?view=movies&limit=1';
  const adminPage = (await call('GET', path, { token: adminToken })).data;
  const childPage = (await call('GET', path, { token })).data;
  assert.strictEqual(childPage.rows.length, 1);
  assert.notStrictEqual(adminPage.page.snapshot, childPage.page.snapshot);
  assert.strictEqual((await call('GET', path + '&snapshot=' + adminPage.page.snapshot, { token })).status, 409);
  const movieId = childPage.rows[0].id;
  assert.strictEqual((await call('PUT', '/api/admin/permisos/' + id, { token: adminToken, body: { libs: [] } })).status, 200);
  assert.strictEqual((await call('GET', path + '&snapshot=' + childPage.page.snapshot, { token })).status, 409);
  const empty = await call('GET', path, { token });
  assert.strictEqual(empty.status, 200);
  assert.deepStrictEqual(empty.data.rows, []);
  assert.strictEqual((await call('GET', '/api/library?view=detail&id=' + movieId, { token })).status, 404);
  const home = await call('GET', '/api/library?view=home&boot=1', { token });
  assert.strictEqual(home.status, 200);
  assert.strictEqual(home.data.counts.movies, 0);
  assert.deepStrictEqual(home.data.movies, []);
  assert.deepStrictEqual((await call('GET', '/api/library?view=details&ids=' + movieId, { token })).data.rows, []);
  const resume = await call('GET','/api/library?view=continue',{token});
  assert.deepStrictEqual(resume.data,{movies:[],shows:[],top:[]});
  await call('POST', '/api/logout', { token });
  assert.strictEqual((await call('GET', path, { token })).status, 401);
  assert.strictEqual((await call('GET', '/api/library?view=home&boot=1', { token })).status, 401);
});
