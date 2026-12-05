// Pruebas de la API de voz (Siri/Alexa) y del control remoto de reproductores.
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { search, parseEpisode, nextEpisode } = require('../src/voice');

const PORT = 19100 + Math.floor(Math.random() * 400);
const VPORT = PORT + 500;
const base = `http://127.0.0.1:${PORT}`;
const vbase = `http://127.0.0.1:${VPORT}`;
const TOKEN = 'secreto-de-prueba';
const PASSWORD = '';
const basic = { Authorization: 'Basic ' + Buffer.from('Hernan:1234').toString('base64') };
const bearer = { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' };
let server;
let root;

function put(rel, content = 'x') {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ticovibes-voz-'));
  put('Peliculas/Shrek (2001)/Shrek (2001).mp4', Buffer.alloc(500, 1));
  put('Peliculas/Shrek 2 (2004)/Shrek 2 (2004).mp4');
  put('Peliculas/El Señor de los Anillos (2001)/El Señor de los Anillos (2001).mp4');
  put('Series/Lost (2004)/Season 01/Lost S01E01 Piloto.mp4');
  put('Series/Lost (2004)/Season 01/Lost S01E02.mp4');
  put('Series/Lost (2004)/Season 02/Lost S02E01.mp4');

  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD,
      VOICE_TOKEN: TOKEN, VOICE_PORT: String(VPORT), PUBLIC_URL: '',
      DATA_DIR: path.join(root, 'data'), FFMPEG_PATH: '/nonexistent/ffmpeg', FFPROBE_PATH: '/nonexistent/ffprobe',
      MOVIE_DIRS: path.join(root, 'Peliculas'), SHOW_DIRS: path.join(root, 'Series'), MUSIC_DIRS: '' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let out = '';
  await new Promise((resolve) => server.stdout.on('data', (d) => {
    out += d;
    if (out.includes('listo') && out.includes('Voz')) resolve();
  }));
  // Primer arranque: se crea el administrador (con PIN) que usarán los reproductores.
  const r = await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Hernan', pin: '1234' }) });
  assert.strictEqual(r.status, 200);
});

