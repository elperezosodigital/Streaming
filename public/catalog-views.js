// Vistas incrementales del catálogo web: conservan sólo la página visible, salvo colas solicitadas.
'use strict';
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
