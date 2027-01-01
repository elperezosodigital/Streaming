'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { heavyPart, createCatalogResponder } = require('../src/catalog-delivery');
const { parseQuery, createCatalogQuery } = require('../src/catalog-query');

const data = {
  items: [
    { id: 'c', category: 'movie', kind: 'video', title: 'Café 10', year: 2020, libraryId: 'a', mtime: 20 },
    { id: 'b', category: 'movie', kind: 'video', title: 'Cafe 2', year: 2021, libraryId: 'a', mtime: 10, versions: [{ id: 'v' }] },
    { id: 'a', category: 'movie', kind: 'video', title: 'Cafe 2', libraryId: 'b', mtime: 30 },
    { id: 'e2', category: 'show', kind: 'video', title: 'Episodio 2', showId: 's', season: 1, episode: 2, libraryId: 'a' },
    { id: 'e1', category: 'show', kind: 'video', title: 'Pilóto', showId: 's', season: 1, episode: 1, libraryId: 'a' },
    { id: 'song', kind: 'audio', title: 'Mar', artist: 'Artísta', libraryId: 'a' }
  ],
  shows: [{ id: 's', name: 'Serie', libraryId: 'a' }]
};
const heavy = heavyPart(data);
const spec = q => parseQuery(new URL('/api/library?' + q, 'http://localhost'));
const run = (engine, qs, scope = 'ana', h = heavy) => engine.query(h, scope, spec(qs));

test('búsqueda sin tildes, orden numérico, desempate ID y página final', () => {
  const e = createCatalogQuery();
  const first = run(e, 'view=movies&q=cafe&limit=2').body;
  assert.deepEqual(first.rows.map(x => x.id), ['a', 'b']);
  assert.equal(first.page.total, 3);
  const second = run(e, 'view=movies&q=cafe&limit=2&offset=2&snapshot=' + first.page.snapshot).body;
  assert.deepEqual(second.rows.map(x => x.id), ['c']);
  assert.equal(second.page.nextOffset, null);
  assert.deepEqual(run(e, 'view=movies&library=a&sort=recent').body.rows.map(x => x.id), ['c', 'b']);
});

test('cursor aislado por cuenta, filtro, tamaño e instantánea; no sobrevive a reinicio', () => {
  const e = createCatalogQuery();
  const snapshot = run(e, 'view=movies&limit=1').body.page.snapshot;
  const continuation = 'view=movies&limit=1&offset=1&snapshot=' + snapshot;
  assert.equal(run(e, continuation).status, 200);
  assert.equal(run(e, continuation, 'beto').status, 409);
  assert.equal(run(e, continuation + '&library=a').status, 409);
  assert.equal(run(e, continuation.replace('limit=1', 'limit=2')).status, 409);
  assert.equal(run(e, continuation, 'ana', heavyPart({ ...data, items: data.items.slice(1) })).status, 409);
  assert.equal(run(createCatalogQuery(), continuation).status, 409);
});

test('consulta tipo serie encuentra episodios y devuelve recuentos autorizados; orden de episodios', () => {
  const e = createCatalogQuery();
  const result = run(e, 'view=shows&q=piloto').body.rows;
  assert.equal(result.length, 1);
  assert.equal(result[0].episodeCount, 2);
  assert.equal(result[0].seasonCount, 1);
  assert.deepEqual(run(e, 'view=episodes&id=s').body.rows.map(x => x.id), ['e1', 'e2']);
  assert.deepEqual(run(e, 'view=music&q=artista').body.rows.map(x => x.id), ['song']);
});

test('detalle por ID solo en instantánea autorizada y sin enumerar IDs desconocidos', () => {
  const e = createCatalogQuery();
  const restricted = heavyPart({ items: data.items.filter(x => x.libraryId === 'a'), shows: [] });
  assert.equal(run(e, 'view=detail&id=a', 'restricted', restricted).status, 404);
  assert.equal(run(e, 'view=detail&id=missing', 'restricted', restricted).status, 404);
  assert.equal(run(e, 'view=detail&id=v', 'restricted', restricted).body.row.id, 'b');
  assert.equal(run(e, 'view=detail&id=b&library=b').status, 404);
  assert.equal(run(e, 'view=detail&id=s').body.row.id, 's');
  assert.deepEqual(run(e, 'view=shows', 'restricted', restricted).body.rows, []);
});

