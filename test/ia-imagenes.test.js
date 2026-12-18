// Idea 16 (segunda parte): crear con IA los pósters y portadas que faltan.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { IaServicios } = require('../src/ia-servicios');
const { ImagenesIa } = require('../src/ia-imagenes');

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(300, 7)]);

function lib() {
  const items = new Map([
    ['a'.repeat(16), { id: 'a'.repeat(16), kind: 'video', category: 'movie', title: 'Sin póster', year: 1999, plot: 'Un robot aprende a bailar.' }],
    ['b'.repeat(16), { id: 'b'.repeat(16), kind: 'video', category: 'movie', title: 'Con póster', imageFile: '/x/poster.jpg' }],
    ['c'.repeat(16), { id: 'c'.repeat(16), kind: 'audio', album: 'Disco', artist: 'Grupo', title: 'Uno' }],
    ['d'.repeat(16), { id: 'd'.repeat(16), kind: 'audio', album: 'Disco', artist: 'Grupo', title: 'Dos' }],
  ]);
  const shows = new Map([['e'.repeat(12), { id: 'e'.repeat(12), name: 'Serie sin nada' }]]);
  return { items, shows };
}

test('lista lo que no tiene imagen, la crea con el servicio y solo llena el hueco', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-img-'));
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, body: JSON.parse(opts.body), auth: opts.headers.Authorization });
    return { ok: true, status: 200, json: async () => ({ data: [{ b64_json: PNG.toString('base64') }] }) };
  };
  const ia = new IaServicios({ dataDir: dir });
  const img = new ImagenesIa({ dataDir: dir, ia, fetchImpl });
  const l = lib();
  const faltan = img.faltan(l);
  assert.deepEqual(faltan.map((t) => t.tipo).sort(), ['album', 'pelicula', 'serie']);
  assert.equal(img.lista, false);
  await assert.rejects(img.crear(faltan[0]), /Falta configurar el servicio de imágenes/);

  ia.save({ imagenes: { url: 'https://imagenes.example', modelo: 'gpt-image-1', clave: 'secreta' } });
  assert.equal(img.lista, true);
  assert.equal(ia.publicSettings().imagenes.clave, undefined, 'la clave nunca sale');
  assert.equal(ia.estado().imagenes.listo, true);

  const peli = faltan.find((t) => t.tipo === 'pelicula');
  await img.crear({ ...peli, plot: 'Un robot aprende a bailar.' });
  assert.equal(calls[0].url, 'https://imagenes.example/v1/images/generations');
  assert.equal(calls[0].auth, 'Bearer secreta');
  assert.equal(calls[0].body.size, '1024x1536');
  assert.match(calls[0].body.prompt, /Sin póster/);
  assert.match(calls[0].body.prompt, /Sin texto/);
  const album = faltan.find((t) => t.tipo === 'album');
  await img.crear(album);
  assert.equal(calls[1].body.size, '1024x1024');

  img.apply(l);
  assert.ok(l.items.get('a'.repeat(16)).iaImage.endsWith(`${'a'.repeat(16)}.png`));
  assert.equal(l.items.get('b'.repeat(16)).iaImage, undefined, 'nunca reemplaza un póster que ya existe');
  assert.ok(l.items.get('c'.repeat(16)).iaImage && l.items.get('d'.repeat(16)).iaImage, 'la portada vale para todo el álbum');
  assert.equal(img.faltan(l).find((t) => t.id === peli.id).hecha, true);

  // Ya con imagen propia (llegó de internet): deja de usar la de IA.
  l.items.get('a'.repeat(16)).onlineImage = '/x/tmdb.jpg';
  img.apply(l);
  assert.equal(l.items.get('a'.repeat(16)).iaImage, undefined);

  img.borrar(album.id);
  img.apply(l);
  assert.equal(l.items.get('c'.repeat(16)).iaImage, undefined);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('errores del servicio en palabras simples', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-img-'));
  const ia = new IaServicios({ dataDir: dir });
  ia.save({ imagenes: { url: 'https://imagenes.example', modelo: 'm' } });
  const mk = (r) => new ImagenesIa({ dataDir: dir, ia, fetchImpl: async () => r });
  const t = { id: 'a'.repeat(16), tipo: 'pelicula', titulo: 'X' };
  await assert.rejects(mk({ ok: false, status: 401, text: async () => '' }).crear(t), /clave no es válida/);
  await assert.rejects(mk({ ok: true, status: 200, json: async () => ({ data: [] }) }).crear(t), /no devolvió una imagen/);
  await assert.rejects(new ImagenesIa({ dataDir: dir, ia }).crear({ ...t, id: '../x' }), /No existe/);
  fs.rmSync(dir, { recursive: true, force: true });
});
