// Inteligencia artificial en la web (ideas 9 a 16): ajustes del administrador, capítulos y «¿qué ha pasado?» en el
// reproductor, quién sale en pantalla, versión mejorada, locutor entre canciones, asistente para conversar y fotos
// familiares. Todo usa lo de app.js, ver.js y control.js (state, el, $, playItem, jget, jsend…).
// Si una función no está lista en el server, su botón no aparece (y en los ajustes dice cómo activarla).
'use strict';

const iasv = { f: null, cargando: null, video: new Map(), clips: {}, pedidos: {}, hablando: null };

// Qué funciones están listas para esta persona (se pregunta al entrar y al volver a la pestaña).
function iasvFunciones(force) {
  if (iasv.f && !force) return Promise.resolve(iasv.f);
  if (!iasv.cargando || force) {
    iasv.cargando = jget('/api/servicios-ia').then((f) => { iasv.f = f || {}; iasvSyncChat(); return iasv.f; });
  }
  return iasv.cargando;
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && state.me) iasvFunciones(true); });
setTimeout(function esperar() { if (state.me) iasvFunciones(true); else setTimeout(esperar, 1500); }, 800);

function iasvDialog(cls, ...children) {
  const dlg = el('dialog', { class: `iasv-dialog ${cls || ''}` }, ...children);
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  return dlg;
}
const iasvCerrar = (dlg, label = 'Cerrar') => el('div', { class: 'dialog-actions' }, el('button', { onclick: () => dlg.close() }, label));

// ======================================================================
// Reproductor: capítulos, «¿qué ha pasado?», «¿quién sale?» y versión mejorada
// ======================================================================
const iasvCaps = el('div', { id: 'iasv-caps', hidden: true });
const iasvCapSel = el('select', { id: 'iasv-cap-sel', title: 'Capítulos', hidden: true });
const iasvPausa = el('div', { id: 'iasv-pausa', hidden: true });
$('#seek-wrap').after(iasvCaps);
$('#quality').before(iasvCapSel);
$('#video-box').append(iasvPausa);

const iasvInfoDe = (it) => (it ? iasv.video.get(it.id) : null);
// app.js pregunta esto al llenar el menú de calidad.
function iasvMejorada(it) { const d = iasvInfoDe(it); return !!(d && d.mejorada); }

const iasvVideoStarted = videoStarted;
videoStarted = function (it) {
  iasvVideoStarted(it);
  iasvCaps.hidden = true; iasvCapSel.hidden = true; iasvPausa.hidden = true;
  if (!it || it.kind !== 'video' || state.publicMode) return;
  iasvCargarVideo(it);
};

async function iasvCargarVideo(it) {
  const d = await jget(`/api/servicios-ia/video/${it.id}`);
  if (!d || !state.current || state.current.id !== it.id) return;
  iasv.video.set(it.id, d);
  iasvDibujarCapitulos(it, d.capitulos || []);
  if (d.mejorada) {
    fillQualityMenu(it);
    // Quien eligió «Mejorada» la ve de una vez apenas se sabe que está lista.
    if (localStorage.getItem('quality') === 'mejorada' && activeQuality !== 'mejorada') { activeQuality = 'mejorada'; setSource(it, position()); }
  }
}

function iasvDibujarCapitulos(it, caps) {
  if (!caps.length || !it.duration) return;
  const total = it.duration;
  iasvCaps.replaceChildren(...caps.map((c, i) => {
    const fin = caps[i + 1] ? caps[i + 1].t : total;
    return el('button', { class: 'iasv-cap', 'data-t': c.t, style: `flex:${Math.max(1, fin - c.t)} 1 0`, title: `${c.titulo} · ${fmtTime(c.t)}`, onclick: () => seekTo(c.t) },
      el('span', {}, c.titulo));
  }));
  iasvCapSel.replaceChildren(el('option', { value: '' }, '☰ Capítulos'), ...caps.map((c) => el('option', { value: c.t }, `${fmtTime(c.t)} · ${c.titulo}`)));
  iasvCaps.hidden = false; iasvCapSel.hidden = false;
}
iasvCapSel.addEventListener('change', () => { if (iasvCapSel.value !== '') seekTo(Number(iasvCapSel.value)); iasvCapSel.value = ''; });
video.addEventListener('timeupdate', () => {
  if (iasvCaps.hidden) return;
  const t = position();
  const bs = [...iasvCaps.children];
  let cur = -1;
  bs.forEach((b, i) => { if (Number(b.dataset.t) <= t) cur = i; });
  bs.forEach((b, i) => b.classList.toggle('on', i === cur));
});

// Al pausar: los botones y, si el server ya revisó el video, quién sale en ese momento.
video.addEventListener('pause', () => {
  const it = state.current;
  if (!it || it.kind !== 'video' || video.ended || state.publicMode) return;
  const d = iasvInfoDe(it);
  if (!d || (!d.resumen && !d.caras)) return;
  const t = position();
  const caras = el('div', { class: 'iasv-caras' });
  iasvPausa.replaceChildren(
    d.resumen ? el('button', { onclick: (e) => { e.stopPropagation(); iasvResumen({ id: it.id, t, titulo: it.showId ? `${it.showName} · ${epCode(it)}` : it.title }); } }, '¿Qué ha pasado hasta aquí?') : null,
    d.caras ? caras : null);
  iasvPausa.hidden = false;
  if (d.caras) iasvQuienSale(it, t, caras);
});
video.addEventListener('play', () => { iasvPausa.hidden = true; });

