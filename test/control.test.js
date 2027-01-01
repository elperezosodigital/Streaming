// Panel del administrador: quién está viendo ahora, detener, límites por persona, historial,
// registro de acciones, reportes de problemas, aparatos con sesión abierta y el correo semanal.
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Control, capQuality, isRemote } = require('../src/control');
const { Boletin } = require('../src/boletin');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tv-control-'));
const fakeRes = () => { const h = {}; return { on: (e, fn) => { h[e] = fn; }, destroy() { this.destroyed = true; if (h.close) h.close(); } }; };

test('tope de calidad: nunca sube lo pedido y baja lo que pasa del tope', () => {
  assert.equal(capQuality('1080', '720'), '720');
  assert.equal(capQuality('480', '720'), '480');
  assert.equal(capQuality('original', '720'), '720');
  assert.equal(capQuality('1080', ''), '1080');
});

test('fuera de casa: internet, Tailscale directo y Tailscale serve; la Wi-Fi de la casa no', () => {
  const req = (addr, headers = {}) => ({ socket: { remoteAddress: addr }, headers });
  assert.equal(isRemote(req('192.168.1.20')), false);
  assert.equal(isRemote(req('127.0.0.1')), false);
  assert.equal(isRemote(req('100.115.34.68')), true);
  assert.equal(isRemote(req('::ffff:100.64.0.9')), true);
  assert.equal(isRemote(req('100.20.1.1')), false, 'no es del rango de Tailscale');
  assert.equal(isRemote(req('127.0.0.1', { 'x-forwarded-for': '100.70.1.2' })), true);
  assert.equal(isRemote(req('192.168.1.20'), true), true, 'el puerto público siempre es de fuera');
});

test('ahora mismo: límite de videos a la vez, detener con mensaje e historial', () => {
  let now = 1e12;
  const c = new Control({ dataDir: tmp(), now: () => now });
  const ana = { id: 'aaaaaaaaaaaa' };
  const peli = { id: '1'.repeat(16), kind: 'video', title: 'Peli', width: 3840 };
  const otra = { id: '2'.repeat(16), kind: 'video', title: 'Otra' };
  const song = { id: '3'.repeat(16), kind: 'audio', title: 'Canción' };
  c.setLimits(ana.id, { videos: 1, remoteQ: '720' });
  assert.deepEqual(c.limitsOf(ana.id), { videos: 1, remoteQ: '720' });
  assert.throws(() => c.setLimits(ana.id, { remoteQ: '999' }));
  assert.equal(c.capFor(ana.id, false), '', 'en casa no hay tope');
  assert.equal(c.capFor(ana.id, true), '720');
  assert.equal(c.overCap(peli, '720'), true);
  assert.equal(c.overCap({ kind: 'video', width: 1280 }, '720'), false);

  const res = fakeRes();
  assert.ok(c.touch({ user: ana, item: peli, mode: 'directo', res }).ok);
  assert.ok(c.touch({ user: ana, item: peli, mode: 'directo' }).ok, 'seguir pidiendo el mismo video no cuenta doble');
  assert.equal(c.touch({ user: ana, item: otra, mode: 'directo' }).status, 429);
  assert.ok(c.touch({ user: ana, item: song, mode: 'directo' }).ok, 'la música no cuenta para el límite');
  assert.equal(c.active().length, 2);

  now += 5 * 60000;
  const stopped = c.stop(`${ana.id}:${peli.id}`, 'A dormir');
  assert.equal(stopped.title, 'Peli');
  assert.equal(res.destroyed, true, 'corta la conexión abierta');
  assert.match(c.touch({ user: ana, item: peli, mode: 'directo' }).error, /A dormir/);
  assert.equal(c.takeMessage(ana.id).text, 'A dormir');
  assert.equal(c.takeMessage(ana.id), null, 'el mensaje se entrega una vez');
  now += 6 * 60000;
  assert.ok(c.touch({ user: ana, item: peli, mode: 'directo' }).ok, 'a los 5 minutos puede volver');

  now += 10 * 60000;
  c.purge();
  const rep = c.historyReport();
  assert.equal(rep.recent.filter((h) => h.i === peli.id).length, 1, 'una pausa corta no parte el historial');
  assert.ok(rep.users[0].minutes >= 5);
  assert.equal(rep.days.length, 14);
});

