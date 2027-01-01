// Compara dos copias del servidor pedido por pedido: la misma ruta, con el mismo usuario y los mismos datos, tiene
// que contestar el mismo estado, tipo y forma de respuesta. Sirve para mover código de src/ sin cambiar lo que hace.
//   ANTES=/otra/copia node scripts/caos/comparar-rutas.js
'use strict';
const { spawn } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { waitReady, boundHomePort } = require('../../test/server-ready');
const ahora = path.join(__dirname, '..', '..'), antes = process.env.ANTES;
if (!antes) { console.error('Falta ANTES=<carpeta de la otra copia>'); process.exit(2); }

// Un camino que cumple la expresión: la primera opción de cada grupo, e ids de mentira del largo correcto.
function ejemplo(re) {
  let t = re.replace(/\\\//g, '/').replace(/\[a-f0-9\]\{(\d+)(?:,\d+)?\}/g, (_, n) => 'a'.repeat(Number(n))).replace(/\[[^\]]*\](?:\+|\{\d+(?:,\d+)?\})/g, '1').replace(/\\[wd](?:\+|\{\d+\})/g, '1111').replace(/\\\./g, '.');
  for (let i = 0; i < 6 && /\(/.test(t); i++) t = t.replace(/\((?:\?:)?([^()|]*)(?:\|[^()]*)?\)\??/g, '$1');
  return t;
}
// Las rutas salen del propio código (textos y expresiones), así también entran las que se agreguen después.
function rutas(dir) {
  const set = new Set();
  for (const f of fs.readdirSync(path.join(dir, 'src')).filter((x) => x === 'server.js' || x.startsWith('rutas-'))) {
    const code = fs.readFileSync(path.join(dir, 'src', f), 'utf8');
    for (const m of code.matchAll(/'(\/(?:api|apps|tv|tele|hls|art|stream|download)[\w/.-]*)'/g)) set.add(m[1]);
    for (const m of code.matchAll(/\/\^(\\\/[^\n]*?)\$\/\.exec/g)) set.add(ejemplo(m[1]));
  }
  // Las que escuchan para siempre, apagan la pausa o salen a internet no se comparan.
  return [...set].filter((p) => !/events|maintenance|ping|find|buscar|recursos|discos|respaldos\/ahora|refresh|logout|prueba|test|import|fs$|descargar/.test(p)).sort();
}
const limpiar = (t) => t.replace(/\b[a-f0-9]{12,}\b/g, '#').replace(/[A-Za-z0-9_-]{32,}/g, '#').replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '#').replace(/\d{6,}(\.\d+)?|\d+\.\d{3,}/g, '#').replace(/#\.\d+/g, '#')
  .replace(/(?:127\.0\.0\.1|localhost):\d+/g, '#').split(antes).join('#').split(ahora).join('#').replace(/\"files\":\[[^\]]*\]/g, '#').replace(/cmp-[A-Za-z0-9]{6}/g, '#').replace(/fiesta\/\d{4}/g, '#').replace(/"(?:code|codigo|uptime|ms|cpu|free|used|libre|usado|secret|challenge|msPerSong|qr)":("[^"]*"|[\d.]+)/g, '#');

function primeraDiferencia(x, y) {
  const a = limpiar(x.text), b = limpiar(y.text);
  let i = 0; while (i < a.length && a[i] === b[i]) i++;
  return { antes: [x.status, a.slice(Math.max(0, i - 40), i + 80)], ahora: [y.status, b.slice(Math.max(0, i - 40), i + 80)] };
}

async function arrancar(src, media) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cmp-'));
  const child = spawn(process.execPath, [path.join(src, 'src', 'server.js')], { stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, PORT: '0', HOST: '127.0.0.1',
    CONFIG: '/nonexistent', PASSWORD: '', DATA_DIR: path.join(root, 'data'), MUSIC_DIRS: path.join(media, 'M'), MOVIE_DIRS: path.join(media, 'P'), SHOW_DIRS: path.join(media, 'S'), VIGILAR: '0', LISTAS_URL: '', HWACCEL: 'none' } });
  const base = `http://127.0.0.1:${boundHomePort(await waitReady(child))}`;
  const ask = async (method, p, token, body) => {
    const r = await fetch(base + p, { method, redirect: 'manual', signal: AbortSignal.timeout(15000),
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, type: r.headers.get('content-type'), text: await r.text() };
  };
  const admin = JSON.parse((await ask('POST', '/api/setup', null, { name: 'Admin', pin: '246810' })).text).token;
  await ask('POST', '/api/admin/users', admin, { name: 'Ana', pin: '1234' });
  const ana = JSON.parse((await ask('POST', '/api/login', null, { name: 'Ana', pin: '1234' })).text).token;
  let ids = [];
  for (let i = 0; i < 60; i++) {
    const lib = JSON.parse((await ask('GET', '/api/library', admin)).text);
    ids = lib.items.map((x) => x.id);
    if (ids.length === 3 && !lib.tagStatus?.running) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  return { ask, tokens: { nadie: null, ana, admin }, ids, fin: () => { child.kill(); return new Promise((r) => child.once('exit', () => { fs.rmSync(root, { recursive: true, force: true }); r(); })); } };
}

if (process.argv.includes("--rutas")) { console.log(rutas(ahora).join("\n")); process.exit(); }
(async () => {
  const media = fs.mkdtempSync(path.join(os.tmpdir(), 'cmp-media-'));
  for (const [dir, name] of [['M/Artista/Disco', '01 Tema.mp3'], ['P/Peli (2001)', 'Peli (2001).mp4'], ['S/Serie/Season 01', 'Serie S01E01.mp4']]) {
    fs.mkdirSync(path.join(media, dir), { recursive: true }); fs.writeFileSync(path.join(media, dir, name), Buffer.alloc(4096, 7));
  }
  const [a, b] = await Promise.all([arrancar(antes, media), arrancar(ahora, media)]);
  const lista = new Set([...rutas(antes), ...rutas(ahora)]);
  for (const p of [...lista]) if (p.includes('a'.repeat(16))) for (const id of a.ids) lista.add(p.replace('a'.repeat(16), id));
  let hechos = 0; const malos = [];
  for (const method of ['GET', 'PUT', 'POST', 'DELETE']) for (const who of ['nadie', 'ana', 'admin']) for (const p of lista) {
    // Cerrar sesiones o borrar usuarios propios cortaría el resto de la comparación.
    if (method !== 'GET' && /sesiones|completar|setup|reset$|^\/api\/me$/.test(p)) continue;
    const body = method === 'GET' ? null : {};
    const [x, y] = await Promise.all([a, b].map((s) => s.ask(method, p, s.tokens[who], body).catch((e) => ({ status: 0, type: e.name, text: '' }))));
    hechos++;
    if (x.status !== y.status || x.type !== y.type || limpiar(x.text) !== limpiar(y.text)) malos.push({ method, who, p, ...primeraDiferencia(x, y) });
  }
  await Promise.all([a.fin(), b.fin()]);
  fs.rmSync(media, { recursive: true, force: true });
  console.log(JSON.stringify({ rutas: lista.size, pedidos: hechos, distintos: malos.length, detalle: malos.slice(0, 20) }, null, 1));
  process.exitCode = malos.length ? 1 : 0;
})();
