// Ideas 7 a 13 de «Administración»: invitaciones, duplicados, señales para la casa, limpieza con «Se va pronto»,
// revisión nocturna de archivos dañados, permisos por biblioteca y verificación en dos pasos con llaves de acceso.
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Invitaciones } = require('../src/invitaciones');
const { findDuplicates } = require('../src/duplicados');
const { Casa } = require('../src/casa');
const { Limpieza } = require('../src/limpieza');
const { Revision } = require('../src/revision');
const permisos = require('../src/permisos');
const dp = require('../src/dospasos');
const { Users } = require('../src/users');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tv-admin-'));
const DAY = 86400000;

// ---------- Utilidades para simular una llave de acceso ----------
function cbor(v) {
  const head = (major, n) => {
    if (n < 24) return Buffer.from([(major << 5) | n]);
    if (n < 256) return Buffer.from([(major << 5) | 24, n]);
    if (n < 65536) { const b = Buffer.alloc(3); b[0] = (major << 5) | 25; b.writeUInt16BE(n, 1); return b; }
    const b = Buffer.alloc(5); b[0] = (major << 5) | 26; b.writeUInt32BE(n, 1); return b;
  };
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (typeof v === 'string') { const b = Buffer.from(v); return Buffer.concat([head(3, b.length), b]); }
  if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
  if (typeof v === 'object') return cbor(new Map(Object.entries(v)));
  throw new Error('tipo');
}
function fakeKey(kind = 'ec') {
  const { publicKey, privateKey } = kind === 'ec' ? crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }) : crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = publicKey.export({ format: 'jwk' });
  const cose = kind === 'ec'
    ? new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]])
    : new Map([[1, 3], [3, -257], [-1, Buffer.from(jwk.n, 'base64url')], [-2, Buffer.from(jwk.e, 'base64url')]]);
  return { privateKey, cose, credId: crypto.randomBytes(16), count: 0 };
}
const rpHash = (rpId) => crypto.createHash('sha256').update(rpId).digest();
function attestation(key, { challenge, rpId, origin }) {
  const cd = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge, origin }));
  const len = Buffer.alloc(2); len.writeUInt16BE(key.credId.length);
  const authData = Buffer.concat([rpHash(rpId), Buffer.from([0x41 | 0x04]), Buffer.alloc(4), Buffer.alloc(16), len, key.credId, cbor(key.cose)]);
  return { id: key.credId.toString('base64url'), clientDataJSON: cd.toString('base64url'),
    attestationObject: cbor(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]])).toString('base64url') };
}
function assertion(key, { challenge, rpId, origin, userId }) {
  const cd = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin }));
  key.count++;
  const c = Buffer.alloc(4); c.writeUInt32BE(key.count);
  const authData = Buffer.concat([rpHash(rpId), Buffer.from([0x05]), c]);
  const data = Buffer.concat([authData, crypto.createHash('sha256').update(cd).digest()]);
  const sig = crypto.sign('sha256', data, key.privateKey);
  return { id: key.credId.toString('base64url'), clientDataJSON: cd.toString('base64url'), authenticatorData: authData.toString('base64url'),
    signature: sig.toString('base64url'), userHandle: Buffer.from(userId).toString('base64url') };
}

