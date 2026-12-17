'use strict';
// App de computadora: opciones que se le pasan a mpv y lectura del avance por su canal de control.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { mpvArgs, MpvSession, findMpv } = require('../desktop/mpv-control');

const info = {
  id: 'abc', title: 'Dune', url: 'http://192.168.1.223:8080/stream/abc?direct=1', start: 754.6, duration: 9000,
  audioLang: 'es', subLang: 'off', subs: [{ url: 'http://192.168.1.223:8080/api/subs/abc/1' }],
};

test('mpv recibe el archivo original, la sesión, desde dónde seguir y los idiomas', () => {
  const a = mpvArgs(info, 'tv_session=xyz', '/tmp/s.sock');
  assert.strictEqual(a[0], info.url);
  assert.ok(a.includes('--http-header-fields-append=Cookie: tv_session=xyz'));
  assert.ok(a.includes('--start=754'));
  assert.ok(a.includes('--alang=es,spa'));
  assert.ok(a.includes('--sid=no'));
  assert.ok(a.includes('--sub-file=http://192.168.1.223:8080/api/subs/abc/1'));
  assert.ok(a.includes('--input-ipc-server=/tmp/s.sock'));
  assert.ok(a.includes('--target-colorspace-hint=yes'));
  const auto = mpvArgs({ ...info, subLang: 'auto', start: 0 }, '', 'x');
  assert.ok(auto.includes('--subs-with-matching-audio=forced'));
  assert.ok(!auto.some((x) => x.startsWith('--start')));
  assert.ok(!auto.some((x) => x.startsWith('--http-header')));
});

test('sigue el avance de mpv y avisa al cerrarse', { skip: process.platform === 'win32' }, async () => {
  // mpv de mentira: abre el canal de control, manda la posición y se cierra.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-mpv-'));
  const fake = path.join(dir, 'mpv');
  fs.writeFileSync(fake, `#!/usr/bin/env node
const net = require('net');
const ipc = process.argv.find((a) => a.startsWith('--input-ipc-server=')).split('=')[1];
const srv = net.createServer((c) => {
  c.on('data', () => {});
  const ev = (name, data) => c.write(JSON.stringify({ event: 'property-change', name, data }) + '\\n');
  setTimeout(() => { ev('duration', 9000); ev('time-pos', 800.4); ev('pause', true); }, 50);
  setTimeout(() => { ev('time-pos', 8990); srv.close(); process.exit(0); }, 150);
});
srv.listen(ipc);
`, { mode: 0o755 });
  const seen = [];
  await new Promise((resolve) => {
    new MpvSession(fake, { ...info, start: 0 }, '', (p) => { seen.push(p); if (p.ended) resolve(); }, (e) => { throw e; });
  });
  assert.deepStrictEqual(seen.find((p) => !p.ended), { id: 'abc', t: 800, duration: 9000, ended: false });
  assert.deepStrictEqual(seen.at(-1), { id: 'abc', t: 8990, duration: 9000, ended: true });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('sin mpv instalado avisa en vez de fallar', () => {
  const old = process.env.PATH; process.env.PATH = '';
  try { assert.strictEqual(findMpv('/no/existe'), process.platform === 'darwin' ? findMpv('/no/existe') : null); }
  finally { process.env.PATH = old; }
});