async function iasvQuienSale(it, t, box) {
  box.replaceChildren(el('span', { class: 'card-sub' }, 'Buscando quién sale…'));
  const r = await jget(`/api/servicios-ia/caras/${it.id}?t=${Math.floor(t)}`);
  if (!r || !r.revisado) { box.replaceChildren(el('span', { class: 'card-sub' }, 'Este video todavía no se ha revisado (se hace de noche).')); return; }
  if (!r.personas.length) { box.replaceChildren(el('span', { class: 'card-sub' }, 'No se reconoce a nadie del reparto en esta parte.')); return; }
  box.replaceChildren(el('div', { class: 'card-sub' }, 'En pantalla:'), ...r.personas.map((p) => el('div', { class: 'iasv-cara' },
    el('img', { src: p.foto, alt: '', loading: 'lazy' }), el('div', {}, el('strong', {}, p.nombre), p.personaje ? el('div', { class: 'card-sub' }, p.personaje) : null))));
}

// Resumen sin adelantar nada: de un video (hasta el segundo t) o de una serie (hasta donde va la persona).
async function iasvResumen({ id, t, titulo }) {
  const body = el('div', { class: 'iasv-resumen' }, el('p', { class: 'card-sub' }, 'Pensando… (en el mini PC puede tardar un minuto)'));
  const dlg = iasvDialog('', el('h3', {}, '¿Qué ha pasado hasta aquí?'), el('div', { class: 'card-sub' }, titulo || ''), body);
  dlg.append(iasvCerrar(dlg));
  try {
    const r = await jsend('POST', '/api/servicios-ia/resumen', t == null ? { id } : { id, t: Math.floor(t) });
    body.replaceChildren(...String(r.texto || '').split(/\n+/).filter(Boolean).map((x) => el('p', {}, x)),
      el('p', { class: 'card-sub' }, `Sin adelantar nada: solo con lo que has visto${r.hasta ? ` (hasta ${r.hasta})` : ''}.`));
  } catch (e) { body.replaceChildren(el('p', { class: 'error' }, e.message)); }
}

// Botón en la ficha de la serie (lo pone renderShow en app.js).
function iasvResumenBoton(show, eps = episodesOf(show.id)) {
  const box = el('span', { class: 'iasv-slot' });
  const visto = eps.some((e) => state.progress[e.id] && (state.progress[e.id].finished || state.progress[e.id].t > 60));
  if (!visto || state.publicMode) return box;
  iasvFunciones().then((f) => {
    if (f && f.resumen) box.replaceWith(el('button', { title: 'Un repaso de lo que ya viste, sin adelantar nada', onclick: () => iasvResumen({ id: show.id, titulo: show.name }) }, '¿Qué ha pasado?'));
  });
  return box;
}

// ======================================================================
// Locutor: una presentación corta entre canciones (se prepara antes)
// ======================================================================
const iasvVoz = new Audio();
iasvVoz.preload = 'auto';
function iasvLocutorOn() { return !jamMusicOn() && !!(iasv.f && iasv.f.locutor && iasv.f.locutorActivo); }

// Pide (o pregunta si ya están) las presentaciones de las próximas canciones.
async function iasvPrepararLocutor() {
  const cur = state.current;
  if (!cur || cur.kind !== 'audio' || !iasvLocutorOn()) return;
  const n = nextAudioItem();
  if (!n) return;
  const i = state.queue.indexOf(n);
  const ids = [n, ...(i >= 0 ? state.queue.slice(i + 1, i + 3) : [])].filter((x) => x && x.kind === 'audio').map((x) => x.id);
  const key = `${cur.id}:${ids.join(',')}`;
  if (iasv.pedidos[key] && Date.now() - iasv.pedidos[key] < 15000) return;
  iasv.pedidos[key] = Date.now();
  try {
    const r = await jsend('POST', '/api/servicios-ia/locutor', { ids, prev: cur.id });
    for (const [id, c] of Object.entries(r.clips || {})) iasv.clips[id] = { ...(iasv.clips[id] || {}), ...c };
  } catch { /* el locutor se apagó: sigue la música normal */ }
}
onAudio('playing', () => { if (!iasv.hablando) iasvPrepararLocutor(); });
onAudio('timeupdate', () => {
  if (!iasvLocutorOn() || !state.current || state.current.kind !== 'audio') return;
  const left = audio.duration - audio.currentTime;
  if (left < 40 && left > 2) iasvPrepararLocutor();
});
// Con presentación lista no se hace crossfade: termina la canción, habla el locutor y sigue la otra.
const iasvCrossfadeSecs = crossfadeSecs;
crossfadeSecs = function () {
  const n = state.current && state.current.kind === 'audio' && iasvLocutorOn() ? nextAudioItem() : null;
  const c = n && iasv.clips[n.id];
  return c && c.listo && !c.usado ? 0 : iasvCrossfadeSecs();
};
const iasvStep = step;
step = function (dir) {
  const cur = state.current;
  if (dir > 0 && cur && cur.kind === 'audio' && audio.ended && iasvLocutorOn() && repeat !== 'one' && !iasv.hablando) {
    const n = nextAudioItem();
    const c = n && iasv.clips[n.id];
    if (c && c.listo && !c.usado && c.url) {
      c.usado = true;
      iasv.hablando = n;
      const antes = $('#mini-artist').textContent;
      $('#mini-artist').textContent = `🎙 ${c.texto || 'El locutor presenta la siguiente…'}`;
      iasvVoz.src = c.url;
      iasvVoz.volume = Math.max(0, Math.min(1, Number(localStorage.getItem('volume') || 1)));
      const seguir = () => {
        if (iasv.hablando !== n) return;
        iasv.hablando = null;
        $('#mini-artist').textContent = antes;
        if (state.current === cur) iasvStep(dir);
      };
      iasvVoz.onended = seguir; iasvVoz.onerror = seguir;
      iasvVoz.play().catch(seguir);
      setTimeout(seguir, 60000); // por si el clip se queda pegado
      return;
    }
  }
  if (iasv.hablando) { iasv.hablando = null; iasvVoz.pause(); }
  return iasvStep(dir);
};
// Si la persona toca otra canción o pausa mientras habla el locutor, se calla.
$('#m-play').addEventListener('click', () => { if (iasv.hablando) { iasv.hablando = null; iasvVoz.pause(); iasvStep(1); } }, true);

