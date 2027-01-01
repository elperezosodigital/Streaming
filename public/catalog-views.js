// Vistas incrementales del catálogo web: conservan sólo la página visible, salvo colas solicitadas.
'use strict';
// Con el inicio liviano sólo hay unos pocos títulos en memoria. Lo demás (una playlist, la fila de otro aparato,
// la sala de Escuchar juntos…) se pide por id y se recuerda aquí, con tope, hasta que cambie el catálogo.
const TITLE_MEMORY = 3000;
let titleMemory = { catalog: null, kept: new Map(), missing: new Set() };
const knownTitle = (id) => state.byId.get(id) || state.versionMain.get(id) || state.showById.get(id);
function rememberTitle(id, row) {
  const forget = [];
  const put = (map, key) => { if (!map.has(key)) { map.set(key, row); forget.push([map, key]); } };
  if (!row.kind) put(state.showById, row.id);
  else {
    put(state.byId, row.id);
    for (const v of row.versions || []) put(state.versionMain, v.id);
    if (id !== row.id) put(state.versionMain, id);
  }
  if (forget.length) titleMemory.kept.set(row.id, forget);
}
// Deja listos esos ids para state.byId/versionMain/showById. false = no se pudo preguntar (red, sesión).
async function ensureTitles(ids) {
  if (!partialHome && !partialMovie) return true;
  if (titleMemory.catalog !== state.catalog) titleMemory = { catalog: state.catalog, kept: new Map(), missing: new Set() };
  const memory = titleMemory, generation = pollGeneration;
  const wanted = [...new Set(ids || [])].filter((id) => id && !knownTitle(id) && !memory.missing.has(id));
  if (!wanted.length) return true;
  const active = () => generation === pollGeneration && memory.catalog === state.catalog && !!state.me;
  try {
    const rows = await TicoCatalogPages.details(async (url) => {
      const r = await fetch(url, { cache: 'no-store' });
      if (!r.ok) throw Error('Catálogo HTTP ' + r.status);
      return r.json();
    }, wanted, active);
    if (!active()) return false;
    for (const id of wanted) { const row = rows.get(id); if (row) rememberTitle(id, row); else memory.missing.add(id); }
    for (const [key, entries] of memory.kept) {
      if (memory.kept.size <= TITLE_MEMORY) break;
      for (const [map, k] of entries) map.delete(k);
      memory.kept.delete(key);
    }
    return true;
  } catch (_) { return false; }
}
// Buscador de canciones de los diálogos: en el servidor si aquí no está toda la música.
async function findSongs(q, limit) {
  if (!partialHome && !partialMovie) return state.items.filter((x) => x.kind === 'audio' && matches(q, x.title, x.artist, x.album)).slice(0, limit);
  const r = await fetch('/api/library?view=music&limit=' + limit + '&q=' + encodeURIComponent(q), { cache: 'no-store' });
  if (!r.ok) throw Error('Catálogo HTTP ' + r.status);
  const rows = (await r.json()).rows;
  if (!Array.isArray(rows)) throw Error('Respuesta inválida del catálogo');
  return rows.filter((x) => x && x.kind === 'audio');
}
// Enlaces viejos por nombre (fijados, resúmenes): #/musica/album/<clave> y #/musica/artista/<nombre>.
async function renderRemoteByName(body, sub, key) {
  const ctx = screenCatalogContext(), same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
  const loading = el('p', { role: 'status' }, 'Cargando…'); body.append(loading);
  try {
    let id = null;
    if (sub === 'artista') {
      const rows = await TicoCatalogPages.collect(ctx.request, { view: 'artists', q: key }, ctx.active);
      id = (rows.find((x) => same(x.name, key)) || {}).id;
    } else if (key.startsWith('a|')) {
      const title = key.slice(key.lastIndexOf('|') + 1);
      const rows = await TicoCatalogPages.collect(ctx.request, { view: 'albums', q: title }, ctx.active);
      id = (rows.find((x) => same(`a|${x.artist}|${x.title}`, key)) || rows.find((x) => key.startsWith('a||') && same(x.title, title)) || {}).id;
    } else {
      const folder = key.slice(2);
      const rows = await TicoCatalogPages.collect(ctx.request, { view: 'music', q: folder }, ctx.active);
      const song = rows.find((x) => x.folder === folder);
      const full = song && (await TicoCatalogPages.details(ctx.request, [song.id], ctx.active)).get(song.id);
      id = full && full.catalogAlbum && full.catalogAlbum.id;
    }
    if (!ctx.active()) return;
    loading.remove();
    if (!id) { body.append(el('p', {}, sub === 'artista' ? 'Ese artista ya no está en TicoVibes.' : 'Ese álbum ya no está en TicoVibes.')); return; }
    return sub === 'artista' ? renderRemoteArtist(body, id) : renderRemoteAlbum(body, id);
  } catch (e) { loading.remove(); screenCatalogError(body, e, ctx, render); }
}
// Álbumes de un género o con Dolby Atmos, por páginas.
function renderRemoteAlbumGrid(body, title, note, extra) {
  const ctx = screenCatalogContext();
  const heading = el('h2', { class: 'music-h' }, title), grid = el('div', { class: 'grid square' });
  body.append(heading);
  if (note) body.append(el('p', { class: 'card-sub' }, note));
  renderCatalogGrid(body, heading, grid, 'albums', '', () => screenCatalogError(body, Error('Servidor anterior'), ctx, render),
    (al) => grid.append(remoteAlbumCard(al)), () => grid.append(el('p', { class: 'card-sub' }, 'No hay álbumes aquí.')), extra);
}
function remoteAlbumItem(al) {
  return { id: al.id, title: al.title, sub: al.artist, cover: '/art/' + al.coverId, square: true,
    open: () => { location.hash = '#/musica/albumremoto/' + encodeURIComponent(al.id); } };
}
function remoteAlbumCard(al) {
  const x = remoteAlbumItem(al);
  return activate(el('div', {class:'card album-card'}, thumb(x.cover,'♪'), el('div',{class:'card-title'},x.title),el('div',{class:'card-sub'},x.sub)), x.open);
}
async function renderRemoteAlbum(body, id) {
  const ctx = screenCatalogContext();
  const loading = el('p', {role:'status'}, 'Cargando álbum…'); body.append(loading);
  try {
    const d = await ctx.request('/api/library?view=detail&id=' + encodeURIComponent(id));
    if (!d.row || d.row.id !== id || d.row.kind !== 'album') throw Error('Álbum inválido');
    const songs = await TicoCatalogPages.collect(ctx.request, {view:'tracks',id}, ctx.active);
    if (partialHome) {
      const mine = await TicoCatalogPages.collect(ctx.request,{view:'tracks',id,mine:1},ctx.active);
      if (!ctx.active()) return;
      for (const song of songs) state.mySongs.delete(song.id);
      for (const song of mine) state.mySongs.add(song.id);
    }
    if (!ctx.active()) return;
    if (!songs.length || songs.some(s => s.kind !== 'audio')) throw Error('Álbum sin canciones válidas');
    loading.remove();
    const al = d.row;
    renderAlbum(body, {key:albumKeyOf(songs[0]),title:al.title,artist:al.artist,remoteArtistId:al.artistId,year:al.year,
      cover:'/art/' + al.coverId, songs, duration:songs.reduce((n,s)=>n+(s.duration||0),0), atmos:songs.some(s=>s.atmos)});
  } catch (e) { loading.remove(); screenCatalogError(body,e,ctx,render); }
}
async function renderRemoteArtist(body,id) {
  const ctx = screenCatalogContext();
  const loading = el('p',{role:'status'},'Cargando artista…'); body.append(loading);
  try {
    const d = await ctx.request('/api/library?view=detail&id=' + encodeURIComponent(id));
    if (!d.row || d.row.id !== id || d.row.kind !== 'artist') throw Error('Artista inválido');
    if (!ctx.active()) return;
    loading.remove();
    const heading = el('h2',{class:'music-h'},d.row.name), grid = el('div',{class:'grid square'});
    const play = async shuffle => {
      try {
        const tracks = await TicoCatalogPages.collect(ctx.request,{view:'tracks',id},ctx.active);
        if (!ctx.active() || !tracks.length) return;
        if (shuffle) shufflePlay(tracks); else playItem(tracks[0],tracks);
      } catch(e) { screenCatalogError(body,e,ctx,render); }
    };
    body.append(el('div',{class:'music-head'},heading,el('div',{class:'music-actions'},
      el('button',{class:'primary',onclick:()=>play(false)},'▶ Reproducir'),
      el('button',{class:'secondary',onclick:()=>play(true)},'⤮ Aleatorio'),
      pinButton({type:'artista',id:d.row.name,name:d.row.name}))));
    renderCatalogGrid(body,heading,grid,'albums','',()=>body.append(el('p',{},'No se pudo consultar el artista.')),
      al=>grid.append(remoteAlbumCard(al)),()=>body.append(el('p',{},'No hay álbumes.')),{id});
  } catch(e) { loading.remove(); screenCatalogError(body,e,ctx,render); }
}


