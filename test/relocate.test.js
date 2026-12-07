// "Cambiar ruta de un disco": al mover el disco a otra ruta (C:\SSD-Mac -> T:\), el progreso,
// los datos de internet, las carátulas y las versiones livianas pasan a los id nuevos.
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { idFor } = require('../src/library');
const { planRelocation, rebase, isUnder } = require('../src/relocate');

test('planRelocation cambia solo las carpetas dentro de la ruta vieja', () => {
  const libs = [
    { id: 'a', name: 'Películas', type: 'movies', paths: ['/discos/mac/Peliculas', '/discos/otro/Peliculas'] },
    { id: 'b', name: 'Series', type: 'shows', paths: ['/discos/mac/Series'] },
    { id: 'c', name: 'Música', type: 'music', paths: ['/discos/macintosh/Musica'] }, // no es "dentro" de /discos/mac
  ];
  const plan = planRelocation(libs, '/discos/mac', '/t');
  assert.deepStrictEqual(plan.libraries.map((l) => l.paths),
    [['/t/Peliculas', '/discos/otro/Peliculas'], ['/t/Series'], ['/discos/macintosh/Musica']]);
  assert.strictEqual(plan.pairs.length, 2);
  assert.strictEqual(plan.alreadyChanged, false);
  // Si ya se había cambiado a mano con "Editar", igual se puede recuperar el progreso.
  const again = planRelocation(plan.libraries, '/discos/mac', '/t');
  assert.strictEqual(again.alreadyChanged, true);
  assert.deepStrictEqual(again.pairs.map((p) => p.oldPath).sort(), ['/discos/mac/Peliculas', '/discos/mac/Series']);
  assert.ok(planRelocation(libs, '/nada', '/t').error);
  assert.ok(planRelocation(libs, '/t', '/t').error);
  assert.strictEqual(rebase('/discos/mac/Peliculas/X.mkv', '/discos/mac', '/t'), '/t/Peliculas/X.mkv');
  assert.ok(isUnder('/discos/mac', '/discos/mac') && !isUnder('/discos/macintosh', '/discos/mac'));
});

const PORT = 19080 + Math.floor(Math.random() * 1000);
const base = `http://127.0.0.1:${PORT}`;
let server;
let root;
let token;
const api = (u, opts = {}) => fetch(base + u, { ...opts, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(opts.headers || {}) } });

function put(rel, content = 'x') {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

const oldMovie = () => path.join(root, 'Viejo', 'Peliculas', 'Matrix (1999)', 'Matrix (1999).mp4');
const oldEp = () => path.join(root, 'Viejo', 'Series', 'Lost (2004)', 'Season 01', 'Lost S01E01.mkv');
const oldShowDir = () => path.join(root, 'Viejo', 'Series', 'Lost (2004)');

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ticovibes-reloc-'));
  put('Viejo/Peliculas/Matrix (1999)/Matrix (1999).mp4', Buffer.alloc(1000, 1));
  put('Viejo/Series/Lost (2004)/Season 01/Lost S01E01.mkv');
  put('Otro/Musica/Artista/Album/01 Cancion.mp3', '0123456789');
  // Datos guardados con las rutas viejas (como si se hubieran copiado de data\ del server anterior).
  const data = path.join(root, 'data');
  const movieId = idFor(oldMovie());
  const epId = idFor(oldEp());
  const showId = idFor(oldShowDir());
  fs.mkdirSync(path.join(data, 'art'), { recursive: true });
  fs.mkdirSync(path.join(data, 'optimized'), { recursive: true });
  fs.writeFileSync(path.join(data, 'art', `${epId}.jpg`), 'MINIATURA');
  fs.writeFileSync(path.join(data, 'optimized', `${movieId}-1080.mp4`), 'LIVIANA');
  fs.writeFileSync(path.join(data, 'optimized.json'), JSON.stringify({ [movieId]: { status: 'done', quality: '1080', progress: 1, size: 7 } }));
  fs.writeFileSync(path.join(data, 'online.json'), JSON.stringify({
    [`movie:${movieId}`]: { tmdbId: 603, title: 'Matrix', genres: ['Acción'], fetchedAt: Date.now() },
    [`show:${showId}`]: { tmdbId: 4607, name: 'Lost', fetchedAt: Date.now() },
  }));

  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD: '',
      DATA_DIR: data, FFMPEG_PATH: '/nonexistent/ffmpeg', FFPROBE_PATH: '/nonexistent/ffprobe',
      MOVIE_DIRS: path.join(root, 'Viejo', 'Peliculas'), SHOW_DIRS: path.join(root, 'Viejo', 'Series'),
      MUSIC_DIRS: path.join(root, 'Otro', 'Musica') },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve) => server.stdout.on('data', (d) => { if (String(d).includes('listo')) resolve(); }));
  const setup = await (await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Admin', pin: '123456' }) })).json();
  token = setup.token;
});