// Perfil: encender o apagar el locutor (cada persona).
const iasvRenderProfile = renderProfile;
renderProfile = function (main) {
  iasvRenderProfile(main);
  const box = el('div');
  main.append(box);
  iasvFunciones(true).then((f) => {
    if (!f || route().view !== 'perfil') return;
    const on = el('input', { type: 'checkbox', checked: !!f.locutorActivo, disabled: !f.locutor });
    on.addEventListener('change', async () => {
      try { const r = await jsend('PUT', '/api/me/locutor', { on: on.checked }); iasv.f.locutorActivo = r.on; } catch (e) { on.checked = !on.checked; alert(e.message); }
    });
    box.replaceChildren(el('h2', { class: 'row-title' }, 'Locutor de radio'),
      el('div', { class: 'form' }, el('label', { class: 'check' }, on, ' Que un locutor presente las canciones entre una y otra'),
        el('p', { class: 'card-sub' }, f.locutor
          ? 'Dice el artista, un dato curioso y la hora, como en la radio. Se prepara antes, mientras suena la canción anterior.'
          : 'Todavía no está disponible: el administrador tiene que configurar el proveedor de IA y la voz en ⚙ Bibliotecas → Extras con IA.')));
  });
};

// ======================================================================
// Asistente para conversar
// ======================================================================
const iasvChatBtn = el('button', { id: 'iasv-chat-btn', title: 'Pídale algo al asistente: «¿qué vemos esta noche?», «pon algo como Coldplay»', hidden: true, onclick: () => iasvAbrirChat() }, '💬 Asistente');
$('#user-chip').before(iasvChatBtn);
function iasvSyncChat() { iasvChatBtn.hidden = !(iasv.f && iasv.f.asistente); }
const iasvChat = { mensajes: [] };

function iasvAbrirChat() {
  const log = el('div', { class: 'iasv-chat-log' });
  const input = el('input', { type: 'text', placeholder: 'Escriba aquí… por ejemplo: ¿qué vemos esta noche?', autocomplete: 'off' });
  const send = el('button', { class: 'primary', type: 'submit' }, 'Enviar');
  const form = el('form', { class: 'iasv-chat-form' }, input, send);
  const dlg = iasvDialog('iasv-chat', el('h3', {}, 'Asistente de TicoVibes'), log, form,
    el('div', { class: 'dialog-actions' },
      el('button', { onclick: () => { iasvChat.mensajes = []; dibujar(); } }, 'Empezar de nuevo'),
      el('button', { onclick: () => dlg.close() }, 'Cerrar')));
  const burbuja = (m) => el('div', { class: `iasv-msg ${m.role === 'user' ? 'yo' : 'ia'}` }, m.content);
  function dibujar(extra) {
    log.replaceChildren(...(iasvChat.mensajes.length ? [] : [el('p', { class: 'card-sub' },
      state.publicMode ? 'Puedo buscar y poner música. Por ejemplo: «pon algo como Coldplay».'
        : 'Puedo buscar en la biblioteca, recomendar, poner música y abrir películas o series. Por ejemplo: «¿qué vemos esta noche?» o «pon algo como Coldplay».')]),
    ...iasvChat.mensajes.map(burbuja), ...(extra || []));
    log.scrollTop = log.scrollHeight;
  }
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    iasvChat.mensajes.push({ role: 'user', content: text });
    send.disabled = true;
    dibujar([el('div', { class: 'iasv-msg ia card-sub' }, 'Pensando…')]);
    try {
      const r = await jsend('POST', '/api/servicios-ia/asistente', { mensajes: iasvChat.mensajes.slice(-12) });
      iasvChat.mensajes.push({ role: 'assistant', content: r.respuesta || 'Listo.' });
      dibujar([iasvFichas(r.fichas || [], dlg)]);
      for (const a of r.acciones || []) iasvAccion(a, dlg);
    } catch (err) {
      iasvChat.mensajes.pop();
      dibujar([el('p', { class: 'error' }, err.message)]);
    } finally { send.disabled = false; input.focus(); }
  });
  dibujar();
  input.focus();
}
async function iasvAbrirTitulo(id, clase, dlg) {
  if (clase !== 'serie') await ensureTitles([id]);
  const it = state.byId.get(id);
  if (clase === 'serie' || state.showById.get(id)) { dlg.close(); location.hash = `#/series/${encodeURIComponent(id)}`; return; }
  if (it && it.kind === 'audio') { playItem(it, [it]); return; }
  if (it) { dlg.close(); if (partialHome) playRemoteVideo(it); else playItem(it); }
}
function iasvFichas(fichas, dlg) {
  if (!fichas.length) return el('span');
  return el('div', { class: 'iasv-fichas' }, ...fichas.map((f) => activate(el('div', { class: 'iasv-ficha', title: f.sub || '' },
    el('img', { src: `/art/${f.id}`, alt: '', loading: 'lazy', onerror: (e) => { e.target.style.visibility = 'hidden'; } }),
    el('div', {}, el('strong', {}, f.titulo), el('div', { class: 'card-sub' }, [{ pelicula: 'Película', serie: 'Serie', cancion: 'Canción' }[f.tipo], f.sub].filter(Boolean).join(' · ')))),
  () => iasvAbrirTitulo(f.id, f.tipo, dlg))));
}
async function iasvAccion(a, dlg) {
  if (a.tipo === 'musica') {
    await ensureTitles(a.ids || []);
    const songs = (a.ids || []).map((id) => state.byId.get(id)).filter((x) => x && x.kind === 'audio');
    if (songs.length) playItem(songs[0], songs);
  } else if (a.tipo === 'abrir') iasvAbrirTitulo(a.id, a.clase, dlg);
}