function remoteArtistRow(row) {
  return activate(el('div',{class:'artist-row'},
    el('div',{class:'artist-avatar'},el('img',{src:'/art/'+row.coverId,alt:'',loading:'lazy',onerror:e=>e.target.remove()}),
      el('span',{},row.name.slice(0,1).toUpperCase())),
    el('div',{},el('div',{class:'card-title'},row.name),el('div',{class:'card-sub'},row.albumCount+' álbumes'))),
    ()=>{location.hash='#/musica/artistaremoto/'+encodeURIComponent(row.id);});
}
let remoteSearchKind = 'albums';
function renderRemoteMusicListing(body,q,sub) {
  const recent = !sub || sub === 'recientes';
  let view = sub === 'artistas' ? 'artists' : sub === 'canciones' ? 'music' : 'albums';
  const scope = recent ? state.musicScope || 'todo' : q ? state.sectionScope || 'mia' : 'mia';
  if (q) {
    const seg = el('div',{class:'scope'});
    for (const [k,label] of [['todo','TicoVibes'],['mia','Mi biblioteca']]) {
      seg.append(el('button',{class:scope===k?'on':'',onclick:()=>{if(recent)state.musicScope=k;else state.sectionScope=k;render();}},label));
    }
    body.append(seg);
    if (recent) {
      const kinds = el('div',{class:'scope'});
      for (const [k,label] of [['albums','Álbumes'],['artists','Artistas'],['music','Canciones']])
        kinds.append(el('button',{class:remoteSearchKind===k?'on':'',onclick:()=>{remoteSearchKind=k;render();}},label));
      body.append(kinds);
      view = remoteSearchKind;
    }
  }
  if (recent && !q) renderPinned(body);
  const title = view === 'artists' ? 'Artistas' : view === 'music' ? 'Canciones' : recent&&!q ? 'Agregado recientemente' : 'Álbumes';
  const heading = el('h2',{class:'music-h'},title);
  const head = el('div',{class:'music-head'},heading);
  body.append(head);
  const grid = el('div',{class:view==='artists'?'artist-list':view==='music'?'':'grid square'});
  const extra = {...(scope==='mia' && (!recent || q) ? {mine:1}:{}),...(recent&&!q?{sort:'recent'}:{})};
  const ctx = screenCatalogContext();
  async function playSongs(first, shuffle) {
    try {
      const songs = await TicoCatalogPages.collect(ctx.request,{view:'music',q,...extra},ctx.active);
      if (!ctx.active() || !songs.length) return;
      if (shuffle) shufflePlay(songs);
      else playItem((first && songs.find(row=>row.id===first.id)) || songs[0],songs);
    } catch(e) { screenCatalogError(body,e,ctx,render); }
  }
  if (view==='music') head.append(el('div',{class:'music-actions'},
    el('button',{class:'primary',onclick:()=>playSongs(null,false)},'▶ Reproducir'),
    el('button',{class:'secondary',onclick:()=>playSongs(null,true)},'⤮ Aleatorio')));
  else if (view==='albums' && !recent) head.append(el('button',{class:'secondary',onclick:()=>playAlbumShuffle(scope==='mia')},'⤮ Álbumes completos al azar'));
  const fallback=()=>{load({full:true}).catch(()=>screenCatalogError(body,Error('Servidor anterior'),ctx,render));};
  renderCatalogGrid(body,heading,grid,view,q,fallback,
    row=>grid.append(view==='artists'?remoteArtistRow(row):remoteAlbumCard(row)),
    ()=>grid.append(el('p',{class:'card-sub'},q?'Nada coincide con la búsqueda.':'No hay resultados en esta biblioteca.')),
    extra,view==='music'?rows=>grid.append(songTable(rows,{showAlbum:true,onPlay:s=>playSongs(s,false)})):null);
}

