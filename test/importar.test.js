'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Importer, parseText, genericFromHtml, splitYoutube, youtubeTracks, serviceOf } = require('../src/importar');
const { Personal } = require('../src/personal');
const { Requests } = require('../src/requests');

const song = (id, title, artist) => ({ id, kind: 'audio', title, artist, albumArtist: artist, folder: `${artist} / Álbum` });
function setup(fetchImpl) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imp-'));
  const items = new Map([
    ['a000000000000001', song('a000000000000001', 'Tití Me Preguntó', 'Bad Bunny')],
    ['a000000000000002', song('a000000000000002', 'Pura Vida', 'Don Omar')],
  ]);
  const library = { items, scannedAt: Date.now(), scanning: false };
  const personal = new Personal(dir);
  const requests = new Requests(path.join(dir, 'requests.json'));
  let n = 0;
  const imp = new Importer({ library, personal, requests, listas: { sincronizar() {} }, fetchImpl, log() {},
    newId: () => String(++n).padStart(12, 'b') });
  return { imp, personal, requests, library };
}
const res = (body, status = 200, headers = {}) => ({ ok: status < 300, status, headers: { get: (k) => headers[k.toLowerCase()] || null }, text: async () => body });
const user = { id: 'u1', name: 'Hernan' };

test('reconoce los 10 servicios y rechaza otros sitios', () => {
  for (const [u, id] of [['https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M', 'spotify'], ['https://music.apple.com/us/playlist/x/pl.123', 'apple'],
    ['https://music.youtube.com/playlist?list=PL123', 'youtube'], ['https://music.amazon.com/playlists/B0', 'amazon'], ['https://tidal.com/browse/playlist/u', 'tidal'],
    ['https://www.deezer.com/es/playlist/123', 'deezer'], ['https://soundcloud.com/a/sets/b', 'soundcloud'], ['https://www.pandora.com/playlist/PL:1', 'pandora'],
    ['https://open.qobuz.com/playlist/1', 'qobuz'], ['https://audiomack.com/a/playlist/b', 'audiomack']]) assert.strictEqual(serviceOf(u).id, id, u);
  assert.strictEqual(serviceOf('https://evil.example.com/playlist'), null);
  assert.strictEqual(serviceOf('file:///etc/passwd'), null);
});

test('texto pegado: líneas "Artista - Canción" y CSV de Exportify/TuneMyMusic', () => {
  const l = parseText('1. Bad Bunny - Tití Me Preguntó\nDon Omar – Pura Vida\n');
  assert.deepStrictEqual(l.map((s) => [s.artist, s.title]), [['Bad Bunny', 'Tití Me Preguntó'], ['Don Omar', 'Pura Vida']]);
  const csv = parseText('"Track Name","Artist Name(s)","Album Name"\n"Pura Vida","Don Omar","Meet the Orphans"\n"Song, With Comma","A;B","X"\n');
  assert.deepStrictEqual(csv.map((s) => [s.title, s.artist]), [['Pura Vida', 'Don Omar'], ['Song, With Comma', 'A, B']]);
  const tmm = parseText('Track name\tArtist name\tAlbum\nPura Vida\tDon Omar\tX\n');
  assert.deepStrictEqual(tmm.map((s) => [s.title, s.artist]), [['Pura Vida', 'Don Omar']]);
});

test('páginas con JSON-LD (Apple Music, Amazon, TIDAL, Qobuz…) y YouTube', () => {
  const html = `<html><head><meta property="og:title" content="Mi lista - Apple Music"></head><script type="application/ld+json">${JSON.stringify({
    '@type': 'MusicPlaylist', name: 'Mi lista', track: [{ '@type': 'MusicRecording', name: 'Pura Vida', byArtist: { '@type': 'MusicGroup', name: 'Don Omar' } },
      { '@type': 'MusicRecording', name: 'Otra', byArtist: [{ name: 'X' }] }] })}</script></html>`;
  assert.deepStrictEqual(genericFromHtml(html), [{ title: 'Pura Vida', artist: 'Don Omar' }, { title: 'Otra', artist: 'X' }]);
  assert.deepStrictEqual(splitYoutube('Bad Bunny - Tití Me Preguntó (Video Oficial)', 'Bad Bunny'), { title: 'Tití Me Preguntó (Video Oficial)', artist: 'Bad Bunny', swap: true });
  assert.deepStrictEqual(splitYoutube('Pura Vida', 'Don Omar - Topic'), { title: 'Pura Vida', artist: 'Don Omar', swap: false });
  const yt = `<script>var ytInitialData = ${JSON.stringify({ a: [{ playlistVideoRenderer: { title: { runs: [{ text: 'Pura Vida' }] }, shortBylineText: { runs: [{ text: 'Don Omar - Topic' }] } } }] })};</script>`;
  assert.deepStrictEqual(youtubeTracks(yt), [{ title: 'Pura Vida', artist: 'Don Omar', swap: false }]);
});

