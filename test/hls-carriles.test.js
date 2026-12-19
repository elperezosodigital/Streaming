// HLS con dos personas viendo la misma película en partes distintas (Ver juntos): cada una tiene su ffmpeg
// («carril») y no se reinician uno al otro.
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
  const started = [];
  // En vez de ffmpeg: un trabajo que «hace» al instante 3 trozos desde donde arrancó.
  hls.start = async (item, quality, n, key, dir) => {
    hls.stop(key);
    hls.jobs.delete(key);
    fs.mkdirSync(dir, { recursive: true });
    for (let i = n; i < n + 3; i++) fs.writeFileSync(path.join(dir, `seg-${i}.ts`), 'x');
    const job = { start: n, dir, lastUse: Date.now(), alive: true, proc: { kill() {} } };
    hls.jobs.set(key, job);
    started.push({ key, n });
    return job;
  };
  return { hls, started, done: () => { clearInterval(hls.timer); fs.rmSync(root, { recursive: true, force: true }); } };
}

test('dos personas en partes distintas no se reinician el ffmpeg una a la otra', async () => {
  const { hls, started, done } = fakeHls();
  try {
    const item = { id: 'a'.repeat(16), kind: 'video', file: 'x.mkv' };
    assert.ok(await hls.segment(item, '720', 100)); // persona 1
    assert.ok(await hls.segment(item, '720', 10));  // persona 2, lejos: otro carril
    assert.deepStrictEqual(started.map((s) => s.key.split('#')[1]), ['0', '1']);
    // Cada una sigue en lo suyo sin arrancar nada nuevo.
    assert.ok(await hls.segment(item, '720', 101));
    assert.ok(await hls.segment(item, '720', 11));
    assert.ok(await hls.segment(item, '720', 102));
    assert.strictEqual(started.length, 2);
    // Una tercera parte reemplaza el carril que lleva más rato sin usarse.
    hls.jobs.get(`${hls.key(item, '720')}#0`).lastUse -= 60000;
    assert.ok(await hls.segment(item, '720', 500));
    assert.deepStrictEqual(started[2], { key: `${hls.key(item, '720')}#0`, n: 500 });
  } finally { done(); }
});

test('un carril abandonado se apaga cuando el otro sí se usa', () => {
  const { hls, done } = fakeHls();
  try {
    const now = Date.now();
    const killed = [];
    hls.jobs.set('k-720#0', { alive: true, lastUse: now - 30000, dir: '/nada', proc: { kill() { killed.push(0); } } });
    hls.jobs.set('k-720#1', { alive: true, lastUse: now, dir: '/nada', proc: { kill() { killed.push(1); } } });
    hls.sweep();
    assert.deepStrictEqual(killed, [0]);
    assert.ok(!hls.jobs.has('k-720#0') && hls.jobs.has('k-720#1'));
  } finally { done(); }
});
