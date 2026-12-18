// Ideas 9 a 16 de inteligencia artificial, con servidores falsos (nada sale a internet):
// un proveedor de IA compatible con OpenAI, un servicio de voz, CompreFace (caras), el de Immich (fotos) y DeepL.
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { IaServicios, TrabajoNocturno, baseUrl, parseCues, toSrt } = require('../src/ia-servicios');
const { Traductor, Resumen, LABEL } = require('../src/ia-subtitulos');
const { Capitulos, agrupar, deArchivo, detectar } = require('../src/ia-capitulos');
const { Caras, tramos } = require('../src/ia-caras');
const { Mejorar, bajaResolucion } = require('../src/ia-mejorar');
const { Locutor, horaTexto } = require('../src/ia-locutor');
const { Asistente } = require('../src/ia-asistente');
const { Fotos, leerExif } = require('../src/ia-fotos');
const { Fondo } = require('../src/fondo');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tv-ia-'));
let ffmpeg = true;
try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); } catch { ffmpeg = false; }
const ff = (args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { stdio: 'ignore' });

// ---------- Servidor falso genérico: cada prueba pone su manejador ----------
let fake; let fakeUrl; let handler = () => ({ status: 404, body: {} });
const seen = [];
before(async () => {
  fake = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const raw = Buffer.concat(chunks);
      let body = null;
      try { body = JSON.parse(raw.toString()); } catch { body = raw; }
      seen.push({ method: req.method, url: req.url, headers: req.headers, body });
      const r = await handler(req, body, raw);
      if (Buffer.isBuffer(r.body)) { res.writeHead(r.status || 200, { 'Content-Type': r.type || 'application/octet-stream' }); return res.end(r.body); }
      res.writeHead(r.status || 200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r.body));
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  fakeUrl = `http://127.0.0.1:${fake.address().port}`;
});
after(() => fake.close());

// Respuesta del chat (formato OpenAI).
const reply = (content, toolCalls) => ({ status: 200, body: { choices: [{ message: { role: 'assistant', content, tool_calls: toolCalls } }] } });
const lastUser = (body) => [...body.messages].reverse().find((m) => m.role === 'user').content;

function nuevaIa(extra = {}) {
  const dir = tmp();
  const ia = new IaServicios({ dataDir: dir, online: extra.online || null });
  ia.save({ proveedor: { url: fakeUrl, modelo: 'prueba', clave: 'secreta' }, noche: { desde: 0, hasta: 0 }, ...extra.save });
  return { ia, dir };
}

// ---------- Básicos ----------
test('dirección del proveedor: sin ruta se agrega /v1; con ruta se respeta', () => {
  assert.equal(baseUrl('http://localhost:11434'), 'http://localhost:11434/v1');
  assert.equal(baseUrl('http://localhost:11434/'), 'http://localhost:11434/v1');
  assert.equal(baseUrl('https://openrouter.ai/api/v1/'), 'https://openrouter.ai/api/v1');
  assert.equal(baseUrl(''), '');
  assert.equal(baseUrl('no es url'), '');
});

test('subtítulos: SRT y WebVTT a líneas con tiempo, y de vuelta a SRT', () => {
  const srt = '1\n00:00:01,500 --> 00:00:03,000\nHello there\n\n2\n00:01:02,000 --> 00:01:04,250\n<i>How are you?</i>\nFine\n';
  const cues = parseCues(srt);
  assert.equal(cues.length, 2);
  assert.equal(cues[1].start, 62);
  assert.equal(cues[1].end, 64.25);
  const back = parseCues(toSrt(cues));
  assert.deepEqual(back, cues);
  assert.equal(parseCues('WEBVTT\n\n00:00:05.000 --> 00:00:06.000\nHola').length, 1);
});

test('ajustes: las claves nunca salen y se pueden borrar; horario de noche', () => {
  const { ia } = nuevaIa();
  const pub = ia.publicSettings();
  assert.equal(pub.proveedor.clave, undefined);
  assert.equal(pub.proveedor.tieneClave, true);
  ia.save({ proveedor: { clave: '' } });
  assert.equal(ia.cfg().proveedor.clave, 'secreta', 'vacío deja la clave');
  ia.save({ proveedor: { clave: null } });
  assert.equal(ia.cfg().proveedor.clave, '', 'null la borra');
  assert.throws(() => ia.save({ proveedor: { url: 'ftp://x' } }), /http/);
  ia.save({ noche: { desde: 23, hasta: 6 } });
  assert.equal(ia.esDeNoche(new Date(2026, 0, 1, 23, 30)), true);
  assert.equal(ia.esDeNoche(new Date(2026, 0, 1, 3, 0)), true);
  assert.equal(ia.esDeNoche(new Date(2026, 0, 1, 12, 0)), false);
  ia.save({ funciones: { asistente: false } });
  assert.equal(ia.estado().asistente.listo, false);
  assert.equal(ia.estado().asistente.activa, false);
});

