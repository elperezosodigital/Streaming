// Inteligencia artificial con el server de verdad: buscador de frases, búsqueda por significado, «Más como esto»,
// «Lo que pasó antes», reparto al pausar, ajustar subtítulos (desde el reproductor y desde un reporte), la
// pantalla ⚙ Inteligencia artificial, canciones parecidas por sonido y playlists por descripción, y qué se puede
// pedir por el puerto público (solo lo de música).
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let hasFfmpeg = true;
try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); } catch { hasFfmpeg = false; }

let root; let server; let base; let pub; let token;
const BURSTS = [[4, 6.5], [9, 10], [13.5, 17], [21, 22.2], [25, 29], [33.5, 34.5], [38, 41.5], [46, 47], [50, 54]];
const fmt = (x) => { const ms = Math.round(x * 1000); return `00:00:${String(Math.floor(ms / 1000)).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`; };
function put(rel, content = 'x') {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}
const api = async (p, { method = 'GET', body, port } = {}) => {
  const r = await fetch(`${port ? `http://127.0.0.1:${port}` : base}${p}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* texto */ }
  return { status: r.status, json, text };
};

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ticovibes-ia-'));
  const movie = path.join(root, 'Peliculas', 'Wall-E (2008)', 'Wall-E (2008).mp4');
  fs.mkdirSync(path.dirname(movie), { recursive: true });
  if (hasFfmpeg) {
    const expr = `0.6*sin(2*PI*700*t)*(${BURSTS.map(([a, b]) => `between(t,${a},${b})`).join('+')})+0.003*sin(2*PI*90*t)`;
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:s=64x48:r=5:d=58', '-f', 'lavfi', '-i', `aevalsrc=exprs='${expr}':s=16000:d=58`,
      '-shortest', '-c:v', 'mpeg4', '-c:a', 'aac', movie]);
  } else fs.writeFileSync(movie, 'x');
  // Subtítulo que va 2 s antes que la voz.
  put('Peliculas/Wall-E (2008)/Wall-E (2008).es.srt', BURSTS.map(([a, b], i) => `${i + 1}\n${fmt(a - 2)} --> ${fmt(b - 2)}\n${i === 3 ? 'Eva, ¿quieres ver mi colección?' : `Línea ${i + 1}`}\n`).join('\n'));
  put('Peliculas/Rambo (1982)/Rambo (1982).mp4');
  put('Peliculas/Rambo (1982)/movie.nfo', '<movie><title>Rambo</title><plot>Un soldado veterano de la guerra pelea solo en el bosque.</plot><genre>Acción</genre><genre>Bélica</genre></movie>');
  put('Peliculas/Wall-E (2008)/movie.nfo', '<movie><title>Wall-E</title><plot>Un pequeño robot se enamora en un planeta vacío.</plot><genre>Animación</genre></movie>');
  put('Series/Lost (2004)/Season 01/Lost S01E01.mkv');
  put('Series/Lost (2004)/Season 01/Lost S01E02.mkv');
  put('Series/Lost (2004)/Season 01/Lost S01E03.mkv');
  put('Musica/Artista/Disco/01 Uno.mp3', '0123456789');
  put('Musica/Artista/Disco/02 Dos.mp3', '0123456789');
  const port = 19000 + Math.floor(Math.random() * 900);
  const pport = port + 1000;
  base = `http://127.0.0.1:${port}`;
  pub = pport;
  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), PUBLIC_PORT: String(pport), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD: '', DATA_DIR: path.join(root, 'data'),
      MOVIE_DIRS: path.join(root, 'Peliculas'), SHOW_DIRS: path.join(root, 'Series'), MUSIC_DIRS: path.join(root, 'Musica'),
      TMDB_API_KEY: '', WHISPER_PATH: path.join(root, 'no-hay-whisper'), RADIO: 'false', TV: 'false', VIGILAR: 'false', LISTAS_URL: '' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let out = '';
  await new Promise((resolve) => server.stdout.on('data', (d) => { out += d; if (out.includes('listo') && out.includes('Puerto público')) resolve(); }));
  token = (await (await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Admin', pin: '123456' }) })).json()).token;
  // Esperar a que el escaneo termine y el índice de frases tenga la película.
  for (let i = 0; i < 100; i++) {
    const r = await api('/api/frases?q=coleccion');
    if (r.json && r.json.results.length) break;
    await new Promise((res) => setTimeout(res, 100));
  }
});