// ======================================================================
// Fotos familiares
// ======================================================================
// Enlace en Biblioteca (lo llama renderLibraryHome) cuando hay una biblioteca de fotos.
function iasvFotosLink(list) {
  if (state.publicMode) return;
  iasvFunciones().then((f) => {
    if (f && f.fotos && route().view === 'biblioteca' && !list.querySelector('[href="#/fotos"]')) {
      list.append(el('a', { class: 'lib-link', href: '#/fotos' }, el('span', { class: 'side-icon' }, '📷'), el('span', {}, 'Fotos'), el('span', { class: 'chev' }, '›')));
    }
  });
}

const MESES_LARGOS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'setiembre', 'octubre', 'noviembre', 'diciembre'];
const iasvFoto = { lista: [], q: '' };

function iasvMini(f, lista) {
  const n = el('div', { class: 'iasv-foto', title: new Date(f.fecha).toLocaleString('es-CR') },
    el('img', { src: `/foto/${f.id}/mini`, alt: '', loading: 'lazy' }),
    f.tipo === 'video' ? el('span', { class: 'iasv-foto-vid' }, `▶ ${f.duracion ? fmtTime(f.duracion) : ''}`) : null);
  return activate(n, () => iasvVerFoto(lista, lista.indexOf(f)));
}

function iasvVerFoto(lista, i) {
  const caja = el('div', { class: 'iasv-visor-caja' });
  const pie = el('div', { class: 'card-sub' });
  const prev = el('button', { title: 'Anterior' }, '‹');
  const next = el('button', { title: 'Siguiente' }, '›');
  const dlg = iasvDialog('iasv-visor', caja, el('div', { class: 'iasv-visor-pie' }, prev, pie, next, el('button', { onclick: () => dlg.close() }, 'Cerrar')));
  const mostrar = () => {
    const f = lista[i];
    caja.replaceChildren(f.tipo === 'video'
      ? el('video', { src: `/foto/${f.id}`, controls: true, autoplay: true, playsinline: true })
      : el('img', { src: `/foto/${f.id}`, alt: '' }));
    pie.textContent = [new Date(f.fecha).toLocaleDateString('es-CR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }), f.albumNombre].filter(Boolean).join(' · ');
    prev.disabled = i <= 0; next.disabled = i >= lista.length - 1;
  };
  prev.onclick = () => { if (i > 0) { i--; mostrar(); } };
  next.onclick = () => { if (i < lista.length - 1) { i++; mostrar(); } };
  dlg.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft') prev.onclick(); if (e.key === 'ArrowRight') next.onclick(); });
  mostrar();
}

// Fotos agrupadas por mes, con «Ver más» (pide las de antes).
function iasvLineaDeTiempo(box, url, { vacio } = {}) {
  const lista = [];
  const grupos = new Map();
  const mas = el('button', { hidden: true }, 'Ver más');
  const cuerpo = el('div');
  box.append(cuerpo, mas);
  const cargar = async (antes) => {
    mas.disabled = true;
    const r = await jget(`${url}${url.includes('?') ? '&' : '?'}limite=150${antes ? `&antes=${antes}` : ''}`);
    mas.disabled = false;
    if (!r) { cuerpo.append(el('p', { class: 'error' }, 'No se pudieron cargar las fotos.')); return; }
    if (!lista.length && !r.fotos.length) cuerpo.append(el('p', { class: 'card-sub' }, vacio || 'No hay fotos aquí.'));
    if (r.modo === 'ia' && !lista.length) cuerpo.append(el('p', { class: 'card-sub' }, 'Búsqueda con IA: las fotos que más se parecen a lo que escribió.'));
    for (const f of r.fotos) {
      lista.push(f);
      const d = new Date(f.fecha);
      const k = r.modo === 'ia' ? 'ia' : `${d.getFullYear()}-${d.getMonth()}`;
      if (!grupos.has(k)) {
        const grid = el('div', { class: 'iasv-fotos' });
        cuerpo.append(el('h3', { class: 'iasv-mes' }, k === 'ia' ? '' : `${MESES_LARGOS[d.getMonth()]} de ${d.getFullYear()}`), grid);
        grupos.set(k, grid);
      }
      grupos.get(k).append(iasvMini(f, lista));
    }
    mas.hidden = !r.mas || r.modo === 'ia';
    mas.onclick = () => cargar(lista[lista.length - 1].fecha);
  };
  cargar();
}

async function renderFotos(main) {
  const [, , sub, arg] = location.hash.split('/');
  const dato = arg && decodeURIComponent(arg);
  const e = await jget('/api/fotos/estado');
  if (route().view !== 'fotos') return;
  main.replaceChildren(el('h2', { class: 'page-title' }, 'Fotos'));
  if (!e || !e.hay) {
    main.append(el('p', { class: 'card-sub' }, state.me && state.me.isAdmin
      ? 'Todavía no hay fotos. En ⚙ Bibliotecas agregue una biblioteca de tipo «Fotos familiares» con la carpeta de las fotos y videos de la casa (JPG, PNG, HEIC o MP4).'
      : 'Todavía no hay fotos. Pídale al administrador que agregue la carpeta de las fotos de la casa.'));
    return;
  }
  const tabs = [['', 'Línea de tiempo'], ['albumes', 'Álbumes'], ['dia', 'Un día como hoy'], ...(e.ia ? [['personas', 'Personas']] : [])];
  main.append(el('div', { class: 'seasons' }, ...tabs.map(([k, l]) => el('button', { class: (sub || '') === k || (k === 'albumes' && sub === 'album') || (k === 'personas' && sub === 'persona') ? 'active' : '',
    onclick: () => { location.hash = k ? `#/fotos/${k}` : '#/fotos'; } }, l))));
  main.append(el('p', { class: 'card-sub' }, `${e.fotos} fotos y ${e.videos} videos.${e.ia ? '' : ' Busque por carpeta, mes o año (con el servicio de fotos con IA también se busca por lo que sale en la foto y por caras).'}`));

  if (!sub) {
    const q = el('input', { type: 'search', placeholder: e.ia ? 'Buscar: playa, cumpleaños, perro, 2019…' : 'Buscar por carpeta, mes o año…', value: iasvFoto.q });
    const res = el('div');
    const buscar = () => {
      iasvFoto.q = q.value.trim();
      res.replaceChildren();
      iasvLineaDeTiempo(res, iasvFoto.q ? `/api/fotos?q=${encodeURIComponent(iasvFoto.q)}` : '/api/fotos', { vacio: 'Nada coincide con la búsqueda.' });
    };
    let timer;
    q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(buscar, 450); });
    main.append(el('div', { class: 'iasv-buscar' }, q));
    const hoy = el('div');
    main.append(hoy, res);
    if (!iasvFoto.q) iasvDiaComoHoy(hoy, true);
    buscar();
  } else if (sub === 'albumes') {
    const r = await jget('/api/fotos/albumes');
    const grid = el('div', { class: 'grid square' });
    for (const a of (r && r.albumes) || []) {
      grid.append(activate(el('div', { class: 'card album-card' }, thumb(`/foto/${a.portada}/mini`, a.nombre),
        el('div', { class: 'card-title' }, a.nombre), el('div', { class: 'card-sub' }, `${a.n} · ${new Date(a.hasta).getFullYear()}`)),
      () => { location.hash = `#/fotos/album/${encodeURIComponent(a.id)}`; }));
    }
    main.append(grid);
  } else if (sub === 'album' && dato) {
    main.append(el('a', { class: 'back', href: '#/fotos/albumes' }, '← Álbumes'));
    iasvLineaDeTiempo(main, `/api/fotos?album=${encodeURIComponent(dato)}`);
  } else if (sub === 'dia') {
    iasvDiaComoHoy(main, false);
  } else if (sub === 'personas') {
    const r = await jget('/api/fotos/personas');
    const ps = (r && r.personas) || [];
    if (!ps.length) main.append(el('p', { class: 'card-sub' }, 'Todavía no se han agrupado caras. Se hace de noche, con el servicio de fotos con IA.'));
    const grid = el('div', { class: 'grid square' });
    for (const p of ps) {
      const nombre = el('div', { class: 'card-title' }, p.nombre || 'Sin nombre');
      grid.append(el('div', { class: 'card album-card' },
        activate(thumb(`/foto/${p.portada}/mini`, p.nombre || ''), () => { location.hash = `#/fotos/persona/${p.id}`; }), nombre,
        el('div', { class: 'card-sub' }, `${p.n} fotos `, el('button', { onclick: async () => {
          const n = prompt('¿Quién es?', p.nombre || '');
          if (n == null) return;
          try { const x = await jsend('PUT', `/api/fotos/personas/${p.id}`, { nombre: n }); nombre.textContent = x.nombre || 'Sin nombre'; } catch (err) { alert(err.message); }
        } }, 'Ponerle nombre'))));
    }
    main.append(grid);
  } else if (sub === 'persona' && dato) {
    main.append(el('a', { class: 'back', href: '#/fotos/personas' }, '← Personas'));
    iasvLineaDeTiempo(main, `/api/fotos?persona=${encodeURIComponent(dato)}`);
  }
}

