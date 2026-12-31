'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { diff, apply, diffRows, applyRows } = require('../public/catalog-sync');
const { heavyPart, CatalogHistory, pageMatches } = require('../src/catalog-delivery');
const make = () => ({ scannedAt: 'a', items: Array.from({ length: 400 }, (_, i) => ({ id: 'i' + i, title: 'Título '.repeat(20) + i })), shows: [{ id: 's', name: 'Serie' }], seVaPronto: [] });
const scope = 'u|all';
test('cambio de metadatos conserva orden y transmite solo el ítem cambiado', () => {
  const old = make(), next = make();
  next.items[123] = { ...next.items[123], title: 'Otro título' };
  const patch = diff(old, next);
  assert.equal(patch.items.order, null);
  assert.equal(patch.items.upsert.length, 1);
  assert.deepEqual(apply(old, { catalogDelta: { base: 'a', ...patch } }, 'a'), next);
});
test('altas, bajas y reordenación de títulos y series se reconstruyen exactamente', () => {
  const old = make(), next = make();
  next.items.splice(2, 1);
  next.items.unshift({ id: 'new', title: 'Nuevo' });
  next.items.reverse(); next.shows = [];
  const patch = diff(old, next);
  assert.deepEqual(apply(old, { catalogDelta: { base: 'a', ...patch } }, 'a'), next);
});
test('base incorrecta nunca mezcla catálogos', () => assert.throws(() => apply(make(), { catalogDelta: { base:'a' } }, 'b'), /obsoleta/));
test('ids duplicados y orden corrupto son rechazados', () => {
  assert.throws(() => diffRows([{id:'x'},{id:'x'}], []));
  assert.throws(() => applyRows([{id:'x'}], { upsert: [], order: ['x','x'] }));
  assert.throws(() => applyRows([{id:'x'}], { upsert: [], order: ['y'] }));
  assert.throws(() => applyRows([{id:'x'}], { upsert: [{id:'y'}], order: null }));
  assert.throws(() => applyRows([{id:'x'}], { upsert: [{id:'y'}], order: ['x'] }));
});
test('historial construye cambios de catálogo autenticado, nunca de otro usuario', () => {
  const old = heavyPart(make()), next = make(); next.items[0].title = 'Nuevo';
  const latest = heavyPart(next), history = new CatalogHistory();
  history.remember(scope, old);
  const patch = history.delta(scope, old.tag, latest);
  assert.ok(patch);
  assert.deepEqual(apply(old.data, patch, old.tag), next);
  assert.equal(history.delta('otro', old.tag, latest), null);
  assert.equal(history.delta(scope + '|kids', old.tag, latest), null);
  assert.equal(history.delta(scope, 'false', latest), null);
});
test('si cambia casi todo, responde completa', () => {
  const old = heavyPart(make()), next = make();
  next.items = next.items.map(x => ({ ...x, title: 'N'.repeat(200) }));
  const h = new CatalogHistory(); h.remember(scope, old);
  assert.equal(h.delta(scope, old.tag, heavyPart(next)), null);
});
test('historial acotado por bytes, entradas y expiración', () => {
  const a = heavyPart(make()), b = heavyPart({ ...make(), scannedAt:'b' });
  const h = new CatalogHistory({ maxEntries: 1, maxBytes: a.buf.length + 100, ttl: 10 });
  h.remember(scope, a, 0);
  h.remember(scope, b, 1);
  assert.equal(h.entries.size,1); assert.ok(h.bytes <= h.maxBytes);
  assert.equal(h.delta(scope, a.tag, b, 2),null);
  assert.equal(h.delta(scope, b.tag, a, 12),null);
  assert.equal(h.bytes,0);
  const tiny = new CatalogHistory({maxBytes: 1});
  tiny.remember(scope,a); assert.equal(tiny.entries.size,0);
});
test('paginación no combina dos instantáneas distintas', () => {
  assert.ok(pageMatches(new URL('http://localhost/api/library?limit=20'), 'x'));
  assert.ok(pageMatches(new URL('http://localhost/api/library?limit=20&snapshot=x'), 'x'));
  assert.equal(pageMatches(new URL('http://localhost/api/library?limit=20&snapshot=x'), 'y'), false);
});

test('cancelar mientras ffprobe espera no resucita la descarga ni deja un turno ocupado', async () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { Downloads } = require('../src/downloads');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'downloads-race-'));
  const downloads = new Downloads({ dataDir:root });
  const item = { id:'1234567890abcdef', ext:'mkv', title:'Prueba', file:path.join(root,'missing.mkv') };
  downloads.library = { items:new Map([[item.id,item]]) };
  downloads.enabled = true;
  try {
    downloads.request(item,'720','u');
    assert.equal(downloads.current.key,item.id+'-720');
    assert.equal(downloads.current.proc,null);
    assert.equal(downloads.cancel(item,'720','u').cancelled,true);
    for (let i=0; downloads.current && i<100; i++) await new Promise(r=>setTimeout(r,5));
    assert.equal(downloads.current,null);
    assert.equal(downloads.status(item,'720').status,'none');
  } finally { downloads.stop(); fs.rmSync(root,{recursive:true,force:true}); }
});
