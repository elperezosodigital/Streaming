// HLS con dos personas viendo la misma película (Ver juntos): cada ffmpeg escribe en su propia carpeta, dos pedidos
// que llegan juntos no arrancan dos ffmpeg, y dos personas en partes distintas no se reinician una a la otra.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Hls } = require('../src/hls');

function fakeHls() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ticovibes-carriles-'));
  const hls = new Hls({ dataDir: root });
  const launched = [];
  // En vez de ffmpeg: «hace» 3 trozos desde donde arrancó, cada uno con el número de corrida adentro.
  hls.launch = (job) => {
    launched.push(job);
    job.proc = { kill() {} };
    for (let i = job.start; i < job.start + 3; i++) fs.writeFileSync(path.join(job.dir, `seg-${i}.ts`), job.id);
  };
  return { hls, launched, done: () => { clearInterval(hls.timer); fs.rmSync(root, { recursive: true, force: true }); } };
}
const item = { id: 'a'.repeat(16), kind: 'video', file: '/no/existe.mkv' };

test('dos pedidos que llegan juntos usan un solo ffmpeg', async () => {
  const { hls, launched, done } = fakeHls();
  try {
    const [a, b] = await Promise.all([hls.segment(item, '720', 50), hls.segment(item, '720', 51)]);
    assert.ok(a && b);
    assert.strictEqual(launched.length, 1);
    assert.strictEqual(path.dirname(a), path.dirname(b));
  } finally { done(); }
});

test('dos personas en partes distintas: cada ffmpeg en su carpeta y sin reiniciarse uno al otro', async () => {
  const { hls, launched, done } = fakeHls();
  try {
    const p1 = await hls.segment(item, '720', 100);
    const p2 = await hls.segment(item, '720', 10);
    assert.notStrictEqual(path.dirname(p1), path.dirname(p2), 'nunca dos ffmpeg en la misma carpeta');
    assert.ok(await hls.segment(item, '720', 101));
    assert.ok(await hls.segment(item, '720', 11));
    assert.strictEqual(launched.length, 2);
    // Un trozo trae lo de la corrida que lo hizo (no se mezclan).
    assert.strictEqual(fs.readFileSync(await hls.segment(item, '720', 102), 'utf8'), launched[0].id);
    // Una tercera parte apaga el ffmpeg más olvidado: nunca hay más de dos para el mismo video.
    launched[0].lastUse -= 60000;
    assert.ok(await hls.segment(item, '720', 500));
    assert.strictEqual(hls.runsOf(hls.key(item, '720')).filter((r) => r.alive).length, 2);
    assert.strictEqual(launched[0].alive, false);
  } finally { done(); }
});

test('un ffmpeg abandonado se apaga cuando el otro del mismo video sí se usa', () => {
  const { hls, done } = fakeHls();
  try {
    const now = Date.now();
    const killed = [];
    hls.jobs.set('k-720#1', { id: 'k-720#1', key: 'k-720', alive: true, lastUse: now - 30000, dir: '/nada', proc: { kill() { killed.push(1); } } });
    hls.jobs.set('k-720#2', { id: 'k-720#2', key: 'k-720', alive: true, lastUse: now, dir: '/nada', proc: { kill() { killed.push(2); } } });
    hls.sweep();
    assert.deepStrictEqual(killed, [1]);
  } finally { done(); }
});
