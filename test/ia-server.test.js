// Ideas 9 a 16 con el servidor de verdad: ajustes del administrador (sin mostrar claves), lo que ve cada app,
// el asistente con un proveedor de IA falso, perfil infantil, fuera de casa (puerto público) y la biblioteca de fotos.
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let server; let base; let pub; let root; let fake; let fakeUrl;
let chats = [];

before(async () => {
  // Proveedor de IA falso (compatible con OpenAI).
  fake = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      chats.push(body);
      const tool = body.messages.find((m) => m.role === 'tool');
      const msg = !tool && body.tools
        ? { role: 'assistant', content: '', tool_calls: [{ id: 't1', type: 'function', function: { name: 'buscar_biblioteca', arguments: '{"texto":"adultos"}' } }] }
        : { role: 'assistant', content: tool ? `Encontré: ${tool.content}` : 'Hasta aquí: todo bien.' };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: msg }] }));
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  fakeUrl = `http://127.0.0.1:${fake.address().port}`;

  root = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-ia-server-'));
  fs.mkdirSync(path.join(root, 'Peliculas'));
  fs.writeFileSync(path.join(root, 'Peliculas', 'Adultos (2020).mp4'), Buffer.alloc(4096, 1));
  fs.mkdirSync(path.join(root, 'Musica', 'Banda', 'Disco'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Musica', 'Banda', 'Disco', '01 Cancion.mp3'), Buffer.alloc(2048, 1));
  fs.mkdirSync(path.join(root, 'Fotos', 'Paseo'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Fotos', 'Paseo', 'foto.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const publicPort = port + 1;
  base = `http://127.0.0.1:${port}`;
  pub = `http://127.0.0.1:${publicPort}`;
  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), PUBLIC_PORT: String(publicPort), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD: '',
      DATA_DIR: path.join(root, 'data'), FFMPEG_PATH: '/nonexistent/ffmpeg', FFPROBE_PATH: '/nonexistent/ffprobe',
      MOVIE_DIRS: path.join(root, 'Peliculas'), MUSIC_DIRS: path.join(root, 'Musica'), VIGILAR: 'false', RADIO: 'false', TV: 'false', LISTAS_URL: '',
      IA_URL: '', IA_KEY: '', IA_MODEL: '' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve) => {
    let seen = '';
    server.stdout.on('data', (d) => { seen += d; if (seen.includes('TicoVibes listo') && seen.includes('Puerto público')) resolve(); });
  });
});
after(async () => {
  if (server.exitCode === null) { const exited = new Promise((r) => server.once('exit', r)); server.kill(); await exited; }
  fake.close();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const call = async (method, p, { token, body, at = base } = {}) => {
  const h = { 'Content-Type': 'application/json' };
  if (token) h.Authorization = `Bearer ${token}`;
  const r = await fetch(at + p, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let data = text;
  try { data = JSON.parse(text); } catch { /* binario */ }
  return { status: r.status, data };
};

test('servidor: IA apagada sin proveedor, ajustes del admin, asistente, perfil infantil, fuera de casa y fotos', async () => {
  const admin = (await call('POST', '/api/setup', { body: { name: 'Admin', pin: '246810' } })).data.token;
  await call('POST', '/api/admin/users', { token: admin, body: { name: 'Nene', pin: '1357', kids: 7 } });
  const nene = (await call('POST', '/api/login', { body: { name: 'Nene', pin: '1357' } })).data.token;
  const lib = (await call('GET', '/api/library', { token: admin })).data;
  const movie = lib.items.find((i) => i.kind === 'video');
  const song = lib.items.find((i) => i.kind === 'audio');
  assert.ok(movie && song);

  // Sin proveedor: todo apagado y la web dice qué falta.
  let f = (await call('GET', '/api/servicios-ia', { token: admin })).data;
  assert.equal(f.resumen, false);
  assert.equal(f.asistente, false);
  assert.equal(f.locutor, false);
  assert.equal((await call('POST', '/api/servicios-ia/asistente', { token: admin, body: { mensajes: [{ role: 'user', content: 'hola' }] } })).status, 409);
  assert.equal((await call('POST', '/api/servicios-ia/resumen', { token: admin, body: { id: movie.id, t: 60 } })).status, 409);
  const st = (await call('GET', '/api/admin/servicios-ia', { token: admin })).data;
  assert.ok(st.estado.resumen.falta);
  assert.equal((await call('GET', '/api/admin/servicios-ia', { token: nene })).status, 403, 'solo el admin');

  // El admin configura el proveedor: la clave nunca vuelve.
  const saved = await call('PUT', '/api/admin/servicios-ia', { token: admin, body: { proveedor: { url: fakeUrl, clave: 'clave-secreta', modelo: 'llama3.2:3b' } } });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.ajustes.proveedor.tieneClave, true);
  assert.doesNotMatch(JSON.stringify((await call('GET', '/api/admin/servicios-ia', { token: admin })).data), /clave-secreta/);
  assert.equal((await call('POST', '/api/admin/servicios-ia/probar', { token: admin, body: { que: 'proveedor' } })).data.ok, true);
  f = (await call('GET', '/api/servicios-ia', { token: admin })).data;
  assert.equal(f.asistente, true);
  assert.equal(f.resumen, true);
  assert.equal(f.locutor, false, 'falta la voz');

  // Asistente: el server ejecuta la herramienta y la IA recibe solo lo que encontró.
  chats = [];
  const a = await call('POST', '/api/servicios-ia/asistente', { token: admin, body: { mensajes: [{ role: 'user', content: 'busca adultos' }] } });
  assert.equal(a.status, 200);
  assert.match(a.data.respuesta, /Adultos/);
  assert.equal(a.data.fichas[0].id, movie.id);
  assert.equal(chats[0].model, 'llama3.2:3b');
  // Perfil infantil: la película sin clasificación no existe para el asistente ni para el video.
  const k = await call('POST', '/api/servicios-ia/asistente', { token: nene, body: { mensajes: [{ role: 'user', content: 'busca adultos' }] } });
  assert.doesNotMatch(k.data.respuesta, /Adultos/);
  assert.equal(k.data.fichas.length, 0);
  assert.equal((await call('GET', `/api/servicios-ia/video/${movie.id}`, { token: nene })).status, 404);
  assert.equal((await call('POST', '/api/servicios-ia/resumen', { token: nene, body: { id: movie.id, t: 60 } })).status, 404);

  // Video del admin: sin capítulos todavía (sin ffmpeg) y sin subtítulos no hay de dónde resumir.
  const v = (await call('GET', `/api/servicios-ia/video/${movie.id}`, { token: admin })).data;
  assert.deepEqual(v.capitulos, []);
  assert.equal(v.resumen, true);
  assert.equal(v.mejorada, false);
  assert.equal((await call('POST', '/api/servicios-ia/resumen', { token: admin, body: { id: movie.id, t: 60 } })).status, 422);
  assert.equal((await call('GET', `/stream/${movie.id}?v=mejorada`, { token: admin })).status, 404);

  // Locutor: se enciende por persona.
  assert.equal((await call('PUT', '/api/me/locutor', { token: admin, body: { on: true } })).data.on, true);
  assert.equal((await call('POST', '/api/servicios-ia/locutor', { token: admin, body: { ids: [song.id] } })).status, 409, 'sin voz no hay clips');

  // Fuera de casa (puerto público): asistente y locutor sí; video y fotos no.
  assert.equal((await call('GET', '/api/servicios-ia', { token: admin, at: pub })).data.resumen, false);
  assert.equal((await call('GET', '/api/me/locutor', { token: admin, at: pub })).status, 200);
  assert.equal((await call('GET', `/api/servicios-ia/video/${movie.id}`, { token: admin, at: pub })).status, 404);
  assert.equal((await call('GET', '/api/fotos', { token: admin, at: pub })).status, 404);
  assert.equal((await call('GET', '/api/admin/servicios-ia', { token: admin, at: pub })).status, 404);
  const ap = await call('POST', '/api/servicios-ia/asistente', { token: admin, at: pub, body: { mensajes: [{ role: 'user', content: 'busca adultos' }] } });
  assert.equal(ap.status, 200);
  assert.equal(ap.data.fichas.length, 0, 'fuera de casa no aparecen películas');

  // Biblioteca de fotos nueva.
  const made = await call('POST', '/api/libraries', { token: admin, body: { name: 'Fotos de la casa', type: 'photos', paths: [path.join(root, 'Fotos')] } });
  assert.ok(made.status < 300, JSON.stringify(made.data));
  await call('POST', '/api/rescan', { token: admin });
  let est;
  for (let i = 0; i < 50; i++) {
    est = (await call('GET', '/api/fotos/estado', { token: nene })).data;
    if (est.total) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(est.total, 1);
  assert.equal((await call('GET', '/api/servicios-ia', { token: nene })).data.fotos, true);
  const fl = (await call('GET', '/api/fotos', { token: nene })).data;
  assert.equal(fl.fotos[0].albumNombre, 'Paseo');
  assert.equal((await call('GET', '/api/fotos/albumes', { token: nene })).data.albumes[0].n, 1);
  const raw = await fetch(`${base}/foto/${fl.fotos[0].id}`, { headers: { Authorization: `Bearer ${nene}` } });
  assert.equal(raw.status, 200);
  assert.equal(raw.headers.get('content-type'), 'image/png');
  assert.equal((await call('GET', '/foto/0123456789abcdef', { token: nene })).status, 404);
  assert.equal((await call('GET', `/foto/${fl.fotos[0].id}`)).status, 401, 'sin sesión no');
});
