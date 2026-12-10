// Escanear bibliotecas una por una desde las apps: si el administrador toca varias seguidas,
// los escaneos van en fila (nunca dos a la vez) y cada una conserva lo de las demás.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Library } = require('../src/library');

test('varios escaneos seguidos corren uno detrás del otro', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-escanear-'));
  const dirs = ['A', 'B', 'C'].map((n) => {
    const d = path.join(root, n, `Película ${n} (2020)`);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, `Película ${n} (2020).mp4`), 'x');
    return path.join(root, n);
  });
  const lib = new Library({ libraries: dirs.map((d, i) => ({ id: `l${i}`, name: `Disco ${i}`, type: 'movies', paths: [d] })) });
  await lib.scan();
  assert.strictEqual(lib.items.size, 3);

  // Si un escaneo empieza mientras otro sigue corriendo, se pisan: eso no debe pasar.
  let value = null, overlaps = 0;
  Object.defineProperty(lib, 'scanning', {
    get: () => value,
    set: (v) => { if (v && value) overlaps++; value = v; },
  });
  await Promise.all(['l0', 'l1', 'l2'].map((id) => lib.scan(id)));
  assert.strictEqual(overlaps, 0);
  assert.strictEqual(lib.scanning, null);
  assert.strictEqual(lib.status.scanning, false);
  assert.strictEqual(lib.items.size, 3, 'cada escaneo conserva lo de las otras bibliotecas');
  fs.rmSync(root, { recursive: true, force: true });
});
