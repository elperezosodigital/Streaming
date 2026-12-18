// Servidor real: hora, mis aparatos (órdenes por la conexión en vivo), grupos, autoplay DJ,
// Adivina la canción con su fragmento en MP3, letras palabra por palabra y Last.fm (solo admin).
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn, spawnSync } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
let root; let server; let base; let port;

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-musica-b-'));
  const dir = path.join(root, 'Musica', 'Artista', 'Disco');
  fs.mkdirSync(dir, { recursive: true });
  for (let i = 1; i <= 6; i++) {
    const file = path.join(dir, `0${i} Tema ${i}.mp3`);
    if (hasFfmpeg) spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `sine=frequency=${200 + i * 50}:duration=40`, '-c:a', 'libmp3lame', '-b:a', '64k', file]);
    else fs.writeFileSync(file, Buffer.alloc(2048, i));
  }
  fs.writeFileSync(path.join(dir, '01 Tema 1.lrc'), '[00:01.00]Pura vida mae\n[00:05.00]qué rico el café\n');
  port = 4900 + Math.floor(Math.random() * 300);
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD: '', DATA_DIR: path.join(root, 'data'),
      MUSIC_DIRS: path.join(root, 'Musica'), RADIO: '0', TV: '0', VIGILAR: '0', LISTAS_URL: '', LRCLIB_URL: 'http://127.0.0.1:9' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve) => server.stdout.on('data', (d) => { if (String(d).includes('listo')) resolve(); }));
});

