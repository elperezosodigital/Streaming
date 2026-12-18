// Inteligencia artificial: buscador de frases, búsqueda por significado, subtítulos generados (whisper falso),
// ajuste automático de subtítulos (audio de prueba hecho con ffmpeg), «Lo que pasó antes», reparto al pausar,
// canciones parecidas por sonido, playlists por descripción y el proveedor de IA (servidores falsos de OpenAI,
// Ollama, TMDB y AudioMuse-AI).
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { Ia, cosine, parseJsonReply, typeOf } = require('../src/ia');
const { Frases, parseCues } = require('../src/frases');
const { Significado, tokens } = require('../src/significado');
const { align, speechFrames, voiceEnergy, FRAME, Sincronizar } = require('../src/sincronizar');
const { previously } = require('../src/antes');
const { Sonido } = require('../src/sonido');
const { Describir } = require('../src/describir');
const { SubGen } = require('../src/subgen');
const { Dialogo } = require('../src/dialogo');
const { toVtt } = require('../src/meta');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tv-ia-'));
let hasFfmpeg = true;
try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); } catch { hasFfmpeg = false; }

// ---------- Servidor falso (OpenAI, Ollama, TMDB y AudioMuse-AI) ----------
let mock; let M; const seen = [];
function startMock() {
  return new Promise((resolve) => {
    mock = http.createServer((req, res) => {
      let body = '';
      req.on('data', (d) => { body += d; });
      req.on('end', () => {
        const url = new URL(req.url, 'http://x');
        const b = body ? JSON.parse(body) : {};
        seen.push({ path: url.pathname, body: b, auth: req.headers.authorization, query: Object.fromEntries(url.searchParams) });
        const json = (o, st = 200) => { res.writeHead(st, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
        // Vector de juguete: cuenta palabras clave (robot, amor, guerra).
        const vec = (t) => { t = String(t).toLowerCase(); return [/robot|androide|máquina/.test(t) ? 1 : 0, /amor|enamora|romance/.test(t) ? 1 : 0, /guerra|soldado/.test(t) ? 1 : 0, 0.1]; };
        const p = url.pathname;
        if (p === '/oa/v1/embeddings') return json({ data: [].concat(b.input).map((t, index) => ({ index, embedding: vec(t) })) });
        if (p === '/ol/api/embed') return json({ embeddings: [].concat(b.input).map(vec) });
        if (p === '/oa/v1/chat/completions') {
          if (req.headers.authorization !== 'Bearer secreto') return json({ error: 'no' }, 401);
          const user = b.messages[b.messages.length - 1].content;
          if (/Contesta solo/.test(user)) return json({ choices: [{ message: { content: 'listo' } }] });
          return json({ choices: [{ message: { content: '```json\n{"nombre":"Domingo en la cocina","canciones":[{"n":1,"por_que":"Salsa alegre para picar cebolla"},{"n":2,"por_que":"Ritmo suave"},{"n":2,"por_que":"repetida"},{"n":999,"por_que":"no existe"},{"n":3,"por_que":"Para el postre"}]}\n```' } }] });
        }
        if (p === '/ol/api/chat') return json({ message: { content: '{"nombre":"x","canciones":[]}' } });
        if (p === '/tmdb/movie/603/credits') return json({ cast: [{ name: 'Keanu Reeves', character: 'Neo', profile_path: '/k.jpg', order: 0 }, { name: 'Carrie-Anne Moss', character: 'Trinity', order: 1 }] });
        if (p === '/tmdb/tv/4607/season/1/episode/2/credits') return json({ cast: [{ name: 'Matthew Fox', character: 'Jack', order: 0 }], guest_stars: [{ name: 'Invitada', character: 'Piloto', order: 5, profile_path: '/g.jpg' }] });
        if (p.startsWith('/img/')) { res.writeHead(200, { 'Content-Type': 'image/jpeg' }); return res.end('FOTO'); }
        if (p === '/am/api/search_tracks') return json([{ item_id: `am-${url.searchParams.get('title')}`, title: url.searchParams.get('title'), author: url.searchParams.get('artist') }]);
        if (p === '/am/api/similar_tracks') return json([{ item_id: 'x', title: 'Canción C', author: 'Artista C', distance: 0.1 }, { item_id: 'y', title: 'Canción D', author: 'Artista D' }, { item_id: 'z', title: 'Canción E', author: 'Artista E' }]);
        res.writeHead(404); res.end();
      });
    }).listen(0, '127.0.0.1', () => { M = `http://127.0.0.1:${mock.address().port}`; resolve(); });
  });
}
before(startMock);
after(() => mock.close());

// ---------- Proveedor de IA ----------
test('ia: OpenAI y Ollama, claves que no salen, y respuestas con ```json', async () => {
  const ia = new Ia({ dataDir: tmp() });
  assert.equal(ia.embedReady, false);
  await assert.rejects(ia.embed(['hola']), /No hay servicio/);
  ia.saveSettings({ embedUrl: `${M}/oa`, embedModel: 'nomic', chatUrl: `${M}/oa/v1/`, chatModel: 'llama', chatKey: 'secreto' });
  const [v] = await ia.embed(['un robot']);
  assert.deepEqual(v, [1, 0, 0, 0.1]);
  assert.equal(seen.at(-1).body.model, 'nomic');
  const pub = ia.publicSettings();
  assert.equal(pub.chatKey, true);
  assert.ok(!JSON.stringify(pub).includes('secreto'), 'la clave no se manda al navegador');
  assert.deepEqual(await ia.test('chat'), { ok: true, text: 'listo' });
  ia.saveSettings({ chatKey: '' });
  assert.equal(ia.publicSettings().chatKey, true, 'una clave vacía no borra la guardada');
  ia.saveSettings({ embedUrl: `${M}/ol`, embedType: 'ollama' });
  assert.deepEqual((await ia.embed(['guerra']))[0], [0, 0, 1, 0.1]);
  assert.throws(() => ia.saveSettings({ chatUrl: 'ftp://x' }), /http/);
  assert.equal(typeOf('http://127.0.0.1:11434', 'auto'), 'ollama');
  assert.equal(typeOf('https://api.openai.com', ''), 'openai');
  assert.deepEqual(parseJsonReply('bla ```json {"a":1} ``` bla'), { a: 1 });
  assert.ok(Math.abs(cosine([1, 0], [1, 0]) - 1) < 1e-9);
  ia.saveSettings({ embedUrl: 'http://127.0.0.1:9', embedType: 'openai' });
  await assert.rejects(ia.embed(['x']), /No se pudo conectar/);
});

// ---------- Frases ----------
function fakeLib(items, shows = []) {
  return { items: new Map(items.map((i) => [i.id, i])), shows: new Map(shows.map((s) => [s.id, s])) };
}
test('frases: índice de los subtítulos, búsqueda con o sin tildes y minuto ajustado', async () => {
  const dir = tmp();
  const srt = path.join(dir, 'peli.es.srt');
  fs.writeFileSync(srt, '1\n00:01:02,500 --> 00:01:05,000\n<i>¡Sayonara, baby!</i>\n\n2\n00:10:00,000 --> 00:10:03,000\nVolveré.\n\n3\n00:20:00,000 --> 00:20:02,000\nEl destino no está escrito\n\n4\n00:20:02,500 --> 00:20:04,000\npara ninguno de nosotros\n');
  const vtt = path.join(dir, 'ep.vtt');
  fs.writeFileSync(vtt, 'WEBVTT\n\n00:00:30.000 --> 00:00:31.000\nNo hay destino\n');
  const peli = { id: 'a'.repeat(16), kind: 'video', category: 'movie', title: 'Terminator 2', year: 1991, subtitles: [{ lang: 'es', label: 'Español' }], subFiles: [srt] };
  const ep = { id: 'b'.repeat(16), kind: 'video', category: 'show', showId: 'c'.repeat(12), showName: 'Serie', season: 1, episode: 2, title: 'Ep', subtitles: [{ lang: 'es', label: 'Español' }], subFiles: [vtt] };
  const lib = fakeLib([peli, ep]);
  const f = new Frases({ dataDir: dir });
  f.start(lib);
  while (f.running) await new Promise((r) => setTimeout(r, 10));
  assert.equal(f.status().indexed, 2);
  let r = f.search('sayonara baby');
  assert.equal(r[0].id, peli.id);
  assert.equal(r[0].t, 63);
  assert.equal(r[0].line, '¡Sayonara, baby!');
  assert.equal(r[0].sub, '1991');
  r = f.search('volvere');
  assert.equal(r[0].line, 'Volveré.', 'sin tilde encuentra con tilde');
  r = f.search('destino no esta escrito para ninguno');
  assert.equal(r[0].id, peli.id, 'una frase partida en dos líneas');
  r = f.search('no hay desti');
  assert.equal(r[0].id, ep.id, 'la última palabra a medio escribir');
  assert.equal(r[0].title, 'Serie');
  assert.equal(r[0].sub, 'T1:E2 · Ep');
  assert.equal(f.search('destino', { allowed: (it) => it.id !== ep.id }).every((x) => x.id === peli.id), true, 'perfil infantil');
  f.shift = (it, n) => (it.id === peli.id && n === 0 ? { offset: -3, scale: 1 } : null);
  assert.equal(f.search('sayonara')[0].t, 60, 'usa el ajuste automático');
  // Otro arranque lee el índice del disco sin volver a leer los subtítulos.
  const g = new Frases({ dataDir: dir });
  g.start(lib);
  while (g.running) await new Promise((r2) => setTimeout(r2, 10));
  assert.equal(g.search('sayonara')[0].id, peli.id);
  assert.equal(parseCues('1\n00:00:01,000 --> 00:00:02,000\n{\\an8}Hola\n').length, 1);
});

// ---------- Significado ----------
function videoLib() {
  const m = (id, title, plot, genres, extra = {}) => ({ id, kind: 'video', category: 'movie', title, plot, genres, cast: [], ...extra });
  return fakeLib([
    m('1'.repeat(16), 'Wall-E', 'Un pequeño robot de limpieza se enamora de otra máquina en un planeta abandonado.', ['Animación', 'Ciencia ficción'], { tmdbId: 1, tmdbRecs: [] }),
    m('2'.repeat(16), 'Rescatando al soldado Ryan', 'Un grupo de soldados busca a un compañero en la Segunda Guerra Mundial.', ['Bélica', 'Drama'], { tmdbId: 2, tmdbRecs: [] }),
    m('3'.repeat(16), 'Ex Machina', 'Un programador evalúa a una androide con inteligencia artificial.', ['Ciencia ficción', 'Drama'], { tmdbId: 3, tmdbRecs: [1], age: 16 }),
    m('4'.repeat(16), 'Diario de una pasión', 'Una historia de amor que dura toda la vida.', ['Romance', 'Drama'], { tmdbId: 4, tmdbRecs: [] }),
  ], [{ id: 'e'.repeat(12), name: 'Band of Brothers', plot: 'Soldados en la guerra.', genres: ['Bélica'], cast: [] }]);
}
test('significado sin IA: raíces, sinónimos y «Más como esto»', async () => {
  const ia = new Ia({ dataDir: tmp() });
  const s = new Significado({ dataDir: tmp(), ia, online: null });
  s.build(videoLib());
  assert.deepEqual(tokens('Los robots se enamoran'), ['robot', 'enamoran'].map((w) => require('../src/significado').stem(w)));
  let r = await s.search('la del robot que se enamora');
  assert.equal(r.mode, 'palabras');
  assert.equal(r.results[0].title, 'Wall-E');
  r = await s.search('películas de máquinas inteligentes');
  assert.ok(r.results.slice(0, 2).some((x) => x.title === 'Ex Machina'), 'sinónimos: máquina ~ androide ~ inteligencia artificial');
  r = await s.search('una de guerra');
  assert.deepEqual(r.results.slice(0, 2).map((x) => x.title).sort(), ['Band of Brothers', 'Rescatando al soldado Ryan']);
  r = await s.search('robot', { allowed: (t) => !t.ref.age });
  assert.ok(!r.results.some((x) => x.title === 'Ex Machina'), 'perfil infantil');
  const sim = s.similar('2'.repeat(16));
  assert.equal(sim.results[0].title, 'Band of Brothers');
  assert.equal(s.similar('nada'), null);
});

test('significado con IA: vectores con el turno de fondo y búsqueda por coseno', async () => {
  const ia = new Ia({ dataDir: tmp() });
  ia.saveSettings({ embedUrl: `${M}/ol`, embedModel: 'nomic-embed-text', embedType: 'ollama' });
  const dir = tmp();
  const s = new Significado({ dataDir: dir, ia, online: null });
  const taken = [];
  s.fondo = { take: (n) => { taken.push(n); return true; }, free() {}, reason: () => null, waitMs: 1 };
  s.build(videoLib());
  s.start();
  await s.loop;
  assert.deepEqual([...new Set(taken)], ['significado']);
  assert.equal(s.status().withVector, 5);
  assert.equal(s.useIa, true);
  const r = await s.search('máquina enamorada');
  assert.equal(r.mode, 'ia');
  assert.equal(r.results[0].title, 'Wall-E');
  assert.equal(s.similar('2'.repeat(16)).mode, 'ia');
  // Si el servidor de IA se cae, se busca sin IA.
  ia.saveSettings({ embedUrl: 'http://127.0.0.1:9' });
  const off = await s.search('robot enamorado');
  assert.equal(off.mode, 'palabras');
  // Vuelve a arrancar: los vectores guardados sirven (mismo modelo y misma ficha).
  ia.saveSettings({ embedUrl: `${M}/ol` });
  const s2 = new Significado({ dataDir: dir, ia, online: null });
  s2.build(videoLib());
  assert.equal(s2.vecs.size, 5);
});

// ---------- Ajustar subtítulos ----------
test('ajuste: encuentra el corrimiento y la escala con la voz simulada', () => {
  const speech = new Uint8Array(Math.round(600 / FRAME));
  const cues = [];
  let t = 3;
  let k = 0;
  while (t < 560) {
    const len = 1 + ((k * 7) % 5) * 0.6;
    cues.push({ start: t, end: t + len });
    t += len + 1.5 + ((k * 13) % 7) * 0.7;
    k++;
  }
  // La voz real va 4,2 s más tarde que el subtítulo.
  for (const c of cues) speech.fill(1, Math.round((c.start + 4.2) / FRAME), Math.round((c.end + 4.2) / FRAME));
  let r = align(cues, speech);
  assert.equal(r.changed, true);
  assert.ok(Math.abs(r.offset - 4.2) < 0.06, `corrimiento ${r.offset}`);
  assert.equal(r.scale, 1);
  assert.ok(r.after > 95 && r.before < 60);
  // Subtítulo hecho para 25 cuadros por segundo en un video de 23,976.
  speech.fill(0);
  const scale = 25 / 23.976;
  for (const c of cues) speech.fill(1, Math.round((c.start * scale) / FRAME), Math.round((c.end * scale) / FRAME));
  r = align(cues, speech);
  assert.ok(Math.abs(r.scale - scale) < 1e-4, `escala ${r.scale}`);
  assert.ok(Math.abs(r.offset) < 0.1);
  // Ya estaba bien: no se toca.
  speech.fill(0);
  for (const c of cues) speech.fill(1, Math.round(c.start / FRAME), Math.round(c.end / FRAME));
  r = align(cues, speech);
  assert.equal(r.changed, false);
  assert.equal(r.offset, 0);
  // El VTT que se sirve sale corrido.
  assert.match(toVtt('1\n00:00:10,000 --> 00:00:12,000\nHola\n', 0, { offset: 2.5, scale: 1 }), /00:00:12\.500 --> 00:00:14\.500/);
});

const BURSTS = [[4, 6.5], [9, 10], [13.5, 17], [21, 22.2], [25, 29], [33.5, 34.5], [38, 41.5], [46, 47], [50, 54]];
function makeTalk(file, extraArgs = []) {
  const expr = `0.6*sin(2*PI*700*t)*(${BURSTS.map(([a, b]) => `between(t,${a},${b})`).join('+')})+0.003*sin(2*PI*90*t)`;
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `aevalsrc=exprs='${expr}':s=16000:d=58`, ...extraArgs, file]);
}
test('ajuste de punta a punta con audio hecho con ffmpeg', { skip: !hasFfmpeg && 'sin ffmpeg' }, async () => {
  const dir = tmp();
  const media = path.join(dir, 'video.m4a');
  makeTalk(media, ['-c:a', 'aac']);
  const db = await voiceEnergy(media);
  const sp = speechFrames(db);
  assert.ok(sp[Math.round(5 / FRAME)] === 1 && sp[Math.round(8 / FRAME)] === 0);
  const srt = path.join(dir, 'video.es.srt');
  const fmt = (x) => { const ms = Math.round(x * 1000); return `00:00:${String(Math.floor(ms / 1000)).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`; };
  fs.writeFileSync(srt, BURSTS.map(([a, b], i) => `${i + 1}\n${fmt(a - 2)} --> ${fmt(b - 2)}\nLínea ${i + 1}\n`).join('\n'));
  const item = { id: 'f'.repeat(16), kind: 'video', title: 'Prueba', file: media, size: 1, mtime: 1, subtitles: [{ lang: 'es', label: 'Español' }], subFiles: [srt] };
  const s = new Sincronizar({ dataDir: dir });
  const first = s.request(item, 0);
  assert.equal(first[0].state, 'esperando');
  await s.chain;
  const info = s.info(item, 0);
  assert.equal(info.state, 'listo');
  assert.ok(Math.abs(info.offset - 2) < 0.1, `corrimiento ${info.offset}`);
  assert.deepEqual(s.get(item, 0), { offset: info.offset, scale: 1 });
  assert.ok(fs.existsSync(path.join(dir, 'voz', `${item.id}.bin`)), 'la voz queda guardada para otras pistas');
  s.reset(item, 0);
  assert.equal(s.get(item, 0), null);
  assert.throws(() => s.request(item, 5), /no tiene/);
});

