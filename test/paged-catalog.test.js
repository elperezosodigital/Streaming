'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('../public/catalog-pages');
const { heavyPart, pageOf, pageSpec, createCatalogResponder } = require('../src/catalog-delivery');
const { resolveProfile, playbackBudget } = require('../src/resource-profile');
const data = {items:Array.from({length:13},(_,i)=>({id:'i'+i})),shows:Array.from({length:3},(_,i)=>({id:'s'+i})),scannedAt:'abc'};
test('páginas conservan una sola instantánea con offsets independientes', async () => {
  const heavy = heavyPart(data); const seen=[];
  const result = await load(async url => {
    const u=new URL(url,'http://localhost'); const p=pageSpec(u);seen.push(p);
    return {body:pageOf(heavy,{me:{id:'u'}},p),fullEtag:'full'};
  },5);
  assert.deepEqual(result.body,{...data,me:{id:'u'}});
  assert.equal(result.etag,'full');assert.equal(result.tag,heavy.tag);
  assert.equal(seen.length,3);assert.equal(seen[1].showOffset,3);
});
test('compatibilidad con servidor legado que ignora query',async()=>{
  const result=await load(async()=>({body:data,etag:'legacy'}),5);
  assert.equal(result.etag,'legacy');assert.deepEqual(result.body,data);
});
test('409 persistente reinicia una vez y luego baja completo, nunca mezcla páginas',async()=>{
  const heavy=heavyPart(data);let failures=0;
  const result=await load(async url=>{
    const p=pageSpec(new URL(url,'http://localhost'));
    if(!p)return {body:data,etag:'legacy'};
    if(p.offset){failures++;const e=Error('changed');e.status=409;throw e;}
    return {body:pageOf(heavy,{},p)};
  },5);
  assert.equal(failures,2);assert.deepEqual(result.body,data);
});
test('rechaza páginas malformadas y no acepta biblioteca parcial como respaldo',async()=>{
  const heavy=heavyPart(data);
  await assert.rejects(load(async url=>{
    const p=pageSpec(new URL(url,'http://localhost'));
    if(!p)return {body:{items:[]}};
    const body=pageOf(heavy,{},p);body.page.nextOffset=0;return {body};
  },5),/inválida/);
});
test('el snapshot paginado no muta con los objetos originales',()=>{
  const input={items:[{id:'a',name:'Antes'}],shows:[]};
  const heavy=heavyPart(input);input.items[0].name='Después';input.items.push({id:'b'});
  const p=pageOf(heavy,{}, {limit:1,offset:0,showOffset:0});
  assert.equal(p.items[0].name,'Antes');assert.equal(p.page.totalItems,1);
});
test('primera página prepara delta y expone ETag de la representación completa',()=>{
  const heavy=heavyPart(data);const headers={};let response;
  const send=createCatalogResponder({
    sendJSON:(r,status,body)=>{response={status,body}},
    sendBigJSON:(q,r,body)=>{response={status:200,body}},
    sendBigBuffer:(q,r,b,etag)=>{response={etag}},
    etagOf:()=>'"full"'
  });
  const res={setHeader:(k,v)=>headers[k]=v};
  send({url:'/api/library?limit=2',method:'GET',headers:{'x-tico-catalog-delta':'1'}},res,heavy,{},'scope');
  assert.equal(headers['X-Tico-Full-ETag'],'"full"');
  assert.equal(response.body.items.length,2);
  send({url:'/api/library?limit=2&snapshot=bad',method:'GET',headers:{}},res,heavy,{},'scope');
  assert.equal(response.status,409);
});
test('perfil M920x limita en conjunto MP4 y HLS y admite ajustes explícitos',()=>{
  const profile=resolveProfile({TICOVIBES_PROFILE:'m920x'});
  assert.deepEqual([profile.probes,profile.live,profile.hls,profile.total,profile.softwareThreads],[2,2,2,3,2]);
  assert.equal(resolveProfile({}, {resourceProfile:'m920x'}).name,'m920x');
  assert.equal(resolveProfile({TICOVIBES_PROFILE:'default'}, {resourceProfile:'m920x'}).name,'default');
  const budget=playbackBudget(profile);const a=budget.enter('live'),b=budget.enter('hls'),c=budget.enter('hls');
  assert.ok(a&&b&&c);assert.equal(budget.enter('live'),null);
  b();b();const d=budget.enter('live');assert.ok(d);assert.equal(budget.status().shared.active,3);
  a();c();d();assert.equal(budget.status().shared.active,0);
  assert.equal(resolveProfile({TICOVIBES_PROFILE:'m920x',TICOVIBES_MAX_PLAYBACK_TRANSCODES:'2'}).total,2);
});

test('UHD 630 evita decodificación GPU para AV1 y HEVC no 4:2:0, sin cambiar otros perfiles',()=>{
  const {gpuDecodeAllowed}=require('../src/transcode');
  assert.equal(gpuDecodeAllowed({video:'av1'},true),false);
  assert.equal(gpuDecodeAllowed({video:'hevc',pixFmt:'yuv422p10le'},true),false);
  assert.equal(gpuDecodeAllowed({video:'hevc',pixFmt:'yuv420p12le'},true),false);
  assert.equal(gpuDecodeAllowed({video:'hevc',pixFmt:'yuv420p10le'},true),true);
  assert.equal(gpuDecodeAllowed({video:'h264',pixFmt:'yuv420p'},true),true);
  assert.equal(gpuDecodeAllowed({video:'av1'},false),true);
});
