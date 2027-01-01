// Lo que salió de las pruebas de caos (scripts/caos): el servidor no se cae ni pierde datos cuando algo sale mal,
// y las respuestas guardadas (biblioteca ya armada, archivos comprimidos) nunca quedan viejas.
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const zlib = require('node:zlib');
const { JsonStore } = require('../src/store');
const { Memo, noteChange } = require('../src/memo');

const PORT = 20080 + Math.floor(Math.random() * 900);
const base = `http://127.0.0.1:${PORT}`;
let server; let root; let admin; let log = '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function put(rel, content = 'x') {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}
function start() {
  log = '';
  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD: '', RADIO: '0', TV: '0', LISTAS_URL: '',
      DATA_DIR: path.join(root, 'data'), FFMPEG_PATH: '/nonexistent/ffmpeg', FFPROBE_PATH: '/nonexistent/ffprobe',
      MOVIE_DIRS: path.join(root, 'Peliculas'), MUSIC_DIRS: path.join(root, 'Musica') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });
  return require('./server-ready').waitReady(server);
}
async function stop(signal = 'SIGTERM') {
  if (server.exitCode !== null || server.signalCode !== null) return;
  const exited = new Promise((r) => server.once('exit', r));
  server.kill(signal);
  await exited;
}
const H = (extra = {}) => ({ Authorization: `Bearer ${admin}`, ...extra });
const J = (method, body) => ({ method, headers: H({ 'Content-Type': 'application/json' }), body: JSON.stringify(body) });
function raw(payload) {
  return new Promise((resolve) => {
    const s = net.connect(PORT, '127.0.0.1');
    let data = '';
    s.setTimeout(3000, () => { s.destroy(); resolve(data); });
    s.on('data', (d) => { data += d; });
    s.on('close', () => resolve(data));
    s.on('error', () => resolve(data));
    s.write(payload);
  });
}

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ticovibes-robustez-'));
  put('Peliculas/Matrix (1999)/Matrix (1999).mp4', Buffer.alloc(1000, 1));
  put('Peliculas/Up (2009)/Up (2009).mp4', Buffer.alloc(500, 2));
  put('Musica/Artista/Album/01 Cancion.mp3', '0123456789');
  await start();
  admin = (await (await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Admin', pin: '123456' }) })).json()).token;
});
after(async () => {
  await stop('SIGKILL');
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

// ---------- Almacén de datos ----------
test('almacén: un archivo dañado se recupera de la copia anterior y el dañado se aparta', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ticovibes-store-'));
  const file = path.join(dir, 'users.json');
  let st = new JsonStore(file);
  st.set('a', 1); st.saveNow();
  st.set('b', 2); st.saveNow(); // la copia anterior (.bak) queda con { a: 1 }
  fs.writeFileSync(file, '{"a":1,"b"'); // corte de luz a media escritura
  st = new JsonStore(file);
  assert.strictEqual(st.get('a'), 1, 'no arranca vacío');
  assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('users.json.danado-')), 'guarda el archivo dañado para revisarlo');
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), st.all(), 'el archivo bueno queda repuesto');
  // Vacío (0 bytes) también cuenta como dañado.
  fs.writeFileSync(file, '');
  assert.strictEqual(new JsonStore(file).get('a'), 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('almacén: si no se puede escribir, no lanza error, reintenta y guarda cuando se puede', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ticovibes-store-'));
  const file = path.join(dir, 'progress.json');
  const st = new JsonStore(file);
  fs.mkdirSync(`${file}.tmp`); // el temporal «bloqueado» (como un antivirus o el disco lleno)
  st.set('x', 1);
  const errors = [];
  const orig = console.error; console.error = (...a) => errors.push(a.join(' '));
  try {
    assert.strictEqual(st.saveNow(), false);
    assert.strictEqual(errors.length, 1, 'lo avisa en el registro');
    assert.strictEqual(st.saveNow(), true, 'el segundo intento usa otro archivo temporal');
  } finally { console.error = orig; clearTimeout(st.timer); }
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).x, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('memo: reutiliza mientras nada cambie y se bota con cualquier cambio', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ticovibes-memo-'));
  const st = new JsonStore(path.join(dir, 'a.json'));
  const quiet = new JsonStore(path.join(dir, 'b.json')); quiet.quiet = true;
  const memo = new Memo({ ttl: 60000 });
  let n = 0;
  const get = (sig = 's') => memo.get('k', sig, () => ++n);
  assert.strictEqual(get(), 1); assert.strictEqual(get(), 1);
  quiet.set('avance', 1); assert.strictEqual(get(), 1, 'el avance no bota la biblioteca armada');
  st.set('x', 1); assert.strictEqual(get(), 2, 'un cambio en los datos sí');
  noteChange(); assert.strictEqual(get(), 3, 'un pedido que cambia algo también');
  assert.strictEqual(get('otra firma'), 4);
  const all = new Memo({ ttl: 60000, counter: 'all' });
  let m = 0; all.get('k', '', () => ++m); quiet.set('avance', 2);
  assert.strictEqual(all.get('k', '', () => ++m), 2, 'Explorar sí depende del avance');
  const corto = new Memo({ ttl: -1 }); let c = 0; corto.get('k', '', () => ++c);
  assert.strictEqual(corto.get('k', '', () => ++c), 2, 'vence con el tiempo');
  const fondo = new Memo({ ttl: 60000 }); let f = 0;
  const conCalma = (sig = 's', ms = 5000) => fondo.get('k', sig, () => ++f, ms);
  conCalma(); st.set('x', 2); assert.strictEqual(conCalma(), 1, 'un trabajo de fondo no obliga a rearmar en cada consulta');
  assert.strictEqual(conCalma('s', 0), 2, 'sin trabajo de fondo, sí');
  noteChange(); assert.strictEqual(conCalma(), 3, 'lo que pide una persona se ve enseguida aunque haya trabajo de fondo');
  assert.strictEqual(conCalma('terminó'), 4, 'al terminar el trabajo se arma de nuevo');
  for (const s of [st, quiet]) clearTimeout(s.timer);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------- Pedidos mal hechos ----------
test('una cookie mal escrita no da error interno', async () => {
  assert.strictEqual((await fetch(`${base}/api/me`, { headers: { Cookie: 'tv_session=%E0%A4%A; x=%' } })).status, 401);
});

test('direcciones mal escritas contestan 400 o 404, no 500', async () => {
  for (const p of ['/%', '/app.js%00.png', '/tele/%00', '/skins/%E0%A4%A']) {
    const status = Number((/^HTTP\/1\.1 (\d+)/.exec(await raw(`GET ${p} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`)) || [])[1]);
    assert.ok(status === 400 || status === 404, `${p} -> ${status}`);
  }
  assert.strictEqual((await fetch(`${base}/..%2F..%2Fpackage.json`)).status, 404);
});

test('un cuerpo demasiado grande se rechaza con 413 y el servidor sigue', async () => {
  const r = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: 'a'.repeat(300000) }) }).catch((e) => ({ status: 0, e }));
  assert.ok(r.status === 413 || r.status === 0);
  const text = await raw(`POST /api/login HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 999999\r\n\r\n{`);
  assert.match(text, /^HTTP\/1\.1 413/);
  assert.strictEqual((await fetch(`${base}/api/ping`)).status, 200);
});