// ---------- Subtítulos generados ----------
function fakeWhisper(dir) {
  const bin = path.join(dir, 'whisper-cli');
  fs.writeFileSync(bin, `#!${process.execPath}
const a = process.argv.slice(2);
if (a.includes('--help')) { console.log('usage: whisper-cli [options]'); process.exit(0); }
const of = a[a.indexOf('-of') + 1];
require('fs').appendFileSync(${JSON.stringify(path.join(dir, 'llamadas.txt'))}, a.join(' ') + '\\n');
require('fs').writeFileSync(of + '.srt', '1\\n00:00:01,000 --> 00:00:03,000\\nHola, ¿cómo estás?\\n\\n2\\n00:00:04,000 --> 00:00:05,000\\n[Música]\\n');
console.error('whisper: auto-detected language: es (p = 0.9)');
`);
  fs.chmodSync(bin, 0o755);
  const model = path.join(dir, 'ggml-tiny.bin');
  fs.writeFileSync(model, 'x');
  return { bin, model };
}
test('subtítulos generados: solo a los que les faltan, de noche, por pedazos y como pista «Generados (IA)»', { skip: (!hasFfmpeg || process.platform === 'win32') && 'sin ffmpeg' }, async () => {
  const dir = tmp();
  const { bin, model } = fakeWhisper(dir);
  process.env.WHISPER_PATH = bin; process.env.WHISPER_MODEL = model;
  try {
    const media = path.join(dir, 'peli.m4a');
    makeTalk(media, ['-c:a', 'aac']);
    const dialogo = new Dialogo({ dataDir: dir });
    const g = new SubGen({ dataDir: dir, dialogo });
    let hour = 14;
    g.now = () => new Date(2026, 11, 18, hour);
    const sin = { id: '1'.repeat(16), kind: 'video', title: 'Sin subtítulos', file: media, size: 10, mtime: 1, duration: 1300, audioLang: 'es', subtitles: [], subFiles: [] };
    const conEs = { id: '2'.repeat(16), kind: 'video', title: 'Con español', file: media, size: 10, mtime: 1, duration: 60, subtitles: [{ lang: 'es', label: 'Español' }], subFiles: ['x'] };
    const conIngles = { id: '3'.repeat(16), kind: 'video', title: 'En inglés con inglés', file: media, size: 10, mtime: 1, duration: 60, audioLang: 'en', subtitles: [{ lang: 'en', label: 'Inglés' }], subFiles: ['x'] };
    const lib = fakeLib([sin, conEs, conIngles]);
    g.lib = lib;
    assert.deepEqual(g.pendingList().map((i) => i.id), [sin.id]);
    assert.equal(g.isNight(), false);
    g.start(lib); await g.loop;
    assert.equal(g.status().waiting, 'esperando la noche');
    assert.equal(sin.subtitles.length, 0);
    hour = 2;
    const turns = [];
    g.fondo = { take: (n) => { turns.push(n); return true; }, free() {}, reason: () => null, busy: () => null, waitMs: 1 };
    g.start(lib); await g.loop;
    assert.deepEqual([...new Set(turns)], ['subtitulos-ia']);
    const calls = fs.readFileSync(path.join(dir, 'llamadas.txt'), 'utf8').trim().split('\n');
    assert.equal(calls.length, 3, '1300 s en pedazos de 10 minutos');
    assert.match(calls[0], /-l es/);
    assert.deepEqual(sin.subtitles, [{ lang: 'es', label: 'Generados (IA)', generated: true }]);
    const out = fs.readFileSync(sin.subFiles[0], 'utf8');
    assert.match(out, /00:00:01,000 --> 00:00:03,000\nHola/);
    assert.match(out, /00:10:01,000 --> 00:10:03,000/, 'el segundo pedazo va corrido 10 minutos');
    assert.ok(!/Música/.test(out), 'sin [Música]');
    assert.equal(g.pendingList().length, 0);
    // Si alguien empieza a ver algo, para entre pedazos y sigue después desde ahí.
    const otro = { ...sin, id: '4'.repeat(16), subtitles: [], subFiles: [] };
    lib.items.set(otro.id, otro);
    let busy = 'alguien está viendo video';
    g.fondo.busy = () => busy;
    assert.equal(await g.generate(otro), false);
    assert.equal(g.store.get(`parcial:${otro.id}`).next, 600);
    busy = null;
    assert.equal(await g.generate(otro), true);
    assert.equal(fs.readFileSync(path.join(dir, 'llamadas.txt'), 'utf8').trim().split('\n').length, 6);
    g.remove(otro);
    assert.equal(otro.subtitles.length, 0);
  } finally { delete process.env.WHISPER_PATH; delete process.env.WHISPER_MODEL; }
});

