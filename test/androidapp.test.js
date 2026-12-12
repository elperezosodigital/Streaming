'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { AndroidApp } = require('../src/androidapp');

const apk = Buffer.concat([Buffer.from('PK'), Buffer.alloc(4000, 1)]);
function fakeFetch(versionCode, calls) {
  return async (url) => {
    calls.push(url);
    if (url.endsWith('version.json')) return { ok: true, json: async () => ({ versionCode, versionName: `0.2.${versionCode - 100}` }) };
    return { ok: true, arrayBuffer: async () => apk };
  };
}

test('el servidor baja de GitHub la app de Android si hay una más nueva', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-android-'));
  fs.writeFileSync(path.join(dir, 'version.json'), JSON.stringify({ versionCode: 123, versionName: '0.2.23' }));
  fs.writeFileSync(path.join(dir, 'TicoVibes.apk'), 'viejo');
  const calls = [];
  const app = new AndroidApp({ dir, fetch: fakeFetch(196, calls), base: 'https://x/', log: () => {} });
  assert.strictEqual(await app.check(), true);
  assert.deepStrictEqual(app.current(), { versionCode: 196, versionName: '0.2.96', size: apk.length, url: '/app/android.apk' });
  // Ya está al día: solo pregunta la versión, no vuelve a bajar el APK.
  calls.length = 0;
  assert.strictEqual(await app.check(), false);
  assert.deepStrictEqual(calls, ['https://x/version.json']);
});

test('si GitHub falla, se queda con la versión que tenía', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-android-'));
  fs.writeFileSync(path.join(dir, 'version.json'), JSON.stringify({ versionCode: 123, versionName: '0.2.23' }));
  fs.writeFileSync(path.join(dir, 'TicoVibes.apk'), 'viejo');
  const app = new AndroidApp({ dir, base: 'https://x/', log: () => {},
    fetch: async (u) => (u.endsWith('version.json') ? { ok: true, json: async () => ({ versionCode: 196 }) } : { ok: false, status: 404 }) });
  assert.strictEqual(await app.check(), false);
  assert.strictEqual(app.current().versionCode, 123);
  assert.ok(!fs.existsSync(path.join(dir, 'TicoVibes.apk.part')));
});
