'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { heavyPart, pageSpec, pageOf, unchanged } = require('../src/catalog-delivery');
const { limiter, gate, boundedNumber } = require('../src/work-limit');
const { webUrl, onServer } = require('../desktop/url-policy');
const { Library } = require('../src/library');
const { search } = require('../src/voice');
const { Hls } = require('../src/hls');
const data = { scannedAt:'t', items:Array.from({length:7},(_,i)=>({id:'i'+i})), shows:[{id:'s1'},{id:'s2'}], seVaPronto:[] };
const url = q => new URL('http://localhost/api/library'+q);
test('query sin paginación mantiene contrato legado', () => assert.equal(pageSpec(url('')),null));
test('límite por defecto con offset', () => assert.deepEqual(pageSpec(url('?offset=5')),{limit:500,offset:5,showOffset:0}));
for (const q of ['?limit=0','?limit=2001','?limit=-1','?offset=-1','?offset=1.5','?offset=9007199254740992','?showOffset=NaN','?limit=abc']) {
  test('rechaza paginación inválida '+q,()=>assert.equal(pageSpec(url(q)),false));
}
test('página conserva datos ligeros, límites y siguiente offset',()=>{
 const h=heavyPart(data),p=pageOf(h,{me:{id:'u'}},pageSpec(url('?limit=2&offset=2&showOffset=1')));
 assert.deepEqual(p.items,[{id:'i2'},{id:'i3'}]);assert.deepEqual(p.shows,[{id:'s2'}]);assert.equal(p.page.nextOffset,4);assert.equal(p.page.nextShowOffset,null);assert.equal(p.me.id,'u');
});
test('página vacía fuera del catálogo no lanza',()=>{
 const p=pageOf(heavyPart(data),{},pageSpec(url('?limit=2&offset=99&showOffset=99')));
 assert.deepEqual(p.items,[]); assert.deepEqual(p.shows,[]);assert.equal(p.page.nextOffset,null);
});
test('huella cambia al quitar un permiso o elemento',()=>{
 const a=heavyPart(data),b=heavyPart({...data,items:data.items.slice(1)});
 assert.notEqual(a.tag,b.tag); assert.equal(unchanged(b,a.tag),false);
});
test('huella igual con mismos datos y no depende del estado ligero',()=>{
 const h=heavyPart(data), again=heavyPart({...data});
 assert.equal(unchanged(again,h.tag),true); assert.equal(unchanged(h,undefined),false);assert.equal(unchanged(h,['x']),false);
});
test('JSON pesado + cola conserva contrato',()=>{
 const h=heavyPart(data); const tail=',"me":{"id":"u"}}';const full=JSON.parse(Buffer.concat([h.buf,Buffer.from(tail)]));
 assert.deepEqual(full,{...data,me:{id:'u'}});
});
test('página grande nunca excede límite solicitado',()=>{
 const h=heavyPart({...data,items:Array.from({length:5000},(_,i)=>({id:i}))});
 const p=pageOf(h,{},pageSpec(url('?limit=2000&offset=4000')));
 assert.equal(p.items.length,1000);assert.equal(p.page.totalItems,5000);
});
test('limiter tolera un error síncrono y libera el turno',async()=>{
 const run=limiter(1); const a=run(()=>{throw Error('simulado')});const b=run(()=>42);
 await assert.rejects(a,/simulado/);assert.equal(await b,42);
});
test('limiter tolera rechazo asíncrono y sigue',async()=>{
 const run=limiter(1);const a=run(async()=>{throw Error('no')});const b=run(async()=>true);
 await assert.rejects(a,/no/);assert.equal(await b,true);
});
test('500 trabajos nunca exceden tres turnos y terminan',async()=>{
 const run=limiter(3);let active=0,max=0;
 const out=await Promise.all(Array.from({length:500},(_,i)=>run(async()=>{max=Math.max(max,++active);await new Promise(r=>setImmediate(r));active--;return i;})));
 assert.equal(max,3);assert.equal(out.length,500);assert.equal(run.status().pending,0);
});
test('FIFO con saturación',async()=>{
 const run=limiter(1);const seq=[];
 await Promise.all(Array.from({length:20},(_,i)=>run(()=>seq.push(i))));
 assert.deepEqual(seq,Array.from({length:20},(_,i)=>i));
});
test('lo urgente pasa antes que la fila larga sin exceder el tope',async()=>{
 const run=limiter(1);const seq=[];
 const fila=Array.from({length:5},(_,i)=>run(async()=>{seq.push(i);}));
 await Promise.all([...fila,run(async()=>{seq.push('caratula');},true)]);
 assert.deepEqual(seq,[0,'caratula',1,2,3,4]);assert.deepEqual(run.status(),{active:0,pending:0,max:1});
});
test('gate rechaza sobrecarga y libera idempotente',()=>{
 const g=gate(2),a=g.enter(),b=g.enter();assert.equal(g.enter(),null);a();a();
 const c=g.enter();assert.ok(c);b();c();assert.deepEqual(g.status(),{active:0,rejected:1,max:2});
});
for(const v of [0,-1,1.5,'NaN',999,undefined])test('config de concurrencia inválida '+v,()=>assert.equal(boundedNumber(v,3),3));
const origin='https://example.test';
for(const [value,ok] of [
 [origin+'/stream/a',true],[origin+'.evil.test/stream/a',false],
 ['https://example.test@evil.test/stream/a',false],['https://evil.test@'+'example.test/stream/a',false],
 ['http://example.test/stream/a',false],['https://example.test:444/stream/a',false],
 [origin+'/not-stream/a',false],['file:///stream/a',false],['javascript:alert(1)',false],
 [origin+'/stream/../api/admin',false],
]) test('desktop URL '+value,()=>assert.equal(onServer(value,origin,'/stream/'),ok));
test('desktop solo protocolos web',()=>{for(const x of ['file:///tmp/a','ftp://e.test','javascript:x','nada'])assert.equal(webUrl(x),null);});
test('voz: normalización permanece tras cambiar título',()=>{
 const item={kind:'audio',title:'Canción antigua',folder:'Álbum'};
 assert.equal(search([item],'cancion antigua')[0].item,item);
 item.title='Pura vida';assert.equal(search([item],'pura vida')[0].item,item);assert.deepEqual(search([item],'antigua'),[]);
});
test('voz: tipo y episodios sin cambiar ranking',()=>{
 const list=[{kind:'audio',title:'Lost'},{kind:'video',title:'Lost 1',showName:'Lost',season:1,episode:1},{kind:'video',title:'Lost 2',showName:'Lost',season:1,episode:2}];
 assert.equal(search(list,'Lost temporada 1 episodio 2',{kind:'video'})[0].item.episode,2);
});
test('voz: consulta de palabras vacías',()=>assert.deepEqual(search([{title:'Hola'}],'pon la'),[]));
test('HLS: índice de segmentos avanza y respeta huecos',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'hls-cache-'));const h=new Hls({dataDir:root});t.after(()=>{clearInterval(h.timer);fs.rmSync(root,{recursive:true,force:true});});
 fs.mkdirSync(h.root,{recursive:true});const j={start:5,dir:h.root};
 fs.writeFileSync(path.join(h.root,'seg-5.ts'),'x');fs.writeFileSync(path.join(h.root,'seg-7.ts'),'x');
 assert.equal(h.produced(j),5);fs.writeFileSync(path.join(h.root,'seg-6.ts'),'x');assert.equal(h.produced(j),7);
});
test('escaneo manual con disco desconectado conserva títulos',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'library-off-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const music=path.join(root,'music');fs.mkdirSync(music);fs.writeFileSync(path.join(music,'uno.mp3'),'x');
 const lib=new Library({libraries:[{id:'m',name:'m',type:'music',paths:[music]}]});await lib.scan();
 assert.equal(lib.items.size,1);fs.renameSync(music,music+'-away');await lib.scan('m');assert.equal(lib.items.size,1);
 fs.renameSync(music+'-away',music);fs.rmSync(path.join(music,'uno.mp3'));await lib.scan('m');assert.equal(lib.items.size,0);
});
test('escaneo musical resuelve carátula individual y compartida',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'library-cover-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 for(const f of ['01 Uno.mp3','02 Dos.mp3','01 Uno-cover.jpg','folder.jpg'])fs.writeFileSync(path.join(root,f),'x');
 const lib=new Library({libraries:[{id:'m',name:'m',type:'music',paths:[root]}]});await lib.scan();
 const items=[...lib.items.values()];assert.equal(path.basename(items.find(x=>x.title==='Uno').imageFile),'01 Uno-cover.jpg');assert.equal(path.basename(items.find(x=>x.title==='Dos').imageFile),'folder.jpg');
});
test('métricas: 10.000 solicitudes no crecen sin límite ni cuentan dos veces',()=>{
 const {HttpMetrics}=require('../src/http-metrics');const m=new HttpMetrics(32);
 for(let i=0;i<10000;i++){const done=m.start();done(i===0?503:200,i===1);done(200);}
 const s=m.snapshot();assert.equal(s.requests,10000);assert.equal(s.errors5xx,1);assert.equal(s.aborted,1);assert.equal(s.active,0);assert.equal(s.sampleCount,32);assert.ok(s.p95Ms>=s.p50Ms);
});