test('sin proveedor cada función queda apagada y dice cómo activarla', async () => {
  const ia = new IaServicios({ dataDir: tmp() });
  const e = ia.estado();
  for (const k of ['resumen', 'asistente', 'locutor', 'caras']) {
    assert.equal(e[k].listo, false, k);
    assert.ok(e[k].falta, k);
  }
  assert.equal(e.capitulos.listo, true, 'los capítulos funcionan sin IA (Capítulo 1, 2…)');
  await assert.rejects(ia.chat([{ role: 'user', content: 'hola' }]), (err) => err.status === 409);
});

test('chat: manda modelo y clave, quita el <think> y lee las herramientas', async () => {
  const { ia } = nuevaIa();
  handler = (req, body) => {
    assert.equal(req.url, '/v1/chat/completions');
    assert.equal(req.headers.authorization, 'Bearer secreta');
    assert.equal(body.model, 'prueba');
    return reply('<think>mmm</think>Hola', [{ id: 'c1', type: 'function', function: { name: 'buscar', arguments: '{"texto":"x"}' } }]);
  };
  const r = await ia.chat([{ role: 'user', content: 'hola' }], { tools: [{ type: 'function', function: { name: 'buscar' } }] });
  assert.equal(r.content, 'Hola');
  assert.deepEqual(r.toolCalls[0], { id: 'c1', name: 'buscar', args: { texto: 'x' } });
  handler = () => ({ status: 401, body: {} });
  await assert.rejects(ia.chat([{ role: 'user', content: 'x' }]), /clave/);
  handler = () => reply('listo');
  assert.equal((await ia.probar()).ok, true);
});

// ---------- 9. Traducir subtítulos ----------
function videoConSubs(dir, lineas) {
  const file = path.join(dir, 'peli.en.srt');
  fs.writeFileSync(file, toSrt(lineas.map((t, i) => ({ start: i * 2, end: i * 2 + 1.5, text: t }))));
  return { id: 'a'.repeat(16), kind: 'video', category: 'movie', title: 'Peli', year: 2001, size: 10, mtime: 1,
    subtitles: [{ lang: 'en', label: 'Inglés' }], subFiles: [file] };
}
const metaFalso = { subtitle: (item, n) => fs.readFileSync(item.subFiles[n], 'utf8') };

test('traducir: por bloques con la IA, mismos tiempos, pista «Español (traducido)»', async () => {
  const { ia, dir } = nuevaIa();
  const item = videoConSubs(dir, Array.from({ length: 45 }, (_, i) => `Line ${i}`));
  let pedidos = 0;
  handler = (req, body) => {
    pedidos++;
    const lines = JSON.parse(lastUser(body).split('\n').slice(1).join('\n')).t;
    // El primer bloque vuelve con una línea de menos: se parte en dos y se vuelve a pedir.
    if (pedidos === 1) return reply(JSON.stringify({ t: lines.slice(1).map((l) => l.replace('Line', 'Línea')) }));
    return reply('```json\n' + JSON.stringify({ t: lines.map((l) => l.replace('Line', 'Línea')) }) + '\n```');
  };
  const t = new Traductor({ dataDir: dir, ia, fondo: null, meta: metaFalso, online: null });
  t.esperaMs = 10;
  t.start({ items: new Map([[item.id, item]]) });
  await t.idle();
  assert.equal(t.error, null);
  assert.ok(pedidos >= 3, 'el bloque malo se partió');
  const lab = item.subtitles.find((s) => s.translated);
  assert.equal(lab.label, LABEL);
  assert.equal(lab.lang, 'es');
  const out = parseCues(fs.readFileSync(item.subFiles[1], 'utf8'));
  assert.equal(out.length, 45);
  assert.equal(out[10].text, 'Línea 10');
  assert.equal(out[10].start, 20);
  assert.equal(t.pendientes().length, 0, 'ya no se vuelve a traducir');
  // Si ya trae español, no se traduce.
  assert.equal(t.necesita({ kind: 'video', subtitles: [{ lang: 'es' }, { lang: 'en' }], subFiles: ['a', 'b'] }), false);
  assert.equal(t.necesita({ kind: 'video', subtitles: [{ lang: 'es', forced: true }, { lang: 'en' }], subFiles: ['a', 'b'] }), true, 'los forzados no cuentan');
});