after(async () => {
  if (server.exitCode === null) {
    const exited = new Promise((r) => server.once('exit', r));
    server.kill();
    await exited;
  }
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

// ---------- Búsqueda (sin servidor) ----------
const fake = [
  { id: 'a', title: 'Shrek', year: 2001, folder: 'Películas' },
  { id: 'b', title: 'Shrek 2', year: 2004, folder: 'Películas' },
  { id: 'c', title: 'El Señor de los Anillos', folder: 'Películas' },
  { id: 'd', title: 'Piloto', showId: 'L', showName: 'Lost', season: 1, episode: 1, folder: 'Lost' },
  { id: 'e', title: 'Episodio 2', showId: 'L', showName: 'Lost', season: 1, episode: 2, folder: 'Lost' },
  { id: 'f', title: 'Episodio 1', showId: 'L', showName: 'Lost', season: 2, episode: 1, folder: 'Lost' },
];

test('búsqueda: tolera tildes, mayúsculas y palabras de relleno', () => {
  assert.strictEqual(search(fake, 'pon la película shrek')[0].item.id, 'a');
  assert.strictEqual(search(fake, 'shrek dos')[0].item.id, 'b');
  assert.strictEqual(search(fake, 'el senor de los anillos')[0].item.id, 'c');
  assert.strictEqual(search(fake, 'matrix').length, 0);
});

test('búsqueda: entiende temporada y capítulo dichos de varias formas', () => {
  assert.deepStrictEqual(parseEpisode('Lost temporada dos capítulo uno'), { season: 2, episode: 1 });
  assert.deepStrictEqual(parseEpisode('lost s01e02'), { season: 1, episode: 2 });
  assert.deepStrictEqual(parseEpisode('lost 2x01'), { season: 2, episode: 1 });
  assert.strictEqual(search(fake, 'Lost temporada 1 capítulo 2')[0].item.id, 'e');
  assert.strictEqual(search(fake, 'lost temporada dos capitulo uno')[0].item.id, 'f');
});

test('serie sin capítulo: sigue el episodio a medias o el siguiente', () => {
  const prog = { d: { finished: true, updatedAt: 1 } };
  assert.strictEqual(nextEpisode(fake, 'L', (id) => prog[id]).item.id, 'e');
  prog.e = { t: 300, updatedAt: 2 };
  assert.deepStrictEqual(nextEpisode(fake, 'L', (id) => prog[id]), { item: fake[4], t: 300 });
  assert.strictEqual(nextEpisode(fake, 'L', () => null).item.id, 'd');
});

// ---------- API ----------
test('la voz pide token y no acepta la contraseña del sitio', async () => {
  assert.strictEqual((await fetch(`${base}/api/voice/search?q=shrek`)).status, 401);
  assert.strictEqual((await fetch(`${base}/api/voice/search?q=shrek`, { headers: basic })).status, 401);
  const r = await fetch(`${base}/api/voice/search?q=shrek`, { headers: bearer });
  assert.strictEqual(r.status, 200);
  const { results } = await r.json();
  assert.strictEqual(results[0].title, 'Shrek');
  assert.ok(!JSON.stringify(results).includes(root), 'no debe exponer rutas');
});

test('el puerto solo-voz no sirve el sitio ni la biblioteca', async () => {
  assert.strictEqual((await fetch(`${vbase}/`, { headers: basic })).status, 404);
  assert.strictEqual((await fetch(`${vbase}/api/library`, { headers: basic })).status, 404);
  assert.strictEqual((await fetch(`${vbase}/api/voice/search?q=lost`, { headers: bearer })).status, 200);
});

test('enlace firmado: reproduce sin contraseña, y uno alterado se rechaza', async () => {
  const { results } = await (await fetch(`${vbase}/api/voice/search?q=shrek`, { headers: bearer })).json();
  const link = await (await fetch(`${vbase}/api/voice/link/${results[0].id}`, { headers: bearer })).json();
  const u = new URL(link.url);
  const ok = await fetch(`${vbase}${u.pathname}${u.search}`, { headers: { Range: 'bytes=0-9' } });
  assert.strictEqual(ok.status, 206);
  assert.strictEqual((await ok.arrayBuffer()).byteLength, 10);
  const bad = await fetch(`${vbase}${u.pathname}${u.search.replace(/sig=./, 'sig=X')}`);
  assert.strictEqual(bad.status, 403);
  const expired = await fetch(`${vbase}${u.pathname}?exp=1&sig=${u.searchParams.get('sig')}`);
  assert.strictEqual(expired.status, 403);
});

// Abre un reproductor "Sala" escuchando órdenes y devuelve los mensajes que recibe.
function openPlayer(name) {
  const messages = [];
  let waiters = [];
  const req = http.get(`${base}/api/remote/events?device=${encodeURIComponent(name)}`, { headers: basic }, (res) => {
    let buf = '';
    res.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const line = chunk.split('\n').find((l) => l.startsWith('data: '));
        if (line) { messages.push(JSON.parse(line.slice(6))); waiters.forEach((w) => w()); waiters = []; }
      }
    });
  });
  const next = async (n) => {
    while (messages.length < n) await new Promise((r) => waiters.push(r));
    return messages[n - 1];
  };
  return { req, next };
}

test('el reproductor necesita haber entrado para escuchar órdenes', async () => {
  assert.strictEqual((await fetch(`${base}/api/remote/events?device=Sala`)).status, 401);
});

