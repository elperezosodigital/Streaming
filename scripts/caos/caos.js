// Pruebas de caos: intenta romper el servidor de muchas maneras distintas y anota qué pasó.
// No toca nada real: arma una biblioteca de mentira en una carpeta temporal y arranca ahí un servidor propio.
//
//   node scripts/caos/caos.js            (prueba el código de esta carpeta)
//   node scripts/caos/caos.js --json f   (además guarda el resultado en f)
//   SRC=/otra/copia node scripts/caos/caos.js   (prueba otra copia del código, p. ej. la versión anterior)
'use strict';

const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const http = require('node:http');
const path = require('node:path');

const SRC = path.resolve(process.env.SRC || path.join(__dirname, '..', '..'));
const PORT = 21000 + Math.floor(Math.random() * 2000);
const PUB = PORT + 1;
const base = `http://127.0.0.1:${PORT}`;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ticovibes-caos-'));
const dataDir = path.join(root, 'data');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
let server = null;
let log = '';
let admin = '';
let caidas = 0;

function put(rel, content = 'x') {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

function hasFfmpeg() { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } }
const FFMPEG = hasFfmpeg();

function buildLibrary() {
  const movie = path.join(root, 'Peliculas/Prueba (2020)/Prueba (2020).mp4');
  fs.mkdirSync(path.dirname(movie), { recursive: true });
  if (FFMPEG) {
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=24:duration=8', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=8',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-movflags', '+faststart', '-y', movie]);
  } else fs.writeFileSync(movie, Buffer.alloc(200000, 7));
  put('Peliculas/Grande (2021)/Grande (2021).mp4', Buffer.alloc(40 * 1024 * 1024, 3));
  put('Peliculas/Borrar (2019)/Borrar (2019).mp4', Buffer.alloc(5000, 1));
  put('Peliculas/Vacia (2018)/Vacia (2018).mp4', '');
  put('Peliculas/Rota (2017)/Rota (2017).mkv', Buffer.from(Array.from({ length: 50000 }, (_, i) => (i * 7919) % 251)));
  for (let e = 1; e <= 3; e++) put(`Series/Lost (2004)/Season 01/Lost S01E0${e}.mp4`, Buffer.alloc(3000, e));
  for (let c = 1; c <= 5; c++) put(`Musica/Artista/Album/0${c} Cancion ${c}.mp3`, Buffer.alloc(4000, c));
  // Nombres difíciles: signos que se confunden con una dirección web, emoji, tildes «descompuestas» (como las copia un Mac).
  put('Musica/Raros/AC#DC 100% ¿Qué?/01 Canción #1 50% & más?.mp3', Buffer.alloc(4000, 9));
  put('Musica/Raros/Emoji 🎵/01 Pura vida 🇨🇷.mp3', Buffer.alloc(4000, 9));
  put(`Musica/Raros/${'Mun\u0303eca'}/01 ${'Cancio\u0301n'}.mp3`, Buffer.alloc(4000, 9));
  put(`Musica/Raros/Largo/01 ${'a'.repeat(200)}.mp3`, Buffer.alloc(4000, 9));
  // Una carpeta que se apunta a sí misma (enlace en bucle).
  try { fs.symlinkSync(path.join(root, 'Musica'), path.join(root, 'Musica/Raros/bucle')); } catch {}
}

function start(extraEnv = {}) {
  log = '';
  server = spawn(process.execPath, [path.join(SRC, 'src', 'server.js')], {
    cwd: SRC,
    env: { ...process.env, PORT: String(PORT), PUBLIC_PORT: String(PUB), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD: '',
      DATA_DIR: dataDir, MOVIE_DIRS: path.join(root, 'Peliculas'), SHOW_DIRS: path.join(root, 'Series'), MUSIC_DIRS: path.join(root, 'Musica'),
      RADIO: '0', TV: '0', LISTAS_URL: '', ...(FFMPEG ? {} : { FFMPEG_PATH: '/nonexistent/ffmpeg', FFPROBE_PATH: '/nonexistent/ffprobe' }), ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const s = server;
  s.stdout.on('data', (d) => { log += d; });
  s.stderr.on('data', (d) => { log += d; });
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`el servidor no arrancó en 60 s:\n${log.slice(-2000)}`)), 60000);
    const check = () => { if (log.includes('TicoVibes listo')) { clearTimeout(t); s.stdout.off('data', check); resolve(); } };
    s.stdout.on('data', check);
    s.once('exit', () => { clearTimeout(t); reject(new Error(`el servidor se cerró al arrancar:\n${log.slice(-2000)}`)); });
  });
}
function alive() { return server && server.exitCode === null && server.signalCode === null; }
async function stop(signal = 'SIGTERM') {
  if (!alive()) return;
  const gone = new Promise((r) => server.once('exit', r));
  server.kill(signal);
  await Promise.race([gone, sleep(8000)]);
  if (alive()) { server.kill('SIGKILL'); await gone; }
}
async function ping() {
  try { const r = await fetch(`${base}/api/ping`, { signal: AbortSignal.timeout(4000) }); return r.status === 200; } catch { return false; }
}
function fds() { try { return fs.readdirSync(`/proc/${server.pid}/fd`).length; } catch { return null; } }

