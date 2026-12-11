// Top 100 de Apple Music y Spotify: leer las fuentes, comparar con la biblioteca, mandar lo que falta a
// Pedidos sin repetir, y revisar una vez al día después de las 6 a. m. de Costa Rica.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { Charts, parseKworb, normTitle, artistsOf, libraryIndex, findInLibrary } = require('../src/charts');
const { Requests } = require('../src/requests');
const { Shazam } = require('../src/shazam');

const KWORB_ROW = (n, artist, title, id, guest) => `<tr><td class="np">${n}</td>
<td class="np">=</td>
<td class="text mp"><div><a href="../artist/A${n}.html">${artist}</a> - <a href="../track/${id}.html">${title}</a>${guest ? ` (w/ <a href="../artist/G${n}.html">${guest}</a>)` : ''}</div></td>
<td>124</td></tr>`;
const KWORB = (rows) => `<table><thead><tr><th>Pos</th></tr></thead><tbody>${rows.join('\n')}</tbody></table>`;

test('lee la tabla de Spotify de kworb', () => {
  const songs = parseKworb(KWORB([KWORB_ROW(1, 'KAROL G', 'BbY WOW', 'abc123', 'Judeline'), KWORB_ROW(2, 'Anuel AA', 'Vuelve', 'def456'),
    KWORB_ROW(3, 'Guns N&#039; Roses', 'Sweet Child O&#039; Mine', 'ghi789')]));
  assert.strictEqual(songs.length, 3);
  assert.deepStrictEqual(songs[0], { title: 'BbY WOW', artist: 'KAROL G', guests: ['Judeline'], spotifyId: 'abc123' });
  assert.strictEqual(songs[2].artist, "Guns N' Roses");
});

test('compara canciones sin tildes, feat ni remaster', () => {
  assert.strictEqual(normTitle('Tití Me Preguntó (feat. X)'), 'titi me pregunto');
  assert.strictEqual(normTitle('Bohemian Rhapsody - Remastered 2011'), 'bohemian rhapsody');
  assert.deepStrictEqual(artistsOf('KAROL G, Judeline & rusowsky'), ['karol g', 'judeline', 'rusowsky']);
  const idx = libraryIndex([
    { id: 'a1', kind: 'audio', title: 'Tití Me Preguntó', artist: 'Bad Bunny', folder: 'Bad Bunny / Un Verano Sin Ti' },
    { id: 'a2', kind: 'audio', title: 'BbY WOW', artist: null, folder: 'Karol G / Tropicoqueta' },
    { id: 'v1', kind: 'video', title: 'Vuelve' },
  ]);
  assert.strictEqual(findInLibrary(idx, 'Titi Me Pregunto', 'Bad Bunny'), 'a1');
  assert.strictEqual(findInLibrary(idx, 'BbY WOW', 'KAROL G, Judeline & rusowsky'), 'a2');
  assert.strictEqual(findInLibrary(idx, 'Tití Me Preguntó', 'Otro Artista'), null);
  assert.strictEqual(findInLibrary(idx, 'Vuelve', 'Anuel AA'), null, 'los videos no cuentan');
});

