// Mis aparatos (como Spotify Connect) y grupos que suenan juntos en varios cuartos.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Aparatos, ONLINE_MS, LEAD_MS } = require('../src/aparatos');

const S1 = '1'.repeat(16); const S2 = '2'.repeat(16); const S3 = '3'.repeat(16);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tv-aparatos-'));
// Una conexión de Server-Sent Events de mentira: guarda lo que se le escribe.
const conn = () => {
  const h = {};
  const res = { msgs: [], writeHead() {}, write(d) { const m = /^data: (.*)\n\n$/.exec(d); if (m) res.msgs.push(JSON.parse(m[1])); } };
  const req = { on: (e, f) => { h[e] = f; } };
  return { res, req, close: () => h.close && h.close() };
};

test('aparatos: reporte, lista, órdenes por la conexión o en el siguiente reporte, y pasar la música', () => {
  let now = 1e12;
  const a = new Aparatos({ dataDir: tmp(), now: () => now });
  const ana = { id: 'aaaaaaaaaaaa' };
  const otro = { id: 'bbbbbbbbbbbb' };
  assert.throws(() => a.report(ana, { id: 'x' }), /id del aparato/);
  a.report(ana, { id: 'celular-ana', name: 'Celular de Ana', kind: 'android', state: { id: S1, title: 'Pura vida', position: 30, playing: true, volume: 0.8, queue: [S1, S2, S3] } });
  a.report(ana, { id: 'compu-sala', name: 'Compu de la sala', kind: 'web' });
  a.report(otro, { id: 'celular-otro', name: 'Celular', kind: 'iphone' });

  now += 10000;
  const list = a.list(ana, 'compu-sala');
  assert.equal(list.devices.length, 2, 'solo los aparatos de la persona');
  const cel = list.devices.find((d) => d.id === 'celular-ana');
  assert.equal(cel.state.playing, true);
  assert.ok(Math.abs(cel.state.position - 40) < 0.01, 'la posición se calcula para ahora');
  assert.equal(list.devices.find((d) => d.me).id, 'compu-sala');

  // El celular tiene la conexión en vivo abierta: la orden le llega al momento.
  const c = conn();
  a.attach(ana, 'celular-ana', c.res, c.req);
  a.command(ana, 'celular-ana', { action: 'pause' });
  a.command(ana, 'celular-ana', { action: 'volume', v: 0.3 });
  assert.deepEqual(c.res.msgs.map((m) => m.action), ['pause', 'volume']);
  assert.equal(c.res.msgs[1].v, 0.3);
  assert.equal(a.list(ana).devices.find((d) => d.id === 'celular-ana').state.playing, false, 'se ve en pausa de una vez');
  assert.throws(() => a.command(ana, 'celular-ana', { action: 'borrar' }), /no válida/);
  assert.throws(() => a.command(otro, 'celular-ana', { action: 'pause' }), /ya no está conectado/, 'nadie controla aparatos ajenos');

  // La compu no tiene conexión: la orden la recoge en su próximo reporte.
  a.command(ana, 'compu-sala', { action: 'seek', t: 42 });
  const r = a.report(ana, { id: 'compu-sala' });
  assert.deepEqual(r.orders.map((o) => [o.action, o.t]), [['seek', 42]]);
  assert.equal(a.report(ana, { id: 'compu-sala' }).orders.length, 0);

  // Pasar la música del celular a la compu: misma fila, misma canción, mismo segundo; el celular se detiene.
  a.command(ana, 'celular-ana', { action: 'resume' });
  now += 5000;
  const t = a.transfer(ana, 'celular-ana', 'compu-sala');
  assert.equal(t.to, 'Compu de la sala');
  const order = a.report(ana, { id: 'compu-sala' }).orders[0];
  assert.equal(order.action, 'play');
  assert.equal(order.id, S1);
  assert.deepEqual(order.queue, [S1, S2, S3]);
  assert.ok(order.t >= 40 && order.t <= 46, `sigue donde iba (${order.t})`);
  assert.equal(c.res.msgs.at(-1).action, 'stop');
  assert.throws(() => a.transfer(ana, 'compu-sala', 'compu-sala'), /mismo aparato/);

  // Se desconecta y pasa el tiempo: deja de aparecer.
  c.close();
  now += ONLINE_MS + 1000;
  assert.equal(a.list(ana).devices.length, 0);
});

test('grupos: ancla en hora del server, pausa, seguir, siguiente al terminar y retraso por aparato', () => {
  let now = 5e11;
  const dir = tmp();
  const a = new Aparatos({ dataDir: dir, now: () => now });
  const ana = { id: 'aaaaaaaaaaaa' };
  const sala = conn(); const cuarto = conn();
  a.attach(ana, 'parlante-sala', sala.res, sala.req, { name: 'Sala' });
  a.attach(ana, 'cel-cuarto', cuarto.res, cuarto.req, { name: 'Cuarto' });
  assert.throws(() => a.createGroup(ana, { name: 'Casa', members: ['parlante-sala'] }), /dos aparatos/);
  const g = a.createGroup(ana, { name: 'Casa', members: ['parlante-sala', 'cel-cuarto'] });
  assert.equal(g.members.length, 2);

  assert.deepEqual(a.setDelay(ana, 'cel-cuarto', 180), { delayMs: 180 });
  assert.throws(() => a.setDelay(ana, 'cel-cuarto', 5000), /retraso/);

  let v = a.groupCommand(ana, g.id, { action: 'load', queue: [S1, S2], index: 0 });
  assert.equal(v.playing, true);
  assert.equal(v.anchor.at, now + LEAD_MS, 'arranca un ratito después, para que todos carguen');
  assert.equal(v.members.find((m) => m.id === 'cel-cuarto').delayMs, 180);
  for (const c of [sala, cuarto]) assert.equal(c.res.msgs.at(-1).group.current, S1, 'a cada aparato le llega el grupo');

  now += LEAD_MS + 10000;
  assert.ok(Math.abs(a.groupView(a.getGroup(ana, g.id)).position - 10) < 0.001);
  v = a.groupCommand(ana, g.id, { action: 'pause' });
  assert.equal(v.playing, false);
  assert.ok(Math.abs(v.anchor.pos - 10) < 0.001);
  now += 60000;
  v = a.groupCommand(ana, g.id, { action: 'resume' });
  assert.ok(Math.abs(v.anchor.pos - 10) < 0.001, 'sigue donde quedó');

  // Los dos aparatos avisan que terminó la canción: solo cuenta el primero.
  a.groupCommand(ana, g.id, { action: 'ended', index: 0 });
  v = a.groupCommand(ana, g.id, { action: 'ended', index: 0 });
  assert.equal(v.index, 1);
  v = a.groupCommand(ana, g.id, { action: 'next' });
  assert.equal(v.playing, false, 'se acabó la fila');

  // Los grupos se guardan (sin estar sonando) y se borran.
  a.store.saveNow();
  const b = new Aparatos({ dataDir: dir, now: () => now });
  assert.equal(b.groupsOf(ana)[0].name, 'Casa');
  assert.equal(b.delayOf(ana.id, 'cel-cuarto'), 180);
  a.deleteGroup(ana, g.id);
  assert.equal(sala.res.msgs.at(-1).group, null);
  assert.throws(() => a.getGroup(ana, g.id), /ya no existe/);
});
