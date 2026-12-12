// Respaldo nocturno: qué entra al .zip, que se abre bien, cuántos se guardan y cuándo toca.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Respaldo, readZip } = require('../src/respaldo');

function armar() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-respaldo-'));
  const data = path.join(root, 'data');
  const w = (rel, txt) => { const f = path.join(data, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, txt); };
  w('users.json', JSON.stringify({ a: { name: 'Hernán' } }));
  w('progress.json', JSON.stringify({ 'u:a': { x: 1 } }).repeat(200));
  w('avatars/a.jpg', Buffer.from([0xff, 0xd8, 1, 2, 3]));
  w('radio/logo.png', 'png');
  w('art/caratula.jpg', 'pesado');
  w('optimized/peli.mp4', 'pesado');
  w('karaoke/c.m4a', 'pesado');
  w('bin/fpcalc.exe', 'programa');
  w('libraries.json.tmp', 'a medias');
  fs.writeFileSync(path.join(root, 'config.json'), '{"port":8080}');
  return { root, data };
}

test('el .zip trae config, usuarios, progreso y fotos, y deja fuera las cachés', async () => {
  const { root, data } = armar();
  const r = new Respaldo({ root, dataDir: data, configFile: path.join(root, 'config.json'), now: () => new Date(2026, 11, 12, 3, 5) });
  const last = await r.run();
  assert.equal(last.ok, true, last.error);
  assert.equal(path.basename(last.file), 'TicoVibes-respaldo-2026-12-12.zip');
  assert.equal(path.dirname(last.file), path.join(root, 'respaldos'));
  const z = readZip(last.file);
  assert.deepEqual([...z.keys()].sort(), ['config.json', 'data/avatars/a.jpg', 'data/progress.json', 'data/radio/logo.png', 'data/users.json']);
  assert.equal(z.get('data/users.json').toString(), JSON.stringify({ a: { name: 'Hernán' } }));
  assert.deepEqual([...z.get('data/avatars/a.jpg')], [0xff, 0xd8, 1, 2, 3]);
  assert.ok(last.size < fs.statSync(path.join(data, 'progress.json')).size, 'comprime');
  assert.equal(r.status().files.length, 1);
});

test('otros programas pueden abrir el .zip', { skip: !hasUnzip() }, async () => {
  const { root, data } = armar();
  const r = new Respaldo({ root, dataDir: data, configFile: path.join(root, 'config.json') });
  const last = await r.run();
  const out = path.join(root, 'abierto');
  execFileSync('unzip', ['-q', last.file, '-d', out]);
  assert.equal(fs.readFileSync(path.join(out, 'data', 'users.json'), 'utf8'), fs.readFileSync(path.join(data, 'users.json'), 'utf8'));
  assert.equal(fs.readFileSync(path.join(out, 'config.json'), 'utf8'), '{"port":8080}');
});

test('guarda solo los últimos N y no toca otros archivos de la carpeta', async () => {
  const { root, data } = armar();
  const folder = path.join(root, 'respaldos');
  fs.mkdirSync(folder);
  for (const d of ['2026-12-01', '2026-12-02', '2026-12-03']) fs.writeFileSync(path.join(folder, `TicoVibes-respaldo-${d}.zip`), 'viejo');
  fs.writeFileSync(path.join(folder, 'notas.txt'), 'mío');
  const r = new Respaldo({ root, dataDir: data, configFile: null, now: () => new Date(2026, 11, 12, 3) });
  r.setSettings({ keep: 2 });
  const last = await r.run();
  assert.deepEqual(last.removed.sort(), ['TicoVibes-respaldo-2026-12-01.zip', 'TicoVibes-respaldo-2026-12-02.zip']);
  assert.deepEqual(fs.readdirSync(folder).sort(), ['TicoVibes-respaldo-2026-12-03.zip', 'TicoVibes-respaldo-2026-12-12.zip', 'notas.txt']);
});

test('una vez al día desde la hora elegida; si falla reintenta en una hora y avisa', async () => {
  const { root, data } = armar();
  let now = new Date(2026, 11, 12, 2, 50);
  const r = new Respaldo({ root, dataDir: data, configFile: null, now: () => now });
  assert.equal(r.due(), false, 'antes de las 3');
  now = new Date(2026, 11, 12, 3, 1);
  assert.equal(r.due(), true);
  // Carpeta imposible: un archivo donde debería ir la carpeta.
  const bloqueo = path.join(root, 'no-es-carpeta');
  fs.writeFileSync(bloqueo, '');
  r.setSettings({ folder: path.join(bloqueo, 'x') });
  const mal = await r.run('programado');
  assert.equal(mal.ok, false);
  assert.ok(mal.error);
  assert.equal(r.due(), false, 'no insiste enseguida');
  now = new Date(2026, 11, 12, 4, 5);
  assert.equal(r.due(), true, 'reintenta a la hora');
  r.setSettings({ folder: '' }); // vuelve a la de siempre
  assert.equal((await r.run('programado')).ok, true);
  assert.equal(r.due(), false, 'ya está el de hoy');
  assert.equal(r.status().lastOk.day, '2026-12-12');
  now = new Date(2026, 11, 13, 3, 0);
  assert.equal(r.due(), true, 'al día siguiente otra vez');
  r.setSettings({ enabled: false });
  assert.equal(r.due(), false, 'apagado');
});

test('ajustes: la carpeta no puede ir dentro de data ni ser relativa', () => {
  const { root, data } = armar();
  const r = new Respaldo({ root, dataDir: data, configFile: null });
  assert.throws(() => r.setSettings({ folder: path.join(data, 'respaldos') }), /dentro de data/);
  assert.throws(() => r.setSettings({ folder: 'respaldos' }), /ruta completa/);
  assert.throws(() => r.setSettings({ keep: 0 }), /entre 1 y 365/);
  assert.throws(() => r.setSettings({ hour: 24 }), /0 a 23/);
  assert.equal(r.setSettings({ keep: 30, hour: 2 }).keep, 30);
  assert.equal(new Respaldo({ root, dataDir: data, configFile: null }).settings().hour, 2, 'se guarda');
});

function hasUnzip() { try { execFileSync('unzip', ['-v'], { stdio: 'ignore' }); return true; } catch { return false; } }
