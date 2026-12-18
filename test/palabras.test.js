// Letras palabra por palabra: tiempos del archivo, estimados por lo largo de cada palabra, o de whisper.cpp.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Palabras, estimateWords, alignWords, parseWhisperJson } = require('../src/palabras');

const lines = [{ t: 1000, text: 'Pura vida mae' }, { t: 4000, text: 'qué rico el café' }, { t: 9000, text: '' }];

test('estimado: reparte cada línea según lo largo de las palabras, en orden y sin pasarse', () => {
  const out = estimateWords(lines, { durationMs: 12000 });
  assert.deepEqual(out[0].words.map((w) => w.w), ['Pura', 'vida', 'mae']);
  assert.equal(out[0].words[0].t, 1000);
  assert.ok(out[0].estimated);
  for (const l of out.slice(0, 2)) {
    for (let i = 1; i < l.words.length; i++) assert.ok(l.words[i].t > l.words[i - 1].t);
  }
  assert.ok(out[0].words.at(-1).t < 4000, 'no se mete en la línea siguiente');
  // «café» es más larga que «el»: el espacio antes de «café» es menor que el de «rico» a «el»... y «qué» a «rico» es corto.
  const w = out[1].words.map((x) => x.t);
  assert.ok(w[2] - w[1] > w[3] - w[2], 'rico dura más que el');
  assert.equal(out[2].words, undefined, 'una línea vacía queda igual');
});

test('whisper: lee el JSON y pone los tiempos reales; si no coincide casi nada, no sirve', () => {
  const json = JSON.stringify({ transcription: [
    { offsets: { from: 980, to: 1300 }, text: ' Pura' }, { offsets: { from: 1500, to: 1800 }, text: ' vida' },
    { offsets: { from: 2600, to: 2900 }, text: ' mae.' }, { offsets: { from: 3000, to: 3100 }, text: ' [Música]' },
    { offsets: { from: 4100, to: 4300 }, text: ' Que' }, { offsets: { from: 5200, to: 5600 }, text: ' rico' },
    { offsets: { from: 6900, to: 7200 }, text: ' café' }] });
  const heard = parseWhisperJson(json);
  assert.equal(heard.length, 6, 'sin [Música]');
  const out = alignWords(lines, heard);
  assert.deepEqual(out[0].words.map((w) => w.t), [1000, 1500, 2600]);
  const l2 = out[1].words;
  assert.deepEqual(l2.map((w) => w.w), ['qué', 'rico', 'el', 'café']);
  assert.equal(l2[0].t, 4100, 'qué = que (sin tildes)');
  assert.ok(l2[2].t > 5200 && l2[2].t < 6900, '«el» no se oyó: queda entre sus vecinas');
  assert.equal(alignWords(lines, [{ t: 1000, w: 'hello' }, { t: 2000, w: 'world' }]), null);
});

test('la letra que va a las apps: del archivo tal cual, de whisper si ya pasó, si no estimada', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-palabras-'));
  const p = new Palabras({ dataDir: dir });
  const item = { id: '1'.repeat(16), size: 10, duration: 12 };
  const own = { synced: [{ t: 0, text: 'a b', words: [{ t: 0, w: 'a' }, { t: 300, w: 'b' }] }] };
  assert.equal(p.enhance(item, own).wordsFrom, 'archivo');
  const l = { synced: lines, plain: null, source: 'LRCLIB' };
  const est = p.enhance(item, l);
  assert.equal(est.wordsFrom, 'estimado');
  assert.ok(est.synced[0].words.length === 3);
  p.store.set(item.id, { size: 10, lines: [[{ t: 1000, w: 'Pura' }], [], []] });
  const wh = p.enhance(item, l);
  assert.equal(wh.wordsFrom, 'whisper');
  assert.deepEqual(wh.synced[0].words, [{ t: 1000, w: 'Pura' }]);
  assert.equal(p.enhance(item, null), null);
  assert.match(p.info().install, /instalar-whisper/);
});
