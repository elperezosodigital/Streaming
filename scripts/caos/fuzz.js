// Pedidos al azar: saca del código todas las rutas del servidor y les manda cuerpos y parámetros sin sentido
// (tipos equivocados, textos enormes, listas donde va un objeto) con sesión de administrador.
// Cuenta los errores internos (500), los pedidos que nunca contestan y las caídas del servidor.
//   node scripts/caos/fuzz.js [--json archivo]     SRC=/otra/copia para probar otra versión
'use strict';
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SRC = path.resolve(process.env.SRC || path.join(__dirname, '..', '..'));
const PORT = 23000 + Math.floor(Math.random() * 2000);
const base = `http://127.0.0.1:${PORT}`;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ticovibes-fuzz-'));
const put = (rel, c = 'x') => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, c); };
let server; let log = '';

function start() {
  log = '';
  server = spawn(process.execPath, [path.join(SRC, 'src', 'server.js')], { cwd: SRC, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD: '', DATA_DIR: path.join(root, 'data'),
      FFMPEG_PATH: '/nonexistent/ffmpeg', FFPROBE_PATH: '/nonexistent/ffprobe', LISTAS_URL: '', RADIO: '0', TV: '0',
      MOVIE_DIRS: path.join(root, 'Peliculas'), SHOW_DIRS: path.join(root, 'Series'), MUSIC_DIRS: path.join(root, 'Musica') } });
  server.stdout.on('data', (d) => { log += d; }); server.stderr.on('data', (d) => { log += d; });
  return new Promise((resolve, reject) => {
    const t = setInterval(() => { if (log.includes('TicoVibes listo')) { clearInterval(t); resolve(); } if (server.exitCode !== null) { clearInterval(t); reject(new Error(log.slice(-800))); } }, 50);
  });
}

