// Video y TV en vivo (ideas 8 a 19) de punta a punta con el servidor real: guía en /api/tv, canales 24/7,
// filas de Inicio, escenas entre amigos, clips, modo cine, trivia con dos aparatos, grabaciones, Trakt,
// Letterboxd, realce de diálogos, perfiles infantiles y el puerto público. Usa ffmpeg de verdad.
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn, execFileSync } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let hasFfmpeg = true;
try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); } catch { hasFfmpeg = false; }

const PORT = 21080 + Math.floor(Math.random() * 800);
const PUB = PORT + 900;
const base = `http://127.0.0.1:${PORT}`;
let server; let root; let mock; let mockBase; let log = '';
const traktSeen = [];
const tokens = {};
const ids = {};
const call = async (who, method, u, body, port = PORT) => {
  const r = await fetch(`http://127.0.0.1:${port}${u}`, { method, headers: { 'Content-Type': 'application/json', ...(tokens[who] ? { Authorization: `Bearer ${tokens[who]}` } : {}) },
    body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: r.status, data, headers: r.headers };
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const crFmt = (ms) => { const d = new Date(ms - 6 * 3600000); const p = (n) => String(n).padStart(2, '0'); return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}00 -0600`; };

function movie(dir, title, year, plot, genres, { trailer = false, src }) {
  const folder = path.join(root, 'Peliculas', `${title} (${year})`);
  fs.mkdirSync(folder, { recursive: true });
  fs.copyFileSync(src, path.join(folder, `${title} (${year}).mp4`));
  if (trailer) fs.copyFileSync(src, path.join(folder, `${title} (${year})-trailer.mp4`));
  fs.writeFileSync(path.join(folder, 'movie.nfo'), `<movie><title>${title}</title><year>${year}</year><plot>${plot}</plot>${genres.map((g) => `<genre>${g}</genre>`).join('')}</movie>`);
}

before(async () => {
  if (!hasFfmpeg) return;
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ticovibes-videob-'));
  const src = path.join(root, 'base.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:d=20:r=10', '-f', 'lavfi', '-i', 'sine=f=440:d=20',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '10', '-c:a', 'aac', '-shortest', src]);
  movie(root, 'Navidad Feliz', 2001, 'Una familia celebra la Navidad en la montaña.', ['Comedia'], { trailer: true, src });
  movie(root, 'Otra Navidad', 2005, 'Santa Claus pierde su trineo.', ['Familia'], { trailer: true, src });
  movie(root, 'Noche de Nieve', 2010, 'Dos hermanos se reencuentran en nochebuena.', ['Drama'], { trailer: true, src });
  movie(root, 'Robots', 1994, 'Un robot aprende a bailar en una fábrica abandonada.', ['Acción'], { src });
  movie(root, 'Robots Dos', 1998, 'El robot bailarín vuelve para salvar la ciudad.', ['Acción'], { src });

  // Trakt falso.
  mock = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      traktSeen.push({ path: req.url, body: body ? JSON.parse(body) : null });
      const json = (st, o) => { res.writeHead(st, { 'Content-Type': 'application/json' }); res.end(o ? JSON.stringify(o) : ''); };
      if (req.url === '/oauth/device/code') return json(200, { device_code: 'd', user_code: 'TICO2026', verification_url: 'https://trakt.tv/activate', expires_in: 600, interval: 30 });
      if (req.url === '/oauth/device/token') return json(200, { access_token: 'tok', refresh_token: 'ref', expires_in: 7776000 });
      if (req.url === '/users/settings') return json(200, { user: { username: 'admin_cr' } });
      if (req.url === '/sync/history') return json(201, {});
      if (req.url === '/guia.xml') {
        const t = Date.now();
        res.writeHead(200, { 'Content-Type': 'text/xml' });
        return res.end(`<tv><channel id="prueba"><display-name>Canal Prueba</display-name></channel>
          <programme start="${crFmt(t - 600000)}" stop="${crFmt(t + 1800000)}" channel="prueba"><title>Noticiero</title></programme>
          <programme start="${crFmt(t + 1800000)}" stop="${crFmt(t + 3600000)}" channel="prueba"><title>Película de la noche</title></programme></tv>`);
      }
      json(404);
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  mockBase = `http://127.0.0.1:${mock.address().port}`;

  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), PUBLIC_PORT: String(PUB), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD: '',
      DATA_DIR: path.join(root, 'data'), MOVIE_DIRS: path.join(root, 'Peliculas'), HWACCEL: 'none', VIGILAR: 'false',
      TRAKT_API_URL: mockBase, LISTAS_URL: '' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  server.stdout.on('data', (d) => { log += d; });
  for (let i = 0; i < 200 && !log.includes('listo'); i++) await wait(50);
  tokens.admin = (await call(null, 'POST', '/api/setup', { name: 'Admin', pin: '123456' })).data.token;
  for (const [name, extra] of [['Ana', { email: 'ana@ejemplo.cr' }], ['Beto', { email: 'beto@ejemplo.cr' }], ['Peque', { kids: 7 }]]) {
    const r = await call('admin', 'POST', '/api/admin/users', { name, pin: '1234', ...extra });
    ids[name] = r.data.id;
    tokens[name] = (await call(null, 'POST', '/api/login', { email: extra.email || name, pin: '1234' })).data.token;
  }
  await call('admin', 'PUT', '/api/me', { email: 'admin@ejemplo.cr' });
  ids.admin = (await call('admin', 'GET', '/api/me')).data.id;
  // Esperar a que la biblioteca tenga las duraciones (se leen con ffprobe después del escaneo).
  for (let i = 0; i < 200; i++) {
    const lib = (await call('admin', 'GET', '/api/library')).data;
    if (lib.items && lib.items.length === 5 && lib.items.every((x) => x.duration)) { ids.items = lib.items; break; }
    await wait(100);
  }
});