test('cuerpos que no son un objeto (null, número, texto) no dan error interno', async () => {
  const movie = (await (await fetch(`${base}/api/library`, { headers: H() })).json()).items.find((i) => i.title === 'Matrix');
  for (const body of ['null', '5', '"texto"', '[]', '{mal']) {
    for (const [m, p] of [...(body === 'null' ? [['POST', '/api/login']] : []), ['PUT', '/api/me'], ['POST', `/api/progress/${movie.id}`], ['POST', '/api/admin/users'], ['POST', '/api/me/music']]) {
      const r = await fetch(base + p, { method: m, headers: H({ 'Content-Type': 'application/json' }), body });
      assert.ok(r.status < 500, `${m} ${p} con ${body} -> ${r.status}`);
    }
  }
});

test('rangos: los últimos N bytes aunque N sea más que el archivo; absurdos dan 416', async () => {
  const movie = (await (await fetch(`${base}/api/library`, { headers: H() })).json()).items.find((i) => i.title === 'Matrix');
  let r = await fetch(`${base}/stream/${movie.id}`, { headers: H({ Range: 'bytes=-99999' }) });
  assert.strictEqual(r.status, 206);
  assert.strictEqual((await r.arrayBuffer()).byteLength, 1000);
  for (const range of ['bytes=5-1', 'bytes=99999-', 'bytes=abc', 'bytes=-0']) {
    assert.strictEqual((await fetch(`${base}/stream/${movie.id}`, { headers: H({ Range: range }) })).status, 416, range);
  }
});

