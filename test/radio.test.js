// Radio en vivo: emisoras falsas (MP3 con título ICY, lista .pls, servidor viejo "ICY 200 OK")
// y un Radio Browser falso. Revisa que se agreguen, suenen por el servidor y salgan por internet.
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { firstUrlIn, parseIcyTitle, liveFromYoutube } = require('../src/radio');

const PORT = 19080 + Math.floor(Math.random() * 500);
const PUB = PORT + 600;
const base = `http://127.0.0.1:${PORT}`;
const pub = `http://127.0.0.1:${PUB}`;
let server, fake, icyOld, root, token, fakeUrl, oldUrl;
const AUDIO = Buffer.alloc(64, 7);

function startFake() {
  fake = http.createServer((req, res) => {
    if (req.url.startsWith('/json/stations/search')) {
      const u = new URL(req.url, 'http://x');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify([
        { stationuuid: 'abc', name: `Radio Prueba ${u.searchParams.get('countrycode') || ''}`.trim(), url: `${fakeUrl}/lista.pls`,
          url_resolved: `${fakeUrl}/vivo.mp3`, favicon: `${fakeUrl}/logo.png`, countrycode: 'CR', tags: 'pop,noticias', codec: 'MP3', bitrate: 128 },
        { stationuuid: 'rota', name: 'Sin enlace', url: 'ftp://nada' },
      ]));
    }
    if (req.url === '/vivo.mp3') {
      if (req.headers['icy-metadata'] === '1') {
        res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'icy-metaint': '16' });
        const meta = Buffer.from("StreamTitle='Malpaís - Contigo';");
        const pad = Buffer.alloc(Math.ceil(meta.length / 16) * 16 - meta.length);
        return res.end(Buffer.concat([AUDIO.subarray(0, 16), Buffer.from([Math.ceil(meta.length / 16)]), meta, pad, AUDIO]));
      }
      res.writeHead(200, { 'Content-Type': 'audio/mpeg' });
      return res.end(AUDIO);
    }
    if (req.url === '/lista.pls') {
      res.writeHead(200, { 'Content-Type': 'audio/x-scpls' });
      return res.end(`[playlist]\nNumberOfEntries=1\nFile1=${fakeUrl}/vivo.mp3\n`);
    }
    if (req.url === '/logo.png') { res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end('PNG'); }
    res.writeHead(404); res.end();
  });
  // Servidor Shoutcast viejo: contesta "ICY 200 OK" en vez de HTTP/1.x.
  icyOld = net.createServer((sock) => {
    sock.once('data', () => {
      sock.write('ICY 200 OK\r\nicy-name: Vieja\r\nContent-Type: audio/mpeg\r\n\r\n');
      sock.end(AUDIO);
    });
  });
  return Promise.all([
    new Promise((r) => fake.listen(0, '127.0.0.1', () => { fakeUrl = `http://127.0.0.1:${fake.address().port}`; r(); })),
    new Promise((r) => icyOld.listen(0, '127.0.0.1', () => { oldUrl = `http://127.0.0.1:${icyOld.address().port}/`; r(); })),
  ]);
}

before(async () => {
  await startFake();
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ticovibes-radio-'));
  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), PUBLIC_PORT: String(PUB), HOST: '127.0.0.1', CONFIG: '/nonexistent',
      DATA_DIR: path.join(root, 'data'), FFMPEG_PATH: '/nonexistent/ffmpeg', FFPROBE_PATH: '/nonexistent/ffprobe',
      RADIO_BROWSER_URL: `http://127.0.0.1:1,${fakeUrl}` },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve) => server.stdout.on('data', (d) => { if (String(d).includes('listo')) resolve(); }));
  await new Promise((r) => setTimeout(r, 200)); // el puerto público arranca justo después
  const setup = await (await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Admin', pin: '123456' }) })).json();
  token = setup.token;
});

