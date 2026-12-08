// Cancelar una descarga que la PC está preparando (botón Cancelar del iPhone).
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Downloads } = require('../src/downloads');

const item = { id: 'a'.repeat(16), ext: 'mkv', file: '/no/existe.mkv' };

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ticovibes-cancel-'));
  const d = new Downloads({ dataDir: dir, optimizer: null }); // enabled = false: nada arranca solo
  return { d, dir };
}

test('si nadie más la espera, sale de la cola', () => {
  const { d, dir } = setup();
  d.request(item, '720', 'ana');
  assert.strictEqual(d.status(item, '720').status, 'queued');
  assert.deepStrictEqual(d.cancel(item, '720', 'ana'), { cancelled: true, status: 'none' });
  assert.strictEqual(d.status(item, '720').status, 'none');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('si otro usuario también la pidió, sigue en la cola hasta que él cancele', () => {
  const { d, dir } = setup();
  d.request(item, '720', 'ana');
  d.request(item, '720', 'beto');
  const r = d.cancel(item, '720', 'ana');
  assert.strictEqual(r.cancelled, false);
  assert.strictEqual(d.status(item, '720').status, 'queued');
  assert.strictEqual(d.cancel(item, '720', 'beto').cancelled, true);
  assert.strictEqual(d.status(item, '720').status, 'none');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('detiene la conversión que va a medias', () => {
  const { d, dir } = setup();
  d.request(item, '480', 'ana');
  const key = `${item.id}-480`;
  d.jobs.set(key, { ...d.jobs.get(key), status: 'running' });
  let killed = null;
  d.current = { key, proc: { kill: (sig) => { killed = sig; } }, cancelled: false };
  assert.strictEqual(d.cancel(item, '480', 'ana').cancelled, true);
  assert.strictEqual(killed, 'SIGKILL');
  assert.strictEqual(d.current.cancelled, true);
  assert.strictEqual(d.status(item, '480').status, 'none');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('no toca una que ya está lista o no existe', () => {
  const { d, dir } = setup();
  assert.strictEqual(d.cancel(item, '720', 'ana').cancelled, false);
  fs.rmSync(dir, { recursive: true, force: true });
});