test('Spotify: arma la playlist con lo que hay, pide lo que falta y lo agrega solo cuando llega', async () => {
  const embed = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { state: { data: { entity: { name: 'Fiesta',
    trackList: [{ title: 'Titi Me Pregunto', subtitle: 'Bad Bunny', uri: 'spotify:track:1' }, { title: 'Gasolina', subtitle: 'Daddy Yankee', uri: 'spotify:track:2' }] } } } } } })}</script>`;
  const urls = [];
  const { imp, personal, requests, library } = setup(async (u) => { urls.push(u); return res(embed); });
  const r = await imp.run(user, { url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=x' });
  assert.strictEqual(urls[0], 'https://open.spotify.com/embed/playlist/37i9dQZF1DXcBWIGoYBM5M');
  assert.strictEqual(r.playlist.name, 'Fiesta');
  assert.deepStrictEqual(r.playlist.songs, ['a000000000000001']);
  assert.strictEqual(r.found, 1); assert.strictEqual(r.requested, 1);
  const req = requests.list()[0];
  assert.strictEqual(req.title, 'Gasolina'); assert.strictEqual(req.userId, 'u1'); assert.match(req.note, /Fiesta.*Spotify/);
  assert.deepStrictEqual(personal.songs('u1'), ['a000000000000001']);
  // No se pide dos veces.
  const again = await imp.run(user, { url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M' });
  assert.strictEqual(again.requested, 0);
  // Llega Gasolina a la biblioteca: entra sola a las dos playlists.
  library.items.set('a000000000000003', song('a000000000000003', 'Gasolina', 'Daddy Yankee'));
  assert.strictEqual(imp.fillPending(), 2);
  const pl = personal.playlist('u1', r.playlist.id);
  assert.deepStrictEqual(pl.songs, ['a000000000000001', 'a000000000000003']);
  assert.strictEqual(pl.pending, undefined);
});

test('Deezer: lee la API pública por páginas', async () => {
  const { imp } = setup(async (u) => {
    if (u === 'https://api.deezer.com/playlist/908622995') return res(JSON.stringify({ title: 'Lista Deezer' }));
    if (u.includes('index=0')) return res(JSON.stringify({ data: [{ title: 'Pura Vida', artist: { name: 'Don Omar' } }], next: 'https://api.deezer.com/playlist/908622995/tracks?limit=100&index=100' }));
    return res(JSON.stringify({ data: [{ title: 'Nueva', artist: { name: 'Alguien' } }] }));
  });
  const r = await imp.run(user, { url: 'https://www.deezer.com/es/playlist/908622995', pedir: false });
  assert.strictEqual(r.playlist.name, 'Lista Deezer');
  assert.strictEqual(r.total, 2); assert.strictEqual(r.found, 1); assert.strictEqual(r.requested, 0);
});

test('texto pegado al revés ("Canción - Artista") también se encuentra', async () => {
  const { imp } = setup(async () => { throw new Error('no debe ir a internet'); });
  const r = await imp.run(user, { text: 'Pura Vida - Don Omar', name: 'Pegada' });
  assert.strictEqual(r.found, 1);
  assert.strictEqual(r.playlist.name, 'Pegada');
});

test('no sigue redirecciones a otros sitios', async () => {
  const { imp } = setup(async () => res('', 302, { location: 'http://192.168.1.1/admin' }));
  await assert.rejects(imp.run(user, { url: 'https://spotify.link/abc' }), /no es de música/);
});