const H = (token = admin, extra = {}) => ({ Authorization: `Bearer ${token}`, ...extra });
const J = (method, body, token = admin, extra = {}) => ({ method, headers: H(token, { 'Content-Type': 'application/json', ...extra }), body: typeof body === 'string' ? body : JSON.stringify(body) });
async function f(url, opts = {}, ms = 8000) {
  try {
    const r = await fetch(url.startsWith('http') ? url : base + url, { ...opts, signal: AbortSignal.timeout(ms) });
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch {}
    return { status: r.status, text, json, headers: r.headers };
  } catch (e) { return { status: 0, error: e.name === 'TimeoutError' ? `sin respuesta en ${ms / 1000} s` : (e.cause && e.cause.code) || e.message, text: '' }; }
}
// Pedido «crudo», sin que Node arregle nada: para mandar cosas que un navegador nunca mandaría.
function raw(payload, { port = PORT, ms = 4000, end = false } = {}) {
  return new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1');
    let data = '';
    const done = () => { s.destroy(); resolve(data); };
    s.setTimeout(ms, done);
    s.on('data', (d) => { data += d; });
    s.on('close', () => resolve(data));
    s.on('error', () => resolve(data));
    s.on('connect', () => { s.write(payload); if (end) s.end(); });
  });
}
const statusOf = (rawText) => Number((/^HTTP\/1\.[01] (\d{3})/.exec(rawText) || [])[1] || 0);

async function library() { return (await f('/api/library', { headers: H() }, 20000)).json || { items: [], shows: [] }; }

// Cada prueba devuelve { ok, detalle }. Si el servidor se cae, se anota y se vuelve a levantar.
async function prueba(nombre, esperado, fn) {
  const n = results.length + 1;
  let r;
  try { r = await fn(); } catch (e) { r = { ok: false, detalle: `la prueba falló: ${e.message}` }; }
  let cayo = false;
  if (!r.reinicio && !(alive() && await ping())) {
    cayo = true; caidas++;
    const err = (log.match(/(?:Error|TypeError|RangeError)[^\n]*\n(?:\s+at [^\n]*\n?){0,3}/g) || []).pop() || log.slice(-300);
    r = { ok: false, detalle: `EL SERVIDOR SE CAYÓ. ${r.detalle || ''} Último error: ${err.trim().split('\n').slice(0, 2).join(' | ')}` };
    await stop('SIGKILL');
    await start();
  }
  const row = { n, prueba: nombre, esperado, ok: !!r.ok, cayo, detalle: r.detalle || '' };
  results.push(row);
  console.log(`${String(n).padStart(2)}. ${row.ok ? 'BIEN ' : 'FALLA'}  ${nombre}\n      ${row.detalle}`);
}

