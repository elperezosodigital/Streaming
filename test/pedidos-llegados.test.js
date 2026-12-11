// Pedidos que ya llegaron a la biblioteca: pasan solos a «Agregado» y se quitan de la lista de Listas.
// Y el nombre de un pedido se puede corregir para que coincida.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { Requests } = require('../src/requests');
const { Listas } = require('../src/listas');
const { markArrived } = require('../src/llegados');

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tv-llegados-')), 'requests.json');
const silencio = () => {};
const hernan = { id: 'u1', name: 'Hernán', admin: true };
const ana = { id: 'u2', name: 'Ana', admin: false };

function fakeLibrary(items = [], shows = []) {
  return { scannedAt: new Date().toISOString(), scanning: null,
    items: new Map(items.map((it, i) => [it.id || `i${i}`, { id: it.id || `i${i}`, ...it }])),
    shows: new Map(shows.map((s, i) => [s.id || `s${i}`, { id: s.id || `s${i}`, ...s }])) };
}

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

test('canción, álbum, película y serie que ya están pasan a Agregado; lo que falta sigue pendiente', () => {
  const requests = new Requests(tmp());
  const song = requests.create(ana, { kind: 'cancion', artist: 'Bad Bunny', title: 'Titi Me Pregunto' });
  const album = requests.create(ana, { kind: 'album', artist: 'Karol G', title: 'Mañana Será Bonito' });
  const movie = requests.create(hernan, { kind: 'pelicula', title: 'Coco', year: '2017' });
  const show = requests.create(hernan, { kind: 'serie', title: 'La Casa de Papel' });
  const missing = requests.create(ana, { kind: 'cancion', artist: 'Debi Nova', title: 'Gran Ola' });
  const otherYear = requests.create(hernan, { kind: 'pelicula', title: 'Dune', year: '1984' });
  const library = fakeLibrary([
    { kind: 'audio', title: 'Tití Me Preguntó', artist: 'Bad Bunny', album: 'Un Verano Sin Ti' },
    { kind: 'audio', title: 'TQG', artist: 'KAROL G, Shakira', albumArtist: 'KAROL G', album: 'MAÑANA SERÁ BONITO' },
    { kind: 'video', category: 'movie', title: 'Coco', parsedTitle: 'Coco', year: '2017' },
    { kind: 'video', category: 'movie', title: 'Dune: Parte Uno', parsedTitle: 'Dune', year: '2021' },
  ], [{ name: 'La casa de papel', year: '2017' }]);
  const done = markArrived({ requests, library, log: silencio });
  assert.deepStrictEqual(done.map((r) => r.id).sort(), [song.id, album.id, movie.id, show.id].sort());
  const byId = Object.fromEntries(requests.list().map((r) => [r.id, r]));
  for (const r of done) {
    assert.strictEqual(byId[r.id].status, 'agregado');
    assert.strictEqual(byId[r.id].adminNote, 'Ya está en la biblioteca');
  }
  assert.strictEqual(byId[missing.id].status, 'pendiente');
  assert.strictEqual(byId[otherYear.id].status, 'pendiente');
});

test('un artista solo cuenta si llegó música suya después del pedido', () => {
  const requests = new Requests(tmp());
  const r = requests.create(ana, { kind: 'artista', artist: 'Arcángel' });
  const old = Date.now() - 30 * 24 * 3600 * 1000;
  const lib = fakeLibrary([{ kind: 'audio', title: 'Loco', artist: 'Arcangel', mtime: old }]);
  assert.strictEqual(markArrived({ requests, library: lib, log: silencio }).length, 0);
  lib.items.set('n', { id: 'n', kind: 'audio', title: 'Nueva', artist: 'Arcángel', mtime: Date.now() });
  assert.deepStrictEqual(markArrived({ requests, library: lib, log: silencio }).map((x) => x.id), [r.id]);
});

test('con la biblioteca escaneando no se toca nada', () => {
  const requests = new Requests(tmp());
  requests.create(ana, { kind: 'cancion', artist: 'Bad Bunny', title: 'Callaita' });
  const lib = fakeLibrary([{ kind: 'audio', title: 'Callaita', artist: 'Bad Bunny' }]);
  lib.scanning = Promise.resolve();
  assert.strictEqual(markArrived({ requests, library: lib, log: silencio }).length, 0);
});

test('lo que llega se quita de la lista de descargas de Listas', async () => {
  const f = await falsoListas();
  try {
    const requests = new Requests(tmp());
    const listas = new Listas({ url: f.url, requests, log: silencio });
    requests.create(ana, { kind: 'cancion', artist: 'Bad Bunny', title: 'Callaita' });
    requests.create(ana, { kind: 'cancion', artist: 'Debi Nova', title: 'Gran Ola' });
    await listas.sincronizar();
    assert.strictEqual(f.listas.Ana.length, 2);
    f.listas.Ana.push({ t: 'Otra que puso Ana a mano', a: 'X' });
    const lib = fakeLibrary([{ kind: 'audio', title: 'Callaita', artist: 'Bad Bunny' }]);
    markArrived({ requests, library: lib, listas, log: silencio });
    await listas.cola;
    assert.deepStrictEqual(f.listas.Ana, [{ t: 'Gran Ola', a: 'Debi Nova' }, { t: 'Otra que puso Ana a mano', a: 'X' }]);
  } finally { f.srv.close(); }
});

test('editar el nombre: el dueño mientras está pendiente, el admin siempre', () => {
  const requests = new Requests(tmp());
  const r = requests.create(ana, { kind: 'cancion', artist: 'bad buny', title: 'calaita' });
  const { before, after } = requests.edit(ana, r.id, { artist: 'Bad Bunny', title: 'Callaita' });
  assert.strictEqual(before.title, 'calaita');
  assert.strictEqual(after.title, 'Callaita');
  assert.throws(() => requests.edit(ana, r.id, { title: '  ' }), /vacío/);
  assert.throws(() => requests.edit({ id: 'u3', name: 'Otro', admin: false }, r.id, { title: 'x' }), /tus pedidos/);
  requests.update(hernan, r.id, { status: 'rechazado' });
  assert.throws(() => requests.edit(ana, r.id, { title: 'x' }), /tus pedidos/);
  assert.strictEqual(requests.edit(hernan, r.id, { title: 'Callaíta' }).after.title, 'Callaíta');
  // Con el nombre corregido ya coincide con la biblioteca.
  requests.update(hernan, r.id, { status: 'pendiente' });
  const lib = fakeLibrary([{ kind: 'audio', title: 'Callaita', artist: 'Bad Bunny' }]);
  assert.strictEqual(markArrived({ requests, library: lib, log: silencio }).length, 1);
});