after(async () => {
  if (mock) mock.close();
  if (!server) return;
  if (server.exitCode === null) { const exited = new Promise((r) => server.once('exit', r)); server.kill(); await exited; }
  fs.rmSync(root, { recursive: true, force: true });
});

const byTitle = (t) => ids.items.find((x) => x.title === t);

test('TV en vivo: guía XMLTV en la lista de canales (y sin guía todo sigue igual)', { skip: !hasFfmpeg }, async () => {
  let tvList = (await call('Ana', 'GET', '/api/tv')).data;
  assert.equal(tvList.guide, false);
  assert.ok(tvList.channels.length > 0);
  assert.equal(tvList.channels[0].now, undefined);
  const ch = (await call('admin', 'POST', '/api/tv', { name: 'Canal Prueba', hls: 'https://ejemplo.invalid/vivo.m3u8', grabable: true })).data;
  ids.channel = ch.id;
  assert.equal(ch.grabable, true);
  assert.equal((await call('Ana', 'PUT', '/api/admin/guia', { url: `${mockBase}/guia.xml` })).status, 403);
  assert.equal((await call('admin', 'PUT', '/api/admin/guia', { url: 'nada' })).status, 400);
  await call('admin', 'PUT', '/api/admin/guia', { url: `${mockBase}/guia.xml` });
  const st = (await call('admin', 'POST', '/api/admin/guia/actualizar')).data;
  assert.equal(st.status.matched, 1);
  tvList = (await call('Ana', 'GET', '/api/tv')).data;
  assert.equal(tvList.guide, true);
  const mine = tvList.channels.find((c) => c.id === ch.id);
  assert.equal(mine.now.title, 'Noticiero');
  assert.equal(mine.next.title, 'Película de la noche');
  const grid = (await call('Ana', 'GET', '/api/tv/guia/grilla?horas=2')).data;
  assert.equal(grid.channels[0].id, ch.id);
  assert.equal((await call('Peque', 'GET', '/api/tv')).data.channels.length, 0, 'los perfiles infantiles no ven TV');
});

