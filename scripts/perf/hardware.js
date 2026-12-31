// Diagnóstico reproducible de reproducción/transcodificación. No usa archivos del usuario.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const { detectCapabilities, probe, buildArgs, workStatus } = require('../../src/transcode');
const { buildHlsArgs } = require('../../src/hls');
const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ticovibes-hardware-'));
const output = process.argv.indexOf('--json');
const report = { platform: process.platform, profile: workStatus().profile, software: {}, hardware: {} };
function run(args) {
  const at = performance.now();
  execFileSync(ffmpeg, args, { timeout: 60000, stdio: ['ignore', 'ignore', 'pipe'] });
  return Math.round(performance.now() - at);
}
async function verify(file) {
  const info = await probe(file);
  if (!info || !info.video) throw Error('El archivo de prueba no se puede analizar');
  const item = { id:'test', file, kind:'video' };
  function verifyMode(name, software) {
    const dir = path.join(root, name);fs.mkdirSync(dir);
    const mp4 = path.join(dir,'video.mp4');
    const args = buildArgs(file,info,0,'480',0,false,software);
    args[args.length-1] = mp4;
    const ms = run(args);
    const hls = run(buildHlsArgs(item,info,'480',0,dir,software,0,false,software));
    if (fs.statSync(mp4).size < 100 || fs.statSync(path.join(dir,'seg-0.ts')).size < 100) throw Error('Salida multimedia vacía');
    // Decodificar el resultado entero comprueba que el contenedor y sus cuadros se leen.
    run(['-v','error','-i',mp4,'-f','null','-']);
    run(['-v','error','-i',path.join(dir,'seg-0.ts'),'-f','null','-']);
    return { ok:true, mp4Ms:ms, hlsMs:hls };
  }
  const caps = await detectCapabilities();
  report.detected = { encoder:caps.encoder, decoder:caps.decoder, qsvFull:caps.qsvFull, qsvTonemap:caps.qsvTonemap };
  report.software = verifyMode('cpu',true);
  if (caps.hwaccel) {
    try { report.hardware = verifyMode('gpu',false); }
    catch (err) { report.hardware = {ok:false,error:String(err.stderr || err.message).slice(-600)}; }
  } else report.hardware = {ok:false,reason:'No se detectó un codificador físico operativo'};
  if (process.argv.includes('--require-hardware') && !report.hardware.ok) throw Error('Aceleración física no verificada');
}
(async()=>{
  try {
    const file = path.join(root,'sample.mkv');
    run(['-hide_banner','-v','error','-f','lavfi','-i','testsrc2=size=1920x1080:rate=24:duration=2','-c:v','libx264','-preset','ultrafast','-threads','2','-y',file]);
    await verify(file);
  } catch (err) { report.error = String(err.stderr || err.message).slice(-1000);process.exitCode = 1; }
  finally {
    if (output >= 0 && process.argv[output+1]) fs.writeFileSync(process.argv[output+1],JSON.stringify(report,null,2));
    console.log(JSON.stringify(report,null,2));
    fs.rmSync(root,{recursive:true,force:true,maxRetries:3});
  }
})();
