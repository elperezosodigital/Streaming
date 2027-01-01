'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Control}=require('../src/control');
const {markBodyQueued,mayAbortResponse}=require('../src/stream-completion');
const {waitReady,boundHomePort}=require('./server-ready');
test('detener corta solo respuestas abiertas, no permite destruir un socket HTTP reutilizado',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tv-control-conn-'));
  try {
    const c=new Control({dataDir:dir}),user={id:'ana'},item={id:'movie',kind:'video'};
    function response(){const r=new EventEmitter();r.destroy=()=>{r.destroyed=true;r.emit('close');};return r;}
    const finished=response(), pending=response(), finishedRace=response(), queuedBody=response(), ended=response();
    const s=c.touch({user,item,res:finished}).session;
    c.touch({user,item,res:pending});c.touch({user,item,res:finishedRace});
    c.touch({user,item,res:queuedBody});c.touch({user,item,res:ended});
    markBodyQueued(queuedBody);ended.writableEnded=true;
    finished.writableFinished=true;finished.emit('finish');finished.emit('close');
    assert.equal(s.open,4);assert.equal(s.conns.has(finished),false);
    finishedRace.writableFinished=true;
    c.stop('ana:movie');
    assert.equal(finished.destroyed,undefined);
    assert.equal(finishedRace.destroyed,undefined);
    assert.equal(pending.destroyed,true);
    assert.equal(queuedBody.destroyed,undefined);assert.equal(ended.destroyed,undefined);
    assert.equal(mayAbortResponse(queuedBody),false);
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
test('espera el mensaje de puerto realmente abierto, aun si llega fragmentado', async()=>{
  const p=new EventEmitter();p.stdout=new EventEmitter();p.exitCode=null;
  let ready=false;const wait=waitReady(p,200).then(()=>{ready=true;});
  p.stdout.emit('data','Karaoke: Demucs listo\n');
  await Promise.resolve();assert.equal(ready,false);
  p.stdout.emit('data','TicoVibes listo: abre http://local');
  await Promise.resolve();assert.equal(ready,false);
  p.stdout.emit('data','host:80');
  await Promise.resolve();assert.equal(ready,false);
  p.stdout.emit('data','80 en tu navegador\n');
  await wait;assert.equal(ready,true);
});
test('cuando hay puerto público espera ambos listeners antes de devolver el log',async()=>{
  const p=new EventEmitter();p.stdout=new EventEmitter();p.exitCode=null;
  let ready=false;const wait=waitReady(p,200,true).then(log=>{ready=true;return log;});
  p.stdout.emit('data','Karaoke: Demucs listo\nTicoVibes listo: abre http://localhost:8080 en tu navegador');
  await Promise.resolve();assert.equal(ready,false);
  p.stdout.emit('data','\nPuerto público (música y voz, para Cloudflare) en http://127.0.0.1:8081');
  assert.match(await wait,/Demucs listo/);assert.equal(ready,true);
});

test('el puerto del listener se obtiene del mensaje completo, no de una cifra fragmentada',()=>{
  assert.equal(boundHomePort('TicoVibes listo: abre http://localhost:49153 en tu navegador'),49153);
  assert.throws(()=>boundHomePort('TicoVibes listo: abre http://localhost:49'),/puerto HTTP válido/);
  assert.throws(()=>boundHomePort('TicoVibes listo: abre http://localhost:0 en tu navegador'),/puerto HTTP válido/);
  assert.throws(()=>boundHomePort('TicoVibes listo: abre http://localhost:65536 en tu navegador'),/puerto HTTP válido/);
});
