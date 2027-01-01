// Arranque y pantallas comunes contra un servidor real con una biblioteca de prueba grande, comparando dos copias:
//   ANTES=/otra/copia node scripts/perf/arranque.js [--json archivo]
// «completa» es lo que bajan iPhone y Android de main al abrir; «inicio» lo que bajan ahora.
'use strict';
const { spawn } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), zlib = require('node:zlib'), http = require('node:http');
const { performance } = require('node:perf_hooks');
const { waitReady } = require('../../test/server-ready');
const ahora = path.join(__dirname, '..', '..'), antes = process.env.ANTES;

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arranque-'));
const put = (...p) => { const f = path.join(root, ...p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x'); };
for (let a = 0; a < 1200; a++) for (let t = 1; t <= 10; t++) put('M', `Artista ${a % 300}`, `Album ${a}`, `${String(t).padStart(2, '0')} Tema ${a}-${t}.mp3`);
for (let m = 0; m < 1500; m++) put('P', `Pelicula ${m} (${1990 + m % 35})`, `Pelicula ${m} (${1990 + m % 35}).mp4`);
for (let s = 0; s < 150; s++) for (let e = 1; e <= 20; e++) put('S', `Serie ${s}`, 'Season 01', `Serie ${s} S01E${String(e).padStart(2, '0')}.mp4`);

async function medir(src) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'arranque-data-'));
  const port = await new Promise((r) => { const s = http.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  // Sin ffmpeg en el PATH: el análisis de archivos de mentira no ensucia la medida.
  const child = spawn(process.execPath, [path.join(src, 'src', 'server.js')], { stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, PATH: '/nonexistent', PORT: String(port), HOST: '127.0.0.1',
    CONFIG: '/nonexistent', PASSWORD: '', DATA_DIR: data, MUSIC_DIRS: root + '/M', MOVIE_DIRS: root + '/P', SHOW_DIRS: root + '/S', VIGILAR: '0', LISTAS_URL: '', RADIO: '0', TV: '0' } });
  await waitReady(child);
  const agent = new http.Agent({ keepAlive: true });
  const ask = (p, token, body) => new Promise((ok, mal) => {
    const t = performance.now();
    const r = http.request({ port, host: '127.0.0.1', agent, path: p, method: body ? 'POST' : 'GET', headers: { 'Accept-Encoding': 'gzip', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) } }, (res) => {
      const parts = []; res.on('data', (d) => parts.push(d)); res.on('end', () => {
        const raw = Buffer.concat(parts), ms = performance.now() - t, text = res.headers['content-encoding'] === 'gzip' ? zlib.gunzipSync(raw) : raw;
        const t2 = performance.now(); const json = JSON.parse(text); ok({ status: res.statusCode, ms, red: raw.length, bytes: text.length, leer: performance.now() - t2, json });
      });
    }); r.on('error', mal); r.end(body ? JSON.stringify(body) : undefined);
  });
  const token = (await ask('/api/setup', null, { name: 'A', pin: '246810' })).json.token;
  let all;
  for (let i = 0; i < 80; i++) { all = (await ask('/api/library', token)).json; if (all.items.length === 16500) break; await new Promise((r) => setTimeout(r, 300)); }
  if (all.items.length !== 16500) throw Error('La biblioteca de prueba no terminó de entrar: ' + all.items.length);
  const proc = () => { try { const s = fs.readFileSync(`/proc/${child.pid}/stat`, 'utf8').split(') ')[1].split(' '); return { cpu: (Number(s[11]) + Number(s[12])) * 10, rss: Number(/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${child.pid}/status`, 'utf8'))[1]) / 1024 }; } catch { return { cpu: 0, rss: 0 }; } };
  const serie = async (urls, n = 15) => {
    const first = await Promise.all(urls.map((u) => ask(u, token)));
    if (first.some((r) => r.status !== 200)) return { estado: first.map((r) => r.status) };
    const runs = []; const c0 = proc().cpu;
    for (let i = 0; i < n; i++) { const t = performance.now(); const r = []; for (const u of urls) r.push(await ask(u, token)); runs.push([performance.now() - t, r.reduce((s, x) => s + x.leer, 0)]); }
    const med = (k) => +runs.map((x) => x[k]).sort((a, b) => a - b)[n >> 1].toFixed(2);
    return { pedidos: urls.length, kbRed: +(first.reduce((s, r) => s + r.red, 0) / 1024).toFixed(1), kbJson: +(first.reduce((s, r) => s + r.bytes, 0) / 1024).toFixed(1), msMediana: med(0), msLeerJson: med(1), cpuServidorMs: +((proc().cpu - c0) / n).toFixed(1) };
  };
  const ids = all.items.filter((x) => x.kind === 'audio').slice(5000, 5100).map((x) => x.id), list = (a) => '/api/library?view=details&ids=' + a.join(',');
  const out = { completa: await serie(['/api/library']) };
  const home = await ask('/api/library?view=home&boot=1', token);
  if (home.status === 200 && home.json.albums) {
    const al = home.json.albums[0].id;
    Object.assign(out, { inicio: await serie(['/api/library?view=home&boot=1']), cuadricula60: await serie(['/api/library?view=movies&limit=60']),
      album: await serie([`/api/library?view=detail&id=${al}`, `/api/library?view=tracks&id=${al}&limit=120`]), playlist100: await serie([list(ids.slice(0, 60)), list(ids.slice(60))]),
      buscar: await serie(['/api/library?view=music&q=tema%20700&limit=30']) });
  }
  // Veinte aparatos abriendo a la vez.
  const u = '/api/library' + (src === ahora ? '?view=home&boot=1' : ''); const t = performance.now(), c = proc().cpu;
  await Promise.all(Array.from({ length: 20 }, () => ask(u, token)));
  out.veinteALaVez = { url: u, ms: +(performance.now() - t).toFixed(1), cpuServidorMs: proc().cpu - c }; out.memoriaServidorMb = Math.round(proc().rss);
  agent.destroy(); child.kill(); await new Promise((r) => child.once('exit', r)); fs.rmSync(data, { recursive: true, force: true });
  return out;
}
(async () => {
  try {
    const r = { node: process.version, cpu: os.cpus()[0].model, biblioteca: '12 000 canciones, 1 500 películas, 150 series con 3 000 episodios (archivos de mentira, sin etiquetas ni sinopsis)' };
    if (antes) r.antes = await medir(antes);
    r.ahora = await medir(ahora);
    const text = JSON.stringify(r, null, 1); console.log(text);
    const i = process.argv.indexOf('--json'); if (i > 0) fs.writeFileSync(process.argv[i + 1], text);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
})().catch((e) => { console.error(e); process.exit(1); });
