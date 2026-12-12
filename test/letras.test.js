// Letras para el karaoke: .lrc junto a la canción, LRCLIB (falso) con caché y LRC mejorado por palabra.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Lyrics, parseLrc } = require('../src/lyrics');

test('lee .lrc con varias marcas por línea, offset y palabras', () => {
  const l = parseLrc('[ar:X]\n[offset:+200]\n[00:12.50][00:40.00]Pura vida\n[00:15.3]<00:15.30>me <00:15.90>dice <00:16.40>la tarde\n\n');
  assert.deepStrictEqual(l.map((x) => [x.t, x.text]), [[12300, 'Pura vida'], [15100, 'me dice la tarde'], [39800, 'Pura vida']]);
  assert.deepStrictEqual(l[1].words, [{ t: 15100, w: 'me' }, { t: 15700, w: 'dice' }, { t: 16200, w: 'la tarde' }]);
});

test('el .lrc de la carpeta manda; LRCLIB se pide una sola vez y se guarda', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-letras-'));
  try {
    const song = path.join(root, 'Canción.flac');
    fs.writeFileSync(song, 'x');
    fs.writeFileSync(path.join(root, 'Canción.lrc'), '[00:01.00]Mía\n');
    const calls = [];
    const fake = async (u) => {
      calls.push(String(u));
      if (String(u).includes('/api/get')) return { ok: false, status: 404, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ([
        { duration: 300, syncedLyrics: '[00:01.00]Otra versión' },
        { duration: 181, plainLyrics: 'Hola\nAdiós', syncedLyrics: '[00:02.00]Hola\n[00:04.00]Adiós' },
      ]) };
    };
    const ly = new Lyrics({ dataDir: root, fetchImpl: fake });
    const own = await ly.get({ id: 'a'.repeat(16), kind: 'audio', file: song, artist: 'A', title: 'T' });
    assert.strictEqual(own.source, 'archivo');
    assert.strictEqual(own.synced[0].text, 'Mía');
    assert.strictEqual(calls.length, 0);

    const item = { id: 'b'.repeat(16), kind: 'audio', file: path.join(root, 'Otra.flac'), artist: 'Malpaís', title: 'Contigo', duration: 180 };
    const r = await ly.get(item);
    assert.strictEqual(r.source, 'LRCLIB');
    assert.deepStrictEqual(r.synced.map((x) => x.text), ['Hola', 'Adiós'], 'escoge la de duración parecida');
    assert.ok(calls[0].includes('duration=180') && calls[0].includes('artist_name=Malpa'));
    await ly.get(item);
    assert.strictEqual(calls.length, 2, 'la segunda vez sale del caché');

    // Error de red: no se guarda, se reintenta.
    const ly2 = new Lyrics({ dataDir: root, fetchImpl: async () => { throw new Error('sin red'); } });
    assert.strictEqual(await ly2.get({ ...item, id: 'c'.repeat(16) }), null);
    assert.ok(!fs.existsSync(path.join(root, 'lyrics', 'c'.repeat(16) + '.json')));
    // Video: nada.
    assert.strictEqual(await ly.get({ id: 'd'.repeat(16), kind: 'video' }), null);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
