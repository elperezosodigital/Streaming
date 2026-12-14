// Lo nuevo entra solo: al copiar una película, un episodio o un álbum a la carpeta de una biblioteca,
// TicoVibes la escanea sola cuando termina de copiarse, sin tocar Escanear.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Library } = require('../src/library');
const { Vigilante, relevantEvent } = require('../src/vigilar');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await wait(25); }
  return false;
}

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-vigilar-'));
  const music = path.join(root, 'Musica');
  const movies = path.join(root, 'Peliculas');
  fs.mkdirSync(path.join(music, 'Debi', 'Album'), { recursive: true });
  fs.writeFileSync(path.join(music, 'Debi', 'Album', '01 Uno.mp3'), 'x');
  fs.mkdirSync(path.join(movies, 'Matrix (1999)'), { recursive: true });
  fs.writeFileSync(path.join(movies, 'Matrix (1999)', 'Matrix (1999).mp4'), 'x');
  const library = new Library({ libraries: [
    { id: 'aaaaaaaaaaaa', name: 'Música', type: 'music', paths: [music] },
    { id: 'bbbbbbbbbbbb', name: 'Películas', type: 'movies', paths: [movies] },
  ] });
  return { root, music, movies, library };
}

test('una canción nueva entra sola y solo se escanea su biblioteca', async () => {
  const { root, music, library } = setup();
  await library.scan();
  const scans = [];
  const orig = library.scan.bind(library);
  library.scan = (id, o) => { scans.push(id); return orig(id, o); };
  // Sin fs.watch: prueba la revisión periódica (la que sirve en discos que no avisan).
  const v = new Vigilante({ library, quietMs: 50, everyMs: 60000, watch: false, log: () => {} });
  await v.start();
  assert.strictEqual(await v.check('aaaaaaaaaaaa'), false, 'sin cambios no escanea');

  fs.writeFileSync(path.join(music, 'Debi', 'Album', '02 Dos.flac'), 'yy');
  assert.strictEqual(await v.check('aaaaaaaaaaaa'), false, 'primero espera a que termine de copiarse');
  // Pasada la espera, la revisión programada escanea sola.
  assert.ok(await until(() => scans.length === 1 && !library.scanning));
  assert.deepStrictEqual(scans, ['aaaaaaaaaaaa']);
  assert.strictEqual([...library.items.values()].filter((i) => i.category === 'music').length, 2);
  assert.strictEqual([...library.items.values()].filter((i) => i.category === 'movie').length, 1, 'conserva las películas');
  assert.strictEqual(await v.check('aaaaaaaaaaaa'), false, 'no vuelve a escanear lo mismo');
  v.stop();
  fs.rmSync(root, { recursive: true, force: true });
});

test('si el archivo se sigue copiando, espera a que deje de cambiar', async () => {
  const { root, movies, library } = setup();
  await library.scan();
  const v = new Vigilante({ library, quietMs: 150, everyMs: 60000, watch: false, log: () => {} });
  await v.start();
  const dir = path.join(movies, 'Dune (2021)');
  fs.mkdirSync(dir);
  const file = path.join(dir, 'Dune (2021).mkv');
  fs.writeFileSync(file, 'a');
  assert.strictEqual(await v.check('bbbbbbbbbbbb'), false);
  // Sigue creciendo durante más tiempo que la espera: cada cambio la vuelve a empezar.
  for (let i = 0; i < 5; i++) {
    await wait(60);
    fs.appendFileSync(file, 'bbbb');
    await v.check('bbbbbbbbbbbb');
  }
  const dune = () => [...library.items.values()].some((i) => i.title && i.title.startsWith('Dune'));
  assert.ok(!dune(), 'no se escaneó a media copia');
  assert.ok(await until(dune));
  v.stop();
  fs.rmSync(root, { recursive: true, force: true });
});

test('con un disco desconectado no escanea (no vacía la biblioteca) y escanea cuando vuelve', async () => {
  const { root, music, library } = setup();
  await library.scan();
  const v = new Vigilante({ library, quietMs: 30, everyMs: 60000, watch: false, log: () => {} });
  await v.start();
  const moved = `${music}-fuera`;
  fs.renameSync(music, moved);
  assert.strictEqual(await v.check('aaaaaaaaaaaa'), false);
  await wait(50);
  assert.strictEqual(await v.check('aaaaaaaaaaaa'), false);
  assert.strictEqual([...library.items.values()].filter((i) => i.category === 'music').length, 1, 'la música sigue ahí');
  fs.writeFileSync(path.join(moved, 'Debi', 'Album', '03 Tres.mp3'), 'z');
  fs.renameSync(moved, music);
  await v.check('aaaaaaaaaaaa');
  assert.ok(await until(() => [...library.items.values()].filter((i) => i.category === 'music').length === 2));
  v.stop();
  fs.rmSync(root, { recursive: true, force: true });
});

test('un escaneo manual deja la firma al día (no repite el escaneo solo)', async () => {
  const { root, music, library } = setup();
  await library.scan();
  const v = new Vigilante({ library, quietMs: 20, everyMs: 60000, watch: false, log: () => {} });
  await v.start();
  fs.writeFileSync(path.join(music, 'Debi', 'Album', '02 Dos.mp3'), 'y');
  await library.scan('aaaaaaaaaaaa'); // el administrador tocó Escanear
  await wait(40);
  assert.strictEqual(await v.check('aaaaaaaaaaaa'), false);
  v.stop();
  fs.rmSync(root, { recursive: true, force: true });
});

test('fs.watch avisa y escanea sin esperar la revisión periódica', { skip: process.platform === 'linux' && Number(process.versions.node.split('.')[0]) < 20 }, async () => {
  const { root, music, library } = setup();
  await library.scan();
  const v = new Vigilante({ library, quietMs: 50, everyMs: 600000, log: () => {} });
  await v.start();
  fs.mkdirSync(path.join(music, 'Malpaís', 'Uno'), { recursive: true });
  fs.writeFileSync(path.join(music, 'Malpaís', 'Uno', '01 Contramarea.flac'), 'x');
  const ok = await until(() => [...library.items.values()].filter((i) => i.category === 'music').length === 2);
  assert.ok(ok, 'la canción nueva apareció sola');
  v.stop();
  fs.rmSync(root, { recursive: true, force: true });
});

test('solo cuentan archivos de la biblioteca, no temporales', () => {
  assert.ok(relevantEvent('Artista/Album/01.flac'));
  assert.ok(relevantEvent('Artista/Album nuevo'));
  assert.ok(relevantEvent(null));
  assert.ok(!relevantEvent('Artista/Album/01.flac.part'));
  assert.ok(!relevantEvent('Artista/.DS_Store'));
  assert.ok(!relevantEvent('Artista/Album/notas.txt'));
});
