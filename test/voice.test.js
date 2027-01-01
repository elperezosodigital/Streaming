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
const basic = { Authorization: 'Basic ' + Buffer.from('Hernan:123456').toString('base64') };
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
  put('Musica/Malpais/Uno/01 Contramarea.mp3', Buffer.alloc(300, 2));
  put('Musica/Malpais/Uno/02 Historia de un amor.mp3', Buffer.alloc(300, 3));
  put('Musica/Malpais/Uno/03 Rapsodia.flac', Buffer.alloc(300, 4));

  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD,
      VOICE_TOKEN: TOKEN, PUBLIC_PORT: String(VPORT), PUBLIC_URL: '', PRIVATE_URL: '',
      DATA_DIR: path.join(root, 'data'), FFMPEG_PATH: '/nonexistent/ffmpeg', FFPROBE_PATH: '/nonexistent/ffprobe',
      MOVIE_DIRS: path.join(root, 'Peliculas'), SHOW_DIRS: path.join(root, 'Series'), MUSIC_DIRS: path.join(root, 'Musica') },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const out = await require('./server-ready').waitReady(server,60000,true);
  // Primer arranque: se crea el administrador (con PIN) que usarán los reproductores.
  const r = await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Hernan', pin: '123456' }) });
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

async function lib(b) {
  return (await fetch(`${b}/api/library`, { headers: basic })).json();
}

