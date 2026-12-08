// Análisis del audio (FLAC falsos, dañados, volumen, BPM y tono), AcoustID y estadísticas de la música.
// Las pruebas de extremo a extremo hacen archivos de verdad con ffmpeg; si no hay ffmpeg se saltan.
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { tempoFromOnsets, keyFromChroma, findCutoff, fakeVerdict } = require('../src/audio-dsp');
const { judge } = require('../src/acoustid');
const { gainFor } = require('../src/audio');
const { incompleteAlbums, qualityOf, DiskHistory } = require('../src/musicstats');

let hasFfmpeg = true;
try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); } catch { hasFfmpeg = false; }

// ---------- Piezas sueltas ----------
test('BPM: un golpe cada 0,5 s da 120 BPM', () => {
  const fr = 86; // cuadros por segundo
  const onsets = new Float64Array(fr * 30);
  for (let t = 0; t < 30; t += 0.5) onsets[Math.round(t * fr)] = 1;
  const r = tempoFromOnsets(onsets, fr);
  assert.ok(Math.abs(r.bpm - 120) <= 2, `dio ${r.bpm}`);
  assert.strictEqual(tempoFromOnsets(new Float64Array(fr * 5), fr), null, 'menos de 10 s no alcanza');
});

test('tono: el perfil de La menor se reconoce, con su código Camelot', () => {
  const minor = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  const a = minor.map((_, i) => minor[(i - 9 + 12) % 12]); // tónica La (9)
  assert.deepStrictEqual({ ...keyFromChroma(a), keyConfidence: undefined }, { key: 'La menor', keyShort: 'Am', camelot: '8A', keyConfidence: undefined });
  const major = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  assert.strictEqual(keyFromChroma(major).camelot, '8B'); // Do mayor
});

test('corte de frecuencias: pared en 16 kHz contra caída natural', () => {
  const bands = (fn) => Array.from({ length: 220 }, (_, b) => fn(b * 100));
  const mp3 = findCutoff(bands((f) => (f < 16000 ? -20 - f / 2000 : -110 + (f % 700 === 0 ? 30 : 0))), 100);
  assert.ok(Math.abs(mp3.cutoffHz - 16000) <= 300, `dio ${mp3.cutoffHz}`);
  assert.strictEqual(mp3.steep, true);
  const real = findCutoff(bands((f) => -20 - f / 800), 100);
  assert.ok(real.cutoffHz >= 21000, `dio ${real.cutoffHz}`);
  assert.strictEqual(fakeVerdict({ codec: 'flac', sampleRate: 44100, ...mp3 }).verdict, 'falso');
  assert.strictEqual(fakeVerdict({ codec: 'flac', sampleRate: 44100, ...real }).verdict, 'ok');
  assert.strictEqual(fakeVerdict({ codec: 'mp3', sampleRate: 44100, ...mp3 }), null, 'un MP3 no es un FLAC falso');
  assert.strictEqual(fakeVerdict({ codec: 'flac', sampleRate: 96000, cutoffHz: 22000, steep: true }).verdict, 'sospechoso', 'Hi-Res sacado de CD');
  assert.strictEqual(fakeVerdict({ codec: 'flac', sampleRate: 44100, cutoffHz: 20200, steep: true }).verdict, 'sospechoso', 'posible MP3 320');
});

test('igualar volumen: solo baja las canciones fuertes', () => {
  assert.strictEqual(gainFor({ lufs: -8 }), -6);
  assert.strictEqual(gainFor({ lufs: -20 }), 0);
  assert.strictEqual(gainFor({}), null);
});