// Rutas tal como están escritas en el código: p === '/api/x' y expresiones como /^\/api\/x\/([a-f0-9]{16})$/.
function routes(ids) {
  const out = new Set();
  for (const f of fs.readdirSync(path.join(SRC, 'src'))) {
    if (!f.endsWith('.js')) continue;
    const text = fs.readFileSync(path.join(SRC, 'src', f), 'utf8');
    for (const m of text.matchAll(/['"`](\/(?:api|stream|hls|art|download|trickplay|trailer|karaoke|escena|foto|s)\/[\w\-/.]*)['"`]/g)) out.add(m[1]);
    for (const m of text.matchAll(/\/\^((?:\\\/[^/\n]+?)+)\$?\/\.exec\(p\)/g)) {
      let r = m[1].replace(/\\\//g, '/').replace(/\(\?:([^)|]+)\|[^)]*\)/g, '$1');
      r = r.replace(/\(\[a-f0-9\]\{16\}\)/g, () => ids.item).replace(/\(\[a-f0-9\]\{12\}\)/g, () => ids.user)
        .replace(/\(\[[^\]]+\][+*]?(?:\{[\d,]+\})?\)/g, 'x1').replace(/\(\\d\+\)/g, '1').replace(/\(\\w\+\)/g, 'abc').replace(/\(\?:[^)]*\)\??/g, '').replace(/\\([.\-])/g, '$1');
      if (!/[\\()[\]{}?*+|^$]/.test(r)) out.add(r);
    }
  }
  return [...out].filter((r) => !/logout|setup|maintenance|apagar|reiniciar|restore|restaurar|rescan|relocate|actualizar|\/scan/.test(r));
}

const BODIES = ['{}', '[]', 'null', '5', '"texto"', '{"id":null,"ids":"x","name":{"a":1},"items":5,"t":"x","songs":{},"list":null}',
  '{"ids":[null,5,{},[]],"songs":[null,{}],"items":[null],"name":["a"],"id":["x"],"pin":{},"email":[],"q":{},"url":5,"code":[],"title":{"$gt":""}}',
  JSON.stringify({ name: 'n'.repeat(50000), q: 'q'.repeat(50000), text: '\u0000\uffff\ud800', id: '../../../etc/passwd', url: 'file:///etc/passwd', path: '/etc', ids: Array(5000).fill('a'.repeat(16)) }),
  '{"__proto__":{"x":1},"constructor":{"prototype":{"x":1}},"toString":1,"length":-1,"hasOwnProperty":1}',
  '{"t":-1,"n":1e400,"at":"mañana","from":"x","to":[],"start":{},"seconds":"NaN","season":-5,"episode":1e9,"year":"dos mil","rating":99999}'];
const QUERIES = ['', '?q=', '?q=%00&id=%ff&n=-1&limit=1e9&offset=-5&t=NaN', '?id[]=1&id[]=2&path=../../..&type=__proto__&v=x&a=99&q=' + 'z'.repeat(3000)];

async function main() {
  put('Peliculas/Matrix (1999)/Matrix (1999).mp4', Buffer.alloc(1000, 1));
  put('Series/Lost (2004)/Season 01/Lost S01E01.mp4');
  put('Musica/Artista/Album/01 Cancion.mp3', '0123456789');
  await start();
  const setup = await (await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"name":"Admin","pin":"123456"}' })).json();
  const auth = { Authorization: `Bearer ${setup.token}` };
  const lib = await (await fetch(`${base}/api/library`, { headers: auth })).json();
  const list = routes({ item: lib.items[0].id, user: setup.user ? setup.user.id : (lib.me && lib.me.id) || '0'.repeat(12) });
  const stats = { rutas: list.length, pedidos: 0, e500: {}, colgados: {}, caidas: [] };
  const one = async (method, url, body) => {
    stats.pedidos++;
    try {
      const r = await fetch(base + url, { method, headers: { ...auth, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body, signal: AbortSignal.timeout(6000) });
      // Las conexiones «en vivo» (eventos) no terminan nunca: basta con que contesten.
      if (/event-stream/.test(r.headers.get('content-type') || '')) { await r.body.cancel().catch(() => {}); return; }
      await r.arrayBuffer().catch(() => {});
      if (r.status >= 500 && r.status !== 503 && r.status !== 502) stats.e500[`${method} ${url.split('?')[0]}`] = r.status;
    } catch (e) {
      if (e.name === 'TimeoutError') stats.colgados[`${method} ${url.split('?')[0]}`] = 1;
    }
    if (server.exitCode !== null) {
      const err = (log.match(/\n(\w*Error[^\n]*)/g) || []).pop() || '';
      stats.caidas.push(`${method} ${url.slice(0, 80)} ${body ? body.slice(0, 60) : ''} => ${err.trim()}`);
      await start();
    }
  };
  for (const r of list) {
    for (const q of QUERIES) await one('GET', r + q);
    for (const m of ['POST', 'PUT', 'DELETE', 'PATCH']) for (const b of BODIES) await one(m, r, b);
  }
  // El contrato optativo usa parámetros distintos del catálogo legado.
  for (const q of ['view=movies&limit=0', 'view=movies&limit=99999', 'view=movies&offset=1',
    'view=items&offset=-1', 'view=items&snapshot=%00', 'view=items&view=music',
    'view=detail&id=../../etc/passwd', 'view=episodes&id=%ff', 'view=music&q=' + 'x'.repeat(3000),
    'view=shows&sort=__proto__', 'view=movies&limit=1&snapshot=' + 'x'.repeat(43),
    'view=home&limit=1', 'view=home&boot=2', 'view=home&offset=0', 'view=movies&genre=' + 'x'.repeat(1000),
    'view=albums&id=../artist', 'view=artists&id=unknown', 'view=tracks', 'view=tracks&id=unknown&offset=2',
    'view=albums&genre=rock', 'view=movies&genre=a&genre=b']) {
    await one('GET', '/api/library?' + q);
  }
  const sueltos = (log.match(/\[error\] (?:sin atrapar|promesa sin atrapar)[^\n]*\n[^\n]*/g) || []);
  stats.erroresSueltos = [...new Set(sueltos.map((x) => x.split('\n')[1].trim()))];
  console.log(`${stats.rutas} rutas, ${stats.pedidos} pedidos.`);
  console.log(`Errores internos (500): ${Object.keys(stats.e500).length}`); for (const k of Object.keys(stats.e500)) console.log(`   ${k}`);
  console.log(`Pedidos sin respuesta: ${Object.keys(stats.colgados).length}`); for (const k of Object.keys(stats.colgados)) console.log(`   ${k}`);
  console.log(`Caídas del servidor: ${stats.caidas.length}`); for (const k of stats.caidas) console.log(`   ${k}`);
  if (stats.erroresSueltos.length) { console.log(`Errores sueltos atajados (el servidor siguió): ${stats.erroresSueltos.length}`); for (const k of stats.erroresSueltos) console.log(`   ${k}`); }
  const j = process.argv.indexOf('--json'); if (j > 0) fs.writeFileSync(process.argv[j + 1], JSON.stringify(stats, null, 2));
  server.kill('SIGKILL');
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  process.exit(0);
}
main().catch((e) => { console.error(e); if (server) server.kill('SIGKILL'); process.exit(1); });
