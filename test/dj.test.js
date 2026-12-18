// Mezcla tipo DJ: orden por tono (Camelot) y tempo, largo del cruce según el BPM y dónde baja el final.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { djOrder, transition, mixScore, bpmNear } = require('../src/dj');
const { fadeFrom } = require('../src/audio-dsp');

test('tempo: igual, mitad o doble pegan; muy distinto no', () => {
  assert.equal(bpmNear(120, 120), 1);
  assert.equal(bpmNear(120, 60), 1);
  assert.equal(bpmNear(120, 140), 0);
  assert.ok(bpmNear(120, 124) > 0.5);
});

test('orden DJ: cada canción sigue con la más compatible', () => {
  const from = { id: 'a', bpm: 120, camelot: '8A' };
  const songs = [
    { id: 'lejos', bpm: 90, camelot: '3B' },
    { id: 'vecina', bpm: 122, camelot: '9A' },
    { id: 'igual', bpm: 120, camelot: '8A' },
  ];
  const out = djOrder(from, songs).map((s) => s.id);
  assert.equal(out[0], 'igual');
  assert.equal(out[1], 'vecina');
  assert.equal(out[2], 'lejos');
  assert.ok(mixScore(from, songs[2]) > mixScore(from, songs[0]));
});

test('cruce: 16 tiempos al tempo, entre 4 y 12 s; empieza donde baja el final', () => {
  assert.deepEqual(transition({ bpm: 120, duration: 200 }, { bpm: 120 }), { seconds: 8, startAt: 192 });
  assert.equal(transition({ bpm: 60, duration: 200 }, { bpm: 60 }).seconds, 12);
  assert.equal(transition({ bpm: 200, duration: 200 }, { bpm: 200 }).seconds, 4.8);
  assert.equal(transition({ duration: 200 }, {}, { fallback: 6 }).seconds, 6);
  // El final baja desde el segundo 185: ahí empieza el cruce (y dura lo que da el tempo).
  assert.deepEqual(transition({ bpm: 120, duration: 200, fadeAt: 185 }, { bpm: 120 }), { seconds: 8, startAt: 185 });
  // Un final cortito: el cruce dura lo que dura ese final.
  assert.deepEqual(transition({ bpm: 120, duration: 200, fadeAt: 197 }, { bpm: 120 }), { seconds: 3, startAt: 197 });
  // Un final larguísimo (más de 40 s) no se toma en cuenta.
  assert.equal(transition({ bpm: 120, duration: 200, fadeAt: 100 }, { bpm: 120 }).startAt, 192);
});

test('dónde baja el final: con fade, de golpe y con silencio al final', () => {
  const fade = [...Array(60).fill(-12), ...Array.from({ length: 10 }, (_, i) => -12 - (i + 1) * 4)];
  const at = fadeFrom(fade);
  assert.ok(at >= 61 && at <= 64, `empieza a bajar cerca del 60 (dio ${at})`);
  assert.equal(fadeFrom(Array(60).fill(-12)), null, 'termina de golpe');
  assert.equal(fadeFrom([...Array(30).fill(-12), ...Array(5).fill(-120)]), 30);
  assert.equal(fadeFrom([...Array(30).fill(-12), ...Array(5).fill(-120)], { offset: 100 }), 130, 'con el desfase del final');
});

test('ffmpeg: el análisis encuentra el final que baja en un tono de prueba', { skip: spawnSync('ffmpeg', ['-version']).status !== 0 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-dj-'));
  const file = path.join(dir, 'fade.wav');
  // 40 s de tono y los últimos 10 s bajando.
  spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=40', '-af', 'afade=t=out:st=30:d=10', file]);
  const { Worker } = require('node:worker_threads');
  const w = new Worker(path.join(__dirname, '..', 'src', 'audio-worker.js'));
  const ask = (msg) => new Promise((resolve) => { w.once('message', (m) => resolve(m.result)); w.postMessage({ job: 1, ...msg }); });
  const full = await ask({ file });
  assert.ok(full.fadeAt >= 29 && full.fadeAt <= 36, `análisis completo: ${full.fadeAt}`);
  const tail = await ask({ file, mode: 'fade', seconds: 40 });
  assert.ok(tail.fadeAt >= 29 && tail.fadeAt <= 36, `solo el final: ${tail.fadeAt}`);
  await w.terminate();
  fs.rmSync(dir, { recursive: true, force: true });
});