test('canales 24/7: el admin los arma, aparecen con lo que pasa ahora y se entra en el minuto que toca', { skip: !hasFfmpeg }, async () => {
  assert.equal((await call('Ana', 'POST', '/api/canales', { rule: 'decada', value: '1990' })).status, 403);
  const op = (await call('admin', 'GET', '/api/canales/opciones')).data;
  assert.ok(op.decadas.includes('1990'));
  const c = (await call('admin', 'POST', '/api/canales', { name: 'Noventas', rule: 'decada', value: '1990' })).data;
  assert.equal(c.count, 2);
  const list = (await call('Ana', 'GET', '/api/canales')).data.channels;
  assert.equal(list.length, 1);
  assert.ok(list[0].now.title.startsWith('Robots'));
  const now = (await call('Ana', 'GET', `/api/canales/${c.id}/ahora`)).data;
  assert.ok(now.offset >= 0 && now.offset < Math.ceil(now.item.duration), `offset ${now.offset}`);
  assert.ok(['Robots', 'Robots Dos'].includes(now.item.title));
  assert.equal(now.item.file, undefined, 'sin rutas del disco');
  const again = (await call('Beto', 'GET', `/api/canales/${c.id}/ahora`)).data;
  assert.equal(again.itemId, now.itemId, 'lo mismo para todos');
  assert.equal((await call('Peque', 'GET', '/api/canales')).data.channels.length, 0, 'nada para niños si no le toca');
  const grid = (await call('Ana', 'GET', '/api/tv/guia/grilla?horas=1')).data;
  assert.equal(grid.propios[0].id, c.id);
});

test('filas de Inicio: temporada de Navidad y filas que arma el admin', { skip: !hasFfmpeg }, async () => {
  const rows = (await call('admin', 'GET', '/api/inicio?fecha=2026-12-20')).data.rows;
  const nav = rows.find((r) => r.key === 'temporada:navidad');
  assert.ok(nav, JSON.stringify(rows));
  assert.equal(nav.items.length, 3);
  const off = (await call('admin', 'GET', '/api/inicio?fecha=2026-03-10')).data.rows;
  assert.ok(!off.some((r) => r.key.startsWith('temporada:')));
  const cfg = (await call('admin', 'PUT', '/api/admin/inicio', { custom: [{ title: 'Robots y más', rule: 'decada', value: '1990' }] })).data;
  const key = cfg.custom[0].key;
  await call('admin', 'PUT', '/api/admin/inicio', { rows: [{ key, on: true }, { key: 'continuar', on: true }, { key: 'escenas', on: false }] });
  const mine = (await call('Ana', 'GET', '/api/inicio')).data.rows;
  assert.equal(mine[0].key, key);
  assert.equal(mine[0].items.length, 2);
  assert.ok(!mine.some((r) => r.key === 'escenas'));
  assert.equal((await call('Ana', 'PUT', '/api/admin/inicio', {})).status, 403);
});

