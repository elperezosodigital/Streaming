'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { EventEmitter } = require('node:events');
const { buildIndex, compare } = require('../public/catalog-index');
const { parseRange, encodingQuality, preferredEncoding } = require('../src/http-media');
const { createStatic } = require('../src/estaticos');
const { Library } = require('../src/library');

const episode = (id, showId, season = 1, number = 1, title = id) => ({ id, showId, season, episode: number, title });
test('catálogo vacío', () => assert.deepEqual(buildIndex([]).episodes('ausente'), []));
test('mezcla de música, películas y series', () => {
  const e = episode('e', 's');
  const i = buildIndex([{ id: 'audio' }, e, { id: 'movie' }]);
  assert.deepEqual(i.forShow('s'), [e]);
  assert.equal(i.byId.size, 3);
});
test('mismo episodio en distintas series', () => {
  const a = episode('a', 's1'), b = episode('b', 's2');
  const i = buildIndex([a, b]);
  assert.deepEqual(i.episodes('s1'), [a]);
  assert.deepEqual(i.episodes('s2'), [b]);
});
test('orden temporadas, episodios y títulos numéricos', () => {
  const a = episode('a', 's', 2, 1), b = episode('b', 's', 1, 10),
    c = episode('c', 's', 1, 2, 'C 10'), d = episode('d', 's', 1, 2, 'C 2');
  assert.deepEqual(buildIndex([a, b, c, d]).episodes('s'), [d, c, b, a]);
});
test('episodio sin número queda al final de la temporada', () => {
  const a = episode('a', 's'), b = { ...episode('b', 's'), episode: null };
  assert.deepEqual(buildIndex([b, a]).episodes('s'), [a, b]);
});
test('la ficha principal incluye versiones alternativas', () => {
  const main = { id: 'm', versions: [{ id: '4k' }, { id: '1080p' }] };
  const i = buildIndex([main]);
  assert.equal(i.versionMain.get('1080p'), main);
  assert.equal(i.versionMain.get('4k'), main);
});
test('catálogo reemplazado no retiene versiones eliminadas', () => {
  const previous = buildIndex([{ id: 'm', versions: [{ id: 'old' }] }]);
  const next = buildIndex([{ id: 'm', versions: [{ id: 'new' }] }]);
  assert.equal(previous.versionMain.has('old'), true);
  assert.equal(next.versionMain.has('old'), false);
  assert.equal(next.versionMain.has('new'), true);
});
test('ordenar una lista devuelta no altera futuras consultas', () => {
  const a = episode('a', 's', 1, 1), b = episode('b', 's', 1, 2);
  const i = buildIndex([b, a]);
  i.episodes('s').reverse().pop();
  assert.deepEqual(i.episodes('s'), [a, b]);
});
test('identificador __proto__ no contamina el índice', () => {
  const e = episode('__proto__', '__proto__');
  assert.equal(buildIndex([e]).byId.get('__proto__'), e);
  assert.deepEqual(buildIndex([e]).episodes('__proto__'), [e]);
});
test('acentos, emoji, cifras y mayúsculas: misma colación en español', () => {
  const words = ['Álbum 10', 'album 2', 'ñandú', 'Nandu', '🎵', 'Canción 01', 'CANCIÓN 1'];
  assert.deepEqual(words.slice().sort(compare), words.slice().sort((a,b) => a.localeCompare(b, 'es', { numeric: true, sensitivity: 'base' })));
});
test('biblioteca grande, resultado idéntico a los recorridos previos', () => {
  const items = Array.from({ length: 100000 }, (_, i) => i % 2 ? { id: 'audio-' + i } : episode('e' + i, 's' + i % 997));
  const index = buildIndex(items);
  for (const id of ['s1', 's2', 's500', 's996', 'sin-serie']) assert.deepEqual(index.forShow(id), items.filter(i => i.showId === id));
});
test('resumen por biblioteca: vacías, múltiples tipos y elementos huérfanos', () => {
  const lib = new Library({ libraries: [{ id:'x', type:'music' }, { id:'y', type:'shows' }, { id:'z', type:'unknown' }] });
  lib.items.set('a', {libraryId:'x'}); lib.items.set('b', {libraryId:'x'});
  lib.items.set('c', {libraryId:'y'}); lib.items.set('old', {libraryId:'deleted'});
  lib.shows.set('s', { libraryId:'y' });
  assert.deepEqual(lib.summary().map(x => [x.id, x.count, x.shows]), [['x',2,0],['y',1,1],['z',0,0]]);
});
const rangeCases = [
  ['rango normal', 'bytes=10-19', 100, {start:10,end:19}],
  ['rango abierto', 'bytes=90-', 100, {start:90,end:99}],
  ['sufijo', 'bytes=-5', 100, {start:95,end:99}],
  ['sufijo mayor que archivo', 'bytes=-1000', 100, {start:0,end:99}],
  ['final mayor que archivo', 'bytes=95-1000000000000000000000000000', 100, {start:95,end:99}],
  ['inicio fuera de archivo', 'bytes=100-', 100, null],
  ['rango invertido', 'bytes=50-40', 100, null],
  ['rango múltiple no soportado', 'bytes=0-1,2-3', 100, null],
  ['archivo vacío', 'bytes=0-0', 0, null],
  ['sufijo cero', 'bytes=-0', 100, null],
  ['inicio enorme', 'bytes=9999999999999999999999999999-', 100, null],
  ['cabecera vacía', 'bytes=-', 100, null],
  ['unidad incorrecta', 'items=0-1', 100, null],
  ['número decimal', 'bytes=1.5-2', 100, null],
];
for (const [name, range, size, expected] of rangeCases) test('streaming: ' + name, () => assert.deepEqual(parseRange(range,size),expected));