async function renderRemoteContinue(main,filter) {
  const ctx = screenCatalogContext(), slot=el('div'); main.append(slot);
  try {
    const data=await ctx.request('/api/library?view=continue');
    if (!Array.isArray(data.movies)||data.movies.length>20||!Array.isArray(data.shows)||data.shows.length>20) throw Error('Progreso inválido');
    if (ctx.active()) renderContinue(slot,filter,[...data.movies,...data.shows]);
  } catch(e) { screenCatalogError(slot,e,ctx,render); }
}
async function playRemoteVideo(item,opts={}) {
  const generation=pollGeneration, active=()=>generation===pollGeneration&&!!state.me;
  try {
    const queue=item.showId?await TicoCatalogPages.collect(async url=>{
      const response=await fetch(url,{cache:'no-store'});
      if (!response.ok) throw Error('Catálogo HTTP '+response.status);
      return response.json();
    },{view:'episodes',id:item.showId},active):[item];
    if(active()) playItem(queue.find(x=>x.id===item.id)||item,queue,opts);
  } catch(_) { if(active()) alert('No se pudo cargar la cola de reproducción.'); }
}
async function renderRemoteLeaving(main,type) {
  const ctx=screenCatalogContext(), slot=el('div'); main.append(slot);
  try {
    const entries=(partialHome.leaving||[]).filter(row=>row.kind===type);
    const map=await TicoCatalogPages.details(ctx.request,entries.map(row=>row.id),ctx.active);
    if(!ctx.active())return;
    renderRecent(slot,entries.map(row=>{
      const item=map.get(row.id); if(!item)return null;
      return {id:item.id,title:item.title||item.name,sub:'Se va el '+fmtLeaving(row.hasta),
        open:()=>type==='show'?location.hash='#/series/'+item.id:openMovie(item)};
    }).filter(Boolean),'Se va pronto');
  } catch(e){screenCatalogError(slot,e,ctx,render);}
}
async function renderRemoteShow(main,id) {
  const ctx=screenCatalogContext(), loading=el('p',{role:'status'},'Cargando serie…'); main.append(loading);
  try {
    const data=await ctx.request('/api/library?view=detail&id='+encodeURIComponent(id));
    if(!data.row||data.row.id!==id||!data.row.name)throw Error('Serie inválida');
    const episodes=await TicoCatalogPages.collect(ctx.request,{view:'episodes',id},ctx.active);
    if(!ctx.active())return;
    loading.remove();
    renderShow(main,id,data.row,episodes);
  } catch(e){loading.remove();screenCatalogError(main,e,ctx,render);}
}