test('AcoustID: coincide, es otra canción, o es la versión en vivo', () => {
  const rec = (title, artist, live = false) => ({ score: 0.95, recordings: [{ id: 'r1', title, artists: [{ name: artist }],
    releasegroups: [{ type: 'Album', secondarytypes: live ? ['Live'] : [] }] }] });
  assert.strictEqual(judge([rec('Tití Me Preguntó', 'Bad Bunny')], { title: 'Titi me pregunto (Remaster)', artist: 'Bad Bunny' }).status, 'ok');
  const otra = judge([rec('Monaco', 'Bad Bunny')], { title: 'Tití Me Preguntó', artist: 'Bad Bunny' });
  assert.strictEqual(otra.status, 'otra');
  assert.match(otra.note, /Monaco/);
  assert.strictEqual(judge([rec('Despacito', 'Luis Fonsi', true)], { title: 'Despacito', artist: 'Luis Fonsi', album: 'Vida' }).status, 'envivo');
  assert.strictEqual(judge([rec('Despacito', 'Luis Fonsi', true)], { title: 'Despacito', artist: 'Luis Fonsi', album: 'En Vivo desde Miami' }).status, 'ok');
  assert.strictEqual(judge([], { title: 'x' }).status, 'desconocida');
});

test('álbumes incompletos: huecos en las pistas y total de la etiqueta', () => {
  const song = (id, album, track, disc) => ({ id, album, track, disc, artist: 'A', kind: 'audio' });
  const songs = [song('1', 'Uno', 1), song('2', 'Uno', 2), song('3', 'Uno', 4), song('4', 'Dos', 1), song('5', 'Dos', 2), song('6', 'Solo', 3)];
  const totals = { 4: { trackTotal: 3 } };
  const out = incompleteAlbums(songs, (it) => totals[it.id] || null);
  assert.deepStrictEqual(out.map((a) => [a.album, a.have, a.expected, a.missing.join(',')]), [['Dos', 2, 3, '3'], ['Uno', 3, 4, '3']]);
});

test('calidad de cada canción', () => {
  assert.strictEqual(qualityOf({ atmos: true }, null), 'atmos');
  assert.strictEqual(qualityOf({ audioCodec: 'flac' }, { codec: 'flac', bits: 24, sampleRate: 48000 }), 'hires');
  assert.strictEqual(qualityOf({ audioCodec: 'flac' }, { codec: 'flac', bits: 16, sampleRate: 44100 }), 'cd');
  assert.strictEqual(qualityOf({ audioCodec: 'flac' }, { codec: 'flac', fake: 'falso' }), 'falso');
  assert.strictEqual(qualityOf({ audioCodec: 'mp3' }, null), 'perdida');
});

test('ritmo de llenado de los discos: una foto por día y una recta', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-disk-'));
  const h = new DiskHistory({ dataDir: dir });
  const day = (d) => new Date(Date.UTC(2026, 10, d, 12));
  assert.strictEqual(h.rates(day(1)).volumes.D, undefined);
  for (let d = 1; d <= 11; d++) h.record([{ label: 'D:', used: 1e12 + d * 2e9, total: 2e12 }], d * 1e9, day(d));
  h.record([{ label: 'D:', used: 1e12 + 11 * 2e9, total: 2e12 }], 11e9, day(11)); // el mismo día otra vez: no duplica
  const r = h.rates(day(11));
  assert.ok(Math.abs(r.volumes['D:'].perDay - 2e9) < 1e6);
  assert.ok(Math.abs(r.music.perDay - 1e9) < 1e6);
  assert.strictEqual(h.store.get('samples').length, 11);
});

// ---------- De extremo a extremo (con ffmpeg) ----------
const PORT = 19080 + Math.floor(Math.random() * 800);
const base = `http://127.0.0.1:${PORT}`;
let server; let root; let token; let fakeAcoustid; let fakeListas; let acoustidCalls = 0;

function ff(args) { execFileSync('ffmpeg', ['-v', 'error', '-y', ...args]); }

