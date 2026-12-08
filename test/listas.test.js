// Pedidos de música -> TicoVibes Listas: se agregan a la lista de quien pide, sin duplicados,
// la lista se crea si no existe, y si Listas está apagada se reintenta después.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { Requests } = require('../src/requests');
const { Listas, nombreDeLista, itemDePedido } = require('../src/listas');

// Imita las rutas /listas de TicoVibes Listas, guardando en memoria.
function falsoListas(inicial = {}) {
  const listas = { ...inicial };
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const send = (code, v) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); };
      if (req.url === '/listas') return send(200, Object.keys(listas));
      const name = decodeURIComponent(req.url.slice(8));
      if (req.method === 'GET') return name in listas ? send(200, listas[name]) : send(404, { error: 'no existe' });
      listas[name] = JSON.parse(body);
      return send(200, { ok: true });
    });
  });
  return new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok({ srv, listas, url: `http://127.0.0.1:${srv.address().port}` })));
}

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tv-listas-')), 'requests.json');
const silencio = () => {};

test('nombre de lista y elemento de cada pedido', () => {
  assert.strictEqual(nombreDeLista('Hernán'), 'Hernán');
  assert.strictEqual(nombreDeLista('Ana.María!'), 'Ana María');
  assert.strictEqual(nombreDeLista('***'), null);
  assert.deepStrictEqual(itemDePedido({ kind: 'cancion', artist: 'Bad Bunny', title: 'Tití Me Preguntó' }), { t: 'Tití Me Preguntó', a: 'Bad Bunny' });
  assert.deepStrictEqual(itemDePedido({ kind: 'album', artist: 'Karol G', title: 'Mañana Será Bonito' }), { t: 'Mañana Será Bonito', a: 'Karol G' });
  assert.deepStrictEqual(itemDePedido({ kind: 'artista', artist: 'Arcángel', title: null }), { t: 'Arcángel', a: '' });
});

test('agrega a la lista existente (sin importar tildes), crea la que falta y no duplica', async () => {
  const f = await falsoListas({ Hernan: [{ t: 'Loco', a: 'Arcángel' }] });
  try {
    const requests = new Requests(tmp());
    const listas = new Listas({ url: f.url, requests, log: silencio });
    const hernan = { id: 'u1', name: 'Hernán', admin: true };
    const jessica = { id: 'u2', name: 'Jessica', admin: false };
    requests.create(hernan, { kind: 'cancion', artist: 'Arcangel', title: 'loco' }); // ya está en la lista
    requests.create(hernan, { kind: 'cancion', artist: 'Bad Bunny', title: 'Callaita' });
    requests.create(jessica, { kind: 'album', artist: 'Karol G', title: 'Bichota' });
    await listas.sincronizar();
    assert.deepStrictEqual(Object.keys(f.listas).sort(), ['Hernan', 'Jessica']); // no crea "Hernán" aparte
    assert.deepStrictEqual(f.listas.Hernan, [{ t: 'Loco', a: 'Arcángel' }, { t: 'Callaita', a: 'Bad Bunny' }]);
    assert.deepStrictEqual(f.listas.Jessica, [{ t: 'Bichota', a: 'Karol G' }]);
    assert.ok(requests.list().every((r) => r.listed));

    // Si el usuario borra la canción de su lista, no vuelve a aparecer: el pedido ya quedó marcado.
    f.listas.Hernan = [{ t: 'Loco', a: 'Arcángel' }];
    await listas.sincronizar();
    assert.deepStrictEqual(f.listas.Hernan, [{ t: 'Loco', a: 'Arcángel' }]);
  } finally { f.srv.close(); }
});

test('rechazados no pasan; si Listas está apagada se reintenta después', async () => {
  const requests = new Requests(tmp());
  const admin = { id: 'u1', name: 'Hernan', admin: true };
  const a = requests.create(admin, { kind: 'cancion', artist: 'Beéle', title: 'Loco' });
  const b = requests.create(admin, { kind: 'cancion', artist: 'Becky G', title: 'Mayores' });
  requests.update(admin, b.id, { status: 'rechazado' });

  const apagada = new Listas({ url: 'http://127.0.0.1:9', requests, log: silencio });
  await apagada.sincronizar();
  assert.ok(!requests.list().find((r) => r.id === a.id).listed);

  const f = await falsoListas();
  try {
    await new Listas({ url: f.url, requests, log: silencio }).sincronizar();
    assert.deepStrictEqual(f.listas.Hernan, [{ t: 'Loco', a: 'Beéle' }]);
  } finally { f.srv.close(); }
});

test('apagado con listasUrl vacía', async () => {
  const listas = new Listas({ url: '', requests: new Requests(tmp()), log: silencio });
  assert.strictEqual(listas.activo, false);
  await listas.sincronizar();
});