test('puerto público: la página y la música sí; video y administración no', async () => {
  assert.strictEqual((await fetch(`${vbase}/`)).status, 200);
  assert.strictEqual((await fetch(`${vbase}/api/library`)).status, 401);
  const pub = await lib(vbase);
  assert.ok(pub.publicMode);
  assert.ok(pub.items.length >= 3 && pub.items.every((i) => i.kind === 'audio'), 'solo música');
  assert.deepStrictEqual(pub.shows, []);
  assert.strictEqual(pub.me.isAdmin, false);

  const all = await lib(base);
  const movie = all.items.find((i) => i.kind === 'video');
  const song = all.items.find((i) => i.kind === 'audio');
  assert.strictEqual((await fetch(`${vbase}/stream/${movie.id}`, { headers: basic })).status, 404);
  assert.strictEqual((await fetch(`${vbase}/art/${movie.id}`, { headers: basic })).status, 404);
  assert.strictEqual((await fetch(`${vbase}/hls/${movie.id}/720/index.m3u8`, { headers: basic })).status, 404);
  assert.strictEqual((await fetch(`${vbase}/stream/${song.id}`, { headers: basic })).status, 200);
  // El administrador tampoco administra desde internet.
  for (const pth of ['/api/libraries', '/api/fs', '/api/admin/users', '/api/rescan', '/api/metadata',
    `/download/${movie.id}`, `/api/download/${movie.id}/status`, '/app/otra.apk', '/api/status']) {
    assert.strictEqual((await fetch(`${vbase}${pth}`, { headers: basic })).status, 404, pth);
  }
  // Los pedidos de música sí (cada quien ve los suyos).
  assert.strictEqual((await fetch(`${vbase}/api/requests`, { headers: basic })).status, 200);
  // Las apps leen publicUrl para cambiarse solas a internet fuera de casa.
  const info = await (await fetch(`${base}/api/setup`)).json();
  assert.strictEqual(info.publicUrl, undefined, 'sin publicUrl configurada no se anuncia');
  // La dirección de la casa se anuncia para que las apps la prueben primero.
  for (const u of info.lanUrls || []) assert.match(u, /^http:\/\/(192\.168|10|172)\.[\d.]+:\d+$/);
  const setup = await fetch(`${vbase}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.strictEqual(setup.status, 404);
  // En casa todo sigue igual.
  assert.strictEqual((await fetch(`${base}/api/libraries`, { headers: basic })).status, 200);
});

test('puerto público: la página para bajar la app y el APK sí salen a internet, sin usuario', async () => {
  const dir = path.join(root, 'data', 'apps', 'android');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'TicoVibes.apk'), Buffer.alloc(2048, 7));
  fs.writeFileSync(path.join(dir, 'version.json'), '{"versionCode": 123, "versionName": "0.2.23"}');
  const page = await fetch(`${vbase}/apps`);
  assert.strictEqual(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.match(await page.text(), /Fire TV/);
  const infoRes = await fetch(`${vbase}/api/app/android`);
  const info = await infoRes.json();
  assert.strictEqual(infoRes.status, 200, JSON.stringify(info));
  assert.strictEqual(info.versionCode, 123);
  const tv = await fetch(`${vbase}/tv`, { redirect: 'manual' });
  assert.strictEqual(tv.status, 302);
  assert.match(tv.headers.get('location'), /releases\/latest\/download\/TicoVibes\.apk$/);
  const apk = await fetch(`${vbase}/app/android.apk`);
  assert.strictEqual(apk.status, 200);
  assert.strictEqual((await apk.arrayBuffer()).byteLength, 2048);
  // Lo demás de /app/ sigue cerrado.
  assert.strictEqual((await fetch(`${vbase}/app/otra.apk`)).status, 404);
});

test('enlace firmado: la música funciona por internet; el video solo en casa', async () => {
  const song = (await (await fetch(`${vbase}/api/voice/search?q=contramarea`, { headers: bearer })).json()).results[0];
  const link = await (await fetch(`${vbase}/api/voice/link/${song.id}`, { headers: bearer })).json();
  const u = new URL(link.url);
  const ok = await fetch(`${vbase}${u.pathname}${u.search}`, { headers: { Range: 'bytes=0-9' } });
  assert.strictEqual(ok.status, 206);
  assert.strictEqual((await ok.arrayBuffer()).byteLength, 10);
  const tampered = new URL(u);
  const sig = u.searchParams.get('sig');
  assert.ok(sig);
  tampered.searchParams.set('sig', (sig[0] === 'X' ? 'Y' : 'X') + sig.slice(1));
  assert.notStrictEqual(tampered.searchParams.get('sig'), sig);
  const bad = await fetch(`${vbase}${tampered.pathname}${tampered.search}`);
  assert.strictEqual(bad.status, 403);
  const expired = await fetch(`${vbase}${u.pathname}?exp=1&sig=${u.searchParams.get('sig')}`);
  assert.strictEqual(expired.status, 403);

  const movie = (await (await fetch(`${vbase}/api/voice/search?q=shrek`, { headers: bearer })).json()).results[0];
  const vlink = new URL((await (await fetch(`${vbase}/api/voice/link/${movie.id}`, { headers: bearer })).json()).url);
  assert.strictEqual((await fetch(`${vbase}${vlink.pathname}${vlink.search}`)).status, 403);
  assert.strictEqual((await fetch(`${base}${vlink.pathname}${vlink.search}`, { headers: { Range: 'bytes=0-9' } })).status, 206);
});

test('flac para Alexa se pide como copia AAC estéreo', async () => {
  const song = (await (await fetch(`${vbase}/api/voice/search?q=rapsodia`, { headers: bearer })).json()).results[0];
  const link = await (await fetch(`${vbase}/api/voice/link/${song.id}`, { headers: bearer })).json();
  assert.match(link.url, /&stereo=1&alexa=1$/);
});

test('PIN: 5 intentos fallidos bloquean por un rato', async () => {
  // Ya no hay lista de usuarios: se entra con el correo o el nombre y el PIN.
  const login = (pin) => fetch(`${vbase}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.9' },
    body: JSON.stringify({ name: 'Hernan', pin }) });
  for (let i = 0; i < 5; i++) assert.strictEqual((await login('0000')).status, 401);
  assert.strictEqual((await login('123456')).status, 429, 'bloqueado aunque ahora acierte');
  // Otra IP no queda bloqueada.
  const other = await fetch(`${vbase}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.7' },
    body: JSON.stringify({ name: 'Hernan', pin: '123456' }) });
  assert.strictEqual(other.status, 200);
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
function alexa(intent, slots = {}, { audio = true, player } = {}) {
  process.env.TICOVIBES_URL = vbase;
  process.env.VOICE_TOKEN = TOKEN;
  const { handler } = require('../alexa/lambda/index.js');
  const s = Object.fromEntries(Object.entries(slots).map(([k, v]) => [k, { name: k, value: v }]));
  const request = typeof intent === 'string' ? { type: 'IntentRequest', intent: { name: intent, slots: s } } : intent;
  return handler({
    session: { application: { applicationId: 'x' } },
    context: { System: { device: { supportedInterfaces: audio ? { AudioPlayer: {} } : {} } }, AudioPlayer: player || {} },
    request,
  });
}

test('Alexa: la música suena en el mismo Echo y encola la siguiente del álbum', async () => {
  const r = await alexa('PonerIntent', { consulta: 'contramarea' });
  const d = r.response.directives[0];
  assert.strictEqual(d.type, 'AudioPlayer.Play');
  assert.strictEqual(d.audioItem.metadata.title, 'Contramarea');
  assert.match(d.audioItem.stream.url, /^http:\/\/127\.0\.0\.1:\d+\/s\/[a-f0-9]{16}\?exp=/);
  const audio = await fetch(d.audioItem.stream.url, { headers: { Range: 'bytes=0-4' } });
  assert.strictEqual(audio.status, 206);

  const near = await alexa({ type: 'AudioPlayer.PlaybackNearlyFinished', token: d.audioItem.stream.token });
  const q = near.response.directives[0];
  assert.strictEqual(q.playBehavior, 'ENQUEUE');
  assert.strictEqual(q.audioItem.metadata.title, 'Historia de un amor');
  assert.strictEqual(q.audioItem.stream.expectedPreviousToken, d.audioItem.stream.token);

  const playing = { token: d.audioItem.stream.token, playerActivity: 'PLAYING', offsetInMilliseconds: 42000 };
  const pause = await alexa('AMAZON.PauseIntent', {}, { player: playing });
  assert.strictEqual(pause.response.directives[0].type, 'AudioPlayer.Stop');
  const resume = await alexa('AMAZON.ResumeIntent', {}, { player: { ...playing, playerActivity: 'STOPPED' } });
  assert.strictEqual(resume.response.directives[0].audioItem.stream.offsetInMilliseconds, 42000);
  const next = await alexa('AMAZON.NextIntent', {}, { player: playing });
  assert.strictEqual(next.response.directives[0].audioItem.metadata.title, 'Historia de un amor');
});

test('Alexa: el video no se abre en el Echo; pide abrir un reproductor', async () => {
  const r = await alexa('PonerIntent', { consulta: 'shrek' });
  assert.ok(!r.response.directives, 'sin VideoApp ni audio');
  assert.match(r.response.outputSpeech.text, /abre TicoVibes en la tele/);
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
  // "pon música de Malpaís en la sala" también va a la tele, no al Echo.
  const m = await alexa('PonerIntent', { consulta: 'contramarea en la sala' });
  assert.match(m.response.outputSpeech.text, /en Sala/);
  assert.strictEqual((await player.next(4)).action, 'play');
  player.req.destroy();
});

test('Alexa por usuario: el código une un Echo a un perfil y "continuar viendo" usa ese perfil', async () => {
  const json = { 'Content-Type': 'application/json' };
  const made = await fetch(`${base}/api/admin/users`, { method: 'POST', headers: { ...basic, ...json }, body: JSON.stringify({ name: 'Mama', pin: '5678' }) });
  assert.strictEqual(made.status, 201);
  const mama = { Authorization: 'Basic ' + Buffer.from('Mama:5678').toString('base64') };
  const lib = await (await fetch(`${base}/api/library`, { headers: mama })).json();
  const s2 = lib.items.find((i) => i.season === 2 && i.episode === 1);
  // Mamá va por la temporada 2; Hernan (perfil de voz por defecto) va por el capítulo 2.
  const ep2 = lib.items.find((i) => i.season === 1 && i.episode === 2);
  const ep1 = lib.items.find((i) => i.season === 1 && i.episode === 1);
  for (const e of [ep1, ep2]) {
    await fetch(`${base}/api/progress/${e.id}`, { method: 'POST', headers: { ...mama, ...json }, body: JSON.stringify({ t: 2990, duration: 3000 }) });
  }

  // Código malo.
  let r = await fetch(`${base}/api/voice/link-account`, { method: 'POST', headers: bearer, body: JSON.stringify({ code: '0000', alexaUser: 'amzn1.ask.account.MAMA' }) });
  assert.strictEqual(r.status, 404);
  const { code } = await (await fetch(`${base}/api/me/alexa`, { method: 'POST', headers: mama })).json();
  assert.match(code, /^\d{4}$/);
  r = await fetch(`${base}/api/voice/link-account`, { method: 'POST', headers: bearer, body: JSON.stringify({ code: Number(code), alexaUser: 'amzn1.ask.account.MAMA' }) });
  assert.strictEqual(r.status, 200);
  assert.match((await r.json()).speech, /Mama/);
  // El código es de un solo uso.
  r = await fetch(`${base}/api/voice/link-account`, { method: 'POST', headers: bearer, body: JSON.stringify({ code, alexaUser: 'otro' }) });
  assert.strictEqual(r.status, 404);
  assert.strictEqual((await (await fetch(`${base}/api/me/alexa`, { headers: mama })).json()).linked, 1);

  const play = (alexaUser) => fetch(`${base}/api/voice/play`, { method: 'POST', headers: bearer, body: JSON.stringify({ q: 'pon lost', device: 'none', alexaUser }) }).then((x) => x.json());
  assert.strictEqual((await play('amzn1.ask.account.MAMA')).id, s2.id, 'el Echo de mamá sigue donde va ella');
  assert.strictEqual((await play('desconocido')).episode, 2, 'un Echo sin vincular usa el perfil de voz');

  await fetch(`${base}/api/me/alexa`, { method: 'DELETE', headers: mama });
  assert.strictEqual((await play('amzn1.ask.account.MAMA')).episode, 2, 'desvinculado vuelve al perfil de voz');
});

// ---------- Alexa: entender nombres mal oídos, colas, siguiente/anterior ----------
const voz = require('../src/voz-buscar');

test('voz: entiende nombres como los escribe Alexa', () => {
  let n = 0;
  const mk = (o) => ({ id: String(++n).padStart(16, '0'), kind: 'audio', ...o });
  const items = [
    mk({ title: 'Tití Me Preguntó', artist: 'Bad Bunny', album: 'Un Verano Sin Ti', folder: 'Bad Bunny / Un Verano Sin Ti', track: 5 }),
    mk({ title: 'Me Porto Bonito', artist: 'Bad Bunny, Chencho Corleone', album: 'Un Verano Sin Ti', folder: 'Bad Bunny / Un Verano Sin Ti', track: 3 }),
    mk({ title: 'Levitating', artist: 'Dua Lipa', album: 'Future Nostalgia', folder: 'Dua Lipa / Future Nostalgia' }),
    mk({ title: 'Shape of You', artist: 'Ed Sheeran', album: 'Divide', folder: 'Ed Sheeran / Divide' }),
    mk({ title: 'Yellow', artist: 'Coldplay', album: 'Parachutes', folder: 'Coldplay / Parachutes' }),
    mk({ title: 'Thriller', artist: 'Michael Jackson', album: 'Thriller', folder: 'Michael Jackson / Thriller', track: 4 }),
    mk({ title: 'Billie Jean', artist: 'Michael Jackson', album: 'Thriller', folder: 'Michael Jackson / Thriller', track: 6 }),
    mk({ kind: 'video', title: 'Shrek 2', year: 2004 }),
  ];
  const m = new Map(items.map((i) => [i.id, i]));
  const r = (q) => { const x = voz.resolve(m, { q, prefer: 'audio' }); return x && `${x.match.type}:${x.match.name}`; };
  assert.strictEqual(r('música de bad boni'), 'artist:Bad Bunny');
  assert.strictEqual(r('dualipa'), 'artist:Dua Lipa');
  assert.strictEqual(r('ed chiran'), 'artist:Ed Sheeran');
  assert.strictEqual(r('col plei'), 'artist:Coldplay');
  assert.strictEqual(r('titi me pregunto'), 'song:Tití Me Preguntó');
  assert.strictEqual(r('pon levitating de dua lipa'), 'song:Levitating');
  assert.strictEqual(r('pon el álbum thriller'), 'album:Thriller');
  assert.strictEqual(r('la canción thriller'), 'song:Thriller');
  assert.strictEqual(r('shrek dos'), 'movie:Shrek 2');
  assert.strictEqual(r('pon matrix'), null);
  // El álbum va en orden; una canción sigue con el resto de su álbum.
  const album = voz.resolve(m, { q: 'el disco un verano sin ti' });
  assert.deepStrictEqual(voz.queueFor(album).map((i) => i.title), ['Me Porto Bonito', 'Tití Me Preguntó']);
  assert.deepStrictEqual(voz.queueFor(voz.resolve(m, { q: 'thriller de michael jackson' })).map((i) => i.title), ['Thriller', 'Billie Jean']);
  // Alexa ya separó las partes (intención de música).
  assert.strictEqual(voz.resolve(m, { song: 'levitating', artist: 'dua lipa' }).match.name, 'Levitating');
  assert.strictEqual(voz.resolve(m, { artist: 'bad boni' }).match.name, 'Bad Bunny');
});

test('Alexa: "música de Malpaís" arma una cola con siguiente y anterior', async () => {
  const post = (body) => fetch(`${vbase}/api/voice/play`, { method: 'POST', headers: bearer, body: JSON.stringify(body) });
  const r = await (await post({ q: 'pon música de malpais en orden', here: true })).json();
  assert.strictEqual(r.count, 3);
  assert.match(r.token, /^[a-f0-9]{16}\.[a-f0-9]{8}$/);
  assert.match(r.say, /música de Malpais/);
  const n1 = await (await fetch(`${vbase}/api/voice/next/${r.token}`, { headers: bearer })).json();
  assert.notStrictEqual(n1.id, r.id);
  assert.ok(n1.token.endsWith(r.token.split('.')[1]), 'sigue en la misma cola');
  const back = await (await fetch(`${vbase}/api/voice/prev/${n1.token}`, { headers: bearer })).json();
  assert.strictEqual(back.id, r.id);
  assert.strictEqual((await fetch(`${vbase}/api/voice/prev/${r.token}`, { headers: bearer })).status, 404);
  // La intención de música manda las partes por separado.
  const s = await (await post({ song: 'rapsodia', artist: 'malpais', here: true })).json();
  assert.strictEqual(s.title, 'Rapsodia');
  // Un nombre en la casilla equivocada igual se encuentra.
  const wrong = await (await post({ artist: 'contramarea', here: true })).json();
  assert.strictEqual(wrong.title, 'Contramarea');
  // Lo que no existe no suena por casualidad.
  assert.strictEqual((await post({ q: 'pon matrix', here: true })).status, 404);
});

test('Alexa: retomar un FLAC sin copia lista empieza en el punto exacto (MP3 en vivo)', async () => {
  const song = (await (await fetch(`${vbase}/api/voice/search?q=rapsodia`, { headers: bearer })).json()).results[0];
  const link = await (await fetch(`${vbase}/api/voice/link/${song.id}?offset=95000`, { headers: bearer })).json();
  assert.match(link.url, /&stereo=1&alexa=1&live=1&t=95$/);
  assert.strictEqual(link.offset, 0);
  const mp3 = (await (await fetch(`${vbase}/api/voice/search?q=contramarea`, { headers: bearer })).json()).results[0];
  const l2 = await (await fetch(`${vbase}/api/voice/link/${mp3.id}?offset=95000`, { headers: bearer })).json();
  assert.strictEqual(l2.offset, 95000, 'el MP3 se adelanta normal');
  const retry = await (await fetch(`${vbase}/api/voice/link/${mp3.id}r?offset=1000&retry=1`, { headers: bearer })).json();
  assert.match(retry.url, /&live=1&t=1$/);
});

test('Alexa: historial de lo que oyó y modelo con los nombres de la biblioteca (solo admin)', async () => {
  await fetch(`${vbase}/api/voice/log`, { method: 'POST', headers: bearer, body: JSON.stringify({ event: 'fallo', heard: 'x', error: 'MEDIA_ERROR' }) });
  const hist = await (await fetch(`${base}/api/admin/voz`, { headers: basic })).json();
  assert.ok(hist.some((x) => x.event === 'fallo'));
  assert.ok(hist.some((x) => x.heard === 'pon música de malpais en orden'));
  assert.strictEqual((await fetch(`${vbase}/api/admin/voz`, { headers: basic })).status, 404, 'no desde internet');
  const model = await (await fetch(`${base}/api/admin/alexa-modelo?idioma=es-MX`, { headers: basic })).json();
  const types = Object.fromEntries(model.interactionModel.languageModel.types.map((t) => [t.name, t.values.map((v) => v.name.value)]));
  assert.ok(types.ARTISTA.includes('Malpais'));
  assert.ok(types.CANCION.includes('Contramarea'));
  assert.ok(types.DISPOSITIVO.length);
});

// ---------- Skill de Alexa dentro del servidor (POST /alexa) ----------
const { verify, certUrlOk } = require('../src/alexa-endpoint');

test('Alexa en el servidor: solo acepta pedidos firmados por Amazon y recientes', async () => {
  assert.ok(certUrlOk('https://s3.amazonaws.com/echo.api/echo-api-cert-12.pem'));
  assert.ok(certUrlOk('https://s3.amazonaws.com:443/echo.api/../echo.api/echo-api-cert-12.pem'));
  assert.ok(!certUrlOk('http://s3.amazonaws.com/echo.api/echo-api-cert-12.pem'));
  assert.ok(!certUrlOk('https://notamazon.com/echo.api/echo-api-cert-12.pem'));
  assert.ok(!certUrlOk('https://s3.amazonaws.com/EcHo.aPi/echo-api-cert-12.pem'));
  assert.ok(!certUrlOk('https://s3.amazonaws.com:563/echo.api/echo-api-cert-12.pem'));

  const { privateKey, publicKey } = require('crypto').generateKeyPairSync('rsa', { modulusLength: 2048 });
  const now = new Date();
  const raw = Buffer.from(JSON.stringify({ request: { type: 'LaunchRequest', timestamp: now.toISOString() } }));
  const sign = (buf) => require('crypto').createSign('RSA-SHA256').update(buf).sign(privateKey, 'base64');
  const req = (sig) => ({ headers: { signaturecertchainurl: 'https://s3.amazonaws.com/echo.api/echo-api-cert-12.pem', 'signature-256': sig } });
  const opts = { now, getLeaf: async () => ({ publicKey }) };
  assert.strictEqual((await verify(req(sign(raw)), raw, opts)).request.type, 'LaunchRequest');
  await assert.rejects(verify(req(sign(raw)), Buffer.from(raw.toString().replace('Launch', 'Lunch')), opts), /firma/);
  await assert.rejects(verify(req(sign(raw)), raw, { ...opts, now: new Date(now.getTime() + 200000) }), /vencido/);
  await assert.rejects(verify({ headers: {} }, raw, opts), /sin firma/);

  // Sin firma de Amazon, el servidor no hace nada (ni por internet ni en casa).
  for (const b of [vbase, base]) {
    const r = await fetch(`${b}/alexa`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: raw });
    assert.strictEqual(r.status, 400, b);
  }
});