before(async () => {
  if (!hasFfmpeg) return;
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-audio-'));
  const album = path.join(root, 'Musica', 'Artista', 'Disco');
  fs.mkdirSync(album, { recursive: true });
  const tmp = path.join(root, 'tmp');
  fs.mkdirSync(tmp);
  // "Canción": ruido rosado + acorde de La menor + golpes a 120 BPM, 30 s. Así llega hasta 22 kHz.
  ff(['-f', 'lavfi', '-i', 'anoisesrc=d=30:c=pink:a=0.15:r=44100', '-f', 'lavfi', '-i', 'sine=f=220:d=30,volume=0.2',
    '-f', 'lavfi', '-i', 'sine=f=261.63:d=30,volume=0.15', '-f', 'lavfi', '-i', 'sine=f=329.63:d=30,volume=0.15',
    '-f', 'lavfi', '-i', "aevalsrc='0.8*sin(2*PI*60*t)*exp(-30*mod(t\\,0.5))':d=30:s=44100",
    '-filter_complex', 'amix=inputs=5:normalize=0', '-ac', '2', '-sample_fmt', 's16', path.join(tmp, 'base.flac')]);
  const tags = (title, track) => ['-metadata', `title=${title}`, '-metadata', 'artist=Artista', '-metadata', 'album=Disco', '-metadata', `track=${track}/5`];
  ff(['-i', path.join(tmp, 'base.flac'), ...tags('Tema real', 1), '-sample_fmt', 's16', path.join(album, '01 real.flac')]);
  ff(['-i', path.join(tmp, 'base.flac'), '-c:a', 'libmp3lame', '-b:a', '128k', path.join(tmp, 'm.mp3')]);
  ff(['-i', path.join(tmp, 'm.mp3'), ...tags('Tema falso', 2), '-sample_fmt', 's16', path.join(album, '02 falso.flac')]);
  // Un FLAC cortado a la mitad (como una descarga que no terminó).
  ff(['-i', path.join(tmp, 'base.flac'), ...tags('Tema cortado', 3), '-sample_fmt', 's16', path.join(tmp, 'entero.flac')]);
  const whole = fs.readFileSync(path.join(tmp, 'entero.flac'));
  fs.writeFileSync(path.join(album, '03 cortado.flac'), whole.subarray(0, Math.floor(whole.length / 3)));

  // AcoustID falso: todo "suena como" Tema real de Artista.
  fakeAcoustid = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      acoustidCalls++;
      const q = new URLSearchParams(body);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (q.get('client') !== 'clave-buena') return res.end(JSON.stringify({ status: 'error', error: { message: 'invalid API key' } }));
      res.end(JSON.stringify({ status: 'ok', results: q.get('fingerprint') ? [{ score: 0.9, recordings: [{ id: 'mb1', title: 'Tema real', artists: [{ name: 'Artista' }], releasegroups: [{ type: 'Album' }] }] }] : [] }));
    });
  });
  // TicoVibes Listas falso.
  fakeListas = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(req.url === '/api/estadisticas' ? JSON.stringify({ listas: [{ nombre: 'Hernan', total: 4, tiene: 3, falta: 1 }], redes: [{ red: 'Soulseek', canciones: 3, bytes: 9 }] }) : '[]');
  });
  await new Promise((r) => fakeAcoustid.listen(0, '127.0.0.1', r));
  await new Promise((r) => fakeListas.listen(0, '127.0.0.1', r));

  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD: '', DATA_DIR: path.join(root, 'data'),
      MUSIC_DIRS: path.join(root, 'Musica'), ACOUSTID_API_URL: `http://127.0.0.1:${fakeAcoustid.address().port}`,
      LISTAS_URL: `http://127.0.0.1:${fakeListas.address().port}`, MB_API_URL: 'http://127.0.0.1:9', CAA_URL: 'http://127.0.0.1:9' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve) => server.stdout.on('data', (d) => { if (String(d).includes('listo')) resolve(); }));
  const setup = await (await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Admin', pin: '123456' }) })).json();
  token = setup.token;
});

after(async () => {
  if (server && server.exitCode === null) { const exited = new Promise((r) => server.once('exit', r)); server.kill(); await exited; }
  if (fakeAcoustid) fakeAcoustid.close();
  if (fakeListas) fakeListas.close();
});

