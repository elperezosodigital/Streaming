'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Escuchar, parseFeed, checkUrl, privateIp } = require('../src/escuchar');
const { Personal } = require('../src/personal');

const RSS = `<?xml version="1.0"?><rss><channel><title>Mi Podcast</title><itunes:author>Tico</itunes:author>
<itunes:image href="https://img.example.com/p.jpg"/><description><![CDATA[<p>Hola &amp; bienvenidos</p>]]></description>
<item><title>Episodio 1</title><guid>ep-1</guid><pubDate>Mon, 01 Dec 2026 10:00:00 GMT</pubDate><itunes:duration>01:02:03</itunes:duration>
<enclosure url="https://cdn.example.com/1.mp3" type="audio/mpeg" length="1"/></item>
<item><title>Episodio 2</title><guid>ep-2</guid><pubDate>Tue, 02 Dec 2026 10:00:00 GMT</pubDate><itunes:duration>125</itunes:duration>
<enclosure url="https://cdn.example.com/2.mp3" type="audio/mpeg" length="1"/></item>
<item><title>Video</title><enclosure url="https://cdn.example.com/v.mp4" type="video/mp4"/></item></channel></rss>`;
const publicDns = async () => [{ address: '93.184.216.34' }];
const res = (body, status = 200, headers = {}) => ({ ok: status < 300, status, headers: { get: (k) => headers[k.toLowerCase()] || null }, text: async () => body, json: async () => JSON.parse(body) });

test('lee un feed RSS: título, autor, portada y episodios de audio (lo más nuevo primero)', () => {
  const f = parseFeed(RSS);
  assert.strictEqual(f.title, 'Mi Podcast');
  assert.strictEqual(f.author, 'Tico');
  assert.strictEqual(f.image, 'https://img.example.com/p.jpg');
  assert.strictEqual(f.description, 'Hola & bienvenidos');
  assert.deepStrictEqual(f.episodes.map((e) => [e.title, e.duration]), [['Episodio 2', 125], ['Episodio 1', 3723]]);
});

test('no deja pedir direcciones de la casa', async () => {
  for (const ip of ['127.0.0.1', '192.168.1.223', '10.0.0.5', '100.115.34.68', '169.254.1.1', '::1', 'fd00::1']) assert.ok(privateIp(ip), ip);
  assert.ok(!privateIp('93.184.216.34'));
  await assert.rejects(checkUrl('http://192.168.1.1/feed'), /no es de internet/);
  await assert.rejects(checkUrl('https://casa.local/feed', async () => [{ address: '192.168.1.5' }]), /no es de internet/);
  await assert.rejects(checkUrl('file:///etc/passwd'), /https/);
});

test('suscribirse, ver episodios (sin la dirección real) y guardar progreso y velocidad', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'esc-'));
  const personal = new Personal(dir);
  const e = new Escuchar({ dataDir: dir, personal, lookup: publicDns, ffprobe: null, log() {}, fetchImpl: async (u) => {
    if (u === 'https://feeds.example.com/viejo') return res('', 301, { location: 'https://feeds.example.com/rss' });
    return res(RSS);
  } });
  const f = await e.subscribe('u1', 'https://feeds.example.com/viejo');
  assert.strictEqual(f.title, 'Mi Podcast');
  assert.strictEqual(f.episodes[0].url, undefined);
  const mine = await e.mine('u1');
  assert.strictEqual(mine.length, 1);
  assert.strictEqual(e.episodeUrl(f.id, f.episodes[0].id), 'https://cdn.example.com/2.mp3');
  personal.changeSongs('u1', { add: ['a000000000000001'] }); // otro guardado de Personal no borra los podcasts
  assert.strictEqual((await e.mine('u1')).length, 1);
  const key = `e:${f.id}:${f.episodes[0].id}`;
  let p = e.saveProgress('u1', { key, pos: 50, dur: 125, speed: 1.5 });
  assert.strictEqual(p.speed, 1.5);
  assert.strictEqual(p.progress[key].done, false);
  p = e.saveProgress('u1', { key, pos: 120, dur: 3600 });
  assert.strictEqual(p.progress[key].pos, 120);
  e.saveProgress('u1', { speed: 9 }); // velocidad no válida: se ignora
  assert.strictEqual(e.progress('u1').speed, 1.5);
  e.unsubscribe('u1', f.id);
  assert.strictEqual((await e.mine('u1')).length, 0);
});

test('audiolibros: carpeta por libro con capítulos en orden, .m4b sueltos y portada', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lib-'));
  const root = path.join(dir, 'Audiolibros');
  const book = path.join(root, 'Gabriel García Márquez', 'Cien años de soledad');
  fs.mkdirSync(book, { recursive: true });
  for (const f of ['Capítulo 10.mp3', 'Capítulo 2.mp3', 'Capítulo 1.mp3', 'cover.jpg']) fs.writeFileSync(path.join(book, f), 'x');
  fs.writeFileSync(path.join(root, 'El Principito - Saint-Exupéry.m4b'), 'x');
  const e = new Escuchar({ dataDir: dir, personal: new Personal(dir), ffprobe: null, log() {} });
  await e.scanLibraries([{ id: 'l1', type: 'audiobooks', paths: [root] }, { id: 'l2', type: 'music', paths: [root] }]);
  const list = e.bookList();
  assert.strictEqual(list.length, 2);
  const cien = list.find((b) => b.title === 'Cien años de soledad');
  assert.strictEqual(cien.author, 'Gabriel García Márquez');
  assert.ok(cien.cover);
  assert.deepStrictEqual(cien.tracks.map((t) => t.title), ['Capítulo 1', 'Capítulo 2', 'Capítulo 10']);
  assert.strictEqual(e.bookTrack(cien.id, 2).file, path.join(book, 'Capítulo 10.mp3'));
  const pri = list.find((b) => b.title === 'El Principito');
  assert.strictEqual(pri.author, 'Saint-Exupéry');
  assert.strictEqual(e.bookTrack(pri.id, 0).mime, 'audio/mp4');
});