// ---------- Pruebas sin servidor ----------
test('dos pasos: TOTP igual al de la norma (RFC 6238), base32 y sin repetir códigos', () => {
  const secret = Buffer.from('12345678901234567890');
  assert.equal(dp.hotp(secret, Math.floor(59 / 30), 8), '94287082');
  assert.equal(dp.hotp(secret, Math.floor(1111111109 / 30), 8), '07081804');
  assert.equal(dp.hotp(secret, Math.floor(2000000000 / 30), 8), '69279037');
  const b32 = dp.base32Encode(secret);
  assert.equal(b32, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.deepEqual(dp.base32Decode(b32.toLowerCase()), secret);
  const t = 1700000000000;
  const code = dp.totp(b32, t);
  const k = dp.checkTotp(b32, code, t);
  assert.ok(k != null);
  assert.ok(dp.checkTotp(b32, code, t + 30000) != null, 'el reloj un poco corrido sirve');
  assert.equal(dp.checkTotp(b32, code, t + 120000), null, 'un código viejo no sirve');
  assert.equal(dp.checkTotp(b32, code, t, k), null, 'el mismo código no sirve dos veces');
  assert.equal(dp.checkTotp(b32, '12345', t), null);
  assert.match(dp.otpauthUri(b32, 'ana@example.com'), /^otpauth:\/\/totp\/TicoVibes%3Aana%40example\.com\?secret=GEZ/);
});

test('dos pasos: encender, códigos de respaldo de un uso y apagar', () => {
  let now = 1700000000000;
  const users = new Users({ dataDir: tmp() });
  const ana = users.create({ name: 'Ana', password: '1234' });
  const d = new dp.DosPasos({ users, now: () => now });
  assert.equal(d.required(ana, true), false);
  const { secret } = d.begin(ana);
  assert.throws(() => d.activate(users.get(ana.id), '000000'), /no coincide/);
  const codes = d.activate(users.get(ana.id), dp.totp(secret, now));
  assert.equal(codes.length, 10);
  const me = users.get(ana.id);
  assert.equal(d.required(me, true), true, 'fuera de casa se pide');
  assert.equal(d.required(me, false), false, 'en la Wi-Fi de la casa no');
  assert.equal(d.verify(me, dp.totp(secret, now)), false, 'el código con que se encendió ya se usó');
  now += 30000;
  assert.equal(d.verify(users.get(ana.id), dp.totp(secret, now)), true);
  assert.equal(d.verify(users.get(ana.id), codes[0]), 'respaldo');
  assert.equal(d.verify(users.get(ana.id), codes[0]), false, 'el de respaldo se gasta');
  assert.equal(d.info(users.get(ana.id)).respaldos, 9);
  assert.equal(users.private(users.get(ana.id)).dosPasos, true);
  d.disable(users.get(ana.id));
  assert.equal(d.enabled(users.get(ana.id)), false);
});

test('llaves de acceso: registrar y entrar con ES256 y RS256; firmas malas, otro sitio o copiadas no entran', () => {
  const users = new Users({ dataDir: tmp() });
  const ana = users.create({ name: 'Ana', password: '1234' });
  const d = new dp.DosPasos({ users });
  const rpId = 'casa.ts.net'; const origin = 'https://casa.ts.net';
  for (const kind of ['ec', 'rsa']) {
    const key = fakeKey(kind);
    const opts = d.registerOptions(users.get(ana.id), rpId);
    assert.equal(opts.rp.id, rpId);
    assert.equal(opts.attestation, 'none');
    d.register(users.get(ana.id), { ...attestation(key, { challenge: opts.challenge, rpId, origin }), name: `Llave ${kind}` });
    const lo = d.loginOptions(rpId);
    const who = d.login(assertion(key, { challenge: lo.challenge, rpId, origin, userId: ana.id }));
    assert.equal(who.id, ana.id);
    // El mismo reto no sirve dos veces.
    assert.throws(() => d.login(assertion(key, { challenge: lo.challenge, rpId, origin, userId: ana.id })), /venció/);
    // Firma de otra llave.
    const lo2 = d.loginOptions(rpId);
    const bad = assertion(key, { challenge: lo2.challenge, rpId, origin, userId: ana.id });
    bad.signature = crypto.sign('sha256', Buffer.from('otra cosa'), key.privateKey).toString('base64url');
    assert.throws(() => d.login(bad));
    // Otra página.
    const lo3 = d.loginOptions(rpId);
    assert.throws(() => d.login(assertion(key, { challenge: lo3.challenge, rpId, origin: 'https://malo.example', userId: ana.id })));
    // Contador que no sube: copiada.
    const lo4 = d.loginOptions(rpId);
    key.count = 0;
    assert.throws(() => d.login(assertion(key, { challenge: lo4.challenge, rpId, origin, userId: ana.id })), /copiada/);
  }
  assert.equal(d.info(users.get(ana.id)).llaves.length, 2);
  // Registrar desde http (sin https) en otra dirección no sirve.
  const key = fakeKey();
  const opts = d.registerOptions(users.get(ana.id), '192.168.1.5');
  assert.throws(() => d.register(users.get(ana.id), attestation(key, { challenge: opts.challenge, rpId: '192.168.1.5', origin: 'http://192.168.1.5:8080' })), /otra página/);
  assert.ok(d.removeKey(users.get(ana.id), d.info(users.get(ana.id)).llaves[0].id));
  assert.equal(d.info(users.get(ana.id)).llaves.length, 1);
});

test('invitaciones: vencen, sirven para N personas y se pueden anular', () => {
  let now = 1e12;
  const inv = new Invitaciones({ dataDir: tmp(), now: () => now });
  assert.throws(() => inv.create({ days: 0 }));
  assert.throws(() => inv.create({ days: 3, kids: 9 }));
  const a = inv.create({ days: 3, uses: 1, kids: 7, theme: 'guaria', note: 'Sobrino', themes: ['guaria'] });
  assert.equal(a.token.length, 48);
  assert.equal(inv.find(a.token).kids, 7);
  assert.equal(inv.find('f'.repeat(48)), null);
  assert.ok(!JSON.stringify(inv.store.data).includes(a.token), 'solo se guarda el hash');
  inv.use(a.token, { id: 'u1', name: 'Beto' });
  assert.equal(inv.find(a.token), null, 'ya se usó');
  assert.equal(inv.public(inv.list()[0]).state, 'usada');
  const b = inv.create({ days: 1, uses: 2 });
  now += 2 * DAY;
  assert.equal(inv.find(b.token), null, 'venció');
  assert.equal(inv.public(inv.list().find((x) => x.id === b.id)).state, 'vencida');
  const c = inv.create({ days: 5 });
  inv.revoke(c.id);
  assert.equal(inv.find(c.token), null, 'anulada');
});

test('duplicados: misma película por TMDB o título, mismo episodio y misma canción (huella o nombre y duración)', () => {
  const items = new Map();
  const put = (it) => items.set(it.id, it);
  put({ id: 'm1', kind: 'video', category: 'movie', title: 'Coco', year: 2017, tmdbId: 354912, file: 'D:/a/Coco.mkv', size: 8e9, width: 3840, height: 1600, hdr: true });
  put({ id: 'm2', kind: 'video', category: 'movie', title: 'Coco', year: 2017, tmdbId: 354912, file: 'E:/b/Coco.mp4', size: 2e9, width: 1920, height: 800 });
  put({ id: 'm3', kind: 'video', category: 'movie', title: 'Sola', file: 'D:/Sola.mp4', size: 1 });
  put({ id: 'm4', kind: 'video', category: 'movie', title: 'Sin TMDB', year: 2001, file: 'D:/x.mp4', size: 5 });
  put({ id: 'm5', kind: 'video', category: 'movie', title: 'Sin tmdb', year: 2001, file: 'E:/x.mp4', size: 6 });
  put({ id: 'e1', kind: 'video', category: 'show', showId: 's1', season: 1, episode: 2, file: 'D:/s/e2.mkv', size: 1e9 });
  put({ id: 'e2', kind: 'video', category: 'show', showId: 's2', season: 1, episode: 2, file: 'E:/s/e2.mkv', size: 2e9 });
  put({ id: 'e3', kind: 'video', category: 'show', showId: 's1', season: 1, episode: 3, file: 'D:/s/e3.mkv', size: 1e9 });
  put({ id: 'a1', kind: 'audio', title: 'Uno', artist: 'Banda', duration: 200, ext: 'flac', file: 'M/1.flac', size: 3e7 });
  put({ id: 'a2', kind: 'audio', title: 'Uno (Remastered)', artist: 'Banda', duration: 201, ext: 'mp3', file: 'M/1.mp3', size: 5e6 });
  put({ id: 'a3', kind: 'audio', title: 'Uno', artist: 'Banda', duration: 320, ext: 'mp3', file: 'M/1-envivo.mp3', size: 8e6 });
  put({ id: 'a4', kind: 'audio', title: 'Tema A', artist: 'X', duration: 100, ext: 'mp3', file: 'M/a.mp3', size: 1 });
  put({ id: 'a5', kind: 'audio', title: 'Otro nombre', artist: 'Y', duration: 100, ext: 'm4a', file: 'M/b.m4a', size: 2 });
  const shows = new Map([['s1', { id: 's1', name: 'Serie', tmdbId: 9 }], ['s2', { id: 's2', name: 'Serie (copia)', tmdbId: 9 }]]);
  const r = findDuplicates({ items, shows }, { fingerprintOf: (it) => (it.id === 'a4' || it.id === 'a5' ? 'rec-1' : null) });
  const titles = r.groups.map((g) => `${g.kind}:${g.copies.map((c) => c.id).sort().join(',')}`).sort();
  assert.deepEqual(titles, ['episode:e1,e2', 'movie:m1,m2', 'movie:m4,m5', 'song:a1,a2', 'song:a4,a5'].sort());
  const coco = r.groups.find((g) => g.copies.some((c) => c.id === 'm1'));
  assert.equal(coco.copies[0].id, 'm1', 'la mejor copia va primero');
  assert.match(coco.copies[0].quality, /4K · HDR/);
  assert.equal(coco.extraBytes, 2e9);
  assert.equal(coco.how, 'mismo título en TMDB');
  assert.match(r.groups.find((g) => g.kind === 'song' && g.copies.some((c) => c.id === 'a1')).copies[0].quality, /sin pérdida/);
  assert.equal(r.totals.movie, 2);
});

test('casa inteligente: empezar, pausa, seguir, créditos y terminar, con filtro por persona y prueba', async () => {
  let now = 1e12;
  const sent = [];
  const fetchImpl = async (url, opts) => { sent.push({ url, body: JSON.parse(opts.body) }); return { ok: true, status: 200 }; };
  const c = new Casa({ dataDir: tmp(), fetchImpl, now: () => now });
  assert.throws(() => c.add({ url: 'ftp://x', events: ['empezar'] }));
  assert.throws(() => c.add({ url: 'http://ha.local:8123/api/webhook/abc', events: [] }));
  const h = c.add({ name: 'Luces', url: 'http://ha.local:8123/api/webhook/abc', events: ['empezar', 'pausa', 'seguir', 'creditos', 'terminar'] });
  c.add({ name: 'Solo Beto', url: 'http://otro/', events: ['empezar'], users: ['bbbbbbbbbbbb'] });
  const ana = { id: 'aaaaaaaaaaaa', name: 'Ana' };
  const ep = { id: '1'.repeat(16), kind: 'video', category: 'show', showName: 'Serie', season: 1, episode: 4, duration: 1500, credits: 1400 };
  const info = { user: ana, item: ep, label: 'Serie 1x04', device: 'Tele', remote: false };
  c.started(info);
  await c.idle();
  assert.equal(sent.length, 1, 'la de Beto no sale');
  assert.equal(sent[0].body.evento, 'empezar');
  assert.equal(sent[0].body.event, 'start');
  assert.equal(sent[0].body.quien, 'Ana');
  assert.equal(sent[0].body.tipo, 'episodio');
  assert.equal(sent[0].body.temporada, 1);
  c.progress(info, 600, 1500, undefined);
  c.progress(info, 600, 1500, true);
  c.progress(info, 600, 1500, true);
  now += 5000;
  c.progress(info, 610, 1500, false);
  c.progress(info, 1401, 1500, undefined);
  c.progress(info, 1420, 1500, undefined);
  c.ended(info);
  await c.idle();
  assert.deepEqual(sent.map((s) => s.body.evento), ['empezar', 'pausa', 'seguir', 'creditos', 'terminar']);
  // Sin marcas: créditos en el último 5 % (mínimo 2 minutos antes).
  sent.length = 0;
  const peli = { id: '2'.repeat(16), kind: 'video', category: 'movie', title: 'Peli', duration: 6000 };
  c.started({ ...info, item: peli });
  c.progress({ ...info, item: peli }, 5600, 6000);
  c.progress({ ...info, item: peli }, 5750, 6000);
  // La música no avisa (por defecto la señal es solo de video).
  c.started({ ...info, item: { id: '3'.repeat(16), kind: 'audio', title: 'Canción' } });
  await c.idle();
  assert.deepEqual(sent.map((s) => s.body.evento), ['empezar', 'creditos']);
  // Sin avisar pausa: si el avance no se mueve en 25 s se toma como pausa.
  sent.length = 0;
  c.progress({ ...info, item: peli }, 5760, 6000);
  now += 30000;
  c.progress({ ...info, item: peli }, 5760, 6000);
  await c.idle();
  assert.deepEqual(sent.map((s) => s.body.evento), ['pausa']);
  // Botón de prueba y casa que no contesta.
  sent.length = 0;
  assert.equal((await c.test(h.id, ana)).ok, true);
  assert.equal(sent[0].body.prueba, true);
  const down = new Casa({ dataDir: tmp(), fetchImpl: async () => { throw new Error('ECONNREFUSED'); } });
  const d = down.add({ url: 'http://nadie/', events: ['empezar'] });
  assert.equal((await down.test(d.id, ana)).ok, false);
  assert.equal(down.publicHooks()[0].last.ok, false);
});

test('limpieza: solo lo que cumple todas las reglas, se marca con fecha y nunca borra', () => {
  let now = Date.UTC(2026, 11, 1);
  const l = new Limpieza({ dataDir: tmp(), now: () => now });
  const GB = 1024 ** 3;
  const items = new Map([
    ['m1', { id: 'm1', kind: 'video', category: 'movie', title: 'Vieja y pesada', size: 40 * GB, mtime: now - 400 * DAY, rating: 5.1 }],
    ['m2', { id: 'm2', kind: 'video', category: 'movie', title: 'Vista ayer', size: 40 * GB, mtime: now - 400 * DAY }],
    ['m3', { id: 'm3', kind: 'video', category: 'movie', title: 'Liviana', size: 1 * GB, mtime: now - 400 * DAY }],
    ['e1', { id: 'e1', kind: 'video', category: 'show', showId: 's1', size: 20 * GB, mtime: now - 500 * DAY }],
    ['e2', { id: 'e2', kind: 'video', category: 'show', showId: 's1', size: 20 * GB, mtime: now - 500 * DAY }],
  ]);
  const shows = new Map([['s1', { id: 's1', name: 'Serie larga', rating: 8 }]]);
  const lib = { items, shows };
  const ctx = { lastWatched: new Map([['m2', now - DAY]]), ratings: [{ m3: -1 }] };
  l.saveRules({ meses: 6, gb: 30, nota: 0, gracia: 14 });
  let r = l.report(lib, ctx);
  assert.deepEqual(r.suggestions.map((s) => s.id).sort(), ['m1', 's1'], 'la serie cuenta entera (40 GB)');
  assert.match(r.suggestions.find((s) => s.id === 'm1').why.join(' '), /nadie la ha visto/);
  l.saveRules({ nota: 6 });
  assert.deepEqual(l.report(lib, ctx).suggestions.map((s) => s.id), ['m1'], 'nota baja: la serie tiene 8');
  l.saveRules({ meses: 0, gb: 0, nota: 0, noGusto: true });
  assert.deepEqual(l.report(lib, ctx).suggestions.map((s) => s.id), ['m3']);
  assert.throws(() => l.saveRules({ gracia: 0 }));
  l.saveRules({ meses: 6, gb: 30, noGusto: false });
  assert.equal(l.mark(['m1', 's1', 'nada'], lib, ctx, 'Admin'), 2);
  r = l.report(lib, ctx);
  assert.equal(r.suggestions.length, 0);
  assert.equal(r.marked.length, 2);
  assert.equal(r.marked[0].until, now + 14 * DAY);
  assert.deepEqual(l.leaving((id) => id !== 's1').map((x) => x.id), ['m1'], 'cada quien ve solo lo suyo');
  now += 20 * DAY;
  assert.equal(l.report(lib, ctx).marked[0].overdue, true, 'pasó la fecha: el admin decide');
  l.unmark('m1', { keep: true });
  assert.equal(l.report(lib, ctx).kept[0].id, 'm1');
  items.delete('e1'); items.delete('e2'); shows.delete('s1');
  assert.equal(l.report(lib, ctx).marked.length, 0, 'lo que el admin ya quitó sale solo de la lista');
  assert.ok(items.has('m1'), 'nunca borra nada');
});

test('revisión nocturna: ffmpeg revisa lo nuevo de madrugada, avisa una vez por correo y no repite', async () => {
  const dir = tmp();
  const fake = path.join(dir, 'ffmpeg');
  fs.writeFileSync(fake, '#!/bin/sh\nfor a in "$@"; do case "$a" in *danado*) echo "[h264 @ 0x1] error while decoding MB 3 4" >&2; exit 1;; esac; done\nexit 0\n');
  fs.chmodSync(fake, 0o755);
  const mk = (name) => { const f = path.join(dir, name); fs.writeFileSync(f, 'x'); return f; };
  const items = new Map([
    ['a'.repeat(16), { id: 'a'.repeat(16), kind: 'video', category: 'movie', title: 'Buena', file: mk('buena.mp4'), size: 1, mtime: 1, duration: 3600 }],
    ['b'.repeat(16), { id: 'b'.repeat(16), kind: 'video', category: 'movie', title: 'Rota', file: mk('danado.mkv'), size: 1, mtime: 2, duration: 3600 }],
    ['c'.repeat(16), { id: 'c'.repeat(16), kind: 'audio', title: 'Canción', file: mk('c.mp3'), size: 1, mtime: 1 }],
  ]);
  const lib = { items };
  let hour = 3;
  const mails = [];
  const users = { list: () => [{ id: 'x', admin: true, email: 'admin@example.com' }] };
  const r = new Revision({ dataDir: dir, ffmpeg: fake, users, mail: { configured: true, send: async (m) => mails.push(m) },
    now: () => new Date(2026, 11, 18, hour, 0).getTime(), log: { log() {}, error() {} } });
  hour = 14;
  assert.equal(r.inWindow(), false);
  hour = 3;
  assert.equal(r.inWindow(), true);
  const out = await r.run(lib);
  assert.deepEqual(out, { checked: 2, damaged: 1 });
  const rep = r.report(lib);
  assert.equal(rep.damaged.length, 1);
  assert.equal(rep.damaged[0].title, 'Rota');
  assert.match(rep.damaged[0].errors[0], /error while decoding/);
  assert.equal(rep.pending, 0);
  assert.equal(mails.length, 1);
  assert.match(mails[0].text, /danado\.mkv/);
  assert.equal((await r.run(lib)).checked, 0, 'lo ya revisado no se repite');
  assert.equal(mails.length, 1, 'no avisa dos veces lo mismo');
  r.forget('b'.repeat(16));
  await r.run(lib);
  assert.equal(mails.length, 1, 'volver a revisar algo ya avisado no manda otro correo');
  // Fuera de la ventana no revisa (salvo «Revisar ahora»), y si alguien ve video espera su turno.
  items.get('a'.repeat(16)).mtime = 5;
  hour = 14;
  assert.equal((await r.run(lib)).checked, 0);
  r.fondo = { take: () => false, reason: () => 'alguien está viendo video', free() {} };
  assert.equal((await r.run(lib, { force: true })).checked, 0);
  assert.equal(r.status.waiting, 'alguien está viendo video');
  r.fondo = null;
  assert.equal((await r.run(lib, { force: true })).checked, 1);
});

test('permisos por biblioteca: filtra, el admin ve todo y limpia ids que no existen', () => {
  const libs = [{ id: 'l1' }, { id: 'l2' }];
  assert.equal(permisos.allowedLibs({ id: 'u' }), null);
  assert.equal(permisos.allowedLibs({ id: 'u', admin: true, libs: [] }), null);
  const ok = permisos.allowedLibs({ id: 'u', libs: ['l1'] });
  const out = permisos.filterLibrary({ items: [{ id: 1, libraryId: 'l1' }, { id: 2, libraryId: 'l2' }], shows: [{ id: 's', libraryId: 'l2' }] }, ok);
  assert.deepEqual(out.items.map((i) => i.id), [1]);
  assert.equal(out.shows.length, 0);
  assert.deepEqual(permisos.cleanLibs(['l1', 'zzz'], libs), ['l1']);
  assert.equal(permisos.cleanLibs(['l1', 'l2'], libs), null, 'todas = sin límite');
  assert.equal(permisos.cleanLibs(null, libs), null);
  assert.deepEqual(permisos.cleanLibs([], libs), []);
});

// ---------- Con el servidor de verdad ----------
let server; let base; let root; let port; let hook; let hookPort; const hookGot = [];
before(async () => {
  root = tmp();
  for (const d of ['Peliculas', 'Peliculas2', 'Musica']) fs.mkdirSync(path.join(root, d));
  fs.writeFileSync(path.join(root, 'Peliculas', 'Prueba (2020).mp4'), Buffer.alloc(4096, 1));
  fs.writeFileSync(path.join(root, 'Peliculas2', 'Prueba (2020).mp4'), Buffer.alloc(8192, 1));
  // Las dos copias de «Prueba» ahora son versiones de una sola ficha; «Otra» es una segunda película.
  fs.writeFileSync(path.join(root, 'Peliculas2', 'Otra (2021).mp4'), Buffer.alloc(1024, 1));
  fs.writeFileSync(path.join(root, 'Musica', 'cancion.mp3'), Buffer.alloc(2048, 1));
  hook = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { hookGot.push(JSON.parse(b)); res.end('ok'); });
  });
  await new Promise((r) => hook.listen(0, '127.0.0.1', r));
  hookPort = hook.address().port;
  // El SO elige y reserva el puerto al escuchar: no hay ventana entre comprobarlo y abrirlo.
  port = 0;
  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD: '',
      DATA_DIR: path.join(root, 'data'), FFMPEG_PATH: '/nonexistent/ffmpeg', FFPROBE_PATH: '/nonexistent/ffprobe',
      MOVIE_DIRS: `${path.join(root, 'Peliculas')},${path.join(root, 'Peliculas2')}`, MUSIC_DIRS: path.join(root, 'Musica'),
      VIGILAR: 'false', LISTAS_URL: '' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const { waitReady, boundHomePort } = require('./server-ready');
  port = boundHomePort(await waitReady(server));
  base = `http://127.0.0.1:${port}`;
});
after(async () => {
  if (server.exitCode === null) { const exited = new Promise((r) => server.once('exit', r)); server.kill(); await exited; }
  hook.close();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const call = async (method, p, { token, body, headers = {} } = {}) => {
  const h = { 'Content-Type': 'application/json', ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  let r;
  try {
    r = await fetch(base + p, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  } catch (err) {
    // Conservar la causa real, sin reintentar POST ni ocultar un fallo de producción.
    throw new Error(`HTTP ${method} ${p}: ${err.cause?.code || err.message}; puerto ${port}; proceso ${server.exitCode ?? server.signalCode ?? 'activo'}`, { cause: err });
  }
  const text = await r.text();
  let data = text;
  try { data = JSON.parse(text); } catch { /* binario */ }
  return { status: r.status, data };
};
// Con X-Forwarded-For desde la misma PC = entra por Tailscale serve (fuera de casa).
const raw = (method, p, { headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const data = body ? JSON.stringify(body) : null;
  const req = http.request({ host: '127.0.0.1', port, path: p, method, headers: { 'Content-Type': 'application/json', ...headers } }, (res) => {
    const chunks = []; res.on('data', (c) => chunks.push(c));
    res.on('end', () => { let d = Buffer.concat(chunks).toString(); try { d = JSON.parse(d); } catch { /* binario */ } resolve({ status: res.statusCode, data: d }); });
  });
  req.on('error', reject);
  if (data) req.write(data);
  req.end();
});
const waitFor = async (fn, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await new Promise((r) => setTimeout(r, 50)); } return false; };

test('servidor: invitaciones, permisos, dos pasos, llaves, casa, limpieza, duplicados y revisión', async () => {
  const admin = (await call('POST', '/api/setup', { body: { name: 'Admin', pin: '246810' } })).data.token;
  await waitFor(() => false, 300);
  let lib = (await call('GET', '/api/library', { token: admin })).data;
  for (let i = 0; i < 40 && lib.items.length < 3; i++) { await new Promise((r) => setTimeout(r, 100)); lib = (await call('GET', '/api/library', { token: admin })).data; }
  const movies = lib.items.filter((i) => i.kind === 'video');
  const song = lib.items.find((i) => i.kind === 'audio');
  assert.equal(movies.length, 2);

  // ----- Invitación: enlace -> bienvenida -> cuenta creada con perfil infantil y tema -----
  assert.equal((await call('POST', '/api/admin/invitaciones', { token: admin, body: { days: 99 } })).status, 400);
  const inv = (await call('POST', '/api/admin/invitaciones', { token: admin, body: { days: 3, kids: 12, theme: 'ola', note: 'Primo' } })).data;
  assert.match(inv.link, /#\/invitacion\/[a-f0-9]{48}$/);
  assert.equal((await call('GET', `/api/invitacion?token=${inv.token}`)).data.kids, 12);
  assert.equal((await call('POST', '/api/invitacion', { body: { token: inv.token, name: 'Primo', pin: 'abc' } })).status, 400);
  const made = await call('POST', '/api/invitacion', { body: { token: inv.token, name: 'Primo', email: 'primo@example.com', pin: '4321' } });
  assert.equal(made.status, 200);
  assert.equal(made.data.user.kids, 12);
  assert.equal(made.data.user.theme, 'ola');
  assert.equal((await call('GET', '/api/me', { token: made.data.token })).data.name, 'Primo');
  assert.equal((await call('POST', '/api/invitacion', { body: { token: inv.token, name: 'Otro', pin: '1111' } })).status, 404, 'ya se usó');
  const invList = (await call('GET', '/api/admin/invitaciones', { token: admin })).data.invitaciones;
  assert.equal(invList[0].state, 'usada');
  assert.equal(invList[0].people[0].name, 'Primo');
  assert.ok((await call('GET', '/api/bienvenida')).data.lanUrls);

  // ----- Permisos por biblioteca -----
  const hijoId = (await call('POST', '/api/admin/users', { token: admin, body: { name: 'Hijo', pin: '1234', email: 'hijo@example.com' } })).data.id;
  const hijo = (await call('POST', '/api/login', { body: { email: 'hijo@example.com', pin: '1234' } })).data.token;
  const perm = (await call('GET', '/api/admin/permisos', { token: admin })).data;
  const musicLib = perm.libraries.find((l) => l.type === 'music');
  assert.equal(perm.users.find((u) => u.id === hijoId).libs, null);
  assert.equal((await call('PUT', `/api/admin/permisos/${hijoId}`, { token: admin, body: { libs: [musicLib.id] } })).data.libs[0], musicLib.id);
  const seen = (await call('GET', '/api/library', { token: hijo })).data;
  assert.deepEqual(seen.items.map((i) => i.kind), ['audio']);
  assert.equal((await call('GET', `/stream/${movies[0].id}`, { token: hijo })).status, 404);
  assert.equal((await call('GET', `/art/${movies[0].id}`, { token: hijo })).status, 404);
  assert.equal((await call('GET', `/stream/${song.id}`, { token: hijo })).status, 200);
  assert.equal((await call('PUT', `/api/admin/permisos/${hijoId}`, { token: hijo, body: { libs: null } })).status, 403);
  assert.equal((await call('PUT', `/api/admin/permisos/${hijoId}`, { token: admin, body: { libs: null } })).data.libs, null);
  assert.equal((await call('GET', '/api/library', { token: hijo })).data.items.length, 3);

  // ----- Dos pasos: solo fuera de casa -----
  assert.equal((await call('POST', '/api/me/dospasos/empezar', { token: hijo, body: { pin: '0000' } })).status, 403);
  const { secret } = (await call('POST', '/api/me/dospasos/empezar', { token: hijo, body: { pin: '1234' } })).data;
  const act = await call('POST', '/api/me/dospasos/activar', { token: hijo, body: { code: dp.totp(secret) } });
  assert.equal(act.status, 200);
  assert.equal(act.data.codes.length, 10);
  assert.equal((await call('GET', '/api/me/seguridad', { token: hijo })).data.dosPasos, true);
  const login = (extra = {}, far = true) => raw('POST', '/api/login', { headers: far ? { 'X-Forwarded-For': '100.70.1.2' } : {}, body: { email: 'hijo@example.com', pin: '1234', ...extra } });
  assert.equal((await login({}, false)).status, 200, 'en la casa basta el PIN');
  const ask = await login();
  assert.equal(ask.status, 401);
  assert.equal(ask.data.needsCode, true);
  assert.equal((await login({ code: '000000' })).data.needsCode, true);
  assert.equal((await login({ code: act.data.codes[0] })).status, 200, 'código de respaldo');
  assert.equal((await login({ code: act.data.codes[0] })).status, 401, 'el de respaldo sirve una vez');
  const basic = `Basic ${Buffer.from('Hijo:1234').toString('base64')}`;
  assert.equal((await raw('GET', '/api/me', { headers: { Authorization: basic, 'X-Forwarded-For': '100.70.1.2' } })).status, 401, 'Basic no se salta el código');
  assert.equal((await call('DELETE', `/api/admin/users/${hijoId}/seguridad`, { token: admin })).data.dosPasos, false);
  assert.equal((await login()).status, 200);

  // ----- Llave de acceso por la web (en 127.0.0.1 los navegadores las permiten sin https) -----
  const rpId = '127.0.0.1'; const origin = base;
  const key = fakeKey();
  const ro = (await call('POST', '/api/me/llaves/opciones', { token: hijo, body: { pin: '1234' } })).data;
  assert.equal(ro.rp.id, rpId);
  const reg = await call('POST', '/api/me/llaves', { token: hijo, body: { ...attestation(key, { challenge: ro.challenge, rpId, origin }), name: 'Mi compu' } });
  assert.equal(reg.status, 201);
  assert.equal(reg.data.llaves[0].name, 'Mi compu');
  const lo = (await call('POST', '/api/llaves/opciones')).data;
  const entered = await call('POST', '/api/llaves/entrar', { body: assertion(key, { challenge: lo.challenge, rpId, origin, userId: hijoId }) });
  assert.equal(entered.status, 200);
  assert.equal(entered.data.user.name, 'Hijo');
  assert.equal((await call('GET', '/api/me', { token: entered.data.token })).status, 200);
  assert.equal((await call('POST', '/api/llaves/entrar', { body: assertion(key, { challenge: lo.challenge, rpId, origin, userId: hijoId }) })).status, 401);

  // ----- Señales para la casa -----
  assert.equal((await call('POST', '/api/admin/casa', { token: admin, body: { url: 'nada', events: ['empezar'] } })).status, 400);
  const h = (await call('POST', '/api/admin/casa', { token: admin, body: { name: 'Home Assistant', url: `http://127.0.0.1:${hookPort}/api/webhook/tico`, events: ['empezar', 'pausa', 'creditos'] } })).data;
  assert.equal((await call('POST', `/api/admin/casa/${h.id}/prueba`, { token: admin })).data.ok, true);
  assert.ok(await waitFor(() => hookGot.some((x) => x.prueba)));
  assert.equal((await call('GET', `/stream/${movies[0].id}`, { token: hijo })).status, 200);
  assert.ok(await waitFor(() => hookGot.some((x) => x.evento === 'empezar' && x.quien === 'Hijo')), 'empezar');
  await call('POST', `/api/progress/${movies[0].id}`, { token: hijo, body: { t: 100, duration: 7200, paused: true } });
  assert.ok(await waitFor(() => hookGot.some((x) => x.evento === 'pausa')), 'pausa');
  await call('POST', `/api/progress/${movies[0].id}`, { token: hijo, body: { t: 7000, duration: 7200 } });
  assert.ok(await waitFor(() => hookGot.some((x) => x.evento === 'creditos' && x.segundo === 7000)), 'créditos');
  assert.equal((await call('GET', '/api/admin/casa', { token: admin })).data.hooks[0].last.ok, true);

  // ----- Limpieza y «Se va pronto» -----
  assert.equal((await call('PUT', `/api/me/ratings/${movies[1].id}`, { token: hijo, body: { value: -1 } })).status, 200);
  const rules = (await call('PUT', '/api/admin/limpieza', { token: admin, body: { meses: 0, gb: 0, nota: 0, noGusto: true, gracia: 10 } })).data;
  assert.deepEqual(rules.suggestions.map((s) => s.id), [movies[1].id]);
  const marked = (await call('POST', '/api/admin/limpieza/marcar', { token: admin, body: { ids: [movies[1].id] } })).data;
  assert.equal(marked.count, 1);
  assert.equal(marked.marked.length, 1);
  const leaving = (await call('GET', '/api/library', { token: hijo })).data.seVaPronto;
  assert.equal(leaving[0].id, movies[1].id);
  assert.ok(leaving[0].hasta > Date.now() + 9 * DAY);
  assert.equal((await call('GET', '/api/library', { token: made.data.token })).data.seVaPronto.length, 0, 'el niño no ve lo que no es para su edad');
  await call('POST', '/api/admin/limpieza/quitar', { token: admin, body: { id: movies[1].id } });
  assert.equal((await call('GET', '/api/library', { token: hijo })).data.seVaPronto.length, 0);
  assert.ok(fs.existsSync(path.join(root, 'Peliculas2', 'Prueba (2020).mp4')), 'nunca borra');

  // ----- Duplicados -----
  const dup = (await call('GET', '/api/admin/duplicados', { token: admin })).data;
  assert.equal(dup.groups.length, 1);
  assert.equal(dup.groups[0].copies.length, 2);
  assert.equal(dup.groups[0].copies[0].size, 8192, 'la más grande primero cuando no se sabe la calidad');
  assert.equal((await call('GET', '/api/admin/duplicados', { token: hijo })).status, 403);

  // ----- Revisión nocturna (sin ffmpeg en esta prueba) -----
  const rev = (await call('GET', '/api/admin/revision', { token: admin })).data;
  assert.equal(rev.ffmpeg, false);
  assert.equal(rev.videos, 3, "las dos versiones de Prueba y Otra");
  assert.equal((await call('POST', '/api/admin/revision/ahora', { token: admin })).status, 415);
  assert.equal((await call('PUT', '/api/admin/revision', { token: admin, body: { from: 3, to: 3 } })).status, 400);
  assert.equal((await call('PUT', '/api/admin/revision', { token: admin, body: { from: 1, to: 5 } })).data.settings.from, 1);

  // Registro de acciones.
  const log = (await call('GET', '/api/admin/bitacora', { token: admin })).data.log.map((l) => l.action);
  for (const a of ['invitación usada', 'permisos', 'dos pasos encendidos', 'código de respaldo usado', 'llave de acceso nueva', 'entrada con llave']) assert.ok(log.includes(a), a);
});