after(async () => {
  server.kill();
  await new Promise((r) => server.once('exit', r));
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const call = async (method, p, { token, body } = {}) => {
  const h = { 'Content-Type': 'application/json' };
  if (token) h.Authorization = `Bearer ${token}`;
  const r = await fetch(base + p, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  const buf = Buffer.from(await r.arrayBuffer());
  let data = buf;
  try { data = JSON.parse(buf.toString()); } catch { /* binario */ }
  return { status: r.status, data, type: r.headers.get('content-type') };
};

// Conexión en vivo como la de un reproductor: junta los mensajes.
function listen(p, token) {
  const msgs = [];
  let req;
  const ready = new Promise((resolve) => {
    req = http.get(`${base}${p}`, { headers: { Authorization: `Bearer ${token}` } }, (res) => {
      let buf = '';
      res.on('data', (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) { const chunk = buf.slice(0, i); buf = buf.slice(i + 2); const m = /^data: (.*)$/m.exec(chunk); if (m) msgs.push(JSON.parse(m[1])); }
        if (msgs.length) resolve();
      });
    });
  });
  return { msgs, ready, close: () => req.destroy() };
}
const until = async (fn) => { for (let i = 0; i < 50 && !fn(); i++) await new Promise((r) => setTimeout(r, 40)); };

test('servidor: aparatos, grupos, DJ, adivina, letras y Last.fm', async () => {
  const admin = (await call('POST', '/api/setup', { body: { name: 'Admin', pin: '246810' } })).data.token;
  await call('POST', '/api/admin/users', { token: admin, body: { name: 'Ana', pin: '1234' } });
  const ana = (await call('POST', '/api/login', { body: { name: 'Ana', pin: '1234' } })).data.token;
  const lib = (await call('GET', '/api/library', { token: ana })).data.items.filter((i) => i.kind === 'audio');
  assert.equal(lib.length, 6);
  const ids = lib.map((i) => i.id);

  // Hora del server (para la medición de ida y vuelta).
  const h = await call('GET', '/api/hora', { token: ana });
  assert.ok(Math.abs(h.data.t - Date.now()) < 5000);

  // Mis aparatos: la compu tiene la conexión abierta (sin nombre para Siri) y el celular reporta lo que suena.
  const compu = listen('/api/remote/events?aparato=compu-ana-1&nombre=Compu&tipo=web', ana);
  await compu.ready;
  assert.equal(compu.msgs[0].aparato, 'compu-ana-1');
  await call('POST', '/api/aparatos/estado', { token: ana, body: { id: 'celu-ana-1', name: 'Celular', kind: 'android', state: { id: ids[0], position: 12, playing: true, queue: ids } } });
  const list = (await call('GET', '/api/aparatos?yo=celu-ana-1', { token: ana })).data;
  assert.deepEqual(list.devices.map((d) => d.name).sort(), ['Celular', 'Compu']);
  assert.equal((await call('GET', '/api/aparatos', { token: admin })).data.devices.length, 0, 'cada quien ve solo los suyos');
  // Desde el celular se controla la compu: la orden llega por la conexión.
  assert.equal((await call('POST', '/api/aparatos/compu-ana-1/orden', { token: ana, body: { action: 'volume', v: 0.5 } })).status, 200);
  await until(() => compu.msgs.some((m) => m.action === 'volume'));
  assert.equal(compu.msgs.find((m) => m.action === 'volume').v, 0.5);
  assert.equal((await call('POST', '/api/aparatos/compu-ana-1/orden', { token: admin, body: { action: 'pause' } })).status, 404);
  // Pasar la música del celular a la compu.
  assert.equal((await call('POST', '/api/aparatos/pasar', { token: ana, body: { from: 'celu-ana-1', to: 'compu-ana-1' } })).status, 200);
  await until(() => compu.msgs.some((m) => m.action === 'play'));
  const play = compu.msgs.find((m) => m.action === 'play');
  assert.equal(play.id, ids[0]);
  assert.equal(play.queue.length, 6);
  assert.deepEqual((await call('POST', '/api/aparatos/estado', { token: ana, body: { id: 'celu-ana-1' } })).data.orders.map((o) => o.action), ['stop']);

  // Grupo de varios cuartos.
  const g = (await call('POST', '/api/grupos', { token: ana, body: { name: 'Casa', members: ['compu-ana-1', 'celu-ana-1'] } })).data;
  assert.equal((await call('PUT', '/api/aparatos/celu-ana-1/retraso', { token: ana, body: { ms: 150 } })).data.delayMs, 150);
  const gv = (await call('POST', `/api/grupos/${g.id}/orden`, { token: ana, body: { action: 'load', queue: ids, index: 2 } })).data;
  assert.equal(gv.current, ids[2]);
  assert.ok(gv.anchor.at > h.data.t);
  await until(() => compu.msgs.some((m) => m.action === 'grupo' && m.group && m.group.current === ids[2]));
  assert.equal((await call('GET', `/api/grupos/${g.id}`, { token: admin })).status, 404);
  compu.close();

  // Autoplay en modo DJ: trae el cruce de cada paso.
  const ap = (await call('GET', `/api/me/autoplay?seed=${ids[0]}&dj=1&size=4`, { token: ana })).data;
  assert.ok(Array.isArray(ap.songs) && Array.isArray(ap.mix));
  assert.equal(ap.mix.length, ap.songs.length);
  if (ap.mix.length) assert.ok(ap.mix[0].seconds >= 2 && ap.mix[0].seconds <= 12);

  // Letra con tiempo por palabra (estimado: el .lrc no lo trae).
  const ly = (await call('GET', `/api/lyrics/${lib.find((i) => /Tema 1/.test(i.title) || /01/.test(i.title)).id}`, { token: ana })).data;
  assert.equal(ly.found, true);
  assert.equal(ly.wordsFrom, 'estimado');
  assert.deepEqual(ly.synced[0].words.map((w) => w.w), ['Pura', 'vida', 'mae']);

  // Adivina la canción: la tele crea, Ana se une, empieza y suena el fragmento.
  const game = (await call('POST', '/api/adivina', { token: admin, body: { modo: 'grupo', rondas: 3 } })).data;
  assert.match(game.code, /^\d{4}$/);
  assert.equal((await call('POST', `/api/adivina/${game.code}/unirse`, { token: ana })).data.players.length, 1, 'la tele no juega');
  assert.equal((await call('POST', `/api/adivina/${game.code}/empezar`, { token: ana })).status, 403);
  const started = (await call('POST', `/api/adivina/${game.code}/empezar`, { token: admin })).data;
  assert.equal(started.phase, 'sonando');
  assert.equal(started.song, null);
  const clip = await call('GET', started.clip, { token: ana });
  if (hasFfmpeg) { assert.equal(clip.type, 'audio/mpeg'); assert.ok(clip.data.length > 1000, 'trae audio'); }
  assert.equal((await call('GET', `/api/adivina/${game.code}/fragmento/1`, { token: ana })).status, 404, 'no se adelanta');
  const ans = (await call('POST', `/api/adivina/${game.code}/responder`, { token: ana, body: { ronda: 0, opcion: 1 } })).data;
  assert.ok(ans.mine);

  // Last.fm: la clave solo la pone el admin; cada persona ve su estado.
  assert.equal((await call('PUT', '/api/admin/scrobble', { token: ana, body: { apiKey: 'x' } })).status, 403);
  assert.equal((await call('PUT', '/api/admin/scrobble', { token: admin, body: { apiKey: 'a'.repeat(32), secret: 'b'.repeat(32) } })).data.lastfm.configured, true);
  const st = (await call('GET', '/api/me/scrobble', { token: ana })).data;
  assert.equal(st.lastfm.available, true);
  assert.equal(st.lastfm.connected, false);
  assert.equal((await call('GET', '/api/admin/letras', { token: admin })).data.whisper, false);
});