test('reportes: no se repiten mientras sigan abiertos y el administrador los resuelve', () => {
  const c = new Control({ dataDir: tmp() });
  const user = { id: 'aaaaaaaaaaaa' };
  const item = { id: '1'.repeat(16), title: 'Peli' };
  assert.throws(() => c.addReport({ user, item, kind: 'nada' }));
  const r = c.addReport({ user, item, kind: 'subtitulos', note: 'van 2 segundos tarde' });
  assert.equal(c.addReport({ user, item, kind: 'subtitulos', note: 'siguen tarde' }).id, r.id);
  assert.equal(c.reportList().length, 1);
  assert.equal(c.reportList()[0].kindLabel, 'Subtítulos malos o desfasados');
  assert.equal(c.setReport(r.id, { status: 'resuelto', answer: 'Listo' }).status, 'resuelto');
  assert.notEqual(c.addReport({ user, item, kind: 'subtitulos' }).id, r.id, 'resuelto: uno nuevo abre otro reporte');
  c.note('entrada', { who: 'Ana' });
  assert.equal(c.logList()[0].action, 'entrada');
});

test('correo semanal: solo lo que entró esta semana, y no sale si no hay nada', async () => {
  let now = new Date(2026, 11, 13, 10, 0).getTime(); // domingo 10 a. m.
  const sent = [];
  const mail = { configured: true, send: async (m) => { sent.push(m); } };
  const b = new Boletin({ dataDir: tmp(), mail, now: () => now, log: { log() {}, error() {} } });
  const items = new Map([['a', { id: 'a', kind: 'video', title: 'Vieja' }]]);
  const library = { items };
  b.observe(library);
  const users = [{ id: 'u1', name: 'Ana', email: 'ana@example.com' }, { id: 'u2', name: 'Niño', email: 'n@example.com', kids: 7 }, { id: 'u3', name: 'Sin correo' }];
  assert.deepEqual(await b.send({ library, users }), { sent: 0, total: 0 });
  now += 86400000;
  items.set('b', { id: 'b', kind: 'video', title: 'Nueva', year: 2026 });
  items.set('c', { id: 'c', kind: 'video', showId: 's1', showName: 'Serie', title: 'Ep' });
  items.set('d', { id: 'd', kind: 'audio', album: 'Disco', artist: 'Banda', title: 'Uno' });
  items.set('e', { id: 'e', kind: 'audio', album: 'Disco', artist: 'Banda', title: 'Dos' });
  b.observe(library);
  const news = b.news(library);
  assert.deepEqual(news.movies.map((m) => m.title), ['Nueva']);
  assert.equal(news.albums[0].count, 2);
  now = new Date(2026, 11, 20, 10, 0).getTime();
  assert.equal(b.due(), true);
  const r = await b.send({ library, users, url: 'https://ejemplo.test' });
  assert.equal(r.sent, 1, 'solo adultos con correo');
  assert.match(sent[0].text, /Nueva \(2026\)/);
  assert.match(sent[0].text, /Serie: 1 episodio nuevo/);
  assert.doesNotMatch(sent[0].text, /Vieja/);
  assert.equal(b.due(), false, 'ya salió esta semana');
  b.setOff('u1', true);
  assert.equal(b.recipients(users).length, 0);
});

// ---------- Con el servidor de verdad ----------
let server; let base; let root; let port;
before(async () => {
  root = tmp();
  fs.mkdirSync(path.join(root, 'Peliculas'));
  fs.writeFileSync(path.join(root, 'Peliculas', 'Prueba (2020).mp4'), Buffer.alloc(4096, 1));
  port = 4700 + Math.floor(Math.random() * 200);
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD: '',
      DATA_DIR: path.join(root, 'data'), FFMPEG_PATH: '/nonexistent/ffmpeg', FFPROBE_PATH: '/nonexistent/ffprobe',
      MOVIE_DIRS: path.join(root, 'Peliculas') },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await require('./server-ready').waitReady(server);
});
after(async () => {
  if (server.exitCode === null) { const exited = new Promise((r) => server.once('exit', r)); server.kill(); await exited; }
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const call = async (method, p, { token, body, headers = {} } = {}) => {
  const h = { 'Content-Type': 'application/json', ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  const r = await fetch(base + p, { method, headers: h, body: body ? JSON.stringify(body) : undefined })
    .catch(err => { throw new Error(`${method} ${p}: ${err.message}; causa HTTP: ${err.cause?.code || err.cause?.message || 'desconocida'}`, {cause:err}); });
  const text = await r.text();
  let data = text;
  try { data = JSON.parse(text); } catch { /* binario */ }
  return { status: r.status, data };
};
// fetch no deja mandar X-Forwarded-For a mano en todos lados: se usa http directo.
const rawGet = (p, headers) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: p, headers }, (res) => {
    const chunks = []; res.on('data', (c) => chunks.push(c));
    res.on('end', () => { let d = Buffer.concat(chunks).toString(); try { d = JSON.parse(d); } catch { /* binario */ } resolve({ status: res.statusCode, data: d }); });
  }).on('error', reject);
});