// Servidor falso con Apple (feed y API), kworb y oEmbed de Spotify.
function fakeInternet(state) {
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const send = (code, v, type = 'application/json') => { res.writeHead(code, { 'Content-Type': type }); res.end(typeof v === 'string' ? v : JSON.stringify(v)); };
    state.hits.push(u.pathname);
    if (u.pathname === '/api/v2/cr/music/most-played/100/songs.json') {
      return send(200, { feed: { results: state.appleCR.map((s, i) => ({ id: String(i), name: s[0], artistName: s[1],
        artworkUrl100: `https://is1-ssl.mzstatic.com/image/thumb/x/${i}.jpg/100x100bb.jpg`, genres: [{ genreId: '34', name: 'Música' }, { genreId: '12', name: 'Música latina' }] })) } });
    }
    if (u.pathname.startsWith('/spotify/country/')) return send(200, KWORB(state.spotify.map((s, i) => KWORB_ROW(i + 1, s[1], s[0], `t${i}`))), 'text/html');
    if (u.pathname.startsWith('/embed/playlist/')) {
      const id = u.pathname.split('/').pop();
      const songs = (state.embeds || {})[id];
      if (!songs) return send(404, 'no');
      const data = { props: { pageProps: { state: { data: { entity: { name: 'Lista', trackList: songs.map((x, i) => ({ uri: `spotify:track:e${id}${i}`, title: x[0], subtitle: x[1] })) } } } } } };
      return send(200, `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script></html>`, 'text/html');
    }
    if (u.pathname === '/oembed') return send(200, { thumbnail_url: 'https://image-cdn-ak.spotifycdn.com/image/abc' });
    if (u.pathname.startsWith('/v1/')) {
      if (!/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(req.headers.authorization || '')) return send(401, { errors: [] });
      const song = (s, i) => ({ id: `s${i}`, attributes: { name: s[0], artistName: s[1], genreNames: ['Pop', 'Música'], artwork: { url: 'https://is1-ssl.mzstatic.com/a/{w}x{h}bb.jpg' } } });
      if (u.pathname.includes('/playlists/')) {
        if (state.globalId && !u.pathname.includes(`/playlists/${state.globalId}/`)) return send(404, { errors: [] });
        return send(200, { data: state.appleGlobal.map(song) });
      }
      if (u.pathname === '/v1/catalog/us/search') {
        return send(200, { results: { playlists: { data: [{ id: 'pl.otra', attributes: { name: 'Top 100: Global Remix' } }, { id: state.globalId, attributes: { name: 'Top 100: Global' } }] } } });
      }
      if (u.pathname === '/v1/catalog/cr/genres') return send(200, { data: [{ id: '34', attributes: { name: 'Música' } }, { id: '14', attributes: { name: 'Pop', parentId: '34' } }, { id: '7', attributes: { name: 'Electrónica', parentId: '34' } }] });
      if (u.pathname === '/v1/catalog/cr/charts') {
        const g = u.searchParams.get('genre');
        const list = g === '14' ? Array.from({ length: 12 }, (_, i) => [`Pop ${i}`, 'Artista Pop']) : [['Sola', 'DJ']]; // Electrónica: muy corta, no se muestra
        return send(200, { results: { songs: [{ data: Number(u.searchParams.get('offset')) ? [] : list.map(song) }] } });
      }
    }
    return send(404, {});
  });
  return new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok({ srv, url: `http://127.0.0.1:${srv.address().port}` })));
}

function setup(net, { withKey = false } = {}) {
  process.env.APPLE_RSS_URL = net.url; process.env.APPLE_MUSIC_API_URL = net.url;
  process.env.KWORB_URL = net.url; process.env.SPOTIFY_OEMBED_URL = net.url; process.env.SPOTIFY_EMBED_URL = net.url;
  delete require.cache[require.resolve('../src/charts')];
  const { Charts: C } = require('../src/charts');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-top100-'));
  const requests = new Requests(path.join(dataDir, 'requests.json'));
  const shazam = new Shazam({ dataDir });
  if (withKey) {
    const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    shazam.saveSettings({ keyId: 'ABCDE12345', teamId: 'TEAM123456', key: privateKey.export({ type: 'pkcs8', format: 'pem' }) });
  }
  const library = { scannedAt: 'ya', scanning: null, items: new Map([
    ['a1', { id: 'a1', kind: 'audio', title: 'Vuelve', artist: 'Anuel AA' }],
  ]) };
  let synced = 0;
  const listas = { sincronizar: () => { synced++; } };
  const charts = new C({ dataDir, requests, listas, library, shazam, log: () => {} });
  return { charts, requests, library, synced: () => synced };
}