test('gzip explícitamente prohibido', () => assert.equal(encodingQuality('gzip;q=0, *;q=1','gzip'),0));
test('br y gzip en orden de preferencia', () => assert.equal(preferredEncoding('br;q=0.1, gzip;q=0.8',['br','gzip']),'gzip'));
test('compresión no anunciada', () => assert.equal(preferredEncoding(undefined,['br','gzip']),null));
test('comodín con q inválida no habilita compresión', () => assert.equal(preferredEncoding('*;q=2',['br','gzip']),null));
test('codificación con mayúsculas', () => assert.equal(encodingQuality('GZIP; Q=0.5','gzip'),0.5));
test('no confundir x-gzip con gzip', () => assert.equal(encodingQuality('x-gzip','gzip'),0));

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'streaming-static-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const text = 'const sample = "hola";\n'.repeat(500);
  fs.writeFileSync(path.join(root,'app.js'),text);
  const server = createStatic({root,types:{'.js':'application/javascript'}});
  return { root, text, server };
}
function request(server, p, headers={}, method='GET') {
  return new Promise((resolve,reject) => {
    const req={headers,method};
    const res=new EventEmitter();
    res.destroyed=false;
    res.writeHead=(status,h)=> { res.status=status; res.headers=h; };
    res.end=(body)=>resolve({ status:res.status, headers:res.headers, body });
    res.destroy=()=>{res.destroyed=true;reject(new Error('respuesta destruida'));};
    server.serve(p,req,res,(status,error)=>resolve({status,error}));
  });
}
test('estáticos: cliente sin compresión no genera variantes', async t => {
  const {server,text} = fixture(t);
  const r = await request(server,'/app.js');
  assert.equal(r.body.toString(),text);
  assert.equal(server.cache.values().next().value.variants.size,0);
});
test('estáticos: gzip;q=0 respeta prohibición', async t => {
  const {server,text} = fixture(t);
  const r = await request(server,'/app.js',{'accept-encoding':'gzip;q=0'});
  assert.equal(r.headers['Content-Encoding'],undefined);
  assert.equal(r.body.toString(),text);
});
test('estáticos: 20 peticiones simultáneas comparten una única variante gzip', async t => {
  const {server,text} = fixture(t);
  const results = await Promise.all(Array.from({length:20},()=>request(server,'/app.js',{'accept-encoding':'gzip'})));
  for(const r of results) assert.equal(zlib.gunzipSync(r.body).toString(),text);
  assert.equal(server.cache.values().next().value.variants.size,1);
  assert.equal(results.every(r=>r.body===results[0].body),true);
});
test('estáticos: brotli válido y negociado', async t => {
  const {server,text} = fixture(t);
  const r=await request(server,'/app.js',{'accept-encoding':'br, gzip'});
  assert.equal(r.headers['Content-Encoding'],'br');
  assert.equal(zlib.brotliDecompressSync(r.body).toString(),text);
});
test('estáticos: ETag devuelve 304 sin cuerpo', async t => {
  const {server}=fixture(t);
  const r=await request(server,'/app.js');
  const again=await request(server,'/app.js',{'if-none-match':r.headers.ETag});
  assert.equal(again.status,304);
  assert.equal(again.body,undefined);
});
test('estáticos: HEAD mantiene longitud sin mandar cuerpo', async t => {
  const {server,text}=fixture(t);
  const r=await request(server,'/app.js',{},'HEAD');
  assert.equal(r.headers['Content-Length'],Buffer.byteLength(text));
  assert.equal(r.body,undefined);
});
test('estáticos: versión cambiada invalida la caché', async t => {
  const {server,root}=fixture(t);
  const r=await request(server,'/app.js');
  fs.writeFileSync(path.join(root,'app.js'),'reemplazo');
  const next=await request(server,'/app.js',{'if-none-match':r.headers.ETag});
  assert.equal(next.status,200);
  assert.equal(next.body.toString(),'reemplazo');
});
test('estáticos: traversal, escapes defectuosos y archivo con NUL', async t => {
  const {server}=fixture(t);
  assert.equal((await request(server,'/../private.js')).status,404);
  assert.equal((await request(server,'/%ZZ')).status,400);
  assert.equal((await request(server,'/app.js%00')).status,400);
});
test('estáticos: el caché no crece sin límite con 300 archivos', async t => {
  const {server,root}=fixture(t);
  for(let i=0;i<300;i++){ fs.writeFileSync(path.join(root,i+'.js'),'x'); await request(server,'/'+i+'.js'); }
  assert.ok(server.cache.size<=256);
});
