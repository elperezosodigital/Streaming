// Usuarios que no se ven entre sí (pedido de Hernan, 2026-12-13): se entra con correo y PIN, quien no tiene
// correo debe ponerlo, y nadie ve lo de otra persona a menos que sean amigos.
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 24100 + Math.floor(Math.random() * 800);
const PUB = PORT + 1000;
const base = `http://127.0.0.1:${PORT}`;
const pub = `http://127.0.0.1:${PUB}`;
let server, root, admin, ana, beto, ids;

const call = (tok, u, opts = {}) => fetch(u, { ...opts, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: `Bearer ${tok}` } : {}), ...(opts.headers || {}) } });
const post = (tok, u, body = {}) => call(tok, u, { method: 'POST', body: JSON.stringify(body) });
const json = async (r) => (await r).json();
let ip = 1;
const login = (body) => call(null, `${base}/api/login`, { method: 'POST', body: JSON.stringify(body), headers: { 'X-Test': String(ip++) } });

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ticovibes-amigos-'));
  for (const f of ['Artista/Album/01 Uno.mp3', 'Artista/Album/02 Dos.mp3']) {
    fs.mkdirSync(path.join(root, 'Musica', path.dirname(f)), { recursive: true });
    fs.writeFileSync(path.join(root, 'Musica', f), '0123456789');
  }
  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), PUBLIC_PORT: String(PUB), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD: '',
      DATA_DIR: path.join(root, 'data'), FFMPEG_PATH: '/nonexistent/ffmpeg', FFPROBE_PATH: '/nonexistent/ffprobe',
      MUSIC_DIRS: path.join(root, 'Musica') },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let out = '';
  await new Promise((resolve) => server.stdout.on('data', (d) => { out += d; if (out.includes('listo') && out.includes('Puerto público')) resolve(); }));
  admin = (await json(post(null, `${base}/api/setup`, { name: 'Hernan', pin: '246810' }))).token;
  await post(admin, `${base}/api/admin/users`, { name: 'Ana', pin: '1111', email: 'ana@example.com' });
  await post(admin, `${base}/api/admin/users`, { name: 'Beto' }); // sin correo ni PIN, como los perfiles viejos
  const lib = await json(call(admin, `${base}/api/library`));
  ids = Object.fromEntries(lib.items.map((i) => [i.title, i.id]));
});

