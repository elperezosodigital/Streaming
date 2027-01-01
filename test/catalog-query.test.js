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

test('álbumes y artistas agrupan pistas autorizadas sin concatenaciones ambiguas; arte y conteos por biblioteca', () => {
  const songs = [
    { id: 'one', kind: 'audio', title: 'A', albumArtist: 'The Band', album: 'LIVE', disc: 1, track: 2, libraryId: 'a', year: 2025, mtime: 10 },
    { id: 'two', kind: 'audio', title: 'B', albumArtist: 'the band', album: 'Live', disc: 1, track: 1, libraryId: 'b', year: 2024, mtime: 20 },
    { id: 'three', kind: 'audio', title: 'C', albumArtist: 'The Band', album: 'Studio', libraryId: 'a' },
    { id: 'four', kind: 'audio', title: 'D', artist: 'A|B', album: 'C', libraryId: 'b' },
    { id: 'five', kind: 'audio', title: 'E', artist: 'A', album: 'B|C', libraryId: 'b' }
  ];
  const e = createCatalogQuery(), h = heavyPart({ items: songs, shows: [] });
  const get = (q, snapshot = h, scope = 'ana') => run(e, q, scope, snapshot);
  const all = get('view=albums').body.rows;
  assert.equal(all.length, 4);
  const live = all.find(a => a.title.toLowerCase() === 'live');
  assert.equal(live.trackCount, 2);
  assert.equal(live.coverId, 'two');
  const byLibrary = get('view=albums&library=a').body.rows.find(a => a.id === live.id);
  assert.equal(byLibrary.coverId, 'one');
  assert.equal(byLibrary.trackCount, 1);
  assert.equal(byLibrary.year, 2025);
  assert.equal(byLibrary.title, 'LIVE');
  const band = get('view=artists&q=THE%20BAND&library=a').body.rows[0];
  assert.equal(band.albumCount, 2);
  assert.equal(band.trackCount, 2);
  assert.equal(get('view=albums&id=' + band.id).body.rows.length, 2);
  assert.deepEqual(get('view=tracks&id=' + live.id).body.rows.map(t => t.id), ['two', 'one']);
  assert.deepEqual(get('view=tracks&id=' + live.id + '&library=a').body.rows.map(t => t.id), ['one']);
  const restricted = heavyPart({ items: songs.filter(t => t.id === 'three'), shows: [] });
  assert.equal(get('view=detail&id=' + live.id, restricted, 'beto').status, 404);
  assert.deepEqual(get('view=tracks&id=' + live.id, restricted, 'beto').body.rows, []);
  assert.equal(get('view=detail&id=' + live.id + '&library=a').body.row.coverId, 'one');
  const first = get('view=tracks&id=' + live.id + '&limit=1').body;
  assert.equal(get('view=tracks&id=' + live.id + '&limit=1&offset=1&snapshot=' + first.page.snapshot + '&library=a').status, 409);
});

test('géneros exactos ignorando tildes, filtro y orden por calificación ligados al cursor', () => {
  const h = heavyPart({ items: [
    { id: 'a', category: 'movie', kind: 'video', title: 'Z', genres: ['Acción'], rating: 4 },
    { id: 'b', category: 'movie', kind: 'video', title: 'A', genres: ['Acción'], rating: 9 },
    { id: 'c', category: 'movie', kind: 'video', title: 'C', genres: ['Ciencia ficción'], rating: 10 }
  ], shows: [] });
  const e = createCatalogQuery();
  const first = run(e, 'view=movies&genre=accion&sort=rating&limit=1', 'ana', h).body;
  assert.equal(first.page.total, 2);
  assert.equal(first.rows[0].id, 'b');
  assert.equal(run(e, 'view=movies&genre=ficcion&sort=rating', 'ana', h).body.page.total, 0);
  assert.equal(run(e, 'view=movies&genre=accion&sort=rating&limit=1&offset=1&snapshot=' + first.page.snapshot, 'ana', h).body.rows[0].id, 'a');
  assert.equal(run(e, 'view=movies&genre=ciencia%20ficcion&sort=rating&limit=1&offset=1&snapshot=' + first.page.snapshot, 'ana', h).status, 409);
  // «Géneros por descubrir» del iPhone y Android: canciones de un género, sin mezclar películas.
  const m = { tag: 'm', data: { shows: [], items: [
    { id: 's1', category: 'music', kind: 'audio', title: 'Uno', genres: ['Acción'] },
    { id: 's2', category: 'music', kind: 'audio', title: 'Dos', genres: ['Salsa'] },
    { id: 'p', category: 'movie', kind: 'video', title: 'Peli', genres: ['Salsa'] }] } };
  assert.deepEqual(run(createCatalogQuery(), 'view=music&genre=salsa', 'ana', m).body.rows.map(r => r.id), ['s2']);
  const albums = run(createCatalogQuery(), 'view=albums&genre=salsa', 'ana', m).body.rows;
  assert.deepEqual(albums.map(r => r.coverId), ['s2']);
});

