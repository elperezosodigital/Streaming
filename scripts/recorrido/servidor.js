// Servidor con biblioteca sintética para recorrer las apps en simuladores y emuladores (GitHub Actions).
//   node scripts/recorrido/servidor.js [puerto=8099]
// Levanta el servidor de esta copia y delante un proxy que anota cada pedido. Usuario «Recorrido», PIN 246810.
//   GET /__registro?borrar=1  devuelve (y borra) lo pedido: [{ms, fin, espera, method, path, status, bytes, tipo}] (espera: ms hasta la primera respuesta)
// Nada de esto toca una instalación real: todo vive en una carpeta temporal.
'use strict';
const { spawn } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
const { waitReady } = require('../../test/server-ready');
const port = Number(process.argv[2]) || 8099, inner = port + 1;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'recorrido-'));

function wav(seconds, rate = 8000) {
  const n = seconds * rate, b = Buffer.alloc(44 + n);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write('data', 36); b.writeUInt32LE(n, 40);
  for (let i = 0; i < n; i++) b[44 + i] = 128 + Math.round(40 * Math.sin(i * 2 * Math.PI * 440 / rate));
  return b;
}
const song = path.join(root, 'cancion.wav'), video = path.join(root, 'video.mp4');
fs.writeFileSync(song, wav(60)); fs.copyFileSync(path.join(__dirname, 'video.mp4'), video);
// Enlaces duros: miles de títulos reproducibles sin llenar el disco.
const put = (from, ...p) => { const f = path.join(root, 'lib', ...p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.linkSync(from, f); };
for (let a = 0; a < 1200; a++) for (let t = 1; t <= 10; t++) put(song, 'M', `Artista ${a % 300}`, `Album ${a}`, `${String(t).padStart(2, '0')} Tema ${a}-${t}.wav`);
for (let m = 0; m < 1500; m++) put(video, 'P', `Pelicula ${m} (${1990 + m % 35})`, `Pelicula ${m} (${1990 + m % 35}).mp4`);
for (let s = 0; s < 150; s++) for (let e = 1; e <= 20; e++) put(video, 'S', `Serie ${s}`, 'Season 01', `Serie ${s} S01E${String(e).padStart(2, '0')}.mp4`);

(async () => {
  const child = spawn(process.execPath, ['-r', path.join(__dirname, 'pausas.js'), path.join(__dirname, '..', '..', 'src', 'server.js')], { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, PAUSAS: 'servidor', PORT: String(inner), HOST: '127.0.0.1',
    CONFIG: '/nonexistent', PASSWORD: '', DATA_DIR: path.join(root, 'data'), MUSIC_DIRS: root + '/lib/M', MOVIE_DIRS: root + '/lib/P', SHOW_DIRS: root + '/lib/S', VIGILAR: '0', LISTAS_URL: '', RADIO: '0', TV: '0' } });
  const bye = () => { child.kill(); fs.rmSync(root, { recursive: true, force: true }); process.exit(0); };
  process.on('SIGTERM', bye); process.on('SIGINT', bye); child.once('exit', (c) => { console.error('El servidor terminó', c); process.exit(1); });
  await waitReady(child); child.stdout.resume();
  const call = async (p, body, token, method) => {
    const r = await fetch(`http://127.0.0.1:${inner}${p}`, { method: method || (body ? 'POST' : 'GET'), headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body && JSON.stringify(body) });
    if (!r.ok) throw Error(`${p}: ${r.status} ${await r.text()}`);
    return r.json();
  };
  const { token } = await call('/api/setup', { name: 'Recorrido', pin: '246810' });
  await call('/api/me/completar', { email: 'recorrido@example.com', pin: '246810' }, token);
  let lib;
  for (let i = 0; i < 200; i++) { lib = await call('/api/library', null, token); if (lib.items.length === 16500) break; await new Promise((r) => setTimeout(r, 500)); }
  if (lib.items.length !== 16500) throw Error('La biblioteca no terminó de entrar: ' + lib.items.length);
  const mine = lib.items.filter((x) => x.kind === 'audio' && /^Tema (7|8|9)-/.test(x.title)).map((x) => x.id);
  await call('/api/me/music', { add: mine }, token);
  await call('/api/me/playlists', { name: 'Lista de prueba', songs: mine.slice(0, 15) }, token);

  require('./pausas');
  let log = [];
  http.createServer((req, res) => {
    const t = Date.now();
    if (req.url.startsWith('/__registro')) { const out = JSON.stringify(log); if (req.url.includes('borrar=1')) log = []; return res.end(out); }
    let bytes = 0, status = 0, espera = null, tipo = '';
    const up = http.request({ host: '127.0.0.1', port: inner, method: req.method, path: req.url, headers: req.headers }, (r) => {
      status = r.statusCode; tipo = r.headers['content-type'] || ''; espera = Date.now() - t; res.writeHead(r.statusCode, r.headers);
      r.on('data', (d) => { bytes += d.length; }); r.pipe(res);
    });
    up.on('error', () => res.destroy());
    // También los que la app abandonó sin respuesta (status 0): son los que se vencen.
    res.once('close', () => { up.destroy(); log.push({ ms: t, fin: Date.now(), espera: espera ?? Date.now() - t, method: req.method, path: req.url.replace(/token=[^&]*/, 'token=…'), status, bytes, tipo }); }); req.pipe(up);
  }).listen(port, '0.0.0.0', () => console.log(`Recorrido listo en ${port}: ${lib.items.length} títulos, ${mine.length} canciones propias`));
})().catch((e) => { console.error(e); process.exit(1); });