test('subtítulos generados: sin Whisper no hace nada y lo dice', async () => {
  const dir = tmp();
  process.env.WHISPER_PATH = path.join(dir, 'no-existe');
  process.env.WHISPER_MODEL = path.join(dir, 'no-existe.bin');
  try {
    const g = new SubGen({ dataDir: dir, dialogo: new Dialogo({ dataDir: dir }) });
    g.now = () => new Date(2026, 11, 18, 3);
    g.fondo = { take: () => true, free() {}, reason: () => null, busy: () => null, waitMs: 1 };
    const it = { id: '1'.repeat(16), kind: 'video', title: 'X', size: 1, mtime: 1, duration: 60, subtitles: [], subFiles: [] };
    g.start(fakeLib([it])); await g.loop;
    assert.equal(g.status().waiting, 'falta instalar Whisper');
  } finally { delete process.env.WHISPER_PATH; delete process.env.WHISPER_MODEL; }
});

// ---------- Lo que pasó antes ----------
test('lo que pasó antes: los 3 episodios anteriores, cruzando temporadas y sin especiales', () => {
  const ep = (s, e, plot) => ({ id: `${s}${e}`.padStart(16, '0'), kind: 'video', showId: 'a'.repeat(12), showName: 'Lost', season: s, episode: e, title: `Ep ${s}x${e}`, plot });
  const eps = [ep(0, 1, 'Especial'), ep(1, 1, 'Cae el avión'), ep(1, 2, 'Siguen'), ep(1, 3, null), ep(2, 1, 'La escotilla')];
  const lib = fakeLib(eps);
  const r = previously(lib, eps[4]);
  assert.deepEqual(r.episodes.map((e) => e.code), ['T1:E1', 'T1:E2', 'T1:E3']);
  assert.equal(r.episodes[2].plot, null);
  assert.equal(previously(lib, eps[1]).first, true);
  assert.equal(previously(lib, { id: 'x', kind: 'video' }), null);
});