test('inicio acotado con contexto ligero autorizado y colecciones de audio, incluso con catálogo vacío', () => {
  const items = Array.from({ length: 100 }, (_, i) => ({ id: 'm' + i, category: 'movie', kind: 'video', title: 'Peli ' + i, mtime: i, genres: ['Drama'], libraryId: i < 40 ? 'a' : 'b' }));
  const h = heavyPart({ items: [...items, ...data.items.filter(t => t.kind === 'audio')], shows: [] });
  const e = createCatalogQuery(), get = q => run(e, q, 'ana', h);
  const start = get('view=home&boot=1').body;
  assert.equal(start.movies.length, 24);
  assert.equal(start.movies[0].id, 'm99');
  assert.equal(start.counts.movies, 100);
  assert.equal(start.counts.music, 1);
  assert.equal(start.albums.length, 1);
  assert.equal(start.genres[0].name, 'Drama');
  assert.equal(start.items, undefined);
  const restricted = get('view=home&library=a').body;
  assert.equal(restricted.counts.movies, 40);
  assert.ok(restricted.movies.every(m => m.libraryId === 'a'));
  const empty = run(e, 'view=home', 'empty', heavyPart({ items: [], shows: [] })).body;
  assert.equal(empty.counts.movies, 0);
  assert.deepEqual(empty.albums, []);
  let result;
  const send = createCatalogResponder({ sendJSON: (_, status, body) => { result = { status, body }; },
    sendBigJSON: (_, __, body) => { result = { status: 200, body }; }, sendBigBuffer: () => {}, etagOf: () => '"t"' });
  send({ url: '/api/library?view=home&boot=1', headers: {}, method: 'GET' }, { setHeader() {} }, h, { me: { id: 'ana' } }, 'ana');
  assert.equal(result.body.context.me.id, 'ana');
  assert.equal(result.body.movies.length, 24);
  for (const invalid of ['view=home&limit=1','view=home&offset=0','view=home&q=a','view=artists&genre=rock','view=movies&genre=', 'view=tracks','view=artists&id=a','view=albums&sort=episode','view=home&boot=2']) assert.equal(spec(invalid), false, invalid);
});

test('fichas por lote limitadas, en orden pedido y sin indicar IDs no autorizados', () => {
  const e = createCatalogQuery();
  const h = heavyPart({ items: data.items.filter(i => i.libraryId === 'a'), shows: [] });
  assert.deepEqual(run(e, 'view=details&ids=a,b,missing,c', 'restricted', h).body.rows.map(r => r.id), ['b', 'c']);
  assert.deepEqual(run(e, 'view=details&ids=song,b&library=b').body.rows, []);
  for (const invalid of ['view=details','view=details&ids=', 'view=details&ids=b,b','view=details&ids=../a', 'view=details&ids=b&limit=3', 'view=details&ids=b&boot=1', 'view=movies&ids=b','view=details&ids=' + Array.from({length:61}, (_,i)=>'a'+i).join(',')]) assert.equal(spec(invalid), false, invalid);
});