test('escenas: se comparten solo entre amigos y solo en casa; los clips las incluyen', { skip: !hasFfmpeg }, async () => {
  // Admin y Ana se hacen amigos.
  await call('admin', 'POST', '/api/me/friends', { email: 'ana@ejemplo.cr' });
  const req = (await call('Ana', 'GET', '/api/me/friends')).data.incoming[0];
  await call('Ana', 'POST', `/api/me/friends/requests/${req.id}/accept`);
  const peli = byTitle('Robots');
  assert.equal((await call('admin', 'POST', '/api/escenas', { itemId: peli.id, start: 2, end: 70 })).status, 400);
  assert.equal((await call('admin', 'POST', '/api/escenas', { itemId: peli.id, start: 2, end: 6, to: [ids.Beto] })).status, 403);
  const sc = (await call('admin', 'POST', '/api/escenas', { itemId: peli.id, start: 2, end: 6, note: 'El baile', to: [ids.Ana] })).data;
  let mine;
  for (let i = 0; i < 100; i++) { mine = (await call('admin', 'GET', '/api/escenas')).data.mine[0]; if (mine.status === 'lista') break; await wait(100); }
  assert.equal(mine.status, 'lista');
  const ana = (await call('Ana', 'GET', '/api/escenas')).data;
  assert.equal(ana.shared[0].id, sc.id);
  assert.equal(ana.shared[0].from, 'Admin');
  const vid = await fetch(`${base}/escena/${sc.id}.mp4`, { headers: { Authorization: `Bearer ${tokens.Ana}` } });
  assert.equal(vid.status, 200);
  assert.equal(vid.headers.get('content-type'), 'video/mp4');
  await vid.arrayBuffer();
  assert.equal((await call('Beto', 'GET', `/escena/${sc.id}.mp4`)).status, 404, 'quien no es amigo no la ve');
  assert.equal((await call('Beto', 'GET', '/api/escenas')).data.shared.length, 0);
  // Desde internet (puerto público) no existe nada de esto.
  assert.equal((await call('Ana', 'GET', '/api/escenas', null, PUB)).status, 404);
  assert.equal((await call('Ana', 'GET', `/escena/${sc.id}.mp4`, null, PUB)).status, 404);
  assert.equal((await call('Ana', 'GET', '/api/clips', null, PUB)).status, 404);
  // Clips: la escena primero y después tráileres propios.
  const clips = (await call('Ana', 'GET', '/api/clips')).data.clips;
  assert.equal(clips[0].kind, 'escena');
  assert.equal(clips.filter((c) => c.kind === 'trailer').length, 3);
  const kids = (await call('Peque', 'GET', '/api/clips')).data.clips;
  assert.deepEqual(kids.map((c) => c.title), ['Otra Navidad'], 'los niños solo ven los tráileres que les tocan (Familia)');
});

test('modo cine y realce de diálogos (HLS y /stream)', { skip: !hasFfmpeg }, async () => {
  const peli = byTitle('Robots');
  let cine = (await call('Ana', 'GET', `/api/cine/${peli.id}`)).data;
  assert.equal(cine.on, false);
  assert.equal(cine.trailers.length, 2);
  await call('Ana', 'PUT', '/api/me', { video: { cinema: true, cinemaCount: 3, dialogBoost: true } });
  cine = (await call('Ana', 'GET', `/api/cine/${peli.id}`)).data;
  assert.equal(cine.on, true);
  assert.equal(cine.trailers.length, 3);
  assert.ok(cine.trailers.every((t) => t.id !== peli.id && t.url.startsWith('/trailer/')));
  const m3u8 = await (await fetch(`${base}/hls/${peli.id}/720/index.m3u8?voz=1&token=${tokens.Ana}`)).text();
  assert.match(m3u8, /seg-0\.ts\?token=[^&\n]+&voz=1/);
  const seg = await fetch(`${base}/hls/${peli.id}/720/seg-0.ts?token=${tokens.Ana}&voz=1`);
  assert.equal(seg.status, 200);
  assert.ok((await seg.arrayBuffer()).byteLength > 1000);
  const st = await fetch(`${base}/stream/${peli.id}?voz=1&direct=1&token=${tokens.Ana}`);
  assert.equal(st.status, 200);
  assert.equal(st.headers.get('content-type'), 'video/mp4');
  const buf = Buffer.from(await st.arrayBuffer());
  assert.ok(buf.length > 1000 && buf.includes(Buffer.from('moof')), 'MP4 fragmentado (convertido con el filtro)');
});

