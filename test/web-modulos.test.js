// La página se reparte en varios archivos que comparten nombres: estas pruebas cuidan el orden de carga,
// los nombres repetidos y la memoria de títulos que usan las pantallas con el inicio liviano.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const dir = path.join(__dirname, '..', 'public');
const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
const scripts = [...read('index.html').matchAll(/<script src="\/([\w-]+\.js)"/g)].map((m) => m[1]);

test('las vistas se cargan antes de app.js, todas, y solo declaran', () => {
  const vistas = fs.readdirSync(dir).filter((f) => /^vistas-.*\.js$/.test(f)).sort();
  assert.ok(vistas.length >= 9);
  assert.deepEqual(scripts.filter((f) => f.startsWith('vistas-')).sort(), vistas);
  const ctx = vm.createContext({});
  for (const f of vistas) {
    assert.ok(scripts.indexOf(f) < scripts.indexOf('app.js'), f + ' va antes de app.js');
    vm.runInContext(read(f), ctx, { filename: f }); // sin navegador ni app.js: si ejecuta algo, falla aquí
  }
});

test('ningún archivo de la página repite una función de otro', () => {
  const seen = new Map();
  for (const f of scripts) for (const m of read(f).matchAll(/^(?:async )?function (\w+)/gm)) {
    assert.equal(seen.get(m[1]), undefined, `${m[1]} está en ${seen.get(m[1])} y en ${f}`);
    seen.set(m[1], f);
  }
});

function memoria(rows) {
  const ctx = vm.createContext({ calls: [], URLSearchParams, setTimeout });
  ctx.fetch = async (url) => {
    ctx.calls.push(url);
    if (ctx.red === false) throw Error('sin red');
    const ids = decodeURIComponent(url.split('ids=')[1]).split(',');
    const found = rows.filter((r) => ids.includes(r.id) || (r.versions || []).some((v) => ids.includes(v.id)));
    return { ok: true, status: 200, json: async () => ({ rows: found }) };
  };
  vm.runInContext(`var TicoCatalogPages; let pollGeneration = 0, partialHome = {}, partialMovie = null;
    const state = { me: { id: 'ana' }, catalog: {}, byId: new Map(), versionMain: new Map(), showById: new Map() };`, ctx);
  vm.runInContext(read('catalog-pages.js'), ctx);
  vm.runInContext(read('catalog-views.js'), ctx);
  return { ctx, run: (code) => vm.runInContext(code, ctx) };
}

test('ensureTitles pide solo lo que falta, reconoce versiones y series, y no repite lo inexistente', async () => {
  const { ctx, run } = memoria([{ id: 'a', kind: 'audio' }, { id: 'p', kind: 'video', versions: [{ id: 'p' }, { id: 'p4k' }] }, { id: 's', name: 'Serie' }]);
  assert.equal(await run("ensureTitles(['a','p4k','s','nada'])"), true);
  assert.deepEqual([run("state.byId.has('a')"), run("state.versionMain.get('p4k').id"), run("state.showById.get('s').name")], [true, 'p', 'Serie']);
  assert.equal(await run("ensureTitles(['a','p4k','s','nada'])"), true);
  assert.equal(ctx.calls.length, 1);
});

test('ensureTitles: sin red avisa y se puede reintentar; otra sesión no recibe la respuesta', async () => {
  const { ctx, run } = memoria([{ id: 'a', kind: 'audio' }]);
  ctx.red = false;
  assert.equal(await run("ensureTitles(['a'])"), false);
  ctx.red = true;
  const pending = run("ensureTitles(['a'])");
  run('pollGeneration++');
  assert.equal(await pending, false);
  assert.equal(run("state.byId.has('a')"), false);
  assert.equal(await run("ensureTitles(['a'])"), true);
});

test('ensureTitles no pasa de su tope y con la biblioteca completa no pregunta', async () => {
  const rows = Array.from({ length: 3100 }, (_, i) => ({ id: 't' + i, kind: 'audio' }));
  const { ctx, run } = memoria(rows);
  assert.equal(await run("ensureTitles(Array.from({length:3100},(_,i)=>'t'+i))"), true);
  assert.equal(run('state.byId.size'), 3000);
  ctx.calls.length = 0;
  run('partialHome = null');
  assert.equal(await run("ensureTitles(['otro'])"), true);
  assert.equal(ctx.calls.length, 0);
});