test('música sin etiquetas se agrupa por carpeta y biblioteca; lote de pistas incluye sólo el álbum autorizado', () => {
  const song = (id, folder, libraryId) => ({ id, folder, libraryId, kind: 'audio', title: id });
  const h = heavyPart({items: [song('a', 'Artista / Disco', 'a'), song('b', 'Artista / Otro', 'a'), song('c', 'Artista / Disco', 'b')], shows: []});
  const e = createCatalogQuery();
  const groups = run(e, 'view=albums', 'ana', h).body.rows;
  assert.equal(groups.length, 3);
  assert.deepEqual(groups.map(g => g.title).sort(), ['Disco','Disco','Otro']);
  const rows = run(e, 'view=details&ids=a,b,c&library=a', 'ana', h).body.rows;
  assert.equal(rows.length, 2);
  assert.equal(rows[0].catalogAlbum.coverId, 'a');
  assert.equal(rows[0].catalogAlbum.artist, 'Artista');
  assert.equal(rows[0].catalogAlbum.trackCount, 1);
  assert.notEqual(rows[0].catalogAlbum.id, rows[1].catalogAlbum.id);
});

test('cliente arranca Inicio sin petición íntegra y sólo identifica un servidor legado conocido', async () => {
  const { homeBoot, loadForHome } = require('../public/catalog-pages');
  const e = createCatalogQuery();
  const body = {...run(e,'view=home').body, context:{me:{id:'ana'},publicMode:false}};
  const paths = [];
  const start = await loadForHome(async path => { paths.push(path); return {body}; }, () => true);
  assert.deepEqual(paths, ['/api/library?view=home&boot=1']);
  assert.equal(start.catalog.body.items.length, 3);
  assert.equal(start.catalog.body.shows.length, 1);
  assert.equal(start.home.counts.music, 1);
  assert.equal(homeBoot({...body,albums:[{},{}]}), null);
  assert.equal(homeBoot({...body,movies:[body.movies[0],body.movies[0]]}), null);
  const legacy = {body:data};
  const old = await loadForHome(async () => legacy, () => true);
  assert.equal(old.home, null); assert.equal(old.catalog, legacy);
  const calls = [];
  await assert.rejects(loadForHome(async path => { calls.push(path); throw Object.assign(Error('Unauthorized'),{status:401}); },()=>true), e=>e.status===401);
  assert.equal(calls.length,1);
  await assert.rejects(loadForHome(async () => ({body:{context:{me:{id:'ana'}}}}),()=>true), /inválido/);
});

test('cliente resuelve detalles en lotes y reúne únicamente la cola elegida; cancela resultados obsoletos', async () => {
  const {details, collect} = require('../public/catalog-pages');
  const items = Array.from({length:125},(_,i)=>({id:'e'+i,kind:'video',category:'show',showId:'s',season:1,episode:i+1,title:'E '+i}));
  const h = heavyPart({items,shows:[{id:'s',name:'Serie'}]});
  const engine = createCatalogQuery(), calls = [];
  const request = async url => {
    calls.push(url);
    const r = engine.query(h,'ana',parseQuery(new URL(url,'http://localhost')));
    if (r.status!==200) throw Object.assign(Error('HTTP'),{status:r.status});
    return r.body;
  };
  const ids = items.map(i=>i.id);
  const batch = await details(request,[...ids,'missing',ids[0]],()=>true);
  assert.equal(batch.size,125);
  assert.equal(calls.length,3);
  assert.ok(calls.every(u=>new URL(u,'http://localhost').searchParams.get('ids').split(',').length<=60));
  calls.length=0;
  const queue = await collect(request,{view:'episodes',id:'s'},()=>true);
  assert.deepEqual(queue.map(i=>i.id),ids);
  assert.equal(calls.length,2);
  assert.match(calls[1],/snapshot=/);
  let active=true;
  await assert.rejects(details(async u=>{const result=await request(u);active=false;return result;},['e1'],()=>active),e=>e.cancelled===true);
  await assert.rejects(details(async()=>({rows:[{id:'other'}]}),['e1'],()=>true),/no solicitada/);
  await assert.rejects(collect(async u=>{const r=await request(u);r.rows[0]={...r.rows[0],showId:'other'};return r;},{view:'episodes',id:'s'},()=>true),/inválida/);
});