after(async () => {
  if (server.exitCode === null) { const exited = new Promise((r) => server.once('exit', r)); server.kill(); await exited; }
  fake.close(); icyOld.close();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const auth = (extra = {}) => ({ ...extra, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(extra.headers || {}) } });
const post = (u, body) => fetch(u, auth({ method: 'POST', body: JSON.stringify(body) }));

test('listas .pls/.m3u y títulos ICY', () => {
  assert.strictEqual(firstUrlIn('[playlist]\nFile1=http://a/b.mp3\nFile2=http://c'), 'http://a/b.mp3');
  assert.strictEqual(firstUrlIn('#EXTM3U\n#EXTINF:-1,X\nhttps://x/y\n'), 'https://x/y');
  assert.strictEqual(parseIcyTitle("StreamTitle='A - B';StreamUrl='';"), 'A - B');
  assert.strictEqual(parseIcyTitle("StreamTitle='';"), null);
});

let stationId;
test('arranca con las emisoras de Costa Rica y el catálogo las marca', async () => {
  const cat = require('../src/radio-cr.json');
  const list = (await (await fetch(`${base}/api/radio`, auth())).json()).stations;
  assert.strictEqual(list.length, cat.length);
  assert.ok(list.every((s) => s.stream === `/radio/${s.id}`));
  // Las que transmiten video en YouTube (Teletica Radio, Columbia, Fides, Faro, María, Omega, Sinaí).
  assert.strictEqual(list.filter((s) => s.video).length, cat.filter((c) => c.youtube).length);
  assert.ok(list.find((s) => s.name.startsWith('Teletica Radio 91.5')).video);
  const c = (await (await fetch(`${base}/api/radio/catalog`, auth())).json()).stations;
  assert.ok(c.every((s) => s.added));
  // Se dejan solo las de prueba, para que no salga a internet.
  for (const s of list) await fetch(`${base}/api/radio/${s.id}`, auth({ method: 'DELETE' }));
  assert.strictEqual((await (await fetch(`${base}/api/radio`, auth())).json()).stations.length, 0);
  assert.ok((await (await fetch(`${base}/api/radio/catalog`, auth())).json()).stations.every((s) => !s.added));
});

test('buscar en el directorio (salta el espejo caído) y agregar', async () => {
  const r = await (await fetch(`${base}/api/radio/search?country=cr`, auth())).json();
  assert.strictEqual(r.results.length, 1, 'quita las que no tienen enlace http');
  assert.strictEqual(r.results[0].name, 'Radio Prueba CR');
  assert.strictEqual(r.results[0].added, false);
  const res = await post(`${base}/api/radio`, { ...r.results[0] });
  assert.strictEqual(res.status, 201);
  const st = await res.json();
  stationId = st.id;
  assert.strictEqual(st.stream, `/radio/${st.id}`);
  assert.ok(!('url' in st), 'el enlace original no sale a los clientes');
  assert.strictEqual((await post(`${base}/api/radio`, { ...r.results[0] })).status, 409);
  const again = await (await fetch(`${base}/api/radio/search?q=prueba`, auth())).json();
  assert.strictEqual(again.results[0].added, true);
});

test('agregar a mano: lista .pls y servidor viejo ICY', async () => {
  const pls = await (await post(`${base}/api/radio`, { name: 'Con lista', url: `${fakeUrl}/lista.pls` })).json();
  const old = await (await post(`${base}/api/radio`, { name: 'Vieja', url: oldUrl })).json();
  assert.strictEqual((await post(`${base}/api/radio`, { name: 'Mala', url: 'javascript:alert(1)' })).status, 400);
  for (const s of [pls, old]) {
    const res = await fetch(`${base}${s.stream}`, auth());
    assert.strictEqual(res.status, 200, s.name);
    assert.strictEqual(res.headers.get('content-type'), 'audio/mpeg');
    assert.deepStrictEqual(Buffer.from(await res.arrayBuffer()), AUDIO, s.name);
  }
  const list = (await (await fetch(`${base}/api/radio`, auth())).json()).stations;
  assert.deepStrictEqual(list.map((s) => s.name), ['Radio Prueba CR', 'Con lista', 'Vieja']);
  const order = await (await fetch(`${base}/api/radio/order`, auth({ method: 'PUT', body: JSON.stringify({ ids: [old.id, stationId] }) }))).json();
  assert.deepStrictEqual(order.stations.map((s) => s.name), ['Vieja', 'Radio Prueba CR', 'Con lista']);
  assert.strictEqual((await fetch(`${base}/api/radio/${pls.id}`, auth({ method: 'DELETE' }))).status, 200);
});

test('suena, trae logo y qué está sonando', async () => {
  const res = await fetch(`${base}/radio/${stationId}?token=${token}`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(Buffer.from(await res.arrayBuffer()), AUDIO);
  // Las apps piden el título dentro de la señal y lo reciben; la web no.
  const icy = await fetch(`${base}/radio/${stationId}`, auth({ headers: { 'Icy-MetaData': '1' } }));
  assert.strictEqual(icy.headers.get('icy-metaint'), '16');
  assert.ok(Buffer.from(await icy.arrayBuffer()).toString('latin1').includes('Contigo'));
  const logo = await fetch(`${base}/api/radio/${stationId}/logo`, auth());
  assert.strictEqual(logo.headers.get('content-type'), 'image/png');
  assert.strictEqual(await logo.text(), 'PNG');
  const now = await (await fetch(`${base}/api/radio/${stationId}/now`, auth())).json();
  assert.strictEqual(now.title, 'Malpaís - Contigo');
});

test('por internet se escucha pero no se administra; usuarios normales no agregan', async () => {
  const list = await fetch(`${pub}/api/radio`, auth());
  assert.strictEqual(list.status, 200);
  assert.strictEqual((await fetch(`${pub}/radio/${stationId}`, auth())).status, 200);
  assert.strictEqual((await fetch(`${pub}/api/radio/search?q=x`, auth())).status, 404);
  assert.strictEqual((await fetch(`${pub}/api/radio`, auth({ method: 'POST', body: '{}' }))).status, 404);
  const u = await (await post(`${base}/api/admin/users`, { name: 'Ana', pin: '5555' })).json();
  const login = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId: u.id, pin: '5555' }) })).json();
  const as = { headers: { Authorization: `Bearer ${login.token}`, 'Content-Type': 'application/json' } };
  assert.strictEqual((await fetch(`${base}/api/radio`, as)).status, 200);
  assert.strictEqual((await fetch(`${base}/api/radio`, { ...as, method: 'POST', body: JSON.stringify({ name: 'x', url: 'http://x' }) })).status, 403);
  assert.strictEqual((await fetch(`${base}/api/radio/search`, as)).status, 403);
});