test('trivia: la tele abre, el celular entra y contesta', { skip: !hasFfmpeg }, async () => {
  const g = (await call('admin', 'POST', '/api/trivia', { count: 3 })).data;
  assert.match(g.code, /^\d{4}$/);
  assert.equal(g.isHost, true);
  assert.equal((await call('Ana', 'POST', `/api/trivia/${g.code}/unirse`)).data.me.joined, true);
  assert.equal((await call('Ana', 'POST', `/api/trivia/${g.code}/empezar`)).status, 403);
  const q = (await call('admin', 'POST', `/api/trivia/${g.code}/empezar`)).data;
  assert.equal(q.state, 'pregunta');
  const v = (await call('Ana', 'POST', `/api/trivia/${g.code}/responder`, { q: 0, choice: 0 })).data;
  assert.equal(v.state, 'respuesta', 'la única jugadora contestó');
  assert.equal(typeof v.question.answer, 'number');
  assert.equal((await call('Beto', 'GET', '/api/trivia/0000')).status, 404);
});

test('grabaciones: solo canales marcados, se programan y se cancelan; niños no', { skip: !hasFfmpeg }, async () => {
  const info = (await call('Ana', 'GET', '/api/grabaciones')).data;
  assert.deepEqual(info.channels.map((c) => c.id), [ids.channel]);
  const tel = (await call('Ana', 'GET', '/api/tv')).data.channels.find((c) => c.name === 'Teletica');
  assert.equal((await call('Ana', 'POST', '/api/grabaciones', { channelId: tel.id, end: Date.now() + 3600000 })).status, 403);
  const start = Date.now() + 86400000;
  const r = (await call('Ana', 'POST', '/api/grabaciones', { channelId: ids.channel, title: 'Noticiero', start, end: start + 1800000 })).data;
  assert.equal(r.status, 'programada');
  assert.equal((await call('Beto', 'GET', '/api/grabaciones')).data.recordings.length, 0, 'cada quien ve las suyas');
  assert.equal((await call('admin', 'GET', '/api/grabaciones')).data.recordings.length, 1, 'el admin ve todas');
  assert.equal((await call('Ana', 'DELETE', `/api/grabaciones/${r.id}`)).data.status, 'cancelada');
  assert.equal((await call('Peque', 'GET', '/api/grabaciones')).status, 404);
  const folder = (await call('admin', 'PUT', '/api/admin/grabaciones', { folder: path.join(root, 'Grabaciones') })).data.folder;
  assert.equal(folder, path.join(root, 'Grabaciones'));
});

test('Trakt por usuario y Letterboxd en CSV', { skip: !hasFfmpeg }, async () => {
  assert.equal((await call('admin', 'GET', '/api/me/trakt')).data.configured, false);
  await call('admin', 'PUT', '/api/admin/trakt', { clientId: 'cid', clientSecret: 'sec' });
  const st = (await call('admin', 'POST', '/api/me/trakt')).data;
  assert.equal(st.pending.code, 'TICO2026');
  const ok = (await call('admin', 'GET', '/api/me/trakt')).data; // revisa el código al momento
  assert.equal(ok.connected, true);
  assert.equal(ok.name, 'admin_cr');
  const peli = byTitle('Otra Navidad');
  await call('admin', 'POST', `/api/progress/${peli.id}`, { t: peli.duration, duration: peli.duration });
  for (let i = 0; i < 40 && !traktSeen.some((x) => x.path === '/sync/history'); i++) await wait(50);
  const hist = traktSeen.find((x) => x.path === '/sync/history');
  assert.deepEqual(hist.body.movies.map((m) => m.title), ['Otra Navidad']);
  await call('admin', 'PUT', `/api/me/ratings/${peli.id}`, { value: 2 });
  const csv = await call('admin', 'GET', '/api/me/letterboxd.csv');
  assert.match(csv.headers.get('content-disposition'), /letterboxd\.csv/);
  assert.match(csv.data, /Otra Navidad,2005,,\d{4}-\d{2}-\d{2},5/);
  const fondos = (await call('Ana', 'GET', '/api/fondos')).data;
  assert.ok(Array.isArray(fondos.fondos));
});
