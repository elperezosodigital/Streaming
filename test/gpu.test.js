// Más trabajo en la GPU de Intel: varias formas de abrir Quick Sync (como SYSTEM en Windows), Quick Sync de punta
// a punta también para la conversión normal, versiones livianas y descargas, y miniaturas decodificadas en la GPU.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { caps, buildArgs, qsvInitCandidates } = require('../src/transcode');
const { buildHlsArgs } = require('../src/hls');
const { trickArgs } = require('../src/trickplay');

function withCaps(over, fn) {
  const saved = { ...caps };
  try { Object.assign(caps, over); fn(); } finally { for (const k of Object.keys(caps)) delete caps[k]; Object.assign(caps, saved); }
}

test('formas de abrir Quick Sync: en Windows primero Direct3D 11', () => {
  const w = qsvInitCandidates('d3d11va', 'win32').map((a) => a.join(' '));
  assert.equal(w[0], '-init_hw_device d3d11va=dx -init_hw_device qsv=hw@dx');
  assert.ok(w.includes('-init_hw_device qsv=hw,child_device_type=d3d11va'));
  assert.ok(!w.some((x) => x.includes('dxva2')), 'si D3D11 decodifica, no se prueba Direct3D 9');
  assert.ok(qsvInitCandidates('dxva2', 'win32').some((a) => a.join(' ').includes('dxva2')));
  assert.deepEqual(qsvInitCandidates(null, 'linux'), [['-init_hw_device', 'qsv=hw']]);
});

test('la forma que sirvió al arrancar se usa al convertir (HLS y conversión normal)', () => {
  const init = ['-init_hw_device', 'd3d11va=dx', '-init_hw_device', 'qsv=hw@dx'];
  withCaps({ encoder: 'h264_qsv', hwaccel: true, decoder: 'd3d11va', tonemap: true, qsvFull: true, qsvTonemap: true, qsvInit: init }, () => {
    const hdr = { video: 'hevc', width: 3840, hdr: true, audio: 'eac3' };
    const h = buildHlsArgs({ kind: 'video', file: 'x.mkv' }, hdr, '1080', 0, '/tmp/x').join(' ');
    assert.match(h, /-init_hw_device d3d11va=dx -init_hw_device qsv=hw@dx -hwaccel qsv -hwaccel_device hw -hwaccel_output_format qsv/);
    const b = buildArgs('x.mkv', hdr, 0, '1080').join(' ');
    assert.match(b, /-hwaccel qsv -hwaccel_device hw -hwaccel_output_format qsv/);
    assert.match(b, /vpp_qsv=w=1920:format=nv12:tonemap=1/);
    assert.doesNotMatch(b, /zscale|scale=1920/, 'nada de achicar ni tonemap en el procesador');
    // Sin HDR en la GPU, el HDR va por el camino de siempre (procesador).
    caps.qsvTonemap = false;
    const c = buildArgs('x.mkv', hdr, 0, '1080').join(' ');
    assert.match(c, /-hwaccel d3d11va .*scale=1920:-2,zscale/);
    // SDR sí sigue en la GPU, y un H.264 que no hay que achicar se copia tal cual.
    assert.match(buildArgs('x.mkv', { video: 'hevc', width: 3840 }, 0, '720').join(' '), /vpp_qsv=w=1280:format=nv12 /);
    assert.match(buildArgs('x.mp4', { video: 'h264', width: 1280 }, 0, '1080').join(' '), /-c:v copy/);
  });
});

test('sin Quick Sync completo, todo sigue como antes', () => {
  withCaps({ encoder: 'h264_qsv', hwaccel: true, decoder: 'd3d11va', tonemap: true, qsvFull: false, qsvTonemap: false, qsvInit: null }, () => {
    const b = buildArgs('x.mkv', { video: 'hevc', width: 3840, hdr: true }, 0, '1080').join(' ');
    assert.match(b, /-hwaccel d3d11va /);
    assert.doesNotMatch(b, /vpp_qsv|init_hw_device/);
  });
});

test('miniaturas: decodifican en la GPU si hay una', () => {
  withCaps({ decoder: 'd3d11va', tonemap: false }, () => {
    const a = trickArgs('x.mkv', { hdr: false }, '/tmp/0.jpg', 136, 2).join(' ');
    assert.match(a, /-skip_frame nokey -threads 2 -hwaccel d3d11va -ss 2000 -t 1000 -i x\.mkv/);
  });
  withCaps({ decoder: null }, () => {
    assert.doesNotMatch(trickArgs('x.mkv', {}, '/tmp/0.jpg', 136, 0).join(' '), /hwaccel/);
  });
});

test('ruta de respaldo sin GPU elimina dispositivos y usa libx264 para MP4 y HLS', () => {
  withCaps({ encoder: 'h264_qsv', hwaccel: true, decoder: 'd3d11va', tonemap: true, qsvFull: true, qsvTonemap: true }, () => {
    const info = { video: 'hevc', width: 3840, hdr: true, audio: 'aac' };
    for (const args of [buildArgs('x.mkv', info, 0, '1080', 0, false, true),
      buildHlsArgs({ kind: 'video', file: 'x.mkv' }, info, '1080', 0, '/tmp/x', true, 0, false, true)]) {
      assert.ok(args.includes('libx264')); assert.ok(!args.includes('-hwaccel'));
      assert.ok(!args.includes('h264_qsv'));
      assert.match(args.join(' '), /scale=1920:-2,zscale/);
    }
  });
});