// ---------- Reparto ----------
test('reparto: créditos de TMDB con foto (película y episodio con invitados) y nombres sin clave', async () => {
  process.env.TMDB_API_URL = `${M}/tmdb`; process.env.TMDB_IMAGE_URL = `${M}/img`; process.env.TMDB_API_KEY = 'k';
  for (const m of ['../src/online', '../src/reparto']) delete require.cache[require.resolve(m)];
  const { Online } = require('../src/online');
  const { Reparto } = require('../src/reparto');
  try {
    const dir = tmp();
    const online = new Online({ dataDir: dir });
    const rp = new Reparto({ dataDir: dir, online });
    const movie = { id: '1'.repeat(16), kind: 'video', category: 'movie', tmdbId: 603, cast: ['Keanu Reeves'] };
    const r = await rp.of(movie, null);
    assert.equal(r.source, 'tmdb');
    assert.deepEqual(r.cast.map((c) => [c.name, c.character]), [['Keanu Reeves', 'Neo'], ['Carrie-Anne Moss', 'Trinity']]);
    assert.ok(r.cast[0].photo && fs.readFileSync(rp.photoFile(r.cast[0].photo), 'utf8') === 'FOTO');
    assert.equal(r.cast[1].photo, null);
    const ep = { id: '2'.repeat(16), kind: 'video', category: 'show', showId: 'a'.repeat(12), season: 1, episode: 2 };
    const e = await rp.of(ep, { tmdbId: 4607, cast: ['Matthew Fox'] });
    assert.deepEqual(e.cast.map((c) => c.name), ['Matthew Fox', 'Invitada']);
    assert.equal(e.cast[1].guest, true);
    const before = seen.length;
    await rp.of(movie, null);
    assert.equal(seen.length, before, 'la segunda vez sale de lo guardado');
    assert.equal(rp.photoFile('../../etc'), null);
    delete process.env.TMDB_API_KEY;
    const off = new Reparto({ dataDir: tmp(), online: new Online({ dataDir: tmp() }) });
    assert.deepEqual(await off.of(movie, null), { cast: [{ name: 'Keanu Reeves', character: null, photo: null }], source: 'local' });
  } finally {
    delete process.env.TMDB_API_URL; delete process.env.TMDB_IMAGE_URL; delete process.env.TMDB_API_KEY;
  }
});