after(async () => {
  if (server.exitCode === null) { const e = new Promise((r) => server.once('exit', r)); server.kill(); await e; }
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const lib = async () => (await api('/api/library')).json;

test('frases: busca la línea y da el minuto', async () => {
  const r = await api('/api/frases?q=quieres ver mi coleccion');
  assert.equal(r.status, 200);
  assert.equal(r.json.results[0].title, 'Wall-E');
  assert.equal(r.json.results[0].line, 'Eva, ¿quieres ver mi colección?');
  assert.equal(r.json.results[0].t, 19);
  assert.equal((await api('/api/frases?q=coleccion', { port: pub })).status, 404, 'por internet no hay video');
});

test('significado y «Más como esto» sin IA', async () => {
  const r = await api(`/api/significado?q=${encodeURIComponent('la del robot que se enamora')}`);
  assert.equal(r.json.mode, 'palabras');
  assert.equal(r.json.ia, false);
  assert.equal(r.json.results[0].title, 'Wall-E');
  const rambo = (await lib()).items.find((i) => i.title === 'Rambo');
  const sim = await api(`/api/parecidos/${rambo.id}`);
  assert.equal(sim.status, 200);
  assert.ok(Array.isArray(sim.json.results));
  assert.equal((await api('/api/parecidos/0123456789ab')).status, 404);
});

test('lo que pasó antes y reparto (sin TMDB: los nombres que haya)', async () => {
  const eps = (await lib()).items.filter((i) => i.showId).sort((a, b) => a.episode - b.episode);
  const r = await api(`/api/antes/${eps[2].id}`);
  assert.deepEqual(r.json.episodes.map((e) => e.code), ['T1:E1', 'T1:E2']);
  assert.equal((await api(`/api/antes/${eps[0].id}`)).json.first, true);
  const movie = (await lib()).items.find((i) => i.title === 'Wall-E');
  assert.equal((await api(`/api/antes/${movie.id}`)).status, 404);
  const c = await api(`/api/reparto/${movie.id}`);
  assert.deepEqual(c.json, { cast: [], source: 'local' });
  assert.equal((await api('/api/reparto/foto/p0123456789abcdef')).status, 404);
});

test('ajustar subtítulos desde el reproductor y desde un reporte', { skip: !hasFfmpeg && 'sin ffmpeg' }, async () => {
  const movie = (await lib()).items.find((i) => i.title === 'Wall-E');
  const start = await api(`/api/subs/${movie.id}/0/ajustar`, { method: 'POST' });
  assert.equal(start.status, 200);
  assert.ok(['esperando', 'trabajando', 'listo'].includes(start.json.state));
  let info;
  for (let i = 0; i < 200; i++) {
    info = (await api(`/api/subs/${movie.id}/0/ajustar`)).json;
    if (info.state === 'listo' || info.state === 'error') break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(info.state, 'listo', JSON.stringify(info));
  assert.ok(Math.abs(info.offset - 2) < 0.1, `corrimiento ${info.offset}`);
  const vtt = (await api(`/api/subs/${movie.id}/0`)).text;
  assert.match(vtt, /00:00:0[34]\.\d+ --> 00:00:0[67]\.\d+\nLínea 1/, vtt.slice(0, 200));
  // El buscador de frases también usa el minuto ajustado.
  assert.equal((await api('/api/frases?q=quieres ver mi coleccion')).json.results[0].t, 21);
  assert.equal((await api(`/api/subs/${movie.id}/0/ajustar`, { method: 'DELETE' })).json.state, 'nada');
  assert.match((await api(`/api/subs/${movie.id}/0`)).text, /00:00:02\.000 --> 00:00:04\.500/);
  assert.equal((await api(`/api/subs/${movie.id}/7/ajustar`, { method: 'POST' })).status, 404);
  // Reporte de subtítulos -> «Ajustar automáticamente» del administrador.
  const rep = await api('/api/reportes', { method: 'POST', body: { itemId: movie.id, kind: 'subtitulos', note: 'van adelantados' } });
  assert.ok(rep.status === 200 || rep.status === 201, JSON.stringify(rep.json));
  const adj = await api(`/api/admin/reportes/${rep.json.id}/ajustar`, { method: 'POST' });
  assert.equal(adj.status, 200);
  assert.equal(adj.json.tracks.length, 1);
  assert.deepEqual(adj.json.labels, ['Español']);
});

test('⚙ Inteligencia artificial: estado, guardar sin mostrar claves y generar subtítulos de un video', async () => {
  let r = await api('/api/admin/ia');
  assert.equal(r.status, 200);
  assert.equal(r.json.subgen.whisper.ready, false);
  assert.equal(r.json.settings.embedReady, false);
  r = await api('/api/admin/ia', { method: 'PUT', body: { chatUrl: 'http://127.0.0.1:9', chatModel: 'llama3.2', chatKey: 'muy-secreta', subgen: { from: 2, to: 5, lang: 'es' } } });
  assert.equal(r.status, 200);
  assert.equal(r.json.settings.chatKey, true);
  assert.equal(r.json.subgen.from, 2);
  assert.ok(!JSON.stringify((await api('/api/admin/ia')).json).includes('muy-secreta'));
  assert.equal((await api('/api/admin/ia', { method: 'PUT', body: { embedUrl: 'nada' } })).status, 400);
  const probe = await api('/api/admin/ia/probar', { method: 'POST', body: { which: 'chat' } });
  assert.equal(probe.json.ok, false);
  const movie = (await lib()).items.find((i) => i.title === 'Rambo');
  const g = await api(`/api/admin/subs-ia/${movie.id}`, { method: 'POST' });
  assert.equal(g.status, 200);
  assert.equal(g.json.urgent, 1);
  const st = await api('/api/ia');
  assert.equal(st.json.chat, true);
  assert.equal(st.json.frases, true);
});

test('música: parecidas por sonido, radio, camino y playlist por descripción (también por internet)', async () => {
  const songs = (await lib()).items.filter((i) => i.kind === 'audio');
  const [a, b] = songs;
  let r = await api(`/api/sonido/parecidas/${a.id}`, { port: pub });
  assert.equal(r.status, 200);
  assert.ok(['etiquetas', 'sonido'].includes(r.json.mode));
  r = await api(`/api/sonido/radio/${a.id}`, { port: pub });
  assert.equal(r.json.songs[0].id, a.id);
  r = await api(`/api/sonido/camino?de=${a.id}&a=${b.id}&n=5`, { port: pub });
  assert.equal(r.status, 200);
  assert.equal(r.json.songs[0].id, a.id);
  assert.equal(r.json.songs.at(-1).id, b.id);
  assert.equal((await api('/api/sonido/camino?de=x&a=y')).status, 404);
  // El modelo de lenguaje configurado no existe: se arma sin IA (o dice que no encontró nada).
  r = await api('/api/me/playlist-ia', { method: 'POST', body: { text: 'algo de artista para la casa' }, port: pub });
  assert.ok([200, 404].includes(r.status), JSON.stringify(r.json));
  r = await api('/api/me/playlist-ia', { method: 'POST', body: { text: 'disco', save: true } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.ok(r.json.playlistId);
  assert.ok(r.json.songs.every((s) => s.why));
  const pls = (await api('/api/me/playlists')).json.playlists;
  assert.ok(pls.some((p) => p.id === r.json.playlistId));
  assert.equal((await api('/api/admin/ia', { port: pub })).status, 404);
});