async function iasvDiaComoHoy(box, corto) {
  const d = new Date();
  const r = await jget(`/api/fotos/dia?fecha=${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
  const grupos = (r && r.grupos) || [];
  if (!grupos.length) { if (!corto) box.append(el('p', { class: 'card-sub' }, 'No hay fotos de un día como hoy en años anteriores.')); return; }
  box.append(el('h2', { class: 'row-title' }, 'Un día como hoy'));
  for (const g of grupos) {
    const lista = corto ? g.fotos.slice(0, 12) : g.fotos;
    box.append(el('h3', { class: 'iasv-mes' }, `Hace ${g.hace === 1 ? 'un año' : `${g.hace} años`} (${g.anio})`),
      el('div', { class: 'iasv-fotos' + (corto ? ' fila' : '') }, ...lista.map((f) => iasvMini(f, lista))));
  }
}

// ======================================================================
// Administrador: ⚙ Bibliotecas → Extras con IA
// ======================================================================
const TRABAJO_AHORA = 'Hacerlo ya (sin esperar la noche)';

async function renderIaServicios(main) {
  const d = await jget('/api/admin/servicios-ia');
  if (route().view !== 'ia-servicios') return;
  main.replaceChildren(el('a', { class: 'back', href: '#/bibliotecas' }, '← Bibliotecas'), el('h2', { class: 'page-title' }, 'Extras con inteligencia artificial'));
  if (!d) { main.append(el('p', { class: 'error' }, 'No se pudo leer la configuración.')); return; }
  const a = d.ajustes;
  main.append(el('p', { class: 'card-sub' },
    'Todo esto es opcional y TicoVibes funciona igual sin nada de esto. Lo pesado (traducir, capítulos, caras, fotos y mejorar imagen) ',
    'se hace de noche, de uno en uno, y se pausa si alguien está viendo algo. Para instalar lo necesario en esta PC: ',
    el('code', {}, 'scripts\\windows\\instalar-ia.ps1'), ' (Ollama, la voz Piper y Real-ESRGAN).'));

  const msg = el('p', { class: 'card-sub', role: 'status' });
  const guardar = async (cambios) => {
    try { await jsend('PUT', '/api/admin/servicios-ia', cambios); msg.textContent = 'Listo, guardado.'; renderIaServicios(main); iasvFunciones(true); } catch (e) { msg.textContent = `⚠ ${e.message}`; }
  };
  const probar = async (que, out) => {
    out.textContent = 'Probando…';
    try {
      const r = await jsend('POST', '/api/admin/servicios-ia/probar', { que });
      out.textContent = r.ok ? `✓ Funciona${r.respuesta ? `: «${r.respuesta}» (${Math.round(r.ms / 100) / 10} s)` : r.bytes ? ` (${Math.round(r.bytes / 1024)} KB de audio)` : r.sujetos != null ? ` (${r.sujetos} personas registradas)` : r.dimensiones ? '' : ''}` : `⚠ ${r.error || 'No respondió'}`;
    } catch (e) { out.textContent = `⚠ ${e.message}`; }
  };
  const campo = (label, input, ayuda) => el('label', { class: 'iasv-campo' }, el('span', {}, label), input, ayuda ? el('small', { class: 'card-sub' }, ayuda) : null);
  const texto = (v, ph) => el('input', { type: 'text', value: v || '', placeholder: ph || '' });
  const clave = (tiene) => el('input', { type: 'password', placeholder: tiene ? '•••••• (guardada; escriba otra para cambiarla)' : 'Sin clave' });
  const numero = (v, min, max, step = 1) => el('input', { type: 'number', value: v, min, max, step });
  const opciones = (v, ops) => el('select', {}, ...ops.map(([k, l]) => el('option', { value: k, selected: String(v) === String(k) }, l)));
  const seccion = (titulo, ...hijos) => el('div', { class: 'form iasv-form' }, el('h3', {}, titulo), ...hijos);

  // Estado de cada función.
  const est = el('div', { class: 'ctl-list' });
  for (const [k, e] of Object.entries(d.estado)) {
    const chk = el('input', { type: 'checkbox', checked: e.activa });
    chk.addEventListener('change', () => guardar({ funciones: { [k]: chk.checked } }));
    est.append(el('div', { class: 'ctl-row' }, el('label', { class: 'ctl-check' }, chk, ' ', el('strong', {}, e.nombre)),
      el('span', { class: 'card-sub' }, !e.activa ? 'Apagada' : e.listo ? '✓ Lista' : `⚠ ${e.falta}`)));
  }
  main.append(el('h2', { class: 'row-title' }, 'Funciones'), est, msg);

  // Proveedor de IA.
  const pUrl = texto(a.proveedor.heredado ? '' : a.proveedor.url, 'http://localhost:11434 (Ollama en esta PC)');
  const pClave = clave(a.proveedor.tieneClave && !a.proveedor.heredado);
  const pModelo = texto(a.proveedor.heredado ? '' : a.proveedor.modelo, 'llama3.2:3b');
  const pOut = el('span', { class: 'card-sub' });
  main.append(seccion('Proveedor de IA (escribe los textos)',
    el('p', { class: 'card-sub' }, 'Cualquier servicio compatible con la API de OpenAI: Ollama en esta PC (gratis, sin internet) u otro. ',
      a.proveedor.heredado ? `Ahora se usa el mismo de «Inteligencia artificial» (${a.proveedor.url} · ${a.proveedor.modelo}). Llene esto solo si quiere otro.` : ''),
    campo('Dirección', pUrl), campo('Clave', pClave, 'Ollama no necesita clave.'), campo('Modelo', pModelo, 'En un mini PC sin tarjeta de video conviene un modelo pequeño: llama3.2:3b o qwen2.5:3b.'),
    el('div', { class: 'toolbar' },
      el('button', { class: 'primary', onclick: () => guardar({ proveedor: { url: pUrl.value, modelo: pModelo.value, ...(pClave.value ? { clave: pClave.value } : {}) } }) }, 'Guardar'),
      el('button', { onclick: () => probar('proveedor', pOut) }, 'Probar'),
      a.proveedor.tieneClave && !a.proveedor.heredado ? el('button', { onclick: () => guardar({ proveedor: { clave: null } }) }, 'Borrar clave') : null),
    pOut));

  // Voz del locutor.
  const vTipo = opciones(a.voz.tipo, [['', 'Sin voz'], ['api', 'Servicio compatible con OpenAI (/audio/speech)'], ['piper', 'Piper en esta PC']]);
  const vUrl = texto(a.voz.url, 'http://localhost:8880 (por ejemplo Kokoro u OpenedAI Speech)');
  const vClave = clave(a.voz.tieneClave);
  const vModelo = texto(a.voz.modelo, 'tts-1');
  const vVoz = texto(a.voz.voz, 'alloy');
  const vOut = el('span', { class: 'card-sub' });
  main.append(seccion('Voz del locutor',
    el('p', { class: 'card-sub' }, d.programas.piper
      ? `✓ Piper está instalado${d.programas.piperModelo ? ` (voz ${d.programas.piperModelo})` : ''}.`
      : 'Piper no está instalado. Con scripts\\windows\\instalar-ia.ps1 queda en data\\bin\\piper con una voz en español.'),
    campo('Motor', vTipo), campo('Dirección (solo servicio)', vUrl), campo('Clave', vClave), campo('Modelo', vModelo), campo('Voz', vVoz),
    el('div', { class: 'toolbar' },
      el('button', { class: 'primary', onclick: () => guardar({ voz: { tipo: vTipo.value, url: vUrl.value, modelo: vModelo.value, voz: vVoz.value, ...(vClave.value ? { clave: vClave.value } : {}) } }) }, 'Guardar'),
      el('button', { onclick: () => probar('voz', vOut) }, 'Probar')),
    vOut));

  // Reconocimiento de caras.
  const cUrl = texto(a.caras.url, 'http://localhost:8000 (CompreFace)');
  const cClave = clave(a.caras.tieneClave);
  const cCada = numero(a.caras.cadaSegundos, 5, 120);
  const cParecido = numero(a.caras.parecido, 0.5, 0.99, 0.01);
  const cOut = el('span', { class: 'card-sub' });
  main.append(seccion('Quién aparece en pantalla (caras)',
    el('p', { class: 'card-sub' }, 'Necesita un servicio de reconocimiento de caras compatible con CompreFace (se instala con Docker) y la clave de TMDB para las fotos del reparto. ',
      d.tmdb ? '✓ TMDB está configurado.' : '⚠ Falta la clave de TMDB en Datos de internet.'),
    campo('Dirección', cUrl), campo('Clave de API (servicio de reconocimiento)', cClave),
    campo('Revisar un cuadro cada (segundos)', cCada), campo('Parecido mínimo (0.5 a 0.99)', cParecido),
    el('div', { class: 'toolbar' },
      el('button', { class: 'primary', onclick: () => guardar({ caras: { url: cUrl.value, cadaSegundos: Number(cCada.value), parecido: Number(cParecido.value), ...(cClave.value ? { clave: cClave.value } : {}) } }) }, 'Guardar'),
      el('button', { onclick: () => probar('caras', cOut) }, 'Probar')),
    cOut));

  // Fotos.
  const fUrl = texto(a.fotosMl.url, 'http://localhost:3003 (immich-machine-learning)');
  const fClip = texto(a.fotosMl.clip, 'ViT-B-32__openai');
  const fRostros = texto(a.fotosMl.rostros, 'buffalo_l');
  const fOut = el('span', { class: 'card-sub' });
  main.append(seccion('Fotos: búsqueda por texto y caras',
    el('p', { class: 'card-sub' }, `${d.fotos.total} fotos y videos${d.fotos.ia ? ` · ${d.fotos.indexadas} revisadas con IA · ${d.fotos.personas} personas` : ''}. `,
      'Sin servicio se busca por fecha y carpeta. Con el servidor de aprendizaje de Immich también se busca por lo que sale y por caras.'),
    campo('Dirección', fUrl), campo('Modelo de búsqueda (CLIP)', fClip), campo('Modelo de caras', fRostros),
    el('div', { class: 'toolbar' },
      el('button', { class: 'primary', onclick: () => guardar({ fotosMl: { url: fUrl.value, clip: fClip.value, rostros: fRostros.value } }) }, 'Guardar'),
      el('button', { onclick: () => probar('fotos', fOut) }, 'Probar')),
    fOut));

  // Escalador, traductor y horario.
  const eModo = opciones(a.escalador.modo, [['auto', 'Automático (Real-ESRGAN si está, si no ffmpeg)'], ['realesrgan', 'Real-ESRGAN (usa la gráfica Intel)'], ['ffmpeg', 'ffmpeg (limpieza + escalado clásico)']]);
  const eModelo = opciones(a.escalador.modelo, [['realesr-animevideov3', 'realesr-animevideov3 (rápido)'], ['realesrgan-x4plus', 'realesrgan-x4plus (más lento)']]);
  const eAlto = opciones(a.escalador.alto, [[720, '720p'], [1080, '1080p'], [1440, '1440p']]);
  const tMotor = opciones(a.traductor, [['auto', 'Automático (IA y, si no hay, DeepL)'], ['ia', 'Proveedor de IA'], ['deepl', `DeepL${d.deepl ? '' : ' (no configurado)'}`]]);
  const horas = [...Array(24).keys()].map((h) => [h, fmtHora(h)]);
  const nDesde = opciones(a.noche.desde, horas);
  const nHasta = opciones(a.noche.hasta, horas);
  main.append(seccion('Mejorar imagen, traducir y horario',
    el('p', { class: 'card-sub' }, d.programas.realesrgan ? '✓ Real-ESRGAN está instalado.' : 'Real-ESRGAN no está instalado: se usa ffmpeg (nlmeans + lanczos).'),
    campo('Escalador', eModo), campo('Modelo de Real-ESRGAN', eModelo), campo('Altura final', eAlto),
    campo('Traducir subtítulos con', tMotor),
    campo('Trabajos pesados desde', nDesde), campo('hasta', nHasta, 'Si pone la misma hora en los dos, se hacen a cualquier hora.'),
    el('div', { class: 'toolbar' }, el('button', { class: 'primary', onclick: () => guardar({
      escalador: { modo: eModo.value, modelo: eModelo.value, alto: Number(eAlto.value) }, traductor: tMotor.value,
      noche: { desde: Number(nDesde.value), hasta: Number(nHasta.value) } }) }, 'Guardar'))));

  // Trabajos de noche.
  const tbody = el('div', { class: 'ctl-list' });
  for (const t of d.trabajos) {
    tbody.append(el('div', { class: 'ctl-row' },
      el('div', {}, el('strong', {}, t.name), el('div', { class: 'card-sub' }, [
        !t.listo ? 'No está lista (vea arriba lo que falta)' : t.current ? `Haciendo: ${t.current}` : t.pending ? `${t.pending} pendientes` : 'Al día',
        t.done ? `${t.done} hechos` : '', t.error ? `⚠ ${t.error}` : '', t.ahora ? 'sin esperar la noche' : ''].filter(Boolean).join(' · '))),
      t.listo && t.pending && !t.ahora ? el('button', { onclick: async () => {
        try { await jsend('POST', '/api/admin/servicios-ia/ahora', { trabajo: t.key }); renderIaServicios(main); } catch (e) { alert(e.message); }
      } }, TRABAJO_AHORA) : null));
  }
  main.append(el('h2', { class: 'row-title' }, 'Trabajos de noche'),
    el('p', { class: 'card-sub' }, d.deNoche ? 'Ahora es horario de trabajos pesados.' : 'Ahora no es horario de trabajos pesados: esperan a la noche.'), tbody);

  // Versiones mejoradas.
  const mej = el('div');
  main.append(el('h2', { class: 'row-title' }, 'Versiones mejoradas'),
    el('p', { class: 'card-sub' }, 'Para videos viejos en SD o 720p: se limpia el ruido y se agranda la imagen. No se inventa nada nuevo. Queda como la calidad «Mejorada» al ver el video.'), mej);
  iasvMejoradas(mej);

  // Crear con IA los pósters y portadas que faltan (servicio de internet: esta PC no tiene gráfica para eso).
  const a2 = a.imagenes || {};
  const iUrl = texto(a2.url, 'https://api.openai.com');
  const iClave = clave(a2.tieneClave);
  const iModelo = texto(a2.modelo, 'gpt-image-1');
  const iTam = opciones(a2.tamano || '1024x1536', [['1024x1536', 'Vertical (póster)'], ['1024x1024', 'Cuadrado'], ['1536x1024', 'Horizontal']]);
  main.append(seccion('Crear pósters y portadas con IA',
    el('p', { class: 'card-sub' }, 'Solo para lo que no tiene imagen ni en la carpeta ni en internet: nunca reemplaza un póster que ya existe. ',
      'Usa un servicio compatible con OpenAI (/v1/images/generations). Cada imagen cuesta lo que cobre ese servicio. Video con IA no se crea.'),
    campo('Dirección', iUrl), campo('Clave', iClave), campo('Modelo', iModelo), campo('Forma del póster', iTam),
    el('div', { class: 'toolbar' }, el('button', { class: 'primary', onclick: () => guardar({ imagenes: { url: iUrl.value, modelo: iModelo.value, tamano: iTam.value, ...(iClave.value ? { clave: iClave.value } : {}) } }) }, 'Guardar'))));
  const imgs = el('div');
  main.append(el('h2', { class: 'row-title' }, 'Títulos sin imagen'), imgs);
  iasvImagenes(imgs);
}

async function iasvImagenes(box) {
  const r = await jget('/api/admin/servicios-ia/imagenes');
  if (!r) return;
  const TIPO = { pelicula: 'Película', serie: 'Serie', album: 'Álbum' };
  const filtro = el('input', { type: 'search', class: 'iasv-filtro', placeholder: 'Filtrar títulos sin imagen…' });
  const list = el('div', { class: 'ctl-list' });
  const crear = async (t, btn, out) => {
    btn.disabled = true; out.textContent = 'Creando… (puede tardar un minuto)';
    try { await jsend('POST', '/api/admin/servicios-ia/imagenes', { id: t.id }); t.hecha = true; dibujar(); }
    catch (e) { out.textContent = `⚠ ${e.message}`; btn.disabled = false; }
  };
  const dibujar = () => {
    const q = filtro.value;
    list.replaceChildren(...r.titulos.filter((t) => matches(q, `${t.titulo} ${t.artista || ''}`)).slice(0, 60).map((t) => {
      const out = el('span', { class: 'card-sub' });
      const btn = el('button', { onclick: () => crear(t, btn, out), disabled: !r.lista }, t.hecha ? 'Crear otra' : 'Crear con IA');
      return el('div', { class: 'ctl-row' },
        t.hecha ? el('img', { src: `/art/${t.id}?v=${Date.now()}`, alt: '', style: 'width:48px;height:48px;object-fit:cover;border-radius:4px' }) : null,
        el('div', {}, el('strong', {}, t.titulo), el('div', { class: 'card-sub' }, [TIPO[t.tipo], t.artista, t.year].filter(Boolean).join(' · ')), out),
        btn,
        t.hecha ? el('button', { onclick: async () => { await jsend('DELETE', `/api/admin/servicios-ia/imagenes/${t.id}`).catch(() => {}); t.hecha = false; dibujar(); } }, 'Quitar') : null);
    }));
  };
  filtro.addEventListener('input', dibujar);
  box.replaceChildren(
    r.lista ? el('p', { class: 'card-sub' }, `${r.titulos.length} títulos sin imagen.`) : el('p', { class: 'card-sub' }, 'Primero ponga arriba el servicio de imágenes y toque Guardar.'),
    r.titulos.length ? filtro : el('p', { class: 'card-sub' }, 'Todo tiene imagen.'), list);
  dibujar();
}

async function iasvMejoradas(box) {
  const r = await jget('/api/admin/servicios-ia/mejorar');
  if (!r) return;
  const pedir = async (ids) => { try { await jsend('POST', '/api/admin/servicios-ia/mejorar', { ids }); iasvMejoradas(box); } catch (e) { alert(e.message); } };
  const ESTADO = { pendiente: 'En fila', haciendo: 'Haciéndose', lista: '✓ Lista', error: '⚠ Falló' };
  const filtro = el('input', { type: 'search', class: 'iasv-filtro', placeholder: 'Filtrar videos de baja resolución…' });
  const cands = el('div', { class: 'ctl-list' });
  const dibujarCands = () => {
    const q = filtro.value;
    cands.replaceChildren(...r.candidatos.filter((c) => matches(q, c.titulo)).slice(0, 60).map((c) => el('div', { class: 'ctl-row' },
      el('div', {}, c.titulo, el('span', { class: 'card-sub' }, c.alto ? ` · ${c.alto}p` : '')),
      el('button', { onclick: () => pedir([c.id]) }, 'Preparar mejorada'))));
  };
  filtro.addEventListener('input', dibujarCands);
  box.replaceChildren(
    r.pedidas.length ? el('div', { class: 'ctl-list' }, ...r.pedidas.map((j) => el('div', { class: 'ctl-row' },
      el('div', {}, el('strong', {}, j.titulo), el('div', { class: 'card-sub' }, [ESTADO[j.estado] || j.estado,
        j.estado === 'haciendo' && j.total ? `${Math.round((j.hechos / j.total) * 100)} %` : '', j.motor, j.bytes ? fmtBytes(j.bytes) : '', j.error].filter(Boolean).join(' · '))),
      el('button', { onclick: async () => {
        if (!confirm(`¿Quitar la versión mejorada de «${j.titulo}»?`)) return;
        await jsend('DELETE', `/api/admin/servicios-ia/mejorar/${j.id}`).catch(() => {}); iasvMejoradas(box);
      } }, 'Quitar')))) : el('p', { class: 'card-sub' }, 'Todavía no ha pedido ninguna.'),
    el('h3', {}, `Videos de baja resolución (${r.candidatos.length})`),
    r.candidatos.length ? filtro : el('p', { class: 'card-sub' }, 'No hay videos en SD o 720p.'),
    cands);
  dibujarCands();
}
