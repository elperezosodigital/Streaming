// Escuchar juntos (Jam) y playlists compartidas.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Jams } = require('../src/jam');
const { Personal } = require('../src/personal');

const ana = { id: 'aaaaaaaaaaaa', name: 'Ana' };
const beto = { id: 'bbbbbbbbbbbb', name: 'Beto' };
const s = (n) => n.toString(16).padStart(16, '0');

test('Jam: una persona empieza, otra entra, cualquiera controla y agrega', async () => {
  let t = 1000000;
  const j = new Jams({ now: () => t });
  const v = j.start(ana, { queue: [s(1), s(2), s(3)], index: 0, position: 10, playing: true });
  assert.match(v.code, /^\d{4}$/);
  t += 5000;
  assert.strictEqual(Math.round(j.view(j.get(v.code)).position), 15, 'la posición avanza sola mientras suena');
  const joined = j.join(beto, v.code);
  assert.deepStrictEqual(joined.members.map((m) => m.name), ['Ana', 'Beto']);
  // Beto pausa: Ana se entera por la espera larga.
  const waiting = j.wait(v.code, joined.version, 5000);
  j.update(beto, v.code, { playing: false, position: 20 });
  const seen = await waiting;
  assert.strictEqual(seen.playing, false);
  assert.strictEqual(seen.by, 'Beto');
  // Agregados van después de la que suena, en orden.
  j.add(beto, v.code, [s(9)]);
  const after = j.add(ana, v.code, [s(8)]);
  assert.deepStrictEqual(after.queue, [s(1), s(9), s(8), s(2), s(3)]);
  assert.strictEqual(after.addedBy[1], 'Beto');
  assert.strictEqual(j.of(beto.id).code, v.code);
  // Si sale quien la empezó, se termina para todos.
  const end = j.wait(v.code, after.version, 5000);
  j.leave(ana, v.code);
  assert.strictEqual((await end).ended, true);
  assert.strictEqual(j.of(beto.id), null);
});

test('Jam: quien no está en la sesión no la puede cambiar', () => {
  const j = new Jams();
  const v = j.start(ana, { queue: [s(1)] });
  assert.throws(() => j.update(beto, v.code, { playing: false }), /No está/);
});

test('Playlist compartida: otros la ven y agregan; solo el dueño la renombra o borra', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-pl-'));
  const p = new Personal(dir);
  const pl = p.createPlaylist(ana.id, { name: 'Paseo', songs: [s(1)], shared: true }, 'cccccccccccc');
  p.createPlaylist(ana.id, { name: 'Privada' }, 'dddddddddddd');
  p.changeSongs(beto.id, { add: [s(5)] });
  const shared = p.sharedPlaylists(beto.id);
  assert.deepStrictEqual(shared.map((x) => x.name), ['Paseo']);
  assert.strictEqual(shared[0].owner, ana.id);
  const after = p.changeShared(beto.id, pl.id, { add: [s(2)] });
  assert.deepStrictEqual(after.songs, [s(1), s(2)]);
  assert.strictEqual(after.addedBy[s(2)], beto.id);
  assert.deepStrictEqual(p.playlist(ana.id, pl.id).songs, [s(1), s(2)], 'el cambio queda en la de Ana');
  assert.throws(() => p.changeShared(beto.id, 'dddddddddddd', { add: [s(3)] }), /No existe/);
  p.changePlaylist(ana.id, pl.id, { shared: false });
  assert.deepStrictEqual(p.sharedPlaylists(beto.id), []);
});

test('Ver juntos: la sesión de video dice que es de video', () => {
  const j = new Jams();
  const v = j.start({ id: 'a', name: 'Ana' }, { queue: ['0123456789abcdef'], position: 30, playing: false, kind: 'video' });
  assert.equal(v.kind, 'video');
  assert.equal(v.current, '0123456789abcdef');
  assert.equal(v.position, 30);
  assert.equal(j.start({ id: 'b', name: 'Beto' }, { queue: ['0123456789abcdef'] }).kind, 'music');
  assert.equal(j.start({ id: 'c', name: 'Caro' }, { kind: 'otra' }).kind, 'music');
});

test('Juntos: las sesiones sobreviven a un reinicio del servidor (se guardan en el disco)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'juntos-'));
  const file = path.join(dir, 'juntos.json');
  let t = 1000000;
  const a = new Jams({ now: () => t, file });
  const v = a.start(ana, { queue: [s(7)], index: 0, position: 100, playing: false, kind: 'video' });
  a.join(beto, v.code);
  a.flush();
  t += 20 * 60000; // 20 minutos en pausa y el servidor se actualiza
  const b = new Jams({ now: () => t, file });
  const back = b.view(b.get(v.code));
  assert.strictEqual(back.kind, 'video');
  assert.strictEqual(back.position, 100, 'sigue en el mismo segundo de la pausa');
  assert.strictEqual(back.playing, false);
  assert.deepStrictEqual(back.members.map((m) => m.name), ['Ana', 'Beto']);
  // Una que estaba corriendo vuelve en pausa, en el segundo al que había llegado.
  const c = a.start(beto, { queue: [s(8)], index: 0, position: 10, playing: true, kind: 'video' });
  a.flush();
  t += 5000;
  const d = new Jams({ now: () => t, file });
  const run = d.view(d.get(c.code));
  assert.strictEqual(run.playing, false);
  assert.ok(Math.abs(run.position - 15) < 1, 'avanzó lo que había corrido antes del reinicio');
  fs.rmSync(dir, { recursive: true, force: true });
});
