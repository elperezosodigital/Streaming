// Funciones tipo Netflix al ver: intro y créditos de las series, miniaturas al adelantar, idiomas del audio,
// subtítulos internos de los MKV y preferencias de cada persona. Usa ffmpeg de verdad (se salta si no hay).
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fingerprint, findShared, fromChapters } = require('../src/marcas');
const { videoPrefs } = require('../src/users');
const { trackLabel, lang2 } = require('../src/idiomas');
const { buildArgs } = require('../src/transcode');
const { buildHlsArgs } = require('../src/hls');

const R = 8000;
let hasFfmpeg = true;
try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); } catch { hasFfmpeg = false; }

// "Música" de la intro: acordes que cambian cada cuarto de segundo (siempre igual con la misma semilla).
function rng(seed) { let s = seed >>> 0; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }
function music(sec, seed) {
  const r = rng(seed); const out = new Float32Array(sec * R); let f = [300, 500, 700];
  for (let i = 0; i < out.length; i++) {
    if (i % (R / 4) === 0) f = [200 + r() * 1500, 200 + r() * 1500, 200 + r() * 2000];
    out[i] = 0.2 * (Math.sin(2 * Math.PI * f[0] * i / R) + Math.sin(2 * Math.PI * f[1] * i / R) + Math.sin(2 * Math.PI * f[2] * i / R));
  }
  return out;
}
function talk(sec) {
  const out = new Float32Array(sec * R); let f = 400;
  for (let i = 0; i < out.length; i++) { if (i % (R / 8) === 0) f = 100 + Math.random() * 2500; out[i] = 0.3 * Math.sin(2 * Math.PI * f * i / R) + 0.05 * (Math.random() - 0.5); }
  return out;
}
const cat = (...parts) => { const o = new Float32Array(parts.reduce((n, p) => n + p.length, 0)); let k = 0; for (const p of parts) { o.set(p, k); k += p.length; } return o; };

test('la huella encuentra la intro repetida entre dos episodios y no inventa una entre audios distintos', () => {
  const intro = music(40, 7);
  const a = cat(talk(30), intro, talk(60));
  const b = cat(talk(4), intro, talk(80));
  const s = findShared(fingerprint(a), fingerprint(b), { minSecs: 12, maxSecs: 150 });
  assert.ok(s, 'debía encontrar la intro');
  assert.ok(Math.abs(s.aStart - 30) < 2 && Math.abs(s.aEnd - 70) < 2, JSON.stringify(s));
  assert.ok(Math.abs(s.bStart - 4) < 2, JSON.stringify(s));
  assert.equal(findShared(fingerprint(talk(120)), fingerprint(talk(120)), { minSecs: 12 }), null);
});

test('los capítulos del MKV mandan: Intro y Créditos', () => {
  const ch = fromChapters([
    { start_time: '0', end_time: '62.5', tags: { title: 'Prólogo' } },
    { start_time: '62.5', end_time: '120', tags: { title: 'Opening' } },
    { start_time: '120', end_time: '2500', tags: { title: 'Capítulo 2' } },
    { start_time: '2500', end_time: '2600', tags: { title: 'End Credits' } },
  ], 2600);
  assert.deepEqual(ch, { intro: [62.5, 120], credits: 2500 });
});

test('nombres de idiomas y preferencias de video', () => {
  assert.equal(lang2('spa'), 'es');
  assert.equal(trackLabel({ lang: 'spa', title: 'Latino', channels: 6, kind: 'audio', n: 0 }), 'Español (Latino) · 5.1');
  assert.equal(trackLabel({ lang: 'eng', title: 'English', kind: 'sub', n: 1, forced: true }), 'Inglés (English) (solo partes en otro idioma)');
  assert.equal(trackLabel({ lang: null, title: null, kind: 'audio', n: 1, channels: 2 }), 'Pista 2 · Estéreo');
  const v = videoPrefs({ subSize: 'xl', subColor: 'rojo', autoNext: false, audioLang: 'es' });
  assert.equal(v.subSize, 'xl'); assert.equal(v.subColor, 'white'); assert.equal(v.autoNext, false); assert.equal(v.audioLang, 'es');
});

test('elegir otra pista de audio en la conversión y en HLS', () => {
  const info = { video: 'h264', width: 1280, audio: 'aac', audioTracks: [{ codec: 'aac' }, { codec: 'ac3' }] };
  const a = buildArgs('/x.mkv', info, 0, 'original', 1).join(' ');
  assert.match(a, /-map 0:a:1\?/);
  assert.match(a, /-c:a aac/); // AC-3 no va en el navegador: se convierte
  assert.match(buildArgs('/x.mkv', info, 0, 'original', 7).join(' '), /-map 0:a:0\?/); // no existe: la primera
  assert.match(buildHlsArgs({ kind: 'video', file: '/x.mkv' }, info, '720', 0, '/tmp/x', true, 1).join(' '), /-map 0:a:1\?/);
});