test('sin llave: Apple Costa Rica y Spotify; lo que falta va a Pedidos una sola vez', async () => {
  const state = { hits: [], appleCR: [['Vuelve', 'Anuel AA'], ['BbY WOW', 'KAROL G, Judeline & rusowsky']], spotify: [['BbY WOW', 'KAROL G'], ['Nueva', 'Alguien']], appleGlobal: [] };
  const net = await fakeInternet(state);
  try {
    const { charts, requests, synced } = setup(net);
    const st = await charts.refresh();
    assert.deepStrictEqual(st.lists.map((l) => l.id), ['apple-cr', 'spotify-global', 'spotify-cr']);
    assert.ok(!state.hits.some((h) => h.startsWith('/v1/')), 'sin llave no se toca la API de Apple');
    const pedidos = requests.list();
    assert.deepStrictEqual(pedidos.map((r) => `${r.artist} - ${r.title}`).sort(), ['Alguien - Nueva', 'KAROL G, Judeline & rusowsky - BbY WOW']);
    assert.ok(pedidos.every((r) => r.userName === 'Top 100' && r.kind === 'cancion' && r.status === 'pendiente' && r.auto));
    assert.match(pedidos.find((r) => r.title === 'Nueva').note, /Spotify · Top 100 Global · #2/);
    assert.ok(synced() >= 1, 'se avisa a TicoVibes Listas');

    const cr = charts.list('apple-cr');
    assert.strictEqual(cr.songs[0].id, 'a1', 'Vuelve está en la biblioteca');
    assert.strictEqual(cr.songs[1].requested, true);
    assert.match(cr.songs[1].art, /300x300bb\.jpg$/);
    assert.strictEqual(charts.list('spotify-cr').songs[0].art, 'https://image-cdn-ak.spotifycdn.com/image/abc');

    // Al día siguiente: nada se repite, aunque el admin haya rechazado uno.
    requests.update({ admin: true }, pedidos[0].id, { status: 'rechazado' });
    await charts.refresh();
    assert.strictEqual(requests.list().length, 2);
    const s = charts.summary().find((l) => l.id === 'apple-cr');
    assert.strictEqual(s.inLibrary, 1);
    assert.strictEqual(s.count, 2);
  } finally { net.srv.close(); }
});

test('con la llave de Media Services: Global y géneros de Apple; lo que llega a la biblioteca se marca agregado', async () => {
  const state = { hits: [], appleCR: [['Vuelve', 'Anuel AA']], spotify: [['Vuelve', 'Anuel AA']], appleGlobal: [['Global 1', 'Star']] };
  const net = await fakeInternet(state);
  try {
    const { charts, requests, library } = setup(net, { withKey: true });
    const st = await charts.refresh();
    assert.deepStrictEqual(st.lists.map((l) => l.id), ['apple-global', 'apple-cr', 'spotify-global', 'spotify-cr', 'apple-genre-14']);
    assert.deepStrictEqual(charts.summary().map((l) => l.id), ['apple-global', 'spotify-global', 'apple-cr', 'spotify-cr', 'apple-genre-14'], 'intercaladas Apple/Spotify');
    const pop = charts.list('apple-genre-14');
    assert.strictEqual(pop.genre, 'Pop');
    assert.strictEqual(pop.songs.length, 12);
    assert.strictEqual(requests.list().length, 13, 'Global 1 + 12 de Pop');

    charts.saveSettings({ genresToRequests: false });
    library.items.set('g1', { id: 'g1', kind: 'audio', title: 'Global 1', artist: 'Star' });
    charts.sendMissing();
    const g = requests.list().find((r) => r.title === 'Global 1');
    assert.strictEqual(g.status, 'agregado');
    assert.strictEqual(charts.list('apple-global').songs[0].id, 'g1');
  } finally { net.srv.close(); }
});

test('si Apple cambia el número de la lista Global, se busca por nombre', async () => {
  const state = { hits: [], appleCR: [['Uno', 'A']], spotify: [['Dos', 'B']], appleGlobal: [['Global 1', 'Star']], globalId: 'pl.nueva' };
  const net = await fakeInternet(state);
  try {
    const { charts } = setup(net, { withKey: true });
    await charts.refresh();
    assert.strictEqual(charts.list('apple-global').songs[0].title, 'Global 1');
  } finally { net.srv.close(); }
});

test('Spotify por género: una playlist por género, con repuesto si la primera se rompe', async () => {
  const { SPOTIFY_GENRES } = require('../src/charts');
  const pop = SPOTIFY_GENRES.find((g) => g.name === 'Pop');
  const rock = SPOTIFY_GENRES.find((g) => g.name === 'Rock');
  const many = (p) => Array.from({ length: 12 }, (_, i) => [`${p} ${i}`, `Artista ${p}`]);
  // La primera de Pop está rota: se usa la segunda.
  const state = { hits: [], appleCR: [['Uno', 'A']], spotify: [['Dos', 'B']], appleGlobal: [['G', 'S']],
    embeds: { [pop.ids[1]]: many('SpPop'), [rock.ids[0]]: many('SpRock') } };
  const net = await fakeInternet(state);
  try {
    const { charts } = setup(net, { withKey: true });
    await charts.refresh();
    const sum = charts.summary();
    const genres = sum.filter((l) => l.genre).map((l) => `${l.source}:${l.genre}`);
    assert.deepStrictEqual(genres.slice(0, 2), ['apple:Pop', 'spotify:Pop'], 'mismo nombre que Apple y juntas');
    assert.ok(genres.includes('spotify:Rock'));
    const l = charts.list(`spotify-genre-${pop.ids[0]}`);
    assert.strictEqual(l.songs.length, 12);
    assert.strictEqual(l.songs[0].title, 'SpPop 0');
    assert.strictEqual(l.songs[0].artist, 'Artista SpPop');
  } finally { net.srv.close(); }
});

test('una fuente caída deja la lista de ayer; con la biblioteca escaneando no se pide nada', async () => {
  const state = { hits: [], appleCR: [['Uno', 'A']], spotify: [['Dos', 'B']], appleGlobal: [] };
  const net = await fakeInternet(state);
  try {
    const { charts, requests, library } = setup(net);
    library.scanning = Promise.resolve();
    await charts.refresh();
    assert.strictEqual(requests.list().length, 0);
    state.spotify = [];
    await charts.refresh();
    assert.strictEqual(charts.list('spotify-cr').songs[0].title, 'Dos', 'se queda la de ayer');
    assert.match(charts.status().lastError, /spotify/);
  } finally { net.srv.close(); }
});

test('revisa una vez al día, después de las 6 a. m. de Costa Rica', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-top100-'));
  let now = Date.UTC(2026, 11, 10, 11, 0); // 5:00 a. m. en Costa Rica
  const c = new Charts({ dataDir, now: () => now, log: () => {} });
  assert.strictEqual(c.due(), true, 'nunca ha revisado');
  c.store.set('lastRun', now);
  assert.strictEqual(c.due(), false);
  now = Date.UTC(2026, 11, 10, 12, 30); // 6:30 a. m.
  assert.strictEqual(c.due(), true, 'pasaron las 6');
  c.store.set('lastRun', now);
  now = Date.UTC(2026, 11, 10, 14, 0); // 8 a. m.: falta una lista y pasó más de una hora
  assert.strictEqual(c.due(), true, 'reintenta la que falta');
  c.store.set('lists', c.plan().map((d) => ({ id: d.id, songs: [] })));
  now = Date.UTC(2026, 11, 11, 5, 0); // 11 p. m. del mismo día
  assert.strictEqual(c.due(), false);
  now = Date.UTC(2026, 11, 11, 12, 1); // 6:01 a. m. del día siguiente
  assert.strictEqual(c.due(), true);
  c.saveSettings({ enabled: false });
  assert.strictEqual(c.due(), false, 'apagado desde el panel');
});
