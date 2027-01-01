// Avisos al celular: pedidos que llegaron, episodios nuevos de series que se siguen, y el envío a Apple.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http2 = require('node:http2');
const crypto = require('node:crypto');
const { Avisos, requestText, episodeText } = require('../src/avisos');

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tv-avisos-'));
const silencio = () => {};
const ana = { id: 'u2', name: 'Ana' };
const hernan = { id: 'u1', name: 'Hernán', admin: true };
const nino = { id: 'u3', name: 'Nico', kid: 7 };

function lib(episodes, shows) {
  return { scannedAt: new Date().toISOString(), scanning: null,
    items: new Map(episodes.map((e) => [e.id, { kind: 'video', category: 'show', ...e }])),
    shows: new Map(shows.map((s) => [s.id, s])) };
}

test('los textos de los avisos se leen bien', () => {
  assert.strictEqual(requestText({ kind: 'cancion', title: 'Gran Ola', artist: 'Debi Nova' }), '«Gran Ola» de Debi Nova ya está en TicoVibes.');
  assert.strictEqual(requestText({ kind: 'pelicula', title: 'Coco', year: '2017' }), 'La película «Coco» (2017) ya está para ver.');
  assert.strictEqual(episodeText([{ season: 2, episode: 5, title: 'El atraco' }]), 'T2 · E5 «El atraco» ya está para ver.');
  assert.strictEqual(episodeText([{ season: 2, episode: 5, title: 'Episodio 5' }]), 'T2 · E5 ya está para ver.');
  assert.strictEqual(episodeText([{ season: 3, episode: 2 }, { season: 3, episode: 1 }]), 'Llegaron 2 episodios nuevos (temporada 3).');
});

test('pedido que llegó: aviso solo para quien lo pidió, y no si lo apagó', () => {
  const av = new Avisos({ dataDir: dir(), log: silencio });
  const sent = av.requestsArrived([{ id: 'r1', userId: ana.id, kind: 'album', title: 'Mañana Será Bonito', artist: 'Karol G' }]);
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(av.inbox(ana.id).length, 1);
  assert.strictEqual(av.inbox(hernan.id).length, 0);
  assert.match(av.inbox(ana.id)[0].body, /Mañana Será Bonito/);
  // since: solo lo más nuevo
  assert.strictEqual(av.inbox(ana.id, av.inbox(ana.id)[0].at).length, 0);
  av.setPrefs(ana.id, { pedidos: false });
  assert.strictEqual(av.requestsArrived([{ id: 'r2', userId: ana.id, kind: 'cancion', title: 'X' }]).length, 0);
  assert.deepStrictEqual(av.prefs(ana.id), { pedidos: false, episodios: true });
});

test('episodios nuevos: la primera vez se anotan sin avisar; después avisa a quien sigue la serie', () => {
  const av = new Avisos({ dataDir: dir(), log: silencio });
  const shows = [{ id: 'sh1', name: 'La Casa de Papel' }, { id: 'sh2', name: 'Bluey', kids: true }];
  const eps = [
    { id: 'e1', showId: 'sh1', season: 1, episode: 1 },
    { id: 'e2', showId: 'sh1', season: 1, episode: 2 },
    { id: 'b1', showId: 'sh2', season: 1, episode: 1 },
  ];
  const progress = { [ana.id]: { e1: { t: 100 } }, [hernan.id]: {}, [nino.id]: { b1: { t: 10 } } };
  const opts = (library) => ({ library, users: [ana, hernan, nino], progressFor: (id) => progress[id],
    ratingsFor: (id) => (id === hernan.id ? { sh1: 1 } : {}), canSee: (u, show) => !u.kid || !!show.kids });

  assert.deepStrictEqual(av.checkEpisodes(opts(lib(eps, shows))), []);
  assert.strictEqual(av.inbox(ana.id).length, 0);

  // Llegan T1E3 y T2E1 de La Casa de Papel y un capítulo de Bluey.
  const more = [...eps, { id: 'e3', showId: 'sh1', season: 1, episode: 3, title: 'Episodio 3' },
    { id: 'e4', showId: 'sh1', season: 2, episode: 1 }, { id: 'b2', showId: 'sh2', season: 1, episode: 2, title: 'Mercado' }];
  const sent = av.checkEpisodes(opts(lib(more, shows)));
  assert.deepStrictEqual(sent.map((s) => s.userId).sort(), [ana.id, hernan.id, nino.id].sort());
  assert.strictEqual(av.inbox(ana.id)[0].title, 'La Casa de Papel');
  assert.strictEqual(av.inbox(ana.id)[0].body, 'Llegaron 2 episodios nuevos (temporadas 1, 2).');
  assert.strictEqual(av.inbox(nino.id)[0].body, 'T1 · E2 «Mercado» ya está para ver.');

  // Mismo episodio con otro nombre de archivo (otro id): no es nuevo.
  const renamed = more.map((e) => (e.id === 'e4' ? { ...e, id: 'e4-renombrado' } : e));
  assert.deepStrictEqual(av.checkEpisodes(opts(lib(renamed, shows))), []);

  // Quien apagó los avisos de episodios no recibe.
  av.setPrefs(ana.id, { episodios: false });
  const sent2 = av.checkEpisodes(opts(lib([...renamed, { id: 'e5', showId: 'sh1', season: 2, episode: 2 }], shows)));
  assert.deepStrictEqual(sent2.map((s) => s.userId), [hernan.id]);
});