test('rechaza parámetros ambiguos, grandes y malformados, y offsets sin snapshot', () => {
  for (const qs of ['view=x','view=items&view=movies','view=items&limit=121','view=items&limit=0',
    'view=items&offset=1','view=items&limit=-1','view=items&limit=1e2','view=items&q=' + 'a'.repeat(161),
    'view=items&snapshot=abc','view=detail','view=episodes&id=../a','view=items&sort=episode',
    'view=items&foo=bar','view=detail&id=b&q=x','view=items&library=%00','view=movies&boot=1','view=detail&id=b&boot=2']) assert.equal(spec(qs), false, qs);
  assert.equal(spec('limit=2000'), null);
});

test('offset fuera de rango, catálogo vacío, caché LRU acotada y TTL', () => {
  let clock = 0;
  const e = createCatalogQuery({ maxEntries: 2, maxRows: 4, ttl: 10, now: () => clock });
  const first = run(e, 'view=movies&limit=1').body;
  assert.equal(run(e, 'view=movies&limit=1&offset=4&snapshot=' + first.page.snapshot).status, 400);
  run(e, 'view=music'); run(e, 'view=shows'); run(e, 'view=items&q=mar');
  assert.ok(e.stats().rows <= 4 && e.stats().entries <= 2);
  clock = 11;
  const empty = run(e, 'view=movies&q=inexistente').body;
  assert.equal(empty.page.total, 0);
  assert.equal(empty.page.nextOffset, null);
  assert.deepEqual(e.stats(), { entries: 1, rows: 0 });
});

test('protocolo nuevo no cambia ETag/delta legado ni incluye colección íntegra', () => {
  let response;
  const send = createCatalogResponder({
    sendJSON: (res, status, body) => { response = { status, body }; },
    sendBigJSON: (req, res, body) => { response = { status: 200, body }; },
    sendBigBuffer: (req, res, buf) => { response = { status: 200, buf }; },
    etagOf: () => '"full"'
  });
  const res = { setHeader() {} };
  const call = (url, scope = 'ana') => { send({ url, method:'GET', headers: {} }, res, heavy, { me: { id: scope } }, scope); return response; };
  assert.equal(call('/api/library?view=movies&limit=1').body.rows.length, 1);
  assert.equal(response.body.items, undefined);
  assert.equal(call('/api/library?view=movies&limit=999').status, 400);
  assert.equal(call('/api/library?limit=1').body.items.length, 1);
  assert.ok(Buffer.isBuffer(call('/api/library').buf));
});

test('cliente conserva una página, recupera 409 una vez y nunca mezcla respuestas canceladas', async () => {
  const { querySession } = require('../public/catalog-pages');
  const engine = createCatalogQuery();
  let current = heavy;
  let hold, pending;
  const client = querySession(async url => {
    if (hold) { await pending; }
    const result = engine.query(current, 'ana', parseQuery(new URL(url, 'http://localhost')));
    if (result.status !== 200) throw Object.assign(new Error('HTTP'), { status: result.status });
    return result.body;
  }, { view: 'movies', limit: 1 });
  const first = await client.go(0);
  assert.equal(first.rows[0].id, 'a');
  assert.equal((await client.go(1)).rows[0].id, 'b');
  current = heavyPart({ ...data, items: data.items.filter(x => x.id !== 'a') });
  assert.equal((await client.go(2)).page.offset, 0);
  let release; pending = new Promise(r => { release = r; }); hold = true;
  const obsolete = client.go(1);
  await Promise.resolve();
  client.cancel();
  hold = false; release();
  await assert.rejects(obsolete, e => e.cancelled === true);
  assert.equal((await client.go(0)).rows[0].id, 'b');
});