test('"pon Shrek en la sala" llega al reproductor y se puede pausar', async () => {
  const player = openPlayer('Sala');
  assert.strictEqual((await player.next(1)).action, 'hello');
  const devices = await (await fetch(`${base}/api/voice/devices`, { headers: bearer })).json();
  assert.deepStrictEqual(devices.devices, ['Sala']);

  const r = await (await fetch(`${base}/api/voice/play`, { method: 'POST', headers: bearer, body: JSON.stringify({ q: 'pon shrek en la sala' }) })).json();
  assert.strictEqual(r.device, 'Sala');
  assert.match(r.speech, /Shrek en Sala/);
  const msg = await player.next(2);
  assert.strictEqual(msg.action, 'play');
  assert.strictEqual(msg.id, r.id);

  await fetch(`${base}/api/voice/control`, { method: 'POST', headers: bearer, body: JSON.stringify({ action: 'pause' }) });
  assert.strictEqual((await player.next(3)).action, 'pause');

  const bad = await fetch(`${base}/api/voice/control`, { method: 'POST', headers: bearer, body: JSON.stringify({ action: 'formatear' }) });
  assert.strictEqual(bad.status, 400);
  player.req.destroy();
});

test('pedir una serie por nombre sigue donde ibas', async () => {
  const lib = await (await fetch(`${base}/api/library`, { headers: basic })).json();
  const ep1 = lib.items.find((i) => i.season === 1 && i.episode === 1);
  await fetch(`${base}/api/progress/${ep1.id}`, { method: 'POST', headers: { ...basic, 'Content-Type': 'application/json' }, body: JSON.stringify({ t: 2990, duration: 3000 }) });
  const r = await (await fetch(`${base}/api/voice/play`, { method: 'POST', headers: bearer, body: JSON.stringify({ q: 'pon lost', device: 'none' }) })).json();
  assert.strictEqual(r.season, 1);
  assert.strictEqual(r.episode, 2);
  assert.match(r.speech, /Lost, temporada 1, capítulo 2/);
});

test('si no encuentra nada lo dice en voz', async () => {
  const r = await fetch(`${base}/api/voice/play`, { method: 'POST', headers: bearer, body: JSON.stringify({ q: 'titanic' }) });
  assert.strictEqual(r.status, 404);
  assert.match((await r.json()).speech, /No encontré titanic/);
});

// ---------- Skill de Alexa contra el servidor real ----------
function alexa(intent, slots = {}, video = false) {
  process.env.TICOVIBES_URL = vbase;
  process.env.VOICE_TOKEN = TOKEN;
  const { handler } = require('../alexa/lambda/index.js');
  const s = Object.fromEntries(Object.entries(slots).map(([k, v]) => [k, { name: k, value: v }]));
  return handler({
    session: { application: { applicationId: 'x' } },
    context: { System: { device: { supportedInterfaces: video ? { VideoApp: {} } : {} } } },
    request: { type: 'IntentRequest', intent: { name: intent, slots: s } },
  });
}

test('Alexa: en un Echo Show sin reproductores abre el video ahí mismo', async () => {
  const r = await alexa('PonerIntent', { consulta: 'shrek dos' }, true);
  const d = r.response.directives[0];
  assert.strictEqual(d.type, 'VideoApp.Launch');
  assert.match(d.videoItem.source, /^http:\/\/127\.0\.0\.1:\d+\/s\/[a-f0-9]{16}\?exp=/);
  assert.strictEqual(d.videoItem.metadata.title, 'Shrek 2');
});

test('Alexa: en un Echo sin pantalla avisa que no hay reproductor', async () => {
  const r = await alexa('PonerIntent', { consulta: 'shrek' });
  assert.match(r.response.outputSpeech.text, /no hay ningún reproductor/);
  const nada = await alexa('PonerIntent', { consulta: 'titanic' });
  assert.match(nada.response.outputSpeech.text, /No encontré titanic/);
});

test('Alexa: manda la orden al reproductor conectado', async () => {
  const player = openPlayer('Sala');
  await player.next(1);
  const r = await alexa('PonerIntent', { consulta: 'lost temporada dos capítulo uno' });
  assert.match(r.response.outputSpeech.text, /Lost, temporada 2, capítulo 1 en Sala/);
  assert.strictEqual((await player.next(2)).action, 'play');
  const p = await alexa('AMAZON.PauseIntent', { dispositivo: 'sala' });
  assert.strictEqual(p.response.outputSpeech.text, 'Pausado.');
  assert.strictEqual((await player.next(3)).action, 'pause');
  player.req.destroy();
});