test('biblioteca musical personal intersecta autorización e invalida cursores cuando cambia', () => {
  let response, selected = ['song','private'];
  const send = createCatalogResponder({
    sendJSON: (res,status,body)=>{response={status,body};},
    sendBigJSON: (req,res,body)=>{response={status:200,body};}
  });
  const allowed = {tag:'allowed',data:{items:[...data.items,{id:'other',kind:'audio',title:'Otra'}],shows:data.shows}};
  const call = (q,scope='ana')=>{send({url:'/api/library?'+q,headers:{}},{},allowed,{},scope,()=>selected);return response;};
  assert.deepEqual(call('view=music&mine=1').body.rows.map(x=>x.id),['song']);
  assert.equal(call('view=albums&mine=1').body.rows.length,1);
  const snapshot = call('view=music&mine=1&limit=1').body.page.snapshot;
  assert.equal(call('view=music&mine=1&limit=1&offset=1&snapshot='+snapshot,'beto').status,409);
  assert.equal(call('view=music&limit=1&offset=1&snapshot='+snapshot).status,409);
  selected=['other','private'];
  assert.equal(call('view=music&mine=1&limit=1&offset=1&snapshot='+snapshot).status,409);
  assert.deepEqual(call('view=music&mine=1').body.rows.map(x=>x.id),['other']);
  assert.equal(spec('view=movies&mine=1'),false);
  assert.equal(spec('view=music&mine=2'),false);
});

test('continuar viendo filtra progreso por autorización, elige siguiente episodio y respeta ocultos',()=>{
  const e=createCatalogQuery();
  const progress={e1:{finished:true,updatedAt:5},a:{t:15,updatedAt:4},b:{t:12,hidden:true,updatedAt:3},c:{t:30,updatedAt:2},unknown:{t:10,updatedAt:6}};
  const r=e.query(heavy,'ana',spec('view=continue'),progress).body;
  assert.deepEqual(r.movies.map(x=>x.id),['a','c']);
  assert.deepEqual(r.shows.map(x=>[x.id,x.continueProgressId]),[['e2','e1']]);
  assert.deepEqual(e.query(heavy,'ana',spec('view=continue&library=a'),progress).body.movies.map(x=>x.id),['c']);
  assert.equal(spec('view=continue&offset=1'),false);
});

test('muestreo aleatorio acotado y filtro de Atmos nunca contienen pistas no autorizadas',()=>{
  const items=Array.from({length:501},(_,i)=>({id:'t'+i,kind:'audio',title:'Pista '+i,artist:'A',album:'Álbum '+i,libraryId:i%2?'a':'b',atmos:i%3===0}));
  const h=heavyPart({items,shows:[]}),e=createCatalogQuery();
  const sample=run(e,'view=sample','ana',h).body.rows;
  assert.equal(sample.length,300);assert.equal(new Set(sample.map(x=>x.id)).size,300);
  assert.ok(run(e,'view=sample&library=a','ana',h).body.rows.every(x=>x.libraryId==='a'));
  assert.ok(run(e,'view=albums&atmos=1','ana',h).body.rows.every(x=>x.atmos===true));
  assert.equal(spec('view=movies&atmos=1'),false);
});

test('la sesión en la dirección (?token=) no invalida la consulta, pero un parámetro desconocido sí', () => {
  // El iPhone la mandaba así: recibía 400 y terminaba bajando la biblioteca completa.
  assert.deepEqual(spec('view=home&boot=1&token=abc'), spec('view=home&boot=1'));
  assert.equal(JSON.stringify(spec('view=movies&limit=5&token=abc')).includes('abc'), false);
  assert.equal(spec('view=home&boot=1&otro=1'), false);
});
