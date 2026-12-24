'use strict';
// Pone las portadas que Ordenar no encontró solo, por su propio apartado «Sin portada» (nunca encima de otra).
const B='http://127.0.0.1:8765/api/ordenar',D=h=>`https://cdn-images.dzcdn.net/images/cover/${h}/1000x1000-000000-80-0-0.jpg`;
const P=[[/Chainsmokers.*Tomorrowland/i,D('53c2d2d2eea3ade7b5808fc00414c50e')],[/Lamento Boliviano/,D('98f02ddfbb6419e5915ce980107d81b3')],[/Ben Suff Donk.*Old Town Road/,D('3cfd6900fd2b342ec0e478faf300f6a2')],[/Bob Marley.*Toxiz/,D('8d66bb5d623fed6a464415dbc744df21')],
[/twinturbo/,D('6e58a99f59a150e9b4aefbeb2d6fc856')],[/Astronomia/,D('3e933fcb4bc4d04f6303a17dab5e6e1c')],[/Belanova.*Pirata/,D('c6e1225b91852edace958c0d179190c3')],[/Man[aá]\\Acceso Total/,D('3acdb5d7fcb2a74686c598758f226aff')],
[/Hypnotized \(Roosevelt/,D('0b40813e877251084abe3bed0b3d8a7a')],[/PRIVATE SUITE/,D('3149e77300273a10900d31bb8cff51b3')],[/Skrillex make it bun dem/i,D('40ab9c65f8abe0bf3268d77e3fbba30b')],
[/Tito rojas.*Bomba/i,D('02345cfe6f901bc781140218475cf783')],[/Toto.*Toxiz/,D('18a61113ea28b3261a97c6ca167f00ba')],[/Five More Hours/,D('3bde3308e65c0caf0008d108d5e88935')],
[/Cello Suites/,'https://is1-ssl.mzstatic.com/image/thumb/Music116/v4/0c/f5/ed/0cf5ed24-02ba-03f4-8c83-ff41dcba5be3/884977621860.jpg/1200x1200bb.jpg']];
(async()=>{const l=await(await fetch(B+'/sinportada')).json();for(const e of l){const p=P.find(x=>x[0].test(e.donde));if(!p){console.log('FALTA',e.donde,(e.opciones||[]).map(o=>o.nombre).join(' // '));continue}
 try{const i=await fetch(p[1]);if(!i.ok)throw Error('imagen '+i.status);const datos=Buffer.from(await i.arrayBuffer()).toString('base64');
  const r=await fetch(B+'/sinportada/subir',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({clave:e.clave,datos})});console.log(r.status,e.donde,JSON.stringify(await r.json()))}catch(x){console.log('ERROR',e.donde,x.message)}}})();