test('reproducir no hace fila detrás del análisis de la biblioteca', { skip: process.platform === 'win32' }, () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ticovibes-probe-'));
  try {
    const fake = path.join(dir, 'ffprobe'); fs.writeFileSync(fake, '#!/bin/sh\nsleep 0.05\necho \'{"streams":[],"format":{"duration":"1"}}\'\n', { mode: 0o755 });
    for (let i = 0; i < 60; i++) fs.writeFileSync(path.join(dir, `${i}.mp4`), 'x');
    const code = `const { probe } = require(${JSON.stringify(path.join(__dirname, '..', 'src', 'transcode.js'))}); const f = (i) => ${JSON.stringify(dir)} + '/' + i + '.mp4';
      let done = 0; const all = Array.from({ length: 60 }, (_, i) => probe(f(i), { background: true }).then(() => { done++; }));
      setTimeout(async () => { const info = await probe(f(59)); const before = done; await Promise.all(all); console.log(JSON.stringify({ before, done, duration: info.duration })); }, 30);`;
    const out = JSON.parse(require('node:child_process').execFileSync(process.execPath, ['-e', code], { env: { ...process.env, FFPROBE_PATH: fake }, encoding: 'utf8' }));
    assert.equal(out.done, 60); assert.equal(out.duration, 1);
    assert.ok(out.before < 30, `esperó a ${out.before} del análisis`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('las etiquetas se guardan menos seguido cuando guardarlas tarda; los datos de las personas, igual', () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { JsonStore } = require('../src/store');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ticovibes-store-'));
  const wait = (derived, lastWrite) => { const s = new JsonStore(path.join(dir, 'x.json')); Object.assign(s, { derived, lastWrite }); s.set('a', 1); const ms = s.timer._idleTimeout; clearTimeout(s.timer); return ms; };
  try { assert.deepEqual([wait(false, 400), wait(true, 1), wait(true, 400), wait(true, 5000)], [1000, 1000, 20000, 30000]); }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('guardar etiquetas aparte no detiene al servidor ni pisa un guardado más nuevo', async () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { JsonStore } = require('../src/store');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ticovibes-aparte-')), file = path.join(dir, 'x.json');
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  try {
    const s = new JsonStore(file); s.derived = true;
    s.data = { a: 1 }; await s.saveAside(); assert.deepEqual(read(), { a: 1 });
    s.data = { a: 2 }; const late = s.saveAside(); s.data = { a: 3 }; s.saveNow(); await late;
    assert.deepEqual(read(), { a: 3 });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