test('cliente identifica servidor antiguo y rechaza totales/imágenes de página inconsistentes', async () => {
  const { querySession } = require('../public/catalog-pages');
  const old = querySession(async () => data, { view: 'movies', limit: 1 });
  await assert.rejects(old.go(0), e => e.legacy === true);
  const malformed = querySession(async () => ({ rows: [], page: { snapshot: 'x'.repeat(43), limit: 1, offset: 0, total: 3, nextOffset: 1 } }), { view: 'movies', limit: 1 });
  await assert.rejects(malformed.go(0), /inválida/);
});

test('arranque directo de película recibe solo la ficha y contexto autorizado; no confunde catálogos', () => {
  const { movieBoot } = require('../public/catalog-pages');
  let response;
  const send = createCatalogResponder({
    sendJSON: (res, status, body) => { response = { status, body }; },
    sendBigJSON: (req, res, body) => { response = { status: 200, body }; },
    sendBigBuffer: () => {}, etagOf: () => '"full"'
  });
  const context = { me: { id: 'ana' }, ffmpeg: true };
  const res = { setHeader() {} };
  const get = (id, boot, h = heavy) => {
    send({ url:'/api/library?view=detail&id=' + id + (boot ? '&boot=1' : ''), method:'GET', headers:{} }, res, h, context, 'ana');
    return response;
  };
  const body = get('b', true).body;
  assert.deepEqual(body.context, context);
  assert.equal(movieBoot(body, 'b').items.length, 1);
  assert.equal(movieBoot(body, 'v').items[0].id, 'b');
  assert.equal(movieBoot(body, 'a'), null);
  assert.equal(movieBoot(get('b', false).body, 'b'), null);
  assert.equal(movieBoot(data, 'b'), null);
  assert.equal(movieBoot({ ...body, context: { ...context, publicMode: true } }, 'b'), null);
  const denied = get('b', true, heavyPart({ items: [], shows: [] }));
  assert.equal(denied.status, 404);
  assert.equal(denied.body.context, undefined);
});

test('si falla el reinicio 409, reintentar comienza desde cero sin cursor inválido', async () => {
  const { querySession } = require('../public/catalog-pages');
  const e = createCatalogQuery();
  let h = heavy, fail = false;
  const client = querySession(async url => {
    const p = parseQuery(new URL(url, 'http://localhost'));
    assert.ok(p);
    if (fail && p.offset === 0) throw Error('Sin red');
    const response = e.query(h, 'ana', p);
    if (response.status !== 200) throw Object.assign(Error('HTTP'), { status: response.status });
    return response.body;
  }, { view: 'movies', limit: 1 });
  await client.go(0);
  h = heavyPart({ ...data, items: data.items.slice(1) });
  fail = true;
  await assert.rejects(client.go(1), /Sin red/);
  fail = false;
  assert.equal((await client.go(1)).page.offset, 0);
});

test('cliente de ficha directa no pide la biblioteca entera salvo navegación o servidor legado', async () => {
  const { loadForMovie } = require('../public/catalog-pages');
  const calls = [];
  const row = data.items[1];
  const boot = { body: { row, context: { me: { id: 'ana' } } } };
  const old = { body: data, etag: 'old' };
  const remote = async url => { calls.push(url); return url.includes('boot=1') ? boot : old; };
  const partial = await loadForMovie(remote, 'b', () => true);
  assert.deepEqual(partial.catalog.body.items, [row]);
  assert.equal(partial.partial, 'b');
  assert.equal(calls.length, 1);
  calls.length = 0;
  assert.equal((await loadForMovie(remote, 'b', () => false)).partial, null);
  assert.equal(calls.length, 2);
  calls.length = 0;
  const legacy = await loadForMovie(async url => { calls.push(url); return old; }, 'b', () => true);
  assert.equal(legacy.partial, null);
  assert.equal(legacy.catalog.etag, 'old');
  assert.equal(calls.length, 1);
  await assert.rejects(loadForMovie(async () => { throw Object.assign(Error('Auth'), { status: 401 }); }, 'b', () => true), /Auth/);
});