// ---------- Sonido ----------
function musicLib() {
  const songs = [];
  const res = new Map();
  const mk = (n, title, artist, genres, bpm, loud, bands, extra = {}) => {
    const id = String(n).padStart(16, '0');
    songs.push({ id, kind: 'audio', title, artist, genres, bpm, year: 2000, key: 'La menor', ...extra });
    res.set(id, { bpm, key: 'La menor', sound: { bands, centroid: 1500 + loud * 20, flux: 0.2, fluxVar: 0.1, loud, dyn: 3, chroma: new Array(12).fill(1 / 12) } });
  };
  const soft = [-5, 2, 4, 3, 1, -2, -6, -12];
  const hard = [3, 5, 2, 0, 0, 1, 2, -1];
  mk(1, 'Canción A', 'Artista A', ['Salsa'], 98, -20, soft);
  mk(2, 'Canción B', 'Artista B', ['Salsa'], 100, -19, soft);
  mk(3, 'Canción C', 'Artista C', ['Bolero'], 96, -21, soft);
  mk(4, 'Canción D', 'Artista D', ['Rock'], 150, -8, hard);
  mk(5, 'Canción E', 'Artista E', ['Metal'], 160, -7, hard);
  mk(6, 'Canción F', 'Artista F', ['Rock'], 130, -12, [0, 4, 3, 2, 1, 0, -2, -6]);
  mk(7, 'Canción A', 'Artista A', ['Salsa'], 98, -20, soft, { album: 'Grandes éxitos' }); // la misma en otro disco
  mk(8, 'Sin analizar', 'Artista A', ['Salsa'], 99, null, null);
  res.delete('0000000000000008');
  const analysis = { status: { done: 7, running: false }, result: (it) => res.get(it.id) || null, publicStatus: () => ({}) };
  return { lib: fakeLib(songs), analysis, songs };
}
test('sonido: parecidas, radio y camino con la huella; sin huella, por etiquetas', async () => {
  const { lib, analysis } = musicLib();
  const ia = new Ia({ dataDir: tmp() });
  const so = new Sonido({ audioAnalysis: analysis, ia });
  so.ensure(lib);
  assert.equal(so.vecs.size, 7);
  const id = (n) => String(n).padStart(16, '0');
  let r = await so.similar(id(1), { size: 3 });
  assert.equal(r.mode, 'sonido');
  assert.deepEqual(r.songs.map((s) => s.title).slice(0, 2).sort(), ['Canción B', 'Canción C']);
  assert.ok(!r.songs.some((s) => s.title === 'Canción A'), 'la misma canción de otro disco no cuenta');
  r = await so.radio(id(1), { size: 6, rand: () => 0 });
  assert.equal(r.songs[0].id, id(1));
  assert.equal(new Set(r.songs.map((s) => s.id)).size, r.songs.length);
  r = await so.path(id(1), id(5), { steps: 5 });
  assert.equal(r.songs[0].id, id(1));
  assert.equal(r.songs.at(-1).id, id(5));
  assert.equal(r.songs[2].title, 'Canción F', 'el punto medio entre suave y fuerte');
  r = await so.similar(id(8), { size: 3 });
  assert.equal(r.mode, 'etiquetas');
  assert.match(r.note, /todavía no/);
  assert.equal(await so.similar('nada'), null);
  // Con AudioMuse-AI al lado, se le pregunta primero.
  ia.saveSettings({ audiomuseUrl: `${M}/am` });
  r = await so.similar(id(1), { size: 5 });
  assert.equal(r.mode, 'audiomuse');
  assert.deepEqual(r.songs.map((s) => s.title), ['Canción C', 'Canción D', 'Canción E']);
  assert.equal(seen.find((x) => x.path === '/am/api/search_tracks').query.artist, 'Artista A');
});