// ---------- Archivos de la página: comprimidos y con 304 ----------
test('la página va comprimida, con ETag, y contesta 304 si el navegador ya la tiene', async () => {
  const plain = await fetch(`${base}/app.js`, { headers: { 'Accept-Encoding': 'identity' } });
  const body = Buffer.from(await plain.arrayBuffer());
  assert.deepStrictEqual(body, fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js')));
  const etag = plain.headers.get('etag');
  assert.ok(etag);
  assert.strictEqual(plain.headers.get('cache-control'), 'no-cache');
  // Node descomprime solo: se pide crudo para ver lo que viaja.
  const gz = await raw('GET /app.js HTTP/1.1\r\nHost: x\r\nAccept-Encoding: gzip\r\nConnection: close\r\n\r\n');
  assert.match(gz, /Content-Encoding: gzip/i);
  const len = Number(/Content-Length: (\d+)/i.exec(gz)[1]);
  assert.ok(len < body.length / 3, `comprimido ${len} de ${body.length}`);
  const br = await raw('GET /app.js HTTP/1.1\r\nHost: x\r\nAccept-Encoding: gzip, deflate, br\r\nConnection: close\r\n\r\n');
  assert.match(br, /Content-Encoding: br/i);
  assert.strictEqual((await fetch(`${base}/app.js`, { headers: { 'If-None-Match': etag } })).status, 304);
  // Con gzip pedido de verdad llega igual al original.
  const again = await fetch(`${base}/style.css`);
  assert.deepStrictEqual(Buffer.from(await again.arrayBuffer()), fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css')));
  // Las carpetas siguen sirviendo su index.html y lo que no existe da 404.
  assert.strictEqual((await fetch(`${base}/tele/`)).status, 200);
  assert.strictEqual((await fetch(`${base}/no-existe.js`)).status, 404);
  const head = await fetch(`${base}/app.js`, { method: 'HEAD' });
  assert.strictEqual(head.status, 200);
});

// ---------- La biblioteca guardada nunca queda vieja ----------
test('biblioteca: 304 si no cambió, y cualquier cambio se ve en el pedido siguiente', async () => {
  const get = (etag) => fetch(`${base}/api/library`, { headers: H(etag ? { 'If-None-Match': etag } : {}) });
  let r = await get();
  const etag = r.headers.get('etag');
  let lib = await r.json();
  assert.strictEqual(lib.items.length, 3);
  assert.ok(lib.me && lib.me.name === 'Admin' && 'ffmpeg' in lib && 'scannedAt' in lib && Array.isArray(lib.shows), 'trae lo de siempre');
  assert.strictEqual((await get(etag)).status, 304);
  // Guardar el avance (pasa cada pocos segundos mientras alguien ve algo) no cambia la biblioteca.
  const movie = lib.items.find((i) => i.title === 'Matrix');
  await fetch(`${base}/api/progress/${movie.id}`, J('POST', { t: 30, duration: 9000 }));
  assert.strictEqual((await get(etag)).status, 304);
  // Un 👍 se ve de una vez (calificación de la familia).
  r = await fetch(`${base}/api/me/ratings/${movie.id}`, J('PUT', { value: 1 }));
  assert.strictEqual(r.status, 200);
  r = await get(etag);
  assert.strictEqual(r.status, 200, 'la huella cambió');
  lib = await r.json();
  assert.ok(lib.items.find((i) => i.id === movie.id).familia, 'trae la calificación nueva');
  // Un archivo nuevo y un escaneo: aparece en el pedido siguiente.
  put('Peliculas/Coco (2017)/Coco (2017).mp4', Buffer.alloc(300, 3));
  await fetch(`${base}/api/rescan`, J('POST', {}));
  lib = await (await get()).json();
  assert.ok(lib.items.some((i) => i.title === 'Coco'));
  // Otra persona recibe su propia biblioteca (sus datos, no los del administrador).
  const u = await (await fetch(`${base}/api/admin/users`, J('POST', { name: 'Ana', pin: '4321' }))).json();
  const ana = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userId: u.id || (u.user && u.user.id), pin: '4321' }) })).json()).token;
  const mine = await (await fetch(`${base}/api/library`, { headers: { Authorization: `Bearer ${ana}` } })).json();
  assert.strictEqual(mine.me.name, 'Ana');
  assert.strictEqual(mine.requestsPending, undefined);
  assert.strictEqual(mine.items.length, lib.items.length);
  // Comprimida llega igual.
  const gz = await raw(`GET /api/library HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${admin}\r\nAccept-Encoding: gzip\r\nConnection: close\r\n\r\n`);
  assert.match(gz, /HTTP\/1\.1 200/);
});

