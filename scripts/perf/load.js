// Prueba de carga reproducible y aislada: nunca acepta una URL externa ni datos reales.
'use strict';
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const assert = require('node:assert/strict');
const wait = ms => new Promise(r=>setTimeout(r,ms));
const root = fs.mkdtempSync(path.join(os.tmpdir(),'ticovibes-load-'));
let child, logs = '';
async function freePort() {
  const s = net.createServer();
  s.listen(0,'127.0.0.1');
  await once(s,'listening');
  const port=s.address().port; await new Promise((r,reject)=>s.close(e=>e?reject(e):r()));return port;
}
function pct(a,p) {return a.length ? Math.round(a[Math.floor((a.length-1)*p)]*100)/100 : null;}
async function main() {
  const port=await freePort(),base='http://127.0.0.1:'+port;
  const music=path.join(root,'music'),movie=path.join(root,'movies','Prueba (2020)');
  fs.mkdirSync(music,{recursive:true});fs.mkdirSync(movie,{recursive:true});
  fs.writeFileSync(path.join(movie,'Prueba (2020).mp4'),Buffer.alloc(65536));
  for(let i=0;i<500;i++){const dir=path.join(music,'Artista '+(i%25),'Album '+(i%50));fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'Cancion '+i+'.mp3'),'0123456789');}
  const config=path.join(root,'config.json');fs.writeFileSync(config,JSON.stringify({radio:false,tv:false,vigilar:false,listasUrl:'',musicDirs:[music],movieDirs:[path.dirname(movie)]}));
  child=spawn(process.execPath,[path.join(__dirname,'../../src/server.js')],{cwd:path.join(__dirname,'../..'),env:{
    ...process.env,PORT:String(port),PUBLIC_PORT:'0',VOICE_PORT:'0',HOST:'127.0.0.1',CONFIG:config,PASSWORD:'',
    DATA_DIR:path.join(root,'data'),MOVIE_DIRS:path.dirname(movie),MUSIC_DIRS:music,SHOW_DIRS:'',
    FFMPEG_PATH:'/nonexistent/ffmpeg',FFPROBE_PATH:'/nonexistent/ffprobe',RADIO:'0',TV:'0',LISTAS_URL:'',VIGILAR:'0',TMDB_API_KEY:'',VOICE_TOKEN:'',
  },stdio:['ignore','pipe','pipe']});
  const append=d=>{logs=(logs+String(d)).slice(-12000);};child.stdout.on('data',append);child.stderr.on('data',append);
  const deadline=Date.now()+45000;
  while(!logs.includes('TicoVibes listo')){if(child.exitCode!==null||Date.now()>deadline)throw Error('Arranque falló: '+logs);await wait(50);}
  const setup=await fetch(base+'/api/setup',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'LoadTest',pin:'123456'}),signal:AbortSignal.timeout(10000)});
  assert.ok(setup.ok);const session=await setup.json();assert.ok(session.token);
  const auth={Authorization:'Bearer '+session.token};
  const first=await fetch(base+'/api/library',{headers:auth,signal:AbortSignal.timeout(15000)});
  assert.ok(first.ok);const catalog=await first.json();assert.ok(catalog.items.length>400);
  let tag=first.headers.get('X-Tico-Catalog-Tag');assert.ok(tag);
  const item=catalog.items.find(x=>x.category==='movie');
  const reports=[];
  for(const users of [10,50,100,500]){
    const times=[],errors=[];const start=performance.now();
    await Promise.all(Array.from({length:users},async(_,i)=>{
      for(const route of ['/api/library','/stream/'+item.id]){
        const at=performance.now();
        try {
          const headers=route.startsWith('/stream')?{...auth,Range:'bytes=0-1023'}:{...auth,'X-Tico-Catalog-Tag':tag};
          const res=await fetch(base+route,{headers,signal:AbortSignal.timeout(20000)});
          await res.arrayBuffer();if(!res.ok)errors.push(res.status);
        }catch(e){errors.push(e.code||e.name);}
        times.push(performance.now()-at);
      }
    }));
    times.sort((a,b)=>a-b);
    reports.push({users,requests:times.length,elapsedMs:Math.round(performance.now()-start),p50Ms:pct(times,.5),p95Ms:pct(times,.95),p99Ms:pct(times,.99),errors:errors.length,examples:errors.slice(0,5)});
  }
  const metrics=await (await fetch(base+'/api/admin/recursos',{headers:auth,signal:AbortSignal.timeout(10000)})).json();
  const report={reports,http:metrics.http,memory:metrics.memory,transcodeLimits:metrics.transcodeLimits};
  console.log(JSON.stringify(report,null,2));
  const arg=process.argv.indexOf('--json');if(arg>=0)fs.writeFileSync(process.argv[arg+1],JSON.stringify(report,null,2));
  if(reports.some(r=>r.errors))process.exitCode=1;
}
main().catch(e=>{console.error(e.message);process.exitCode=1;}).finally(async()=>{
  if(child&&child.exitCode===null&&child.signalCode===null){const p=once(child,'exit');child.kill('SIGTERM');await Promise.race([p,wait(6000)]);if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await p;}}
  fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
});
