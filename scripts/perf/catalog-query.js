// Mide el contrato remoto sin red, compresión ni DOM, con datos sintéticos reproducibles.
'use strict';
const { performance } = require('node:perf_hooks');
const assert = require('node:assert/strict');
const { heavyPart } = require('../../src/catalog-delivery');
const { parseQuery, createCatalogQuery } = require('../../src/catalog-query');
const items = Array.from({ length: 130000 }, (_, i) => ({
  id: 'i' + i, title: 'Título ' + i, category: i % 2 ? 'movie' : 'music',
  kind: i % 2 ? 'video' : 'audio', libraryId: 'lib' + (i % 3), year: 2000 + i % 25,
  mtime: i, plot: 'Descripción sintética para medir una representación JSON.'
}));
const data = { items, shows: [] };
const spec = parseQuery(new URL('http://localhost/api/library?view=movies&limit=60'));
const heavy = heavyPart(data);
function measure(fn, n = 7) {
  const times = [];
  let value;
  for (let i = 0; i < n; i++) { const t = performance.now(); value = fn(); times.push(performance.now() - t); }
  times.sort((a, b) => a - b);
  return { ms: times[Math.floor(n / 2)], value };
}
// El cliente antiguo recibe toda la representación y la decodifica antes de filtrar.
const full = measure(() => JSON.parse(heavy.buf.toString() + '}'));
const cold = measure(() => createCatalogQuery().query(heavy, 'benchmark', spec).body);
const engine = createCatalogQuery();
const first = engine.query(heavy, 'benchmark', spec).body;
const hot = measure(() => JSON.parse(JSON.stringify(engine.query(heavy, 'benchmark', spec).body)));
const next = engine.query(heavy, 'benchmark', { ...spec, offset: first.page.nextOffset, snapshot: first.page.snapshot }).body;
assert.equal(first.page.total, 65000);
assert.equal(hot.value.rows.length, 60);
assert.equal(next.page.offset, 60);
assert.equal(new Set([...first.rows, ...next.rows].map(x => x.id)).size, 120);
const fullBytes = Buffer.byteLength(JSON.stringify(full.value));
const pageBytes = Buffer.byteLength(JSON.stringify(first));
console.log(JSON.stringify({ node: process.version, items: items.length, movies: first.page.total, pageRows: 60,
  fullBytes, pageBytes, byteReduction: fullBytes / pageBytes, fullDecodeMedianMs: full.ms,
  coldQueryMedianMs: cold.ms, warmQueryAndDecodeMedianMs: hot.ms,
  note: 'Sin transporte, compresión, DOM ni hardware de producción. La consulta fría incluye índices y ordenación sobre una instantánea ya serializada.' }, null, 2));
