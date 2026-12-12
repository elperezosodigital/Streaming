// Karaoke: cola a pedido y de noche, estado para las apps y archivos listos (con un "python" falso).
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Karaoke } = require('../src/karaoke');

// Hace de Python + Demucs: avisa avance, deja los dos archivos y dice LISTO (o ERROR si la canción se llama "mala").
const FAKE = `#!${process.execPath}
const fs = require('fs'); const path = require('path');
const a = process.argv.slice(2); const arg = (k) => a[a.indexOf(k) + 1];
const entrada = arg('--entrada'); const salida = arg('--salida');
if (entrada.includes('mala')) { console.log('ERROR ffmpeg no pudo leer la canción'); process.exit(1); }
console.log('PROGRESO 0.500');
setTimeout(() => {
  for (const f of ['instrumental', 'voz']) fs.writeFileSync(path.join(salida, f + '.m4a'), f + ':' + fs.readFileSync(entrada, 'utf8'));
  console.log('PROGRESO 1.000');
  console.log('LISTO ' + JSON.stringify({ duracion: 200, segundos: 60, hilos: 3 }));
}, 50);
`;

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-karaoke-'));
  const py = path.join(root, 'python-falso');
  fs.writeFileSync(py, FAKE, { mode: 0o755 });
  const items = new Map();
  const add = (id, name) => {
    const file = path.join(root, name);
    fs.writeFileSync(file, name);
    const st = fs.statSync(file);
    items.set(id, { id, kind: 'audio', title: name, file, size: st.size, mtime: st.mtimeMs, duration: 200 });
    return items.get(id);
  };
  return { root, py, items, add, library: { items } };
}
const waitFor = async (fn, ms = 5000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('tiempo'); await new Promise((r) => setTimeout(r, 20)); } };

test('sin Demucs instalado no hay karaoke', () => {
  const { root } = setup();
  try {
    const k = new Karaoke({ dataDir: root });
    const s = k.request({ id: 'a'.repeat(16), kind: 'audio', size: 1, mtime: 1 });
    assert.strictEqual(s.available, false);
    assert.strictEqual(k.queue.length, 0);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a pedido: separa, guarda y queda listo; si la canción cambia, se vuelve a separar', { skip: process.platform === 'win32' }, async () => {
  const { root, py, add, library } = setup();
  const k = new Karaoke({ dataDir: root, python: py, model: 'falso', isNight: () => false });
  try {
    const song = add('a'.repeat(16), 'Pura vida.flac');
    k.start(library);
    assert.strictEqual(k.status(song).available, true);
    const s = k.request(song);
    assert.ok(['working', 'queued'].includes(s.state));
    await waitFor(() => k.status(song).state === 'ready');
    assert.strictEqual(fs.readFileSync(k.file(song.id, 'voz'), 'utf8'), 'voz:Pura vida.flac');
    assert.ok(!fs.existsSync(path.join(root, 'karaoke', 'stems', `${song.id}.tmp`)));
    assert.strictEqual(k.summary(library).ready, 1);
    assert.ok(k.store.get('ratio') > 0, 'aprende cuánto tarda');
    // Otra versión del archivo: ya no sirve lo separado.
    song.size += 1;
    assert.strictEqual(k.status(song).state, 'none');
  } finally { k.stop(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('un error queda anotado y se puede reintentar; lo de la noche espera a la noche', { skip: process.platform === 'win32' }, async () => {
  const { root, py, add, library } = setup();
  let night = false;
  const k = new Karaoke({ dataDir: root, python: py, model: 'falso', isNight: () => night });
  try {
    const bad = add('b'.repeat(16), 'mala.flac');
    k.start(library);
    k.request(bad);
    await waitFor(() => k.status(bad).state === 'error');
    assert.match(k.status(bad).error, /ffmpeg/);

    const a = add('c'.repeat(16), 'Uno.flac');
    const b = add('d'.repeat(16), 'Dos.flac');
    assert.strictEqual(k.addNight([a, b]), 2);
    k.kick();
    assert.strictEqual(k.status(a).state, 'night', 'de día no se toca');
    assert.strictEqual(k.current, null);
    // Tocar el micrófono en una de la noche la hace ya.
    k.request(b);
    await waitFor(() => k.status(b).state === 'ready');
    assert.strictEqual(k.status(a).state, 'night');
    night = true; k.kick();
    await waitFor(() => k.status(a).state === 'ready');
    assert.deepStrictEqual(k.night(), []);
  } finally { k.stop(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('espera mientras se convierte video', { skip: process.platform === 'win32' }, async () => {
  const { root, py, add, library } = setup();
  const k = new Karaoke({ dataDir: root, python: py, model: 'falso', isNight: () => false });
  try {
    let busy = true;
    k.blocked = () => busy;
    const song = add('e'.repeat(16), 'Tres.flac');
    k.start(library);
    const s = k.request(song);
    assert.strictEqual(s.state, 'queued');
    assert.strictEqual(s.waiting, true);
    busy = false; k.kick();
    await waitFor(() => k.status(song).state === 'ready');
  } finally { k.stop(); fs.rmSync(root, { recursive: true, force: true }); }
});