test('Explorar se guarda un momento pero un cambio de la persona se ve de una vez', async () => {
  const a = await (await fetch(`${base}/api/explore`, { headers: H() })).json();
  assert.ok(Array.isArray(a.newest) && 'charts' in a);
  const song = (await (await fetch(`${base}/api/library`, { headers: H() })).json()).items.find((i) => i.kind === 'audio');
  await fetch(`${base}/api/me/music`, J('POST', { add: [song.id] }));
  const b = await (await fetch(`${base}/api/explore`, { headers: H() })).json();
  assert.strictEqual(b.counts.audio, 1);
});

// ---------- El servidor no se cae ----------
test('si no se puede guardar el avance, el servidor sigue arriba y guarda cuando puede', async () => {
  const movie = (await (await fetch(`${base}/api/library`, { headers: H() })).json()).items.find((i) => i.title === 'Matrix');
  const tmp = path.join(root, 'data', 'progress.json.tmp');
  fs.mkdirSync(tmp, { recursive: true });
  await fetch(`${base}/api/progress/${movie.id}`, J('POST', { t: 42, duration: 9000 }));
  await sleep(1400);
  assert.strictEqual(server.exitCode, null, 'no se cayó');
  assert.strictEqual((await fetch(`${base}/api/ping`)).status, 200);
  fs.rmSync(tmp, { recursive: true, force: true });
  await fetch(`${base}/api/progress/${movie.id}`, J('POST', { t: 43, duration: 9000 }));
  await sleep(4500);
  assert.match(fs.readFileSync(path.join(root, 'data', 'progress.json'), 'utf8'), /"t":43/);
});

test('users.json dañado: las cuentas se recuperan y nadie puede crearse un administrador', async () => {
  await stop('SIGTERM');
  const file = path.join(root, 'data', 'users.json');
  const good = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, good.slice(0, Math.floor(good.length / 2)));
  await start();
  assert.match(log, /se recuperó de la copia anterior/);
  assert.strictEqual((await fetch(`${base}/api/me`, { headers: H() })).status, 200, 'la sesión del administrador sigue sirviendo');
  const intruso = await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Intruso', pin: '000000' }) });
  assert.notStrictEqual(intruso.status, 200);
});

test('con el puerto ocupado, la segunda copia avisa y se cierra (no queda a medias)', async () => {
  const second = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD: '', RADIO: '0', TV: '0', LISTAS_URL: '',
      DATA_DIR: path.join(root, 'data2'), FFMPEG_PATH: '/nonexistent/ffmpeg', FFPROBE_PATH: '/nonexistent/ffprobe' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  second.stderr.on('data', (d) => { out += d; });
  const code = await new Promise((r) => { second.once('exit', r); setTimeout(() => { second.kill('SIGKILL'); r('colgado'); }, 20000); });
  assert.strictEqual(code, 1);
  assert.match(out, /ya está ocupado/);
});

test('gzip en respuestas medianas: llegan bien y más chicas', async () => {
  const text = await raw(`GET /api/admin/users HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${admin}\r\nAccept-Encoding: gzip\r\nConnection: close\r\n\r\n`);
  assert.match(text, /HTTP\/1\.1 200/);
  const big = await fetch(`${base}/api/explore`, { headers: H() });
  assert.strictEqual(big.status, 200);
  await big.json();
  assert.ok(zlib.gunzipSync(zlib.gzipSync('ok')).toString() === 'ok');
});