// ---------- Playlists por descripción ----------
test('playlist por descripción sin IA: ánimo, género, BPM y una razón por canción', async () => {
  const { songs, analysis } = musicLib();
  const d = new Describir({ ia: new Ia({ dataDir: tmp() }), audioAnalysis: analysis });
  const r = await d.make('salsa para cocinar un domingo', songs, { size: 5, rand: () => 0.5 });
  assert.equal(r.mode, 'etiquetas');
  assert.equal(r.name, 'Para cocinar');
  assert.ok(r.songs.length >= 2);
  assert.ok(r.songs.every((s) => /salsa|bolero/i.test(songs.find((x) => x.id === s.id).genres.join(' '))), JSON.stringify(r.songs));
  assert.match(r.songs[0].why, /Salsa.*BPM.*cocinar/);
  const party = await d.make('rock para el gimnasio', songs, { size: 5, rand: () => 0.5 });
  assert.equal(party.songs[0].title.startsWith('Canción D') || party.songs[0].title.startsWith('Canción E'), true);
  await assert.rejects(d.make('xx', songs), /Escribe/);
  await assert.rejects(d.make('zzzz qqqq', songs), /No encontré/);
});

test('playlist por descripción con modelo de lenguaje (falso) y respaldo si falla', async () => {
  const { songs, analysis } = musicLib();
  const ia = new Ia({ dataDir: tmp() });
  ia.saveSettings({ chatUrl: `${M}/oa`, chatModel: 'llama3.2', chatKey: 'secreto' });
  const d = new Describir({ ia, audioAnalysis: analysis });
  const r = await d.make('salsa para cocinar un domingo', songs, { size: 5, rand: () => 0.5 });
  assert.equal(r.mode, 'ia');
  assert.equal(r.name, 'Domingo en la cocina');
  assert.equal(r.songs.length, 3, 'sin repetidas ni inventadas');
  assert.equal(r.songs[0].why, 'Salsa alegre para picar cebolla');
  const sent = seen.filter((x) => x.path === '/oa/v1/chat/completions').at(-1).body;
  assert.match(sent.messages[1].content, /1\|Canción/);
  assert.match(sent.messages[1].content, /La biblioteca tiene 8 canciones/);
  ia.saveSettings({ chatKey: 'otra' });
  const back = await d.make('salsa para cocinar', songs, { size: 5 });
  assert.equal(back.mode, 'etiquetas');
  assert.match(back.note, /sin IA/);
});