after(async () => {
  if (server.exitCode === null) { const e = new Promise((r) => server.once('exit', r)); server.kill(); await e; }
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test('se entra con el correo y el PIN; sin lista de usuarios y sin decir si el correo existe', async () => {
  const setup = await json(call(null, `${base}/api/setup`));
  assert.strictEqual(setup.loginForm, true);
  assert.strictEqual(setup.loginEmail, true);
  assert.strictEqual((await call(null, `${base}/api/users`)).status, 404);
  const ok = await login({ email: 'ANA@example.com ', pin: '1111' });
  assert.strictEqual(ok.status, 200);
  ana = (await ok.json()).token;
  const mala = await login({ email: 'ana@example.com', pin: '9999' });
  const nadie = await login({ email: 'nadie@example.com', pin: '1111' });
  assert.strictEqual(mala.status, 401);
  assert.strictEqual(nadie.status, 401);
  assert.strictEqual((await mala.json()).error, (await nadie.json()).error);
  // Las apps viejas mandan { name, password }: el correo también sirve ahí.
  assert.strictEqual((await login({ name: 'ana@example.com', password: '1111' })).status, 200);
});

test('quien no tiene correo entra con su nombre y debe completar la cuenta (correo y PIN)', async () => {
  const r = await json(login({ name: 'beto', pin: '' }));
  beto = r.token;
  assert.strictEqual(r.user.needsEmail, true);
  assert.strictEqual(r.user.needsPin, true);
  assert.strictEqual((await json(login({ email: 'ana@example.com', pin: '1111' }))).user.needsEmail, false);
  // Correo malo, repetido o PIN corto: no se guarda.
  assert.strictEqual((await post(beto, `${base}/api/me/completar`, { email: 'no-es-correo', pin: '5555' })).status, 400);
  assert.match((await json(post(beto, `${base}/api/me/completar`, { email: 'ana@example.com', pin: '5555' }))).error, /ya lo usa otra cuenta/);
  assert.strictEqual((await post(beto, `${base}/api/me/completar`, { email: 'beto@example.com', pin: '12' })).status, 400);
  const done = await json(post(beto, `${base}/api/me/completar`, { email: 'Beto@Example.com', pin: '5555' }));
  assert.strictEqual(done.email, 'beto@example.com');
  assert.strictEqual(done.needsEmail, false);
  assert.strictEqual(done.needsPin, false);
  // Ya completa: no sirve para cambiar el correo sin el PIN.
  await post(beto, `${base}/api/me/completar`, { email: 'otro@example.com' });
  assert.strictEqual((await json(call(beto, `${base}/api/me`))).email, 'beto@example.com');
  // La sesión sigue abierta y ahora entra con el correo y su PIN nuevo.
  assert.strictEqual((await call(beto, `${base}/api/me`)).status, 200);
  assert.strictEqual((await login({ email: 'beto@example.com', pin: '5555' })).status, 200);
  assert.strictEqual((await login({ name: 'Beto', pin: '' })).status, 401);
});

test('sin ser amigos no se ve nada del otro; al aceptar, sí; al quitar la amistad, otra vez no', async () => {
  // Ana arma una playlist compartida, escucha una canción y abre "Escuchar juntos".
  const pl = await json(post(ana, `${base}/api/me/playlists`, { name: 'Fiesta', songs: [ids.Uno], shared: true }));
  await post(ana, `${base}/api/played/${ids.Dos}`, {});
  await post(ana, `${base}/api/me/music`, { add: [ids.Dos] });
  const jam = await json(post(ana, `${base}/api/jam`, { queue: [ids.Uno] }));
  const avatar = await call(ana, `${base}/api/me/avatar`, { method: 'PUT', headers: { 'Content-Type': 'image/jpeg' },
    body: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 7)]) });
  const anaId = (await avatar.json()).id;

  const sinAmistad = async () => {
    assert.deepStrictEqual((await json(call(beto, `${base}/api/me/playlists`))).shared, []);
    assert.strictEqual((await call(beto, `${base}/api/me/playlists/${pl.id}`)).status, 404);
    const ex = await json(call(beto, `${base}/api/explore`));
    assert.deepStrictEqual(ex.topMusic, []);
    assert.deepStrictEqual(ex.family, []);
    assert.deepStrictEqual((await json(call(beto, `${base}/api/jam`))).open, []);
    assert.strictEqual((await post(beto, `${base}/api/jam/${jam.code}/join`)).status, 403);
    assert.strictEqual((await call(beto, `${base}/api/users/${anaId}/avatar`)).status, 404);
  };
  await sinAmistad();

  // Beto la agrega por correo. Un correo que no es de nadie responde lo mismo.
  const a = await json(post(beto, `${base}/api/me/friends`, { email: 'ana@example.com' }));
  const b = await json(post(beto, `${base}/api/me/friends`, { email: 'fantasma@example.com' }));
  assert.strictEqual(a.message, b.message);
  assert.deepStrictEqual(a.friends, []);
  assert.strictEqual(a.outgoing.length, 1, 'solo la solicitud a alguien que existe queda pendiente');
  assert.strictEqual(a.outgoing[0].email, 'ana@example.com');
  assert.strictEqual((await post(beto, `${base}/api/me/friends`, { email: 'beto@example.com' })).status, 400);
  await sinAmistad(); // pedir no alcanza: Ana tiene que aceptar

  // Ana ve quién se la mandó y la acepta. Beto no puede aceptar su propia solicitud.
  const pend = await json(call(ana, `${base}/api/me/friends`));
  assert.strictEqual(pend.incoming.length, 1);
  assert.strictEqual(pend.incoming[0].user.name, 'Beto');
  assert.strictEqual((await post(beto, `${base}/api/me/friends/requests/${pend.incoming[0].id}/accept`)).status, 404);
  const acc = await json(post(ana, `${base}/api/me/friends/requests/${pend.incoming[0].id}/accept`));
  assert.deepStrictEqual(acc.friends.map((f) => f.name), ['Beto']);
  assert.deepStrictEqual(acc.incoming, []);
  assert.deepStrictEqual((await json(call(beto, `${base}/api/me/friends`))).friends.map((f) => f.name), ['Ana']);

  const shared = (await json(call(beto, `${base}/api/me/playlists`))).shared;
  assert.deepStrictEqual(shared.map((x) => [x.name, x.ownerName]), [['Fiesta', 'Ana']]);
  assert.strictEqual((await call(beto, `${base}/api/me/playlists/${pl.id}`)).status, 200);
  const ex = await json(call(beto, `${base}/api/explore`));
  assert.deepStrictEqual(ex.topMusic, [ids.Dos]);
  assert.deepStrictEqual(ex.family.map((f) => f.name), ['Ana']);
  assert.deepStrictEqual((await json(call(beto, `${base}/api/jam`))).open.map((j) => j.code), [jam.code]);
  assert.strictEqual((await call(beto, `${base}/api/users/${anaId}/avatar`)).status, 200);
  // El administrador no es amigo de nadie: tampoco ve lo de ellos (pero sí administra los usuarios).
  assert.deepStrictEqual((await json(call(admin, `${base}/api/me/playlists`))).shared, []);
  // Por internet también funciona la lista de amigos.
  assert.strictEqual((await call(beto, `${pub}/api/me/friends`)).status, 200);

  // Beto quita la amistad: todo se esconde otra vez.
  const gone = await json(call(beto, `${base}/api/me/friends/${anaId}`, { method: 'DELETE' }));
  assert.deepStrictEqual(gone.friends, []);
  await sinAmistad();
});