test('traducir: con DeepL si no hay proveedor de IA', async () => {
  const dir = tmp();
  const ia = new IaServicios({ dataDir: dir, online: { deeplKey: 'k:fx' } });
  ia.save({ noche: { desde: 0, hasta: 0 } });
  const item = videoConSubs(dir, ['Hello', 'Bye']);
  process.env.DEEPL_API_URL = fakeUrl;
  handler = (req, body) => {
    assert.equal(req.url, '/v2/translate');
    assert.equal(req.headers.authorization, 'DeepL-Auth-Key k:fx');
    return { body: { translations: body.text.map((x) => ({ text: x === 'Hello' ? 'Hola' : 'Adiós' })) } };
  };
  const t = new Traductor({ dataDir: dir, ia, fondo: null, meta: metaFalso, online: { deeplKey: 'k:fx' } });
  assert.equal(t.motor(), 'deepl');
  t.start({ items: new Map([[item.id, item]]) });
  await t.idle();
  delete process.env.DEEPL_API_URL;
  assert.deepEqual(parseCues(fs.readFileSync(item.subFiles[1], 'utf8')).map((c) => c.text), ['Hola', 'Adiós']);
});

test('traducir: espera la noche y el turno de fondo', async () => {
  const { ia, dir } = nuevaIa();
  ia.save({ noche: { desde: 23, hasta: 6 } });
  ia.now = () => new Date(2026, 0, 1, 12, 0);
  const fondo = new Fondo({});
  const item = videoConSubs(dir, ['Hi']);
  handler = (req, body) => reply(JSON.stringify({ t: ['Hola'] }));
  const t = new Traductor({ dataDir: dir, ia, fondo, meta: metaFalso, online: null });
  t.esperaMs = 10;
  t.start({ items: new Map([[item.id, item]]) });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(item.subtitles.length, 1, 'de día no trabaja');
  assert.equal(t.status().pending, 1);
  fondo.busy = () => 'alguien está viendo video';
  t.hacerAhora();
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(item.subtitles.length, 1, 'aunque sea «ahora», espera el turno');
  fondo.busy = () => null;
  await t.idle();
  assert.equal(item.subtitles.length, 2);
  assert.equal(fondo.holder, null, 'suelta el turno');
});

// ---------- 10. Resumen hasta donde voy ----------
test('resumen: solo lo dicho hasta el minuto y las sinopsis de lo ya visto', async () => {
  const { ia, dir } = nuevaIa();
  const file = path.join(dir, 'ep.es.srt');
  fs.writeFileSync(file, toSrt([{ start: 10, end: 12, text: 'Antes del corte' }, { start: 600, end: 602, text: 'SECRETO DEL FINAL' }]));
  const ep1 = { id: '1'.repeat(16), kind: 'video', showId: 's'.repeat(16), showName: 'Serie', season: 1, episode: 1, title: 'Uno', plot: 'Pasó lo primero.', duration: 1200 };
  const ep2 = { id: '2'.repeat(16), kind: 'video', showId: 's'.repeat(16), showName: 'Serie', season: 1, episode: 2, title: 'Dos', duration: 1200,
    subtitles: [{ lang: 'es', label: 'Español' }], subFiles: [file] };
  const ep3 = { id: '3'.repeat(16), kind: 'video', showId: 's'.repeat(16), showName: 'Serie', season: 1, episode: 3, title: 'Tres', plot: 'Lo de después.', duration: 1200 };
  const library = { items: new Map([ep1, ep2, ep3].map((e) => [e.id, e])) };
  let prompt = '';
  handler = (req, body) => { prompt = lastUser(body) + body.messages[0].content; return reply('Resumen sin spoilers.'); };
  const r = new Resumen({ ia, meta: metaFalso, library });
  const progress = { [ep1.id]: { finished: true, updatedAt: 1 }, [ep2.id]: { t: 300, updatedAt: 2 } };
  const out = await r.hastaAqui({ item: ep2, t: 300, progress });
  assert.equal(out.texto, 'Resumen sin spoilers.');
  assert.match(prompt, /Antes del corte/);
  assert.match(prompt, /Pasó lo primero/);
  assert.doesNotMatch(prompt, /SECRETO DEL FINAL/);
  assert.doesNotMatch(prompt, /Lo de después/);
  assert.match(prompt, /sin adelantar/i);
  // Desde la ficha de la serie: el episodio a medias más reciente.
  assert.equal(r.puntoDeSerie(ep1.showId, progress).item.id, ep2.id);
  await assert.rejects(r.hastaAqui({ item: { id: 'x'.repeat(16), kind: 'video', title: 'Sin nada' }, t: 50 }), (e) => e.status === 422);
});

