'use strict';
const fs=require('fs'),f=fs.promises,path=require('path'),crypto=require('crypto'),Module=require('module');
const L=process.env.LISTAS||'C:\\TicoVibes\\recursos\\soulseek-movil',M=process.env.TV_MUSIC||'C:\\TicoVibes\\recursos\\Music';
const src=path.join(L,'ordenar.js'),m=new Module(src);m.filename=src;m.paths=Module._nodeModulePaths(L);
m._compile(fs.readFileSync(src,'utf8')+'\n;module.exports.X={etiquetasNuevas,moverArchivo,etiquetas,renombrarCarpeta,aPapelera,fecha,RESPALDO,REGISTROS}',src);
const X=m.exports.X,S='\uFF0F',fase=process.argv[2],REG=path.join(X.REGISTROS,'arreglos-24dic.json');
const ex=async p=>{try{await f.lstat(p);return true}catch{return false}},ls=async(d,dir)=>(await f.readdir(d,{withFileTypes:true})).filter(e=>dir?e.isDirectory():e.isFile()).map(e=>e.name);
const aud=n=>/\.(flac|wav)$/i.test(n),J=o=>f.writeFile(REG,JSON.stringify(o,null,1));
const canon={roa:'ROA',yovngchimi:'YOVNGCHIMI'};
const carp={'3BallMTYVEVO':'3BallMTY','Cosculluela El Principe':'Cosculluela','Fernandez':'Vicente Fernández','Ko\u042Fn':'Korn','Mana':'Maná','ytdl':'Deorro','Tainy x Yandel':'Tainy & Yandel'};
const comp={'V. A':1,'TIDAL':1,'Mastermix':1};
const uno=s=>String(s||'').split(/;|\s&\s|\sx\s/i)[0].trim(),seg=s=>s.replace(/[\\/:*?"<>|]/g,' ').replace(/\s+/g,' ').trim();
const T={ // etiquetas exactas por archivo final
 '3BallMTY\\Sencillos\\Inténtalo.wav':{TITLE:'Inténtalo',ARTIST:'3BallMTY; El Bebeto; América Sierra',ALBUMARTIST:'3BallMTY',ALBUM:'Inténtalo'},
 'Cosculluela\\Sencillos\\Te Busco.wav':{TITLE:'Te Busco',ARTIST:'Cosculluela; Nicky Jam',ALBUMARTIST:'Cosculluela',ALBUM:'Te Busco'},
 'Deorro\\Sencillos\\Five More Hours.wav':{TITLE:'Five More Hours',ARTIST:'Deorro; Chris Brown',ALBUMARTIST:'Deorro',ALBUM:'Five More Hours'}};
const nom={'3BallMTY':'Inténtalo.wav','Cosculluela':'Te Busco.wav'};
const sha=(r,i)=>new Promise((ok,no)=>{const h=crypto.createHash('sha256');fs.createReadStream(r,{start:i}).on('data',c=>h.update(c)).on('end',()=>ok(h.digest('hex'))).on('error',no)});
async function sinId3(r){const fd=await f.open(r,'r'),b=Buffer.alloc(10);await fd.read(b,0,10,0);await fd.close();if(b.toString('latin1',0,3)!=='ID3')return false;
 const n=10+((b[6]&127)<<21|(b[7]&127)<<14|(b[8]&127)<<7|b[9]&127);const all=await f.readFile(r);let o=n;while(o<all.length-4&&o<n+65536&&all.toString('latin1',o,o+4)!=='fLaC')o++;
 if(all.toString('latin1',o,o+4)!=='fLaC')throw Error('no hay fLaC después del ID3');
 const t=r+'.tv-tmp';await f.writeFile(t,all.subarray(o),{flag:'wx'});if(await sha(t,0)!==await sha(r,o)){await f.unlink(t);throw Error('copia distinta')}
 const d=path.join(X.RESPALDO,'id3-24dic');await f.mkdir(d,{recursive:true});await f.writeFile(path.join(d,crypto.createHash('sha1').update(r).digest('hex')+'.id3'),all.subarray(0,o));await f.rename(t,r);return true}
async function plan(){const mv=[];for(const a of await ls(M,1)){let to=null;if(a.includes(S)){const p=a.split(S)[0].trim();to=canon[p.toLowerCase()]||p}else if(carp[a])to=carp[a];else if(!comp[a])continue;
 for(const al of await ls(path.join(M,a),1))for(const n of await ls(path.join(M,a,al))){const de=path.join(M,a,al,n);let r;
  if(comp[a]){if(!aud(n)){mv.push({de,a:null});continue}const t=await X.etiquetas(de),q=uno(t.artist);if(!q||!t.title){console.log('SIN ETIQUETAS',de);continue}r=path.join(q==='Lilly Wood'?'Lilly Wood & The Prick':q,'Sencillos',seg(t.title)+path.extname(n))}
  else r=path.join(to,al,(a==='3BallMTYVEVO'||a==='Cosculluela El Principe')&&nom[to]||n);
  mv.push({de,a:path.join(M,r),x:await ex(path.join(M,r))})}}return mv}
(async()=>{
 if(fase==='ver'||fase==='mover'){const mv=await plan();for(const x of mv)console.log((x.x?'YA EXISTE ':'')+x.de.slice(M.length+1)+' -> '+(x.a?x.a.slice(M.length+1):'Papelera'));console.log('TOTAL',mv.length);
  if(fase==='ver')return;if(mv.length>90)throw Error('demasiados');const hechos=[],dirs=new Set();
  for(const x of mv){if(x.x)continue;try{if(x.a){await f.mkdir(path.dirname(x.a),{recursive:true});await X.moverArchivo(x.de,x.a)}else if((await ls(path.dirname(x.de))).some(aud))continue;else await X.aPapelera(x.de);hechos.push(x);dirs.add(path.dirname(x.de))}catch(e){console.log('ERROR',x.de,e.message)}await J({hechos})}
  for(const d of dirs){await f.rmdir(d).catch(()=>{});await f.rmdir(path.dirname(d)).catch(()=>{})}console.log('MOVIDOS',hechos.length)}
 if(fase==='ver2'||fase==='etiquetas'){const hs=JSON.parse(await f.readFile(REG,'utf8')).hechos.filter(x=>x.a),deComp=new Set(hs.filter(x=>comp[x.de.slice(M.length+1).split(path.sep)[0]]).map(x=>x.a)),et=[];let n=0;
  for(const a of await ls(M,1))for(const al of await ls(path.join(M,a),1))for(const g of await ls(path.join(M,a,al))){if(!aud(g))continue;const r=path.join(M,a,al,g),rel=r.slice(M.length+1),t=await X.etiquetas(r),c={};n++;
   if(T[rel])Object.assign(c,T[rel]);else{const A=t.artist||'',B=t.albumartist||'';
    if(A.includes(S))c.ARTIST=[...new Set(A.split(S).map(s=>s.trim().normalize('NFC')))].join('; ');if(B.includes(S))c.ALBUMARTIST=a;
    if(a==='Maná'){if(/^Mana\b/.test(A))c.ARTIST=A.replace(/^Mana\b/,'Maná');if(B!=='Maná')c.ALBUMARTIST='Maná'}
    if(a==='Korn'&&B!=='Korn')c.ALBUMARTIST='Korn';if(B==='Maisak;Jay Wheeler')c.ALBUMARTIST='Maisak';
    if(a==='Vicente Fernández'&&B!==a)c.ALBUMARTIST=a;if(a==='Tainy & Yandel'&&B!==a)c.ALBUMARTIST=a;
    if(deComp.has(r)&&B!==a){c.ALBUMARTIST=a;c.ALBUM=t.title;c.TRACKNUMBER=null;c.TRACKTOTAL=null;c.TOTALTRACKS=null;c.DISCNUMBER=null;c.COMPILATION=null}
    if(!B&&(a==='Ash Ra Tempel'||a==='Rata Blanca'))c.ALBUMARTIST=a}
   if(Object.keys(c).length)et.push({r,rel,c})}
  for(const x of et)console.log(x.rel,JSON.stringify(x.c));console.log('TOTAL',et.length,'de',n);if(fase==='ver2')return;if(et.length>120)throw Error('demasiados');let k=0;
  for(const x of et)try{if(/\.flac$/i.test(x.r))await sinId3(x.r);await X.etiquetasNuevas(x.r,x.c);k++}catch(e){console.log('ERROR',x.rel,e.message)}console.log('ETIQUETAS',k)}
})().catch(e=>console.log('FALLO',e.stack));