test('un disco que vuelve con cientos de episodios no llena el celular de avisos', () => {
  const av = new Avisos({ dataDir: dir(), log: silencio });
  const shows = [{ id: 'sh1', name: 'Serie' }];
  const base = [{ id: 'e1', showId: 'sh1', season: 1, episode: 1 }];
  const opts = (library) => ({ library, users: [ana], progressFor: () => ({ e1: { t: 1 } }) });
  av.checkEpisodes(opts(lib(base, shows)));
  const many = [...base, ...Array.from({ length: 200 }, (_, i) => ({ id: `x${i}`, showId: 'sh1', season: 2 + Math.floor(i / 20), episode: i % 20 + 1 }))];
  assert.deepStrictEqual(av.checkEpisodes(opts(lib(many, shows))), []);
});

// Un Apple falso (HTTP/2 sin cifrar) que revisa el token firmado.
function fakeApple(answer = () => [200, '']) {
  const got = [];
  const srv = http2.createServer();
  srv.on('stream', (stream, headers) => {
    let body = '';
    stream.setEncoding('utf8');
    stream.on('data', (c) => { body += c; });
    stream.on('end', () => {
      got.push({ headers, body: JSON.parse(body) });
      const [status, text] = answer(headers);
      stream.respond({ ':status': status, 'content-type': 'application/json' });
      stream.end(text);
    });
  });
  return new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok({ srv, got, url: `http://127.0.0.1:${srv.address().port}` })));
}