// ---------- De punta a punta con el servidor ----------
const PORT = 19080 + Math.floor(Math.random() * 800);
const base = `http://127.0.0.1:${PORT}`;
let server; let root; let token;
const api = (u, opts = {}) => fetch(`${base}${u}`, { ...opts, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(opts.headers || {}) } });

function writeWav(file, samples) {
  const buf = Buffer.alloc(44 + samples.length * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + samples.length * 2, 4); buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(R, 24);
  buf.writeUInt32LE(R * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36);
  buf.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i] * 30000))), 44 + i * 2);
  fs.writeFileSync(file, buf);
}

before(async () => {
  if (!hasFfmpeg) return;
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ticovibes-netflix-'));
  const dir = path.join(root, 'Series', 'Isla (2020)', 'Season 01');
  fs.mkdirSync(dir, { recursive: true });
  const intro = music(30, 11); const credits = music(25, 23);
  const srt = path.join(root, 'sub.srt');
  fs.writeFileSync(srt, '1\n00:00:01,000 --> 00:00:03,000\nHola, ¿cómo estás?\n');
  for (const [n, pre] of [[1, 6], [2, 15]]) {
    const wav = path.join(root, `e${n}.wav`);
    writeWav(wav, cat(talk(pre), intro, talk(140 - pre - 30 - 25), credits));
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:d=140:r=10', '-i', wav,
      '-f', 'lavfi', '-i', 'sine=f=300:d=140', '-i', srt, '-map', '0:v', '-map', '1:a', '-map', '2:a', '-map', '3:s',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '20', '-c:a', 'aac', '-c:s', 'srt',
      '-metadata:s:a:0', 'language=spa', '-metadata:s:a:1', 'language=eng', '-metadata:s:s:0', 'language=spa',
      path.join(dir, `Isla S01E0${n}.mkv`)]);
  }
  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD: '',
      DATA_DIR: path.join(root, 'data'), SHOW_DIRS: path.join(root, 'Series'), HWACCEL: 'none' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  await new Promise((resolve) => { const t = setInterval(() => { if (log.includes('listo')) { clearInterval(t); resolve(); } }, 50); });
  token = (await (await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Admin', pin: '123456' }) })).json()).token;
  // Esperar a que termine lo de segundo plano (marcas, subtítulos y miniaturas).
  for (let i = 0; i < 240 && !(log.includes('[marcas]') && (log.match(/\[subtítulos\]/g) || []).length >= 2 && (log.match(/\[miniaturas\]/g) || []).length >= 2); i++) {
    await new Promise((r) => setTimeout(r, 250));
  }
});

after(async () => {
  if (!server) return;
  if (server.exitCode === null) { const exited = new Promise((r) => server.once('exit', r)); server.kill(); await exited; }
  fs.rmSync(root, { recursive: true, force: true });
});

test('el servidor marca intro y créditos, idiomas, subtítulos internos y miniaturas', { skip: !hasFfmpeg }, async () => {
  const lib = await (await api('/api/library')).json();
  const eps = lib.items.filter((i) => i.showId).sort((a, b) => a.episode - b.episode);
  assert.equal(eps.length, 2);
  const [e1, e2] = eps;
  assert.ok(e1.intro && Math.abs(e1.intro[0] - 6) < 2 && Math.abs(e1.intro[1] - 36) < 2, `intro 1: ${JSON.stringify(e1.intro)}`);
  assert.ok(e2.intro && Math.abs(e2.intro[0] - 15) < 2, `intro 2: ${JSON.stringify(e2.intro)}`);
  assert.ok(e1.credits != null && Math.abs(e1.credits - 115) < 3, `créditos: ${e1.credits}`);
  assert.deepEqual(e1.audioTracks.map((t) => t.label), ['Español · Mono', 'Inglés · Mono']);
  const sub = e1.subtitles.find((s) => s.embedded);
  assert.ok(sub, 'faltan los subtítulos internos');
  assert.equal(sub.label, 'Español');
  const vtt = await (await api(`/api/subs/${e1.id}/${e1.subtitles.indexOf(sub)}`)).text();
  assert.match(vtt, /WEBVTT[\s\S]*Hola, ¿cómo estás\?/);
  const tp = await (await api(`/api/trickplay/${e1.id}`)).json();
  assert.equal(tp.ready, true);
  assert.equal(tp.count, 14);
  const img = await api(`/trickplay/${e1.id}/0.jpg`);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/jpeg');
  // HLS con el audio en inglés: la lista lleva ?a=1 en cada trozo.
  const m3u8 = await (await api(`/hls/${e1.id}/720/index.m3u8?a=1&token=${token}`)).text();
  assert.match(m3u8, /seg-0\.ts\?token=[^&\n]+&a=1/);
  // Preferencias de video de cada persona.
  const me = await (await api('/api/me', { method: 'PUT', body: JSON.stringify({ video: { subSize: 'l', autoSkipIntro: true } }) })).json();
  assert.equal(me.video.subSize, 'l');
  assert.equal(me.video.autoSkipIntro, true);
  const lib2 = await (await api('/api/library')).json();
  assert.equal(lib2.me.video.subSize, 'l');
});