// ---------- 11. Capítulos ----------
test('capítulos: se agrupan en 8 a 15, prefiriendo cambios de escena junto a silencios', () => {
  const D = 7200;
  const cortes = []; for (let t = 37; t < D; t += 41) cortes.push(t);
  const silencios = [{ start: 895, end: 899 }, { start: 3590, end: 3600 }];
  const s = agrupar({ cortes, silencios, duracion: D });
  assert.ok(s.length >= 8 && s.length <= 15, `fueron ${s.length}`);
  assert.equal(s[0], 0);
  assert.ok(s.includes(3600), 'el silencio largo marca un capítulo');
  for (let i = 1; i < s.length; i++) assert.ok(s[i] > s[i - 1]);
  assert.equal(agrupar({ cortes: [], silencios: [], duracion: 10800 }).length, 15, 'sin cortes: parejos');
  assert.equal(agrupar({ duracion: 0 }).length, 1);
  assert.deepEqual(deArchivo([{ start_time: '0', tags: { title: 'Chapter 01' } }, { start_time: '300.5', tags: { title: 'La boda' } }]),
    [{ t: 0, titulo: 'Capítulo 1' }, { t: 300.5, titulo: 'La boda' }]);
});

test('capítulos: ffmpeg ve los cambios de escena y los silencios; la IA les pone nombre', { skip: !ffmpeg }, async () => {
  const { ia, dir } = nuevaIa();
  const file = path.join(dir, 'video.mp4');
  // 4 escenas de colores (8 s cada una); sonido en las dos primeras, silencio en las otras.
  ff(['-f', 'lavfi', '-i', 'color=c=red:s=64x48:r=5:d=8', '-f', 'lavfi', '-i', 'color=c=blue:s=64x48:r=5:d=8',
    '-f', 'lavfi', '-i', 'color=c=green:s=64x48:r=5:d=8', '-f', 'lavfi', '-i', 'color=c=white:s=64x48:r=5:d=8',
    '-f', 'lavfi', '-i', 'sine=f=440:d=16', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono:d=16',
    '-filter_complex', '[0][1][2][3]concat=n=4:v=1:a=0[v];[4][5]concat=n=2:v=0:a=1[a]', '-map', '[v]', '-map', '[a]',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', file]);
  const d = await detectar(file);
  assert.ok(d, 'ffmpeg corrió');
  assert.ok(d.cortes.some((t) => Math.abs(t - 8) < 1) && d.cortes.some((t) => Math.abs(t - 24) < 1), `cortes: ${d.cortes}`);
  assert.ok(d.silencios.some((s) => Math.abs(s.start - 16) < 1.5), `silencios: ${JSON.stringify(d.silencios)}`);
  assert.ok(Math.abs(d.duracion - 32) < 1);

  const subs = path.join(dir, 'video.es.srt');
  fs.writeFileSync(subs, toSrt(Array.from({ length: 30 }, (_, i) => ({ start: i, end: i + 0.8, text: `Frase ${i}` }))));
  const item = { id: 'c'.repeat(16), kind: 'video', category: 'movie', title: 'Colores', file, size: 1, mtime: 1, duration: 32,
    subtitles: [{ lang: 'es' }], subFiles: [subs] };
  handler = (req, body) => {
    const partes = lastUser(body).split('\n').filter((l) => l.startsWith('Parte'));
    return reply(JSON.stringify({ titulos: partes.map((_, i) => `Escena ${i + 1}`) }));
  };
  const c = new Capitulos({ dataDir: dir, ia, fondo: null, meta: metaFalso });
  c.minDuracion = 0;
  c.start({ items: new Map([[item.id, item]]) });
  await c.idle(30000);
  const lista = c.de(item);
  assert.ok(lista.length >= 1);
  assert.equal(lista[0].t, 0);
  assert.equal(lista[0].titulo, 'Escena 1');
  assert.equal(c.store.get(item.id).src, 'auto');
});

// ---------- 14. Caras ----------
test('caras: reparto de TMDB enseñado una vez, fotos cada N s y tramos por persona', { skip: !ffmpeg }, async () => {
  const dir = tmp();
  const foto = path.join(dir, 'persona.jpg');
  ff(['-f', 'lavfi', '-i', 'color=c=gray:s=32x32', '-frames:v', '1', foto]);
  const online = { tmdbKey: 'x', tmdb: async (p) => { assert.equal(p, '/movie/77/credits'); return { cast: [
    { id: 1, name: 'Ana Actriz', character: 'Lola', profile_path: '/a.jpg' }, { id: 2, name: 'Sin Foto', character: 'X', profile_path: null }] }; },
    download: async () => foto };
  const ia = new IaServicios({ dataDir: dir, online });
  ia.save({ caras: { url: fakeUrl, clave: 'cf', cadaSegundos: 2 }, noche: { desde: 0, hasta: 0 } });
  const video = path.join(dir, 'v.mp4');
  ff(['-f', 'lavfi', '-i', 'testsrc=s=64x48:r=5:d=10', '-c:v', 'libx264', '-preset', 'ultrafast', video]);
  let registros = 0; let fotoN = 0;
  handler = (req) => {
    assert.equal(req.headers['x-api-key'], 'cf');
    if (req.url.startsWith('/api/v1/recognition/faces')) { registros++; assert.match(req.url, /subject=tmdb-1/); return { body: { subject: 'tmdb-1' } }; }
    if (req.url.startsWith('/api/v1/recognition/recognize')) {
      fotoN++;
      // Sale en las fotos 1 y 2 (0 y 2 s); en la 4 sale alguien que no es del reparto; en las demás no hay caras.
      if (fotoN <= 2) return { body: { result: [{ subjects: [{ subject: 'tmdb-1', similarity: 0.95 }] }] } };
      if (fotoN === 4) return { body: { result: [{ subjects: [{ subject: 'tmdb-999', similarity: 0.99 }] }] } };
      return { status: 400, body: { message: 'No face is found in the given image', code: 28 } };
    }
    return { status: 404, body: {} };
  };
  const item = { id: 'f'.repeat(16), kind: 'video', category: 'movie', title: 'Peli', tmdbId: 77, file: video, size: 1, mtime: 1 };
  const caras = new Caras({ dataDir: dir, ia, fondo: null, online, library: { shows: new Map() } });
  caras.start({ items: new Map([[item.id, item]]) });
  await caras.idle(30000);
  assert.equal(caras.error, null);
  assert.equal(registros, 1, 'solo quien tiene foto');
  assert.ok(fotoN >= 4);
  assert.deepEqual(caras.quien(item, 1).map((p) => p.nombre), ['Ana Actriz']);
  assert.equal(caras.quien(item, 1)[0].personaje, 'Lola');
  assert.deepEqual(caras.quien(item, 9), []);
  assert.equal(caras.fotoDe(1), foto);
  // Otro título con la misma actriz: no se vuelve a enseñar su cara.
  await caras.reparto({ tipo: 'movie', id: 77 });
  assert.equal(registros, 1);
  assert.deepEqual(tramos([0, 2, 4, 20], 2), [[0, 6], [20, 22]]);
});

// ---------- 16. Mejorar imagen ----------
test('mejorar: por pedazos con ffmpeg y queda la versión «Mejorada» con el audio original', { skip: !ffmpeg }, async () => {
  const { ia, dir } = nuevaIa();
  ia.save({ escalador: { modo: 'ffmpeg', alto: 240 } });
  const video = path.join(dir, 'sd.mp4');
  ff(['-f', 'lavfi', '-i', 'testsrc=s=160x120:r=10:d=5', '-f', 'lavfi', '-i', 'sine=d=5', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', video]);
  const item = { id: 'e'.repeat(16), kind: 'video', category: 'movie', title: 'Vieja', file: video, size: 1, mtime: 1, duration: 5, height: 120, width: 160 };
  assert.equal(bajaResolucion(item), true);
  assert.equal(bajaResolucion({ kind: 'video', height: 1080 }), false);
  const lib = { items: new Map([[item.id, item]]) };
  const mj = new Mejorar({ dataDir: dir, ia, fondo: null });
  mj.segundos.ffmpeg = 2;
  assert.equal(mj.resumen(lib).candidatos.length, 1);
  assert.equal(mj.pedir([item.id], lib), 1);
  await mj.idle(60000);
  assert.equal(mj.error, null);
  const f = mj.lista(item);
  assert.ok(f, 'quedó lista');
  const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,height', '-of', 'json', f]).toString());
  assert.equal(probe.streams.find((s) => s.codec_type === 'video').height, 240);
  assert.ok(probe.streams.some((s) => s.codec_type === 'audio'), 'con el audio original');
  assert.equal(mj.resumen(lib).pedidas[0].estado, 'lista');
  assert.equal(mj.resumen(lib).pedidas[0].total, 3);
  mj.quitar(item.id);
  assert.equal(mj.lista(item), null);
});

// ---------- 12. Locutor ----------
test('locutor: la IA escribe, la voz habla y queda el clip listo para la siguiente canción', async () => {
  const { ia, dir } = nuevaIa({ save: { voz: { tipo: 'api', url: fakeUrl, modelo: 'tts-1', voz: 'nova' } } });
  let speech = null;
  handler = (req, body) => {
    if (req.url === '/v1/audio/speech') { speech = body; return { body: Buffer.alloc(2000, 7), type: 'audio/mpeg' }; }
    assert.match(lastUser(body), /Pura Vida/);
    assert.match(lastUser(body), /Hora: 8:15 de la noche/);
    return reply('Son las 8:15 de la noche y aquí viene «Pura Vida» de Los Ticos.');
  };
  const loc = new Locutor({ dataDir: dir, ia, now: () => new Date(2026, 0, 1, 20, 15) });
  assert.equal(loc.listo, true);
  assert.equal(loc.activo('u1'), false);
  loc.setActivo('u1', true);
  const song = { id: '9'.repeat(16), kind: 'audio', title: 'Pura Vida', artist: 'Los Ticos', album: 'Costa' };
  const first = loc.preparar({ user: { id: 'u1', name: 'Ana' }, songs: [song] });
  assert.equal(first[song.id].listo, false);
  await loc.idle();
  const st = loc.estado('u1', song.id);
  assert.equal(st.listo, true);
  assert.match(st.texto, /8:15/);
  assert.equal(speech.voice, 'nova');
  assert.equal(speech.input, st.texto.replace(/[«»]/g, ''), 'sin comillas raras');
  assert.ok(loc.archivo(path.basename(st.url)));
  assert.equal(loc.archivo('../../etc/passwd'), null);
  assert.equal(horaTexto(new Date(2026, 0, 1, 9, 5)), '9:05 de la mañana');
});

// ---------- 13. Asistente ----------
test('asistente: busca con herramientas, pone música y respeta el perfil infantil', async () => {
  const { ia } = nuevaIa();
  const items = [
    { id: '1'.repeat(16), kind: 'video', category: 'movie', title: 'Toy Story', genres: ['Animación'], age: 0 },
    { id: '2'.repeat(16), kind: 'video', category: 'movie', title: 'Terror Total', genres: ['Terror'], age: 17 },
    { id: '3'.repeat(16), kind: 'audio', title: 'Yellow', artist: 'Coldplay', album: 'Parachutes' },
    { id: '4'.repeat(16), kind: 'audio', title: 'Clocks', artist: 'Coldplay', album: 'A Rush' },
  ];
  const a = new Asistente({ ia });
  const ctx = (kid) => ({ user: { name: 'Ana' }, kidAge: kid, publicMode: false, items: kid ? items.filter((i) => i.age == null || i.age <= kid) : items, shows: [], progress: {},
    autoplay: () => [items[3].id], recommend: () => [], continuing: () => [], friendsActivity: () => [] });
  let ronda = 0;
  handler = (req, body) => {
    ronda++;
    if (ronda === 1) return reply('', [{ id: 't1', type: 'function', function: { name: 'poner_musica', arguments: JSON.stringify({ parecido_a: 'Coldplay' }) } }]);
    const tool = body.messages.find((m) => m.role === 'tool');
    assert.match(tool.content, /canciones/);
    return reply('¡Listo! Puse música parecida a Coldplay.');
  };
  const r = await a.conversar(ctx(0), [{ role: 'user', content: 'pon algo como Coldplay' }]);
  assert.equal(r.respuesta, '¡Listo! Puse música parecida a Coldplay.');
  assert.equal(r.acciones[0].tipo, 'musica');
  assert.deepEqual(r.acciones[0].ids.slice(0, 2), [items[2].id, items[3].id]);
  // Perfil infantil: la película para adultos no existe ni para buscarla ni para abrirla.
  const salida = { acciones: [], fichas: [] };
  assert.equal(a.ejecutar(ctx(7), 'abrir_titulo', { id: items[1].id }, salida), 'Ese título no existe.');
  assert.deepEqual(a.buscar(ctx(7), 'terror', 'todo'), []);
  assert.equal(a.buscar(ctx(0), 'terror', 'todo')[0].titulo, 'Terror Total');
  a.ejecutar(ctx(7), 'abrir_titulo', { id: items[0].id }, salida);
  assert.deepEqual(salida.acciones[0], { tipo: 'abrir', id: items[0].id, clase: 'pelicula', titulo: 'Toy Story' });
  // Fuera de casa: solo herramientas de música.
  assert.deepEqual(a.herramientas({ publicMode: true }).map((h) => h.function.name), ['buscar_biblioteca', 'poner_musica']);
  await assert.rejects(a.conversar(ctx(0), []), (e) => e.status === 400);
});

// ---------- 15. Fotos ----------
// JPG con EXIF hecho a mano: fecha en que se tomó y orientación 6 (girada).
function conExif(jpg, fecha) {
  const b = fs.readFileSync(jpg);
  const tiff = Buffer.alloc(8 + 2 + 24 + 4 + 2 + 12 + 4 + 20);
  tiff.write('II', 0); tiff.writeUInt16LE(42, 2); tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(2, 8);
  tiff.writeUInt16LE(0x0112, 10); tiff.writeUInt16LE(3, 12); tiff.writeUInt32LE(1, 14); tiff.writeUInt16LE(6, 18);
  tiff.writeUInt16LE(0x8769, 22); tiff.writeUInt16LE(4, 24); tiff.writeUInt32LE(1, 26); tiff.writeUInt32LE(38, 30);
  tiff.writeUInt32LE(0, 34);
  tiff.writeUInt16LE(1, 38);
  tiff.writeUInt16LE(0x9003, 40); tiff.writeUInt16LE(2, 42); tiff.writeUInt32LE(20, 44); tiff.writeUInt32LE(56, 48);
  tiff.writeUInt32LE(0, 52);
  tiff.write(`${fecha}\0`, 56, 'ascii');
  const app1 = Buffer.concat([Buffer.from('Exif\0\0', 'binary'), tiff]);
  const head = Buffer.from([0xff, 0xe1, (app1.length + 2) >> 8, (app1.length + 2) & 0xff]);
  fs.writeFileSync(jpg, Buffer.concat([b.slice(0, 2), head, app1, b.slice(2)]));
}

test('fotos: fecha del EXIF, álbumes por carpeta, un día como hoy, búsqueda y miniaturas', { skip: !ffmpeg }, async () => {
  const dir = tmp();
  const root = path.join(dir, 'Fotos');
  fs.mkdirSync(path.join(root, 'Navidad 2019'), { recursive: true });
  fs.mkdirSync(path.join(root, 'Playa'), { recursive: true });
  fs.mkdirSync(path.join(root, '.thumbnails'), { recursive: true });
  const a = path.join(root, 'Navidad 2019', 'IMG_1.jpg');
  ff(['-f', 'lavfi', '-i', 'color=c=red:s=80x40', '-frames:v', '1', a]);
  conExif(a, '2019:12:18 10:30:00');
  assert.deepEqual(leerExif(fs.readFileSync(a)), { fecha: new Date(2019, 11, 18, 10, 30, 0).getTime(), orientacion: 6 });
  ff(['-f', 'lavfi', '-i', 'color=c=blue:s=40x40', '-frames:v', '1', path.join(root, 'Playa', 'sol.png')]);
  ff(['-f', 'lavfi', '-i', 'testsrc=s=64x48:r=5:d=2', '-c:v', 'libx264', '-preset', 'ultrafast', path.join(root, 'Playa', 'olas.mp4')]);
  fs.writeFileSync(path.join(root, '.thumbnails', 'x.jpg'), 'basura');
  fs.writeFileSync(path.join(root, 'notas.txt'), 'no es foto');

  const ia = new IaServicios({ dataDir: dir });
  const fotos = new Fotos({ dataDir: path.join(dir, 'data'), ia });
  await fotos.scan([{ id: 'lib1', name: 'Fotos de la casa', type: 'photos', paths: [root] }, { id: 'm', type: 'music', paths: [] }]);
  assert.equal(fotos.fotos.size, 3);
  const all = await fotos.lista();
  assert.equal(all.fotos.length, 3);
  const nav = all.fotos.find((f) => f.albumNombre === 'Navidad 2019');
  assert.equal(nav.fecha, new Date(2019, 11, 18, 10, 30).getTime());
  assert.equal(all.fotos[all.fotos.length - 1].id, nav.id, 'la más vieja al final');
  assert.equal(all.fotos.filter((f) => f.tipo === 'video').length, 1);
  const albumes = fotos.albumes();
  assert.deepEqual(albumes.map((x) => x.nombre).sort(), ['Navidad 2019', 'Playa']);
  assert.equal((await fotos.lista({ album: albumes.find((x) => x.nombre === 'Playa').id })).fotos.length, 2);
  // Un día como hoy (18 de diciembre).
  const dia = fotos.diaComoHoy(new Date(2026, 11, 18));
  assert.equal(dia[0].anio, 2019);
  assert.equal(dia[0].hace, 7);
  // Búsqueda sin servicio: carpeta y fecha.
  assert.equal((await fotos.lista({ q: 'navidad' })).fotos.length, 1);
  assert.equal((await fotos.lista({ q: 'diciembre 2019' })).fotos.length, 1);
  assert.equal((await fotos.lista({ anio: 2019 })).fotos.length, 1);
  // Miniatura cuadrada y la foto en grande.
  const mini = await fotos.mini(nav.id);
  const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'json', mini]).toString());
  assert.deepEqual([probe.streams[0].width, probe.streams[0].height], [320, 320]);
  assert.ok(await fotos.mini(all.fotos.find((f) => f.tipo === 'video').id), 'también de los videos');
  assert.equal((await fotos.ver(nav.id)).mime, 'image/jpeg');
  assert.equal(fotos.get('../x'), null);
  // Volver a escanear sin cambios no relee nada (y conserva lo mismo).
  await fotos.scan([{ id: 'lib1', name: 'Fotos de la casa', type: 'photos', paths: [root] }]);
  assert.equal(fotos.fotos.size, 3);
});

test('fotos con el servicio de Immich: de noche huella CLIP y caras; buscar por texto y por persona', { skip: !ffmpeg }, async () => {
  const dir = tmp();
  const root = path.join(dir, 'Fotos');
  fs.mkdirSync(root, { recursive: true });
  for (const [name, color] of [['IMG_1', 'black'], ['IMG_2', 'yellow'], ['IMG_3', 'orange'], ['IMG_4', 'pink']]) {
    ff(['-f', 'lavfi', '-i', `color=c=${color}:s=200x200`, '-frames:v', '1', path.join(root, `${name}.jpg`)]);
  }
  const ia = new IaServicios({ dataDir: dir });
  ia.save({ fotosMl: { url: fakeUrl }, noche: { desde: 0, hasta: 0 } });
  const fotos = new Fotos({ dataDir: path.join(dir, 'data'), ia });
  // El servicio falso (las fotos van en orden de nombre): IMG_2 y IMG_3 son «perro» ([1,0,0]); las demás [0,1,0].
  // La misma persona sale en las 3 primeras; en la cuarta hay una cara muy chiquita.
  let n = 0;
  handler = (req, body, raw) => {
    assert.equal(req.url, '/predict');
    const text = raw.toString('latin1');
    if (/name="text"/.test(text)) return { body: { clip: JSON.stringify(/perro/.test(text) ? [1, 0, 0] : [0, 0, 1]) } };
    n++;
    const perro = n === 2 || n === 3;
    return { body: { clip: perro ? [1, 0, 0] : [0, 1, 0], imageWidth: 200, imageHeight: 200,
      'facial-recognition': n <= 3 ? [{ boundingBox: { x1: 10, y1: 10, x2: 90, y2: 90 }, embedding: JSON.stringify([0.5, 0.5, 0.1 * n]), score: 0.9 }]
        : [{ boundingBox: { x1: 0, y1: 0, x2: 10, y2: 10 }, embedding: [1, 0, 0], score: 0.9 }] } };
  };
  fotos.indice.pendientes = function pendientes() { return Object.getPrototypeOf(this).pendientes.call(this).sort((x, y) => fotos.get(x).f.localeCompare(fotos.get(y).f)); };
  await fotos.scan([{ id: 'l', name: 'Fotos', type: 'photos', paths: [root] }]);
  await fotos.indice.idle(30000);
  assert.equal(fotos.indice.error, null);
  assert.equal(fotos.indice.hechas(), 4);
  const r = await fotos.lista({ q: 'perro' });
  assert.equal(r.modo, 'ia');
  assert.equal(r.fotos.length, 2, 'solo las del perro pasan el parecido');
  assert.deepEqual(r.fotos.map((f) => path.basename(fotos.get(f.id).f)).sort(), ['IMG_2.jpg', 'IMG_3.jpg']);
  const ps = fotos.indice.personas();
  assert.equal(ps.length, 1, 'una persona con 3 fotos (la cara chiquita no cuenta)');
  assert.equal(ps[0].n, 3);
  fotos.indice.nombrar(ps[0].id, 'Tía Rosa');
  assert.equal(fotos.indice.personas()[0].nombre, 'Tía Rosa');
  assert.equal((await fotos.lista({ persona: ps[0].id })).fotos.length, 3);
  assert.equal(fotos.estado().ia, true);
});

test('trabajo nocturno: si se apaga la función, deja de trabajar', async () => {
  const { ia } = nuevaIa();
  const t = new TrabajoNocturno({ nombre: 'x', titulo: 'X', ia });
  let hechos = 0;
  t.pendientes = () => ['a', 'b'];
  t.hacer = async () => { hechos++; };
  t.puede = () => hechos < 1;
  t.esperaMs = 5;
  t.start({ items: new Map() });
  await t.idle();
  assert.equal(hechos, 1);
  assert.equal(t.status().listo, false);
});

test('sin proveedor propio usa el modelo de lenguaje de ⚙ Inteligencia artificial (data/ia.json)', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'ia.json'), JSON.stringify({ chatUrl: 'http://127.0.0.1:11434', chatModel: 'qwen2.5:3b', chatKey: '' }));
  const ia = new IaServicios({ dataDir: dir });
  assert.equal(ia.iaLista, true);
  assert.equal(ia.cfg().proveedor.modelo, 'qwen2.5:3b');
  assert.equal(ia.publicSettings().proveedor.heredado, true);
  ia.save({ proveedor: { url: fakeUrl, modelo: 'propio' } });
  assert.equal(ia.cfg().proveedor.modelo, 'propio', 'el propio manda');
  assert.equal(ia.cfg().proveedor.heredado, undefined);
});