test('video en vivo de YouTube: lee la página /live del canal', () => {
  const page = (extra) => `<link rel="canonical" href="https://www.youtube.com/watch?v=abcDEF12345">"playabilityStatus":{"status":"OK"`
    + `,"playableInEmbed":true},"videoDetails":{"isLive":true${extra || ''}}`;
  assert.deepStrictEqual(liveFromYoutube(page()), { live: true, videoId: 'abcDEF12345',
    embed: 'https://www.youtube.com/embed/abcDEF12345?autoplay=1&playsinline=1&rel=0&modestbranding=1' });
  assert.strictEqual(liveFromYoutube(page(',"isUpcoming":true')), null, 'una transmisión programada no cuenta');
  assert.strictEqual(liveFromYoutube('<link rel="canonical" href="https://www.youtube.com/channel/UCx">'), null);
  assert.strictEqual(liveFromYoutube(page().replace('"playableInEmbed":true', '"playableInEmbed":false')).live, false);
});

test('canal de YouTube de una emisora: solo el administrador lo pone; todos preguntan si hay video', async () => {
  const bad = await fetch(`${base}/api/radio/${stationId}`, auth({ method: 'PUT', body: JSON.stringify({ youtube: 'nada' }) }));
  assert.strictEqual(bad.status, 400);
  const none = await (await fetch(`${base}/api/radio/${stationId}/video`, auth())).json();
  assert.strictEqual(none.live, false);
  assert.strictEqual((await fetch(`${pub}/api/radio/${stationId}/video`, auth())).status, 200, 'también por internet');
  // /video, /now y /logo solo se leen: no sirven para cambiar la emisora.
  assert.strictEqual((await fetch(`${base}/api/radio/${stationId}/video`, auth({ method: 'PUT', body: '{"name":"x"}' }))).status, 405);
  const ok = await (await fetch(`${base}/api/radio/${stationId}`, auth({ method: 'PUT',
    body: JSON.stringify({ youtube: 'https://www.youtube.com/channel/UCcSO5WT9IWDbisSE1-1SotA' }) }))).json();
  assert.strictEqual(ok.video, true);
  assert.strictEqual(ok.youtube, 'UCcSO5WT9IWDbisSE1-1SotA');
  const off = await (await fetch(`${base}/api/radio/${stationId}`, auth({ method: 'PUT', body: JSON.stringify({ youtube: '' }) }))).json();
  assert.strictEqual(off.video, false);
});

test('una emisora que cambió de servidor pasa sola al enlace nuevo y conserva su id', () => {
  const { Radio } = require('../src/radio');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-radio-mov-'));
  try {
    const old = 'https://alba-cr-momentosreloj-momentosreloj.stream.mediatiquestream.com/index.m3u8';
    fs.writeFileSync(path.join(dataDir, 'radio.json'), JSON.stringify({ list: [
      { id: 'reloj1', name: 'Momentos Reloj', url: old, youtube: null }, { id: 'otra', name: 'Otra', url: 'https://x.test/vivo.mp3', youtube: null }] }));
    const r = new Radio({ dataDir });
    assert.equal(r.get('reloj1').url, 'https://ddycmnicl95kp.cloudfront.net/live/bvc7sfhf1o5g/master.m3u8');
    assert.equal(r.get('otra').url, 'https://x.test/vivo.mp3');
    const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'radio.json'), 'utf8'));
    assert.ok(!JSON.stringify(saved).includes(old), 'queda guardado');
    assert.equal(r.catalog().find((c) => c.name === 'Momentos Reloj').added, true);
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});