after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((r) => server.once('exit', r));
    server.kill();
    await exited;
  }
  fs.rmSync(root, { recursive: true, force: true });
});

async function waitScan() {
  for (let i = 0; i < 100; i++) {
    const lib = await (await api('/api/library')).json();
    const libs = await (await api('/api/libraries')).json();
    if (!lib.scanStatus.scanning && !(libs.relocation && libs.relocation.running) && lib.items.length) return { lib, libs };
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('no terminó');
}

test('cambiar la ruta conserva progreso, datos de internet, miniaturas y versiones livianas', async () => {
  let { lib } = await waitScan();
  const movieOld = idFor(oldMovie());
  const epOld = idFor(oldEp());
  assert.ok(lib.items.some((i) => i.id === movieOld));
  // Progreso del administrador con las rutas viejas.
  assert.strictEqual((await api(`/api/progress/${movieOld}`, { method: 'POST', body: JSON.stringify({ t: 600, duration: 7200 }) })).status, 200);
  assert.strictEqual((await api(`/api/progress/${epOld}`, { method: 'POST', body: JSON.stringify({ t: 120, duration: 2400 }) })).status, 200);

  // El disco "cambia de letra".
  fs.renameSync(path.join(root, 'Viejo'), path.join(root, 'Nuevo'));
  const bad = await api('/api/libraries/relocate', { method: 'POST', body: JSON.stringify({ from: path.join(root, 'Viejo'), to: path.join(root, 'NoExiste') }) });
  assert.strictEqual(bad.status, 400);
  const res = await api('/api/libraries/relocate', { method: 'POST', body: JSON.stringify({ from: path.join(root, 'Viejo'), to: path.join(root, 'Nuevo') }) });
  assert.strictEqual(res.status, 202);
  assert.strictEqual((await res.json()).folders, 2);

  await new Promise((r) => setTimeout(r, 200));
  const done = await waitScan();
  lib = done.lib;
  const r = done.libs.relocation;
  assert.ok(!r.error, r.error);
  assert.strictEqual(r.files, 2);
  assert.strictEqual(r.matched, 2);
  assert.strictEqual(r.progress, 2);
  assert.strictEqual(r.optimized, 1);

  const paths = done.libs.libraries.flatMap((l) => l.paths);
  assert.ok(paths.includes(path.join(root, 'Nuevo', 'Peliculas')));
  assert.ok(paths.includes(path.join(root, 'Otro', 'Musica')), 'la música, en otro disco, no cambia');

  const movieNew = idFor(path.join(root, 'Nuevo', 'Peliculas', 'Matrix (1999)', 'Matrix (1999).mp4'));
  const epNew = idFor(path.join(root, 'Nuevo', 'Series', 'Lost (2004)', 'Season 01', 'Lost S01E01.mkv'));
  const showNew = idFor(path.join(root, 'Nuevo', 'Series', 'Lost (2004)'));
  const movie = lib.items.find((i) => i.id === movieNew);
  assert.ok(movie, 'la película tiene el id nuevo');
  assert.deepStrictEqual(movie.genres, ['Acción'], 'los datos de internet siguen');
  assert.ok(lib.shows.some((s) => s.id === showNew));
  assert.ok(!('dir' in lib.shows[0]), 'la ruta de la serie no se manda al navegador');

  const progress = await (await api('/api/progress')).json();
  assert.strictEqual(progress[movieNew].t, 600);
  assert.strictEqual(progress[epNew].t, 120);
  assert.ok(!progress[movieOld] && !progress[epOld]);
  assert.strictEqual(lib.optimized[movieNew].status, 'done');

  const data = path.join(root, 'data');
  assert.strictEqual(fs.readFileSync(path.join(data, 'art', `${epNew}.jpg`), 'utf8'), 'MINIATURA');
  assert.strictEqual(fs.readFileSync(path.join(data, 'optimized', `${movieNew}-1080.mp4`), 'utf8'), 'LIVIANA');
  assert.ok(!fs.existsSync(path.join(data, 'optimized', `${movieOld}-1080.mp4`)));
  const online = JSON.parse(fs.readFileSync(path.join(data, 'online.json'), 'utf8'));
  assert.ok(online[`show:${showNew}`] && !online[`show:${idFor(oldShowDir())}`]);
});
