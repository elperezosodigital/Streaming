// Identificar y pedir: búsqueda en MusicBrainz/TMDB (con un "online" falso) y pedidos de películas y series.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Identify } = require('../src/identify');
const { Requests } = require('../src/requests');
const { itemDePedido } = require('../src/listas');

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tv-identificar-')), 'requests.json');
const library = {
  items: new Map([
    ['a', { kind: 'video', category: 'movie', title: 'Coco', year: '2017' }],
    ['b', { kind: 'audio', category: 'music', title: 'Gran Ola', artist: 'Debi Nova' }],
  ]),
  shows: new Map([['s', { name: 'La Casa de Papel', year: '2017' }]]),
};

function fakeOnline(calls) {
  return {
    tmdbKey: 'x',
    async tmdb(p, params) {
      calls.push({ p, params });
      if (p === '/search/movie') return { results: [
        { id: 354912, title: 'Coco', original_title: 'Coco', release_date: '2017-10-27', overview: 'Miguel sueña con ser músico.', poster_path: '/coco.jpg' },
        { id: 1, title: 'Coco Chanel', release_date: '2008-01-01' }] };
      if (p === '/search/tv') return { results: [{ id: 71446, name: 'La casa de papel', original_name: 'La casa de papel', first_air_date: '2017-05-02', poster_path: '/lcdp.jpg' }] };
      return { results: [] };
    },
    async musicbrainz(p, params) {
      calls.push({ p, params });
      const rec = (id, title, artist, releases, score = 100) => ({ id, title, score, 'first-release-date': '2004',
        'artist-credit': [{ name: artist }], releases });
      return { recordings: [
        rec('11111111-1111-1111-1111-111111111111', 'Gran Ola', 'Debi Nova', [
          { title: 'Éxitos 2010', status: 'Official', 'release-group': { id: 'rg-comp', 'primary-type': 'Album', 'secondary-types': ['Compilation'] } },
          { title: 'Soy', status: 'Official', 'release-group': { id: 'rg-soy', 'primary-type': 'Album' } }]),
        rec('22222222-2222-2222-2222-222222222222', 'Gran ola', 'Debi Nova', []), // repetida: se omite
        rec('33333333-3333-3333-3333-333333333333', 'Otra', 'Nadie', [], 20), // puntaje bajo: se omite
      ] };
    },
  };
}

test('canción: «artista - canción» busca cada parte, prefiere el álbum de estudio y avisa si ya está', async () => {
  const calls = [];
  const id = new Identify({ online: fakeOnline(calls), library });
  const r = await id.search('cancion', 'Debi Nova - Gran Ola');
  assert.match(calls[0].params.query, /artist:"Debi Nova" AND recording:"Gran Ola"/);
  assert.strictEqual(r.length, 1);
  assert.strictEqual(r[0].album, 'Soy');
  assert.match(r[0].image, /release-group\/rg-soy\/front-250$/);
  assert.strictEqual(r[0].extId, 'mb:11111111-1111-1111-1111-111111111111');
  assert.strictEqual(r[0].have, true);
});

test('película y serie en TMDB, con póster y aviso de lo que ya hay', async () => {
  const id = new Identify({ online: fakeOnline([]), library });
  const pelis = await id.search('pelicula', 'coco');
  assert.strictEqual(pelis[0].title, 'Coco');
  assert.strictEqual(pelis[0].year, '2017');
  assert.strictEqual(pelis[0].original, null); // igual al título: no se repite
  assert.strictEqual(pelis[0].extId, 'tmdb:movie:354912');
  assert.match(pelis[0].image, /\/w185\/coco\.jpg$/);
  assert.strictEqual(pelis[0].have, true);
  assert.strictEqual(pelis[1].have, false);
  const series = await id.search('serie', 'casa de papel');
  assert.strictEqual(series[0].have, true);
  // Por internet no se dice qué hay en la biblioteca.
  assert.strictEqual((await id.search('pelicula', 'coco', { withLibrary: false }))[0].have, false);
});

test('sin clave de TMDB o con texto muy corto, un error claro', async () => {
  const id = new Identify({ online: { ...fakeOnline([]), tmdbKey: '' }, library });
  await assert.rejects(id.search('serie', 'lost'), /clave de TMDB/);
  await assert.rejects(id.search('cancion', 'a'), /dos letras/);
  await assert.rejects(id.search('libro', 'hola'), /Tipo no válido/);
});

test('pedir película o serie: guarda año, póster de TMDB e id; no repite; no va a Listas', () => {
  const requests = new Requests(tmp());
  const ana = { id: 'u2', name: 'Ana', admin: false };
  const r = requests.create(ana, { kind: 'pelicula', artist: 'ignorado', title: 'Coco', year: '2017',
    image: 'https://image.tmdb.org/t/p/w185/coco.jpg', extId: 'tmdb:movie:354912' });
  assert.strictEqual(r.artist, '');
  assert.strictEqual(r.year, '2017');
  assert.strictEqual(r.image, 'https://image.tmdb.org/t/p/w185/coco.jpg');
  assert.strictEqual(r.extId, 'tmdb:movie:354912');
  assert.throws(() => requests.create(ana, { kind: 'pelicula', title: 'Coco (otra forma)', extId: 'tmdb:movie:354912' }), /Ya lo pediste/);
  assert.throws(() => requests.create(ana, { kind: 'serie', title: '' }), /nombre de la serie/);
  // Imágenes de otros sitios o ids raros no se guardan.
  const s = requests.create(ana, { kind: 'serie', title: 'Lost', image: 'https://malo.com/x.jpg', extId: 'tmdb:tv:abc' });
  assert.strictEqual(s.image, null);
  assert.strictEqual(s.extId, null);
  assert.strictEqual(itemDePedido(r), null);
  assert.strictEqual(itemDePedido(s), null);
});

test('banda sonora: una canción de Coco propone la película Coco', async () => {
  const { soundtrackTitle } = require('../src/identify');
  assert.strictEqual(soundtrackTitle('Coco (Original Motion Picture Soundtrack)'), 'Coco');
  assert.strictEqual(soundtrackTitle('Stranger Things: Music From the Netflix Original Series'), 'Stranger Things');
  assert.strictEqual(soundtrackTitle('Soy'), null);
  const online = fakeOnline([]);
  online.musicbrainz = async () => ({ recordings: [{ id: '44444444-4444-4444-4444-444444444444', title: 'Recuérdame', score: 100,
    'artist-credit': [{ name: 'Gael García Bernal' }],
    releases: [{ title: 'Coco (Banda Sonora Original en Español)', status: 'Official', 'release-group': { id: 'rg-c', 'primary-type': 'Album', 'secondary-types': ['Soundtrack'] } }] }] });
  const id = new Identify({ online, library });
  const songs = await id.search('cancion', 'recuerdame');
  assert.strictEqual(songs[0].soundtrack, 'Coco');
  const rel = await id.related(songs);
  assert.strictEqual(rel[0].title, 'Coco');
  assert.strictEqual(rel[0].type, 'pelicula');
  assert.strictEqual(rel[0].fromSoundtrack, 'Coco');
  assert.strictEqual(rel[0].have, true);
});
