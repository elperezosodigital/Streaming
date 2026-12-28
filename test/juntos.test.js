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
  // Si sale quien la empezó, la sesión sigue para los demás y la lleva el siguiente.
  j.leave(ana, v.code);
  const left = j.view(j.get(v.code));
  assert.strictEqual(left.hostId, beto.id);
  assert.deepStrictEqual(left.members.map((m) => m.name), ['Beto']);
  // «Terminar para todos» de quien la lleva sí la cierra.
  j.join(ana, v.code);
  const end = j.wait(v.code, j.get(v.code).version, 5000);
  j.leave(beto, v.code, { all: true });
  assert.strictEqual((await end).ended, true);
  assert.strictEqual(j.of(ana.id), null);
  // El último que sale la cierra.
  const w = j.start(ana, { queue: [s(1)] });
  j.leave(ana, w.code);
  assert.strictEqual(j.sessions.has(w.code), false);
});

test('Jam: lo que tarda en llegar un cambio no atrasa la sesión, y sin segundo sigue por donde iba', () => {
  let now = 1000000;
  const j = new Jams({ now: () => now });
  const v = j.start(ana, { queue: [s(1), s(2)], position: 0, playing: true });
  now += 30000;
  // Ana saltó a 1:00 hace 800 ms (red lenta).
  assert.strictEqual(j.update(ana, v.code, { position: 60, playing: true, at: now - 800 }).position, 60.8);
  // En pausa no se suma nada; una hora imposible no se cree.
  assert.strictEqual(j.update(ana, v.code, { position: 61, playing: false, at: now - 800 }).position, 61);
  assert.strictEqual(j.update(ana, v.code, { position: 61, playing: true, at: now - 60000 }).position, 61);
  assert.strictEqual(j.update(ana, v.code, { position: 61, playing: true, at: now + 5000 }).position, 61);
  // Solo cambia la fila: la canción sigue por donde iba.
  now += 5000;
  assert.strictEqual(j.update(ana, v.code, { queue: [s(1), s(3)] }).position, 66);
  // Pasa a la siguiente sin mandar la fila.
  const n = j.update(ana, v.code, { index: 1, position: 0, playing: true, at: now });
  assert.strictEqual(n.current, s(3));
  assert.deepStrictEqual(n.queue, [s(1), s(3)]);
  j.leave(ana, v.code);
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

test('Ver juntos: registro de quién movió qué y de los brincos que cuenta cada aparato', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'juntos-log-'));
  const logFile = path.join(dir, 'applogs', 'ver-juntos-servidor.txt');
  let t = Date.UTC(2026, 11, 24, 2, 0, 0);
  const j = new Jams({ now: () => t, logFile });
  const v = j.start(ana, { queue: [s(7)], index: 0, position: 600, playing: true, kind: 'video' });
  j.join(beto, v.code);
  t += 10000;
  j.update(ana, v.code, { position: 1150, playing: true }); // brinca 9 minutos
  t += 1000;
  j.update(beto, v.code, { position: 1151, playing: false });
  j.note(beto, v.code, 'iba en 19:11 y la sesión en 10:11: brinca para alcanzarla');
  assert.throws(() => j.note({ id: 'x', name: 'X' }, v.code, 'hola'), /No está/);
  const text = fs.readFileSync(logFile, 'utf8');
  const lines = text.split('\n');
  assert.match(lines[0], /Ver juntos/);
  assert.match(lines[1], /Beto \(aparato\): iba en 19:11/, 'lo más nuevo arriba');
  assert.match(text, /Ana: movió \+9:00 → 19:10 ▶ \(sesión iba en 10:10\)/);
  assert.match(text, /Beto: pausó → 19:11 ⏸/);
  assert.match(text, /Beto se unió/);
  // Otro arranque del servidor sigue el mismo archivo sin duplicar ni invertir.
  const k = new Jams({ now: () => t, logFile });
  const w = k.start(beto, { queue: [s(8)], index: 0, position: 0, playing: false, kind: 'video' });
  k.update(beto, w.code, { playing: true });
  const again = fs.readFileSync(logFile, 'utf8').split('\n');
  assert.match(again[1], /Beto: siguió/);
  assert.strictEqual(again.filter((l) => /Ana: movió/.test(l)).length, 1);
  assert.match(again[again.length - 1], /se unió|Ana: al día|Ana:/, 'lo más viejo abajo');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Ver juntos: un aparato que se recarga y manda 0:00 no arrastra a todos al principio', () => {
  let t = 1000000;
  const j = new Jams({ now: () => t });
  const v = j.start(ana, { queue: [s(7)], index: 0, position: 0, playing: true, kind: 'video' });
  j.join(beto, v.code);
  t += 57000;
  const r = j.update(ana, v.code, { queue: [s(7)], index: 0, position: 0, playing: true });
  assert.ok(Math.abs(r.position - 57) < 1, 'la sesión sigue en 0:57');
  assert.strictEqual(r.playing, true);
  // Pausar en 0:00 tras recargar tampoco la manda al principio, pero sí pausa.
  const p = j.update(beto, v.code, { position: 1, playing: false });
  assert.ok(Math.abs(p.position - 57) < 1);
  assert.strictEqual(p.playing, false);
  // Antes de los 30 s, volver al principio sí cuenta (alguien lo pidió al empezar).
  const w = j.start(beto, { queue: [s(8)], index: 0, position: 20, playing: false, kind: 'video' });
  assert.strictEqual(j.update(beto, w.code, { position: 0 }).position, 0);
  // Otro video en 0:00 sí cambia.
  const x = j.update(beto, w.code, { queue: [s(9)], index: 0, position: 0 });
  assert.strictEqual(x.current, s(9));
  assert.strictEqual(x.position, 0);
});