test('iPhone: el aviso se manda a Apple firmado con la llave; un iPhone que ya no existe se olvida', async () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const token1 = 'a'.repeat(64);
  const token2 = 'b'.repeat(64);
  const apple = await fakeApple((h) => (h[':path'].endsWith(token2) ? [410, '{"reason":"Unregistered"}'] : [200, '']));
  try {
    const av = new Avisos({ dataDir: dir(), apnsHost: apple.url, log: silencio });
    assert.throws(() => av.saveApns({ keyId: 'ABC', teamId: 'TEAM123456', key: pem, topic: 'com.x.app' }), /Key ID/);
    av.saveApns({ keyId: 'KEY1234567', teamId: 'TEAM123456', key: pem, topic: 'com.elperezosodigital.ticovibes.app' });
    assert.strictEqual(av.apnsSettings().configured, true);
    assert.strictEqual(av.apnsSettings().key, undefined); // la llave nunca sale

    av.register(ana.id, { token: token1, platform: 'ios', name: 'iPhone de Ana' });
    av.register(ana.id, { token: token2, platform: 'ios' });
    // El mismo iPhone pasa a otro usuario: deja de ser de quien lo tenía antes.
    av.register(hernan.id, { token: 'c'.repeat(64), platform: 'ios' });
    av.register(ana.id, { token: 'c'.repeat(64), platform: 'ios' });
    assert.strictEqual(av.devices(hernan.id).length, 0);

    av.requestsArrived([{ id: 'r1', userId: ana.id, kind: 'pelicula', title: 'Coco' }]);
    await av.flush();
    assert.strictEqual(apple.got.length, 3);
    const first = apple.got.find((g) => g.headers[':path'] === `/3/device/${token1}`);
    assert.strictEqual(first.headers['apns-topic'], 'com.elperezosodigital.ticovibes.app');
    assert.strictEqual(first.headers['apns-push-type'], 'alert');
    assert.strictEqual(first.body.aps.alert.title, 'Ya llegó lo que pediste');
    const [h, c, sig] = first.headers.authorization.replace('bearer ', '').split('.');
    assert.strictEqual(JSON.parse(Buffer.from(h, 'base64url')).kid, 'KEY1234567');
    assert.strictEqual(JSON.parse(Buffer.from(c, 'base64url')).iss, 'TEAM123456');
    assert.ok(crypto.verify('sha256', Buffer.from(`${h}.${c}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')));
    // El que Apple dijo que ya no existe se borró.
    assert.deepStrictEqual(av.devices(ana.id).map((d) => d.token).sort(), [token1, 'c'.repeat(64)].sort());
  } finally { apple.srv.close(); }
});

test('Android no se registra: pregunta por su buzón', () => {
  const av = new Avisos({ dataDir: dir(), log: silencio });
  assert.throws(() => av.register(ana.id, { token: 'x', platform: 'android' }), /Android/);
});

// ---------- De punta a punta con el servidor ----------
test('servidor: episodio nuevo de la serie que alguien ve llega a su buzón; también un pedido marcado a mano', async () => {
  const { spawn } = require('node:child_process');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-avisos-srv-'));
  const season = path.join(root, 'Series', 'Isla (2020)', 'Season 01');
  fs.mkdirSync(season, { recursive: true });
  fs.writeFileSync(path.join(season, 'Isla S01E01.mkv'), 'x');
  const PORT = 19900 + Math.floor(Math.random() * 90);
  const base = `http://127.0.0.1:${PORT}`;
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD: '',
      DATA_DIR: path.join(root, 'data'), SHOW_DIRS: path.join(root, 'Series'), HWACCEL: 'none', FFMPEG_PATH: '/nonexistent', FFPROBE_PATH: '/nonexistent' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });
  const wait = async (fn, ms = 15000) => { for (let t = 0; t < ms; t += 100) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 100)); } return null; };
  try {
    await require('./server-ready').waitReady(server);
    const admin = await (await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Admin', pin: '123456' }) })).json();
    const call = (tok, u, opts = {}) => fetch(`${base}${u}`, { ...opts, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` } });
    await wait(() => log.includes('[avisos] Primera vez'));
    const lib = await (await call(admin.token, '/api/library')).json();
    const e1 = lib.items.find((i) => i.showId);
    assert.ok(e1, `no hay episodio: ${log}`);
    assert.strictEqual((await call(admin.token, `/api/progress/${e1.id}`, { method: 'POST', body: JSON.stringify({ t: 300, duration: 1500 }) })).status, 200);

    fs.writeFileSync(path.join(season, 'Isla S01E02 - La cueva.mkv'), 'x');
    assert.strictEqual((await call(admin.token, '/api/rescan', { method: 'POST' })).status, 200);
    const box = await wait(async () => { const b = await (await call(admin.token, '/api/me/avisos')).json(); return b.avisos.length ? b : null; });
    assert.ok(box, `no llegó el aviso: ${log}`);
    assert.strictEqual(box.avisos[0].kind, 'episodio');
    assert.strictEqual(box.avisos[0].title, 'Isla');
    assert.match(box.avisos[0].body, /T1 · E2 «La cueva»/);
    assert.deepStrictEqual(box.prefs, { pedidos: true, episodios: true });
    assert.strictEqual(box.iphone, false);
    // ?since= solo trae lo más nuevo.
    assert.strictEqual((await (await call(admin.token, `/api/me/avisos?since=${box.now}`)).json()).avisos.length, 0);

    // Otra persona pide una película y el administrador la marca como agregada a mano.
    const ana = await (await call(admin.token, '/api/admin/users', { method: 'POST', body: JSON.stringify({ name: 'Ana', pin: '1111' }) })).json();
    const login = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: (ana.user || ana).id, pin: '1111' }) })).json();
    const r = await (await call(login.token, '/api/requests', { method: 'POST', body: JSON.stringify({ kind: 'pelicula', title: 'Película que no existe', year: '1999' }) })).json();
    await call(admin.token, `/api/requests/${r.id}`, { method: 'PUT', body: JSON.stringify({ status: 'agregado' }) });
    const anaBox = await (await call(login.token, '/api/me/avisos')).json();
    assert.strictEqual(anaBox.avisos.length, 1);
    assert.strictEqual(anaBox.avisos[0].title, 'Ya llegó lo que pediste');
    // Apagar los de pedidos y registrar un iPhone.
    assert.strictEqual((await (await call(login.token, '/api/me/avisos', { method: 'PUT', body: JSON.stringify({ pedidos: false }) })).json()).prefs.pedidos, false);
    assert.strictEqual((await call(login.token, '/api/me/avisos/device', { method: 'POST', body: JSON.stringify({ token: 'ab'.repeat(32), platform: 'ios' }) })).status, 200);
    // La llave de Apple solo la ve y cambia el administrador.
    assert.strictEqual((await call(login.token, '/api/admin/apns')).status, 403);
    const apns = await (await call(admin.token, '/api/admin/apns')).json();
    assert.strictEqual(apns.configured, false);
    assert.strictEqual(apns.iphones, 1);
  } finally {
    if (server.exitCode === null) { const exited = new Promise((r) => server.once('exit', r)); server.kill(); await exited; }
    fs.rmSync(root, { recursive: true, force: true });
  }
});