const api = (p, opts = {}) => fetch(base + p, { ...opts, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(opts.headers || {}) } })
  .then((r) => r.json());
async function waitDone(check, ms = 60000) {
  const t0 = Date.now();
  for (;;) {
    const d = await api('/api/admin/audio');
    if (check(d)) return d;
    if (Date.now() - t0 > ms) throw new Error(`No terminó: ${JSON.stringify(d.status)}`);
    await new Promise((r) => setTimeout(r, 500));
  }
}

test('analiza la música: FLAC falso, archivo cortado, BPM, tono y volumen', { skip: !hasFfmpeg && 'sin ffmpeg' }, async () => {
  const d = await waitDone((x) => x.report.analyzed === 3 && !x.status.running);
  assert.deepStrictEqual(d.report.fakes.map((x) => x.title), ['Tema falso']);
  assert.match(d.report.fakes[0].why, /17\.\d kHz|16\.\d kHz/);
  assert.deepStrictEqual(d.report.damaged.map((x) => x.title), ['Tema cortado']);
  assert.match(d.report.damaged[0].why, /Cortada/);
  const lib = await api('/api/library');
  const real = lib.items.find((i) => i.title === 'Tema real');
  assert.ok(Math.abs(real.bpm - 120) <= 3, `BPM ${real.bpm}`);
  assert.strictEqual(real.camelot, '8A');
  assert.strictEqual(typeof real.gainDb, 'number');
  const one = await api(`/api/admin/audio/${real.id}`);
  assert.strictEqual(one.fake, 'ok');
  assert.strictEqual(one.bits, 16);
  assert.ok(one.lufs < -5 && one.lufs > -40, `LUFS ${one.lufs}`);
});

test('AcoustID: clave mala avisa una vez; con clave buena marca la que suena como otra', { skip: !hasFfmpeg && 'sin ffmpeg' }, async () => {
  await waitDone((x) => x.report.analyzed === 3 && !x.status.running);
  await api('/api/admin/audio/acoustid', { method: 'PUT', body: JSON.stringify({ key: 'clave-mala', enabled: true }) });
  let d = await waitDone((x) => !!x.status.acoustidError || (!x.status.running && x.status.done > 0));
  assert.match(d.status.acoustidError, /clave/i);
  const calls = acoustidCalls;
  assert.ok(calls >= 1 && calls <= 2, `llamó ${calls} veces`);
  await api('/api/admin/audio/acoustid', { method: 'PUT', body: JSON.stringify({ key: 'clave-buena' }) });
  d = await waitDone((x) => x.report.acoustidChecked >= 2 && !x.status.running);
  assert.deepStrictEqual(d.report.acoustid.map((x) => x.title), ['Tema cortado', 'Tema falso']);
  assert.match(d.report.acoustid[0].why, /Tema real/);
  assert.strictEqual(d.acoustid.keySaved, true);
});

test('estadísticas: por artista, álbum incompleto, discos y listas', { skip: !hasFfmpeg && 'sin ffmpeg' }, async () => {
  await waitDone((x) => x.report.analyzed === 3 && !x.status.running);
  const s = await api('/api/admin/music/stats');
  assert.strictEqual(s.totals.songs, 3);
  assert.strictEqual(s.artists[0].name, 'Artista');
  assert.strictEqual(s.artists[0].quality.falso, 1);
  const inc = s.incomplete.find((a) => a.album === 'Disco');
  assert.ok(inc, 'Disco tiene 3 de 5');
  assert.deepStrictEqual(inc.missing, ['4', '5']);
  assert.ok(s.space.volumes.length >= 1);
  assert.ok(s.space.volumes[0].free > 0);
  const l = await api('/api/admin/listas/stats');
  assert.strictEqual(l.listas[0].tiene, 3);
  // Solo el administrador.
  const r = await fetch(`${base}/api/admin/music/stats`);
  assert.ok(r.status === 401 || r.status === 403);
});