test('si los dos se mandan solicitud, quedan amigos; rechazar y cancelar', async () => {
  const anaMe = await json(call(ana, `${base}/api/me`));
  await post(ana, `${base}/api/me/friends`, { email: 'beto@example.com' });
  const r = await json(post(beto, `${base}/api/me/friends`, { email: 'ana@example.com' }));
  assert.strictEqual(r.result, 'amigos');
  assert.deepStrictEqual(r.friends.map((f) => f.id), [anaMe.id]);
  const betoId = (await json(call(beto, `${base}/api/me`))).id;
  assert.strictEqual((await call(ana, `${base}/api/me/friends/${betoId}`, { method: 'DELETE' })).status, 200);
  assert.deepStrictEqual((await json(call(beto, `${base}/api/me/friends`))).friends, []);
  // Rechazar: Beto pide, Ana rechaza.
  await post(beto, `${base}/api/me/friends`, { email: 'ana@example.com' });
  const inc = (await json(call(ana, `${base}/api/me/friends`))).incoming[0];
  assert.strictEqual((await call(ana, `${base}/api/me/friends/requests/${inc.id}`, { method: 'DELETE' })).status, 200);
  assert.deepStrictEqual((await json(call(beto, `${base}/api/me/friends`))).outgoing, []);
  // Cancelar: Beto pide y se arrepiente.
  const out = (await json(post(beto, `${base}/api/me/friends`, { email: 'ana@example.com' }))).outgoing[0];
  assert.strictEqual((await call(beto, `${base}/api/me/friends/requests/${out.id}`, { method: 'DELETE' })).status, 200);
  assert.deepStrictEqual((await json(call(ana, `${base}/api/me/friends`))).incoming, []);
});