test('servidor: sesiones, límites, ahora mismo, detener, reportes y registro', async () => {
  const admin = (await call('POST', '/api/setup', { body: { name: 'Admin', pin: '246810', device: 'Tele de la sala' } })).data.token;
  const hijoId = (await call('POST', '/api/admin/users', { token: admin, body: { name: 'Hijo', pin: '1234' } })).data.id;
  assert.equal((await call('POST', '/api/login', { body: { name: 'Hijo', pin: '0000' } })).status, 401);
  const hijo = (await call('POST', '/api/login', { body: { name: 'Hijo', pin: '1234', device: 'Celular' } })).data.token;
  const hijo2 = (await call('POST', '/api/login', { body: { name: 'Hijo', pin: '1234' } })).data.token;

  // Mis aparatos: veo los dos, cierro el otro y deja de servir.
  const mine = (await call('GET', '/api/me/sesiones', { token: hijo })).data.sessions;
  assert.equal(mine.length, 2);
  assert.equal(mine.find((s) => s.current).device, 'Celular');
  const other = mine.find((s) => !s.current);
  assert.equal((await call('DELETE', `/api/me/sesiones/${other.id}`, { token: hijo })).status, 200);
  assert.equal((await call('GET', '/api/me', { token: hijo2 })).status, 401);
  assert.equal((await call('GET', '/api/admin/sesiones', { token: hijo })).status, 403);
  assert.equal((await call('GET', '/api/admin/sesiones', { token: admin })).data.users.length, 2);

  // Límites: fuera de casa (Tailscale serve) el original 4K no pasa; en casa sí.
  const id = (await call('GET', '/api/library', { token: hijo })).data.items[0].id;
  assert.equal((await call('PUT', `/api/admin/limites/${hijoId}`, { token: admin, body: { videos: 1, remoteQ: '720' } })).data.remoteQ, '720');
  assert.equal((await call('GET', '/api/me', { token: hijo })).data.calidadMaxima, null);
  const far = { Authorization: `Bearer ${hijo}`, 'X-Forwarded-For': '100.70.1.2' };
  assert.equal((await rawGet('/api/me', far)).data.calidadMaxima, '720');
  const blocked = await rawGet(`/stream/${id}`, far);
  assert.equal(blocked.status, 403);
  assert.equal(blocked.data.calidadMaxima, '720');
  assert.equal((await call('GET', `/stream/${id}`, { token: hijo })).status, 200);

  // Ahora mismo: el administrador ve quién, qué y cómo; lo detiene con un mensaje.
  const now = (await call('GET', '/api/admin/ahora', { token: admin })).data.now;
  assert.equal(now.length, 1);
  assert.equal(now[0].user, 'Hijo');
  assert.equal(now[0].title, 'Prueba (2020)');
  assert.equal(now[0].mode, 'directo');
  assert.equal(now[0].device, 'Celular');
  assert.equal((await call('POST', '/api/admin/ahora/detener', { token: admin, body: { key: now[0].key, message: 'A dormir' } })).status, 200);
  const again = await call('GET', `/stream/${id}`, { token: hijo });
  assert.equal(again.status, 403);
  assert.match(again.data.error, /A dormir/);
  assert.equal((await call('GET', '/api/me/mensaje', { token: hijo })).data.text, 'A dormir');
  assert.deepEqual((await call('GET', '/api/me/mensaje', { token: hijo })).data, {});
  assert.equal((await call('GET', '/api/admin/ahora', { token: admin })).data.now.length, 0);

  // Reportar un problema y resolverlo.
  assert.equal((await call('POST', '/api/reportes', { token: hijo, body: { itemId: id, kind: 'x' } })).status, 400);
  const rep = (await call('POST', '/api/reportes', { token: hijo, body: { itemId: id, kind: 'audio', note: 'suena bajito' } })).data;
  assert.equal(rep.title, 'Prueba (2020)');
  const all = (await call('GET', '/api/admin/reportes', { token: admin })).data.reports;
  assert.equal(all[0].user, 'Hijo');
  assert.equal((await call('PUT', `/api/admin/reportes/${rep.id}`, { token: admin, body: { status: 'resuelto', answer: 'Cambié el archivo' } })).data.status, 'resuelto');
  assert.equal((await call('GET', '/api/reportes', { token: hijo })).data.reports[0].answer, 'Cambié el archivo');

  // Registro de acciones y correo semanal.
  const log = (await call('GET', '/api/admin/bitacora', { token: admin })).data.log.map((l) => l.action);
  for (const a of ['entrada', 'entrada fallida', 'usuario creado', 'límites', 'reproducción detenida', 'sesión cerrada']) assert.ok(log.includes(a), a);
  assert.equal((await call('GET', '/api/admin/historial', { token: admin })).data.days.length, 14);
  const bol = (await call('GET', '/api/admin/boletin', { token: admin })).data;
  assert.equal(bol.enabled, true);
  assert.equal(bol.mailReady, false);
  assert.equal((await call('PUT', '/api/me/boletin', { token: hijo, body: { on: false } })).data.boletin, false);
  assert.equal((await call('GET', '/api/me', { token: hijo })).data.boletin, false);
});