async function main() {
  buildLibrary();
  await start();
  const setup = await f('/api/setup', J('POST', { name: 'Admin', pin: '123456' }, ''));
  admin = setup.json.token;
  const nu = await f('/api/admin/users', J('POST', { name: 'Ana', pin: '4321' }));
  const anaId = nu.json && (nu.json.id || (nu.json.user && nu.json.user.id));
  const ana = (await f('/api/login', J('POST', { userId: anaId, name: 'Ana', pin: '4321' }, ''))).json.token;
  let lib = await library();
  const byTitle = (t) => lib.items.find((i) => i.title === t);
  const movie = byTitle('Prueba'); const grande = byTitle('Grande'); const borrar = byTitle('Borrar'); const vacia = byTitle('Vacia'); const rota = byTitle('Rota');
  const song = lib.items.find((i) => i.kind === 'audio');

  // ---------- A. Pedidos mal hechos ----------
  await prueba('Cookie con signos % inválidos', 'contesta 401, no un error interno', async () => {
    const r = await f('/api/me', { headers: { Cookie: 'tv_session=%E0%A4%A; otra=%' } });
    return { ok: r.status === 401, detalle: `contestó ${r.status}` };
  });
  await prueba('Direcciones con % inválido o caracteres nulos', 'contesta 400 o 404, nunca 500', async () => {
    const out = [];
    for (const p of ['/%', '/art/%E0%A4%A', '/app.js%00.png', '/tele/%00', '/stream/%ZZ', '/api/info/%00%00']) {
      out.push(statusOf(await raw(`GET ${p} HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${admin}\r\nConnection: close\r\n\r\n`)));
    }
    return { ok: out.every((s) => s >= 400 && s < 500), detalle: `contestó ${out.join(', ')}` };
  });
  await prueba('Cuerpo JSON gigante (5 MB) en /api/login', 'lo rechaza rápido en vez de quedarse esperando', async () => {
    const t = Date.now();
    const r = await f('/api/login', J('POST', JSON.stringify({ name: 'x', pin: 'a'.repeat(5 * 1024 * 1024) }), ''), 6000);
    return { ok: r.status === 413 || r.status === 400 || (r.status === 0 && !/sin respuesta/.test(r.error)), detalle: r.status ? `contestó ${r.status} en ${Date.now() - t} ms` : `${r.error} (${Date.now() - t} ms)` };
  });
  await prueba('Cuerpo JSON gigante en una ruta con sesión (guardar avance)', 'lo rechaza rápido y el pedido no queda colgado', async () => {
    const t = Date.now();
    const r = await f(`/api/progress/${movie.id}`, J('POST', JSON.stringify({ t: 1, basura: 'b'.repeat(3 * 1024 * 1024) })), 6000);
    return { ok: r.status >= 400 && r.status < 500, detalle: r.status ? `contestó ${r.status} en ${Date.now() - t} ms` : `${r.error}` };
  });
  await prueba('JSON roto en el cuerpo', 'contesta 4xx con mensaje, no 500', async () => {
    const a = await f('/api/login', J('POST', '{"name": "Admin", "pin": ', ''));
    const b = await f(`/api/progress/${movie.id}`, J('POST', '[[[['));
    return { ok: a.status >= 400 && a.status < 500 && b.status < 500, detalle: `login ${a.status}, avance ${b.status}` };
  });
  await prueba('Salirse de la carpeta pública (../)', 'nunca entrega archivos de fuera de public/', async () => {
    const out = [];
    for (const p of ['/../package.json', '/..%2f..%2fpackage.json', '/%2e%2e/%2e%2e/package.json', '/tele/..%5c..%5cpackage.json', '/skins/../../src/server.js', '//etc/passwd', '/..%252f..%252fpackage.json']) {
      const t = await raw(`GET ${p} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`);
      out.push(/"name": "ticovibes"|createServer|root:x:/.test(t) ? 'FUGA' : statusOf(t));
    }
    return { ok: !out.includes('FUGA') && out.every((s) => s !== 500), detalle: `contestó ${out.join(', ')}` };
  });
  await prueba('Rangos de bytes absurdos al pedir un video', 'contesta 206 o 416, nunca se cae', async () => {
    const out = [];
    for (const range of ['bytes=5-1', 'bytes=99999999999-', 'bytes=0-0,5-9', 'bytes=-0', 'bytes=abc', 'bytes=-99999999', 'bytes=0-99999999999', 'pasos=0-1', 'bytes=1e3-']) {
      out.push((await f(`/stream/${movie.id}`, { headers: H(admin, { Range: range }) })).status);
    }
    return { ok: out.every((s) => s === 206 || s === 416 || s === 200), detalle: `contestó ${out.join(', ')}` };
  });
  await prueba('Encabezados enormes y basura en vez de HTTP', 'los rechaza y sigue atendiendo', async () => {
    const a = statusOf(await raw(`GET /api/me?token=${'t'.repeat(200000)} HTTP/1.1\r\nHost: x\r\n\r\n`));
    const b = statusOf(await raw('ESTO NO ES HTTP\r\n\r\n'));
    const c = statusOf(await raw(`GET / HTTP/1.1\r\nHost: x\r\nX-Basura: ${'z'.repeat(100000)}\r\n\r\n`));
    const d = statusOf(await raw('GET /api/ping HTTP/1.0\r\n\r\n'));
    return { ok: a >= 400 && b >= 400 && c >= 400 && d === 200, detalle: `dirección gigante ${a}, basura ${b}, encabezado gigante ${c}, HTTP/1.0 sin Host ${d}` };
  });
  await prueba('Métodos raros (TRACE, PROPFIND, DELETE a la raíz)', 'contesta 4xx', async () => {
    const out = [];
    for (const m of ['TRACE', 'PROPFIND', 'DELETE', 'PATCH', 'OPTIONS']) out.push(statusOf(await raw(`${m} / HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${admin}\r\nConnection: close\r\n\r\n`)));
    return { ok: out.every((s) => s >= 200 && s < 500 && s !== 200 || s === 204), detalle: `contestó ${out.join(', ')}` };
  });
  await prueba('Avance con valores basura (NaN, negativos, infinito, texto)', 'no guarda basura y /api/progress sigue sirviendo', async () => {
    const st = [];
    for (const body of [{ t: 'NaN', duration: -5 }, { t: 1e308, duration: 1e308 }, { t: -100, duration: 10 }, { t: { a: 1 }, duration: [] }, { t: null }, { t: 5, duration: 9000, updatedAt: 9e18 }, { t: 6, duration: 9000, updatedAt: -1 }]) {
      st.push((await f(`/api/progress/${movie.id}`, J('POST', body))).status);
    }
    const p = await f('/api/progress', { headers: H() });
    const mine = p.json && p.json[movie.id];
    // Un reloj adelantado (fecha en el futuro) no debe dejar el avance «congelado»: el último guardado gana.
    const sane = !!mine && mine.t === 6 && (mine.updatedAt || 0) <= Date.now() + 60000;
    return { ok: p.status === 200 && sane && st.every((s) => s < 500), detalle: `guardar contestó ${st.join(', ')}; quedó ${JSON.stringify(mine)}` };
  });
  await prueba('Volverse administrador con campos escondidos (__proto__, admin: true)', 'una persona normal sigue sin ser administradora', async () => {
    await f('/api/me', J('PUT', '{"__proto__": {"admin": true}, "admin": true, "constructor": {"prototype": {"admin": true}}, "theme": "ola"}', ana));
    const me = await f('/api/me', { headers: H(ana) });
    const adm = await f('/api/admin/users', { headers: H(ana) });
    return { ok: adm.status === 403 && !(me.json && (me.json.admin || me.json.isAdmin)), detalle: `/api/admin/users contestó ${adm.status}; admin=${me.json && (me.json.admin || me.json.isAdmin || false)}` };
  });
  await prueba('40 rutas privadas sin sesión', 'todas contestan 401 (o 404), ninguna entrega datos', async () => {
    const rutas = ['/api/library', '/api/progress', '/api/me', '/api/admin/users', '/api/libraries', '/api/fs', '/api/explore', `/stream/${movie.id}`, `/art/${movie.id}`,
      `/api/info/${movie.id}`, `/hls/${movie.id}/720/index.m3u8`, `/download/${movie.id}`, '/api/requests', '/api/me/music', '/api/admin/recursos', '/api/admin/respaldos',
      '/api/remote/events', '/api/me/sesiones', '/api/admin/control', '/api/jam', '/api/charts/apple', '/api/me/playlists', `/api/subs/${movie.id}/0`, '/api/admin/letras',
      '/api/duplicados', '/api/admin/limpieza', '/api/me/seguridad', '/api/admin/settings', '/api/settings', '/api/admin/discos', '/api/maintenance', '/api/rescan',
      '/api/admin/music/refresh', '/api/me/amigos', '/api/friends', '/api/admin/aparatos', '/api/fotos', '/api/audiolibros', '/api/podcasts', '/api/me/ratings'];
    const bad = [];
    for (const r of rutas) { const x = await f(r); if (![401, 403, 404, 405].includes(x.status)) bad.push(`${r}=${x.status}`); }
    return { ok: !bad.length, detalle: bad.length ? `abiertas: ${bad.join(', ')}` : `${rutas.length} rutas, todas cerradas` };
  });
  await prueba('Persona normal pidiendo cosas de administrador', 'todas contestan 403', async () => {
    const out = [];
    for (const [m, r] of [['GET', '/api/admin/users'], ['POST', '/api/rescan'], ['GET', '/api/fs?path=/'], ['POST', '/api/libraries'], ['GET', '/api/admin/respaldos'], ['POST', '/api/admin/users'], ['GET', '/api/admin/control']]) {
      out.push((await f(r, m === 'GET' ? { headers: H(ana) } : J(m, {}, ana))).status);
    }
    return { ok: out.every((s) => s === 403 || s === 404), detalle: `contestó ${out.join(', ')}` };
  });
  await prueba('Adivinar el PIN a la fuerza (25 intentos seguidos)', 'bloquea el perfil y ni el PIN correcto entra mientras dura', async () => {
    const tmp = await f('/api/admin/users', J('POST', { name: 'Victima', pin: '9999' }));
    const id = tmp.json && (tmp.json.id || (tmp.json.user && tmp.json.user.id));
    const st = [];
    for (let i = 0; i < 25; i++) st.push((await f('/api/login', J('POST', { userId: id, pin: String(1000 + i) }, '', { 'X-Forwarded-For': `10.9.${i}.1` }), 10000)).status);
    const good = await f('/api/login', J('POST', { userId: id, pin: '9999' }, '', { 'X-Forwarded-For': '10.8.8.8' }));
    return { ok: st.includes(429) && good.status === 429, detalle: `bloqueó tras ${st.indexOf(429)} intentos; con el PIN correcto durante el bloqueo contestó ${good.status}` };
  });
  await prueba('Video por trozos (HLS) con calidad y trozos que no existen', 'contesta 4xx/5xx con mensaje, nunca se cae', async () => {
    const out = [];
    for (const p of [`/hls/${movie.id}/9999/index.m3u8`, `/hls/${movie.id}/720/seg-1.ts`, `/hls/${movie.id}/720/seg999999999.ts`, `/hls/${movie.id}/720/..%2f..%2fx.ts`, `/hls/${rota.id}/720/index.m3u8`, `/hls/${vacia.id}/720/index.m3u8`, `/hls/${movie.id}/720/segNaN.ts`]) {
      out.push((await f(p, { headers: H() }, 20000)).status);
    }
    return { ok: out.every((s) => s > 0), detalle: `contestó ${out.join(', ')}` };
  });

  // ---------- B. Archivos y discos ----------
  await prueba('Archivo borrado después de escanear', 'el video contesta 404 y lo demás sigue', async () => {
    fs.rmSync(path.join(root, 'Peliculas/Borrar (2019)'), { recursive: true });
    const r = await f(`/stream/${borrar.id}`, { headers: H() });
    const art = await f(`/art/${borrar.id}`, { headers: H() });
    return { ok: r.status === 404 && art.status < 500, detalle: `video ${r.status}, portada ${art.status}` };
  });
  await prueba('Archivo que desaparece a media reproducción', 'se corta esa reproducción, el servidor sigue', async () => {
    const res = await new Promise((resolve) => {
      const rq = http.get(`${base}/stream/${grande.id}`, { headers: H() }, (rs) => {
        let n = 0;
        rs.once('data', () => {
          rs.pause();
          const file = path.join(root, 'Peliculas/Grande (2021)/Grande (2021).mp4');
          fs.truncateSync(file, 1000);
          fs.rmSync(file);
          setTimeout(() => rs.resume(), 300);
        });
        rs.on('data', (c) => { n += c.length; });
        rs.on('end', () => resolve(`recibió ${n} bytes y terminó`));
        rs.on('error', () => resolve(`recibió ${n} bytes y se cortó`));
        rs.on('close', () => resolve(`recibió ${n} bytes y se cerró`));
      });
      rq.on('error', (e) => resolve(`error ${e.code}`));
      setTimeout(() => { rq.destroy(); resolve('sin terminar en 8 s (cortado por la prueba)'); }, 8000);
    });
    return { ok: !/sin terminar/.test(res), detalle: res };
  });
  await prueba('Archivo de 0 bytes', 'contesta sin caerse (vacío o 416)', async () => {
    const a = await f(`/stream/${vacia.id}?direct=1`, { headers: H() });
    const b = await f(`/stream/${vacia.id}?direct=1`, { headers: H(admin, { Range: 'bytes=0-' }) });
    return { ok: a.status > 0 && a.status < 500 && (b.status === 416 || b.status === 200 || b.status === 206), detalle: `completo ${a.status}, con rango ${b.status}` };
  });
  await prueba('Video dañado (bytes al azar con nombre .mkv)', 'da error claro al convertir, no se cae', async () => {
    const a = await f(`/stream/${rota.id}?q=720`, { headers: H() }, 20000);
    const b = await f(`/api/info/${rota.id}`, { headers: H() }, 20000);
    return { ok: a.status > 0 && b.status > 0 && b.status < 500, detalle: `convertir ${a.status}${a.status === 200 ? ` (${a.text.length} bytes)` : ''}, información ${b.status}` };
  });
  await prueba('Nombres difíciles (# % ? emoji, tildes de Mac, 200 letras)', 'se escanean y se pueden reproducir', async () => {
    const raros = lib.items.filter((i) => /Pura vida|#1|aaaa/.test(i.title || '') || /Mun.?eca/.test(`${i.folder} ${i.album} ${i.artist}`));
    const st = [];
    for (const it of raros) st.push((await f(`/stream/${it.id}`, { headers: H(admin, { Range: 'bytes=0-99' }) })).status);
    return { ok: raros.length >= 4 && st.every((s) => s === 206), detalle: `${raros.length} de 4 canciones encontradas; reproducir contestó ${st.join(', ')}` };
  });
  await prueba('Carpeta que se apunta a sí misma (enlace en bucle)', 'el escaneo termina y no repite canciones sin fin', async () => {
    const songs = lib.items.filter((i) => i.kind === 'audio').length;
    return { ok: songs >= 9 && songs <= 40, detalle: `${songs} canciones en la biblioteca (hay 9 archivos reales)` };
  });
  await prueba('El disco de una biblioteca se desconecta y vuelve', 'al volver, el avance y lo agregado siguen ahí', async () => {
    await f(`/api/progress/${lib.items.find((i) => i.showId).id}`, J('POST', { t: 100, duration: 10000 }));
    const epId = lib.items.find((i) => i.showId).id;
    fs.renameSync(path.join(root, 'Series'), path.join(root, 'Series-desconectado'));
    const r1 = await f('/api/rescan', J('POST', {}), 30000);
    const sin = (await library()).items.filter((i) => i.showId).length;
    fs.renameSync(path.join(root, 'Series-desconectado'), path.join(root, 'Series'));
    await f('/api/rescan', J('POST', {}), 30000);
    lib = await library();
    const con = lib.items.filter((i) => i.showId).length;
    const pr = (await f('/api/progress', { headers: H() })).json || {};
    return { ok: con === 3 && pr[epId] && pr[epId].t === 100, detalle: `escaneo sin disco contestó ${r1.status} y dejó ${sin} episodios; al volver hay ${con} y el avance ${pr[epId] ? `sigue (${pr[epId].t} s)` : 'SE PERDIÓ'}` };
  });
  await prueba('Cinco escaneos pedidos a la vez', 'no se duplican ni se pierden títulos', async () => {
    const before = lib.items.length;
    const st = await Promise.all(Array.from({ length: 5 }, () => f('/api/rescan', J('POST', {}), 30000)));
    await sleep(500);
    const after = (await library()).items.length;
    return { ok: after === before, detalle: `contestaron ${st.map((s) => s.status).join(', ')}; títulos antes ${before}, después ${after}` };
  });
  await prueba('No se puede escribir en la carpeta de datos (antivirus o disco lleno)', 'avisa en el registro y sigue funcionando', async () => {
    // Un antivirus que bloquea el archivo temporal, o el disco lleno: aquí se imita poniendo una carpeta donde va el archivo.
    const tmp = path.join(dataDir, 'progress.json.tmp');
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(tmp, { recursive: true });
    await f(`/api/progress/${movie.id}`, J('POST', { t: 42, duration: 10000 }));
    await sleep(2500);
    const up = alive() && await ping();
    fs.rmSync(tmp, { recursive: true, force: true });
    if (!up) return { ok: false, detalle: 'al no poder guardar el avance' };
    await f(`/api/progress/${movie.id}`, J('POST', { t: 43, duration: 10000 }));
    await sleep(1800);
    let saved = false;
    try { saved = JSON.stringify(JSON.parse(fs.readFileSync(path.join(dataDir, 'progress.json'), 'utf8'))).includes('"t":43'); } catch {}
    return { ok: saved, detalle: saved ? 'siguió funcionando y guardó en cuanto pudo' : 'siguió arriba pero no volvió a guardar' };
  });
  await prueba('Subir una foto de perfil más pesada que el límite (8 MB)', 'la rechaza con 413 y no la guarda', async () => {
    const r = await f('/api/me/avatar', { method: 'PUT', headers: H(admin, { 'Content-Type': 'image/jpeg' }), body: Buffer.alloc(8 * 1024 * 1024, 0xff) }, 15000);
    return { ok: r.status === 413 || r.status === 400 || r.status === 0, detalle: r.status ? `contestó ${r.status}` : `cortó la conexión (${r.error})` };
  });

  // ---------- C. Mucha gente a la vez ----------
  await prueba('300 pedidos de la biblioteca a la vez', 'contesta todos y el servidor no se congela para los demás', async () => {
    const t = Date.now();
    let worst = 0;
    const pings = (async () => { for (let i = 0; i < 12; i++) { const s = Date.now(); await ping(); worst = Math.max(worst, Date.now() - s); await sleep(50); } })();
    const rs = await Promise.all(Array.from({ length: 300 }, () => f('/api/library', { headers: H(admin, { 'Accept-Encoding': 'gzip' }) }, 60000)));
    await pings;
    const okN = rs.filter((r) => r.status === 200).length;
    return { ok: okN === 300 && worst < 1500, detalle: `${okN} de 300 contestados en ${Date.now() - t} ms; mientras tanto un pedido sencillo tardó hasta ${worst} ms` };
  });
  await prueba('Consultas de catálogo concurrentes y cursores incompatibles', 'páginas acotadas; cambios de filtro no reutilizan cursor', async () => {
    const first = await f('/api/library?view=movies&limit=1', { headers: H() });
    if (first.status !== 200 || !first.json?.page || first.json.rows.length !== 1) return {ok:false, detalle:'primera página inválida'};
    const snapshot = encodeURIComponent(first.json.page.snapshot);
    const invalid = await f('/api/library?view=music&limit=1&snapshot=' + snapshot, { headers: H() });
    const requests = await Promise.all(Array.from({length: 60}, (_, i) =>
      f('/api/library?view=music&limit=2&q=' + (i % 2 ? 'cancion' : ''), { headers: H() })));
    const valid = requests.filter(x => x.status === 200 && x.json?.rows?.length <= 2 && x.json?.page).length;
    return { ok: invalid.status === 409 && valid === requests.length, detalle: `${valid}/${requests.length} páginas válidas; cursor incompatible HTTP ${invalid.status}` };
  });
  await prueba('Inicio y grupos de audio acotados', 'no entrega biblioteca íntegra y conserva el ámbito del cursor', async () => {
    const home = await f('/api/library?view=home&boot=1', { headers: H() });
    const albums = await f('/api/library?view=albums&limit=1', { headers: H() });
    if (home.status !== 200 || !home.json?.context || home.json.items || home.json.movies?.length > 24 ||
        home.json.shows?.length > 24 || home.json.albums?.length > 24 || albums.status !== 200 || !albums.json?.page)
      return { ok: false, detalle: 'inicio o grupos de audio inválidos' };
    const mismatch = await f('/api/library?view=artists&limit=1&snapshot=' + encodeURIComponent(albums.json.page.snapshot), { headers: H() });
    return { ok: mismatch.status === 409, detalle: `Inicio acotado; cursor de álbum en artistas HTTP ${mismatch.status}` };
  });
  await prueba('200 personas que cortan la conexión a media respuesta', 'no quedan archivos ni conexiones abiertas de más', async () => {
    const before = fds();
    await Promise.all(Array.from({ length: 200 }, (_, i) => new Promise((resolve) => {
      const rq = http.get(`${base}${i % 2 ? `/stream/${movie.id}` : '/api/library'}`, { headers: H() }, (rs) => { rs.once('data', () => { rq.destroy(); resolve(); }); rs.on('error', () => resolve()); });
      rq.on('error', () => resolve());
      setTimeout(() => { rq.destroy(); resolve(); }, 5000);
    })));
    await sleep(1500);
    const after = fds();
    return { ok: before === null || after - before < 20, detalle: `archivos y conexiones abiertos: antes ${before}, después ${after}` };
  });
  await prueba('300 conexiones «en vivo» (control remoto) abiertas y abandonadas', 'se liberan al cerrarse', async () => {
    const before = fds();
    const socks = [];
    for (let i = 0; i < 300; i++) {
      const s = net.connect(PORT, '127.0.0.1');
      s.on('error', () => {});
      s.write(`GET /api/remote/events?aparato=caos${i}&nombre=Caos HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${admin}\r\n\r\n`);
      socks.push(s);
    }
    await sleep(1500);
    const during = fds();
    const up = await ping();
    for (const s of socks) s.destroy();
    await sleep(1500);
    const after = fds();
    return { ok: up && (before === null || after - before < 20), detalle: `abiertos: antes ${before}, con las 300 ${during}, después ${after}; ${up ? 'siguió atendiendo' : 'DEJÓ de atender'}` };
  });
  await prueba('200 conexiones lentas que nunca terminan su pedido (slowloris)', 'las demás personas siguen entrando', async () => {
    const socks = [];
    for (let i = 0; i < 200; i++) { const s = net.connect(PORT, '127.0.0.1'); s.on('error', () => {}); s.write('GET /api/library HTTP/1.1\r\nHost: x\r\nX-Lento: '); socks.push(s); }
    await sleep(800);
    const t = Date.now();
    const up = await ping();
    const ms = Date.now() - t;
    for (const s of socks) s.destroy();
    return { ok: up && ms < 1000, detalle: up ? `un pedido normal tardó ${ms} ms con las 200 colgadas` : 'dejó de atender' };
  });
  await prueba('Cuerpo que promete 5 KB y manda 10 bytes', 'no deja el pedido colgado para siempre', async () => {
    const t = Date.now();
    const txt = await raw(`POST /api/progress/${movie.id} HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${admin}\r\nContent-Type: application/json\r\nContent-Length: 5000\r\n\r\n{"t": 1, `, { ms: 40000, end: false });
    const ms = Date.now() - t;
    return { ok: ms < 35000, detalle: ms < 35000 ? `cerró el pedido a los ${Math.round(ms / 1000)} s (${statusOf(txt) || 'sin respuesta'})` : 'seguía colgado a los 40 s' };
  });
  await prueba('Video y administración por el puerto de internet (Cloudflare)', 'todo contesta 404: por internet solo música', async () => {
    const out = [];
    for (const r of [`/stream/${movie.id}`, `/hls/${movie.id}/720/index.m3u8`, `/download/${movie.id}`, '/api/admin/users', '/api/fs', '/api/libraries', '/api/rescan', '/api/admin/respaldos']) {
      out.push((await f(`http://127.0.0.1:${PUB}${r}`, { headers: H() })).status);
    }
    const musica = await f(`http://127.0.0.1:${PUB}/stream/${song.id}`, { headers: H(admin, { Range: 'bytes=0-9' }) });
    return { ok: out.every((s) => s === 404 || s === 403) && musica.status === 206, detalle: `video y administración ${out.join(', ')}; música ${musica.status}` };
  });

  // ---------- D. Apagones y archivos de datos dañados ----------
  await prueba('Corte de luz (kill -9) 1,5 s después de guardar un avance', 'al volver, el avance está', async () => {
    await f(`/api/progress/${movie.id}`, J('POST', { t: 77, duration: 10000 }));
    await sleep(1500);
    await stop('SIGKILL');
    await start();
    const pr = (await f('/api/progress', { headers: H() })).json || {};
    return { ok: !!pr[movie.id] && pr[movie.id].t === 77, reinicio: false, detalle: pr[movie.id] ? `avance ${pr[movie.id].t} s tras el corte` : `SE PERDIÓ (contestó ${JSON.stringify(pr).slice(0, 80)})` };
  });
  await prueba('Apagar el servidor a medio escaneo', 'cierra bien y los archivos de datos quedan sanos', async () => {
    f('/api/rescan', J('POST', {}), 3000);
    await sleep(30);
    await stop('SIGTERM');
    const bad = [];
    for (const name of fs.readdirSync(dataDir)) {
      if (!name.endsWith('.json')) continue;
      try { JSON.parse(fs.readFileSync(path.join(dataDir, name), 'utf8')); } catch { bad.push(name); }
    }
    await start();
    return { ok: !bad.length && await ping(), detalle: bad.length ? `dañados: ${bad.join(', ')}` : 'todos los archivos de datos se leen bien y volvió a arrancar' };
  });
  await prueba('users.json dañado (corte a media escritura)', 'recupera las cuentas; NO queda abierto para que cualquiera se haga administrador', async () => {
    await stop('SIGTERM');
    const file = path.join(dataDir, 'users.json');
    const good = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, good.slice(0, Math.floor(good.length / 2)));
    await start();
    const s = await f('/api/setup');
    const me = await f('/api/me', { headers: H() });
    const intruso = await f('/api/setup', J('POST', { name: 'Intruso', pin: '000000' }, ''));
    const abierto = intruso.status === 200 && intruso.json && intruso.json.token;
    if (abierto || me.status !== 200) { await stop('SIGKILL'); fs.writeFileSync(file, good); await start(); }
    return { ok: !abierto && me.status === 200, detalle: abierto ? 'PERDIÓ todas las cuentas y dejó que un desconocido creara un administrador nuevo' : `cuentas recuperadas (needsSetup=${s.json && s.json.needsSetup}); la sesión del administrador ${me.status === 200 ? 'sigue sirviendo' : `contestó ${me.status}`}` };
  });
  await prueba('progress.json dañado', 'recupera el avance desde la copia anterior', async () => {
    await f(`/api/progress/${movie.id}`, J('POST', { t: 55, duration: 10000 }));
    await sleep(1300);
    await f(`/api/progress/${movie.id}`, J('POST', { t: 56, duration: 10000 }));
    await sleep(1300);
    await stop('SIGTERM');
    const file = path.join(dataDir, 'progress.json');
    fs.writeFileSync(file, '{"u:');
    await start();
    const pr = (await f('/api/progress', { headers: H() })).json || {};
    return { ok: !!pr[movie.id], detalle: pr[movie.id] ? `avance recuperado (${pr[movie.id].t} s)` : 'SE PERDIÓ el avance de todos' };
  });
  await prueba('Sesiones dañadas y archivos de datos vacíos (0 bytes)', 'arranca igual', async () => {
    await stop('SIGTERM');
    const touched = [];
    for (const name of fs.readdirSync(dataDir)) {
      if (!name.endsWith('.json') || ['users.json', 'progress.json', 'sessions.json'].includes(name)) continue;
      fs.writeFileSync(path.join(dataDir, name), ''); touched.push(name);
    }
    let ok = true; let err = '';
    try { await start(); } catch (e) { ok = false; err = e.message.split('\n').slice(0, 3).join(' | '); await start().catch(() => {}); }
    return { ok: ok && await ping(), reinicio: true, detalle: ok ? `${touched.length} archivos vaciados y arrancó bien` : `NO ARRANCÓ: ${err}` };
  });

  await stop();
  const bien = results.filter((r) => r.ok).length;
  console.log(`\n${bien} de ${results.length} pruebas bien; el servidor se cayó ${caidas} veces.`);
  const out = process.argv.indexOf('--json');
  if (out > 0) fs.writeFileSync(process.argv[out + 1], JSON.stringify({ src: SRC, ffmpeg: FFMPEG, bien, total: results.length, caidas, results }, null, 2));
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  process.exit(0);
}

main().catch(async (e) => { console.error(e); await stop('SIGKILL'); process.exit(1); });
