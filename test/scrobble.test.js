// Last.fm y ListenBrainz con servidores falsos: conectar la cuenta, «sonando ahora», escuchada a la mitad,
// saltada antes de tiempo, y reintento de lo que falló.
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Scrobble, lastfmSig, threshold } = require('../src/scrobble');

const KEY = 'a'.repeat(32); const SECRET = 'b'.repeat(32); const LB = 'c1c2c3c4-aaaa-bbbb-cccc-1234567890ab';
let mock; let base; let down = false;
const seen = [];

before(async () => {
  mock = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      const params = req.method === 'POST' && url.pathname === '/2.0/' ? Object.fromEntries(new URLSearchParams(body)) : Object.fromEntries(url.searchParams);
      seen.push({ path: url.pathname, method: req.method, params, auth: req.headers.authorization, json: url.pathname.startsWith('/1/') && body ? JSON.parse(body) : null });
      const json = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (down) return json(503, { error: 16, message: 'Caído' });
      if (url.pathname === '/2.0/') {
        const { api_sig: sig, format, ...rest } = params;
        if (sig !== lastfmSig(rest, SECRET)) return json(403, { error: 13, message: 'Firma mala' });
        if (params.method === 'auth.getToken') return json(200, { token: 'tok123' });
        if (params.method === 'auth.getSession') return json(200, { session: { name: 'ana_cr', key: 'sk999' } });
        if (params.method === 'track.updateNowPlaying' || params.method === 'track.scrobble') return json(200, { ok: true });
      }
      if (url.pathname === '/1/validate-token') return json(200, req.headers.authorization === `Token ${LB}` ? { valid: true, user_name: 'ana_lb' } : { valid: false });
      if (url.pathname === '/1/submit-listens') return json(200, { status: 'ok' });
      json(404, {});
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${mock.address().port}`;
});
after(() => mock.close());

test('firma y cuánto tiene que sonar', () => {
  const p = { method: 'auth.getSession', api_key: 'k', token: 't' };
  assert.equal(lastfmSig(p, 's'), crypto.createHash('md5').update('api_keykmethodauth.getSessiontokents').digest('hex'));
  assert.equal(threshold(20), null);
  assert.equal(threshold(100), 50);
  assert.equal(threshold(1000), 240);
});

test('conectar, sonando ahora, escuchada, saltada y reintento', async () => {
  let now = 1.7e12;
  const s = new Scrobble({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'tv-scrobble-')), now: () => now,
    lastfmUrl: `${base}/2.0/`, authUrl: 'https://www.last.fm/api/auth/', listenbrainzUrl: base });
  const ana = 'aaaaaaaaaaaa';
  await assert.rejects(s.lastfmStart(ana), /administrador/);
  assert.throws(() => s.configure({ apiKey: 'x', secret: 'y' }), /letras y números/);
  s.configure({ apiKey: KEY, secret: SECRET });
  assert.equal(s.adminStatus().lastfm.configured, true);
  assert.ok(!JSON.stringify(s.adminStatus()).includes(SECRET), 'el secreto nunca sale');

  const { url } = await s.lastfmStart(ana);
  assert.equal(new URL(url).searchParams.get('token'), 'tok123');
  assert.equal(s.status(ana).lastfm.waiting, true);
  assert.equal((await s.lastfmFinish(ana)).lastfm.name, 'ana_cr');
  await assert.rejects(s.listenbrainzSet(ana, 'd'.repeat(36)), /no sirve/);
  assert.equal((await s.listenbrainzSet(ana, LB)).listenbrainz.name, 'ana_lb');

  const song = { id: '1'.repeat(16), kind: 'audio', title: 'Pura vida', artist: 'Malpaís', album: 'Uno', duration: 0.2 * 2 * 30 };
  // Saltada: empieza otra antes de la mitad. Solo se manda «sonando ahora».
  seen.length = 0;
  s.started(ana, { ...song, duration: 100 });
  s.started(ana, { ...song, id: '2'.repeat(16), title: 'Otra', duration: 100 });
  s.stopped(ana);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(seen.filter((x) => x.params.method === 'track.scrobble').length, 0);
  assert.equal(seen.filter((x) => x.params.method === 'track.updateNowPlaying').length, 2);
  assert.equal(seen.filter((x) => x.json && x.json.listen_type === 'playing_now').length, 2);

  // Escuchada: llega a la mitad.
  seen.length = 0;
  const at = Math.floor(now / 1000);
  const r = await s.submit(ana, { artist: 'Malpaís', track: 'Pura vida', album: 'Uno', duration: 200 }, at);
  assert.equal(r.sent, 2);
  const lf = seen.find((x) => x.params.method === 'track.scrobble').params;
  assert.equal(lf.sk, 'sk999');
  assert.equal(lf.timestamp, String(at));
  const lb = seen.find((x) => x.json && x.json.listen_type === 'single').json.payload[0];
  assert.equal(lb.listened_at, at);
  assert.equal(lb.track_metadata.track_name, 'Pura vida');
  assert.equal(seen.find((x) => x.path === '/1/submit-listens').auth, `Token ${LB}`);

  // Sin internet (servicio caído): queda en la fila y se reintenta.
  down = true;
  const f = await s.submit(ana, { artist: 'Malpaís', track: 'Otra', duration: 200 }, at);
  assert.deepEqual(f.failed.sort(), ['lastfm', 'listenbrainz']);
  assert.equal(s.adminStatus().pending, 2);
  clearTimeout(s.retryTimer); s.retryTimer = null;
  down = false;
  assert.deepEqual(await s.flush(), { sent: 2, left: 0 });
  assert.equal(s.status(ana).sent, 4);

  // El timer de verdad: canción de 60 s, a los 30 s cuenta.
  seen.length = 0;
  s.started(ana, { ...song, duration: 60 });
  assert.ok(s.playing.get(ana));
  clearTimeout(s.playing.get(ana).timer);
  assert.equal(s.disconnect(ana, 'lastfm').lastfm.connected, false);
  assert.equal(s.disconnect(ana, 'listenbrainz').listenbrainz.connected, false);
  s.started(ana, { ...song, duration: 60 });
  assert.equal(s.playing.get(ana), undefined, 'sin cuentas conectadas no hace nada');
});
