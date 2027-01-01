// Música, más cosas (se carga después de app.js y remote.js y usa sus funciones: state, audio, playItem, el, $…):
//  - Mis aparatos (como Spotify Connect): ver y controlar lo que suena en otro aparato y pasar la música.
//  - Grupos de varios cuartos: varios aparatos con la misma canción a la vez, sincronizados con la hora del server.
//  - Adivina la canción (#/adivina).
//  - Last.fm y ListenBrainz (en Mi perfil).
//  - Ecualizador guardado por salida de audio (audífonos, parlante…).
//  - Letra con cada palabra resaltada.
'use strict';

const xtra = {
  devices: [], groups: [], group: null, applying: 0, offset: 0, rtt: Infinity, clockAt: 0, delayMs: 0,
  lastQueue: [], reportTimer: null, pollTimer: null, syncTimer: null, startTimer: null,
};
const xjson = (method, url, body) => fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  .then(async (r) => { const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || `Error ${r.status}`); return d; });
const xtoast = (text) => { const s = $('#status'); if (s) { s.textContent = text; setTimeout(() => { if (s.textContent === text) s.textContent = ''; }, 6000); } };

// ======================= Mis aparatos =======================
function apMe() { return window.ticoAparato; }
function apSnapshot() {
  const it = state.current;
  if (!it || it.kind !== 'audio') return { playing: false, volume: Number(localStorage.getItem('volume') || 1) };
  const songs = state.queue.filter((x) => x.kind === 'audio');
  const i = Math.max(0, songs.findIndex((x) => x.id === it.id));
  const from = Math.max(0, i - 20);
  const queue = songs.slice(from, i + 100).map((x) => x.id);
  xtra.lastQueue = queue;
  return { id: it.id, title: it.title, artist: it.artist || it.albumArtist || '', position: audio.currentTime || 0,
    duration: isFinite(audio.duration) ? audio.duration : (it.duration || null), playing: !audio.paused,
    volume: Number(localStorage.getItem('volume') || 1), queue, index: i - from, group: xtra.group ? xtra.group.id : null };
}
async function apReport() {
  if (!state.me || !apMe()) return;
  const r = await xjson('POST', '/api/aparatos/estado', { id: apMe().id, name: apMe().name(), kind: apMe().kind, state: apSnapshot() }).catch(() => null);
  if (!r) return;
  xtra.delayMs = r.delayMs || 0;
  for (const o of r.orders || []) apMe().handle(o);
}
function apReportSoon() { clearTimeout(xtra.reportTimer); xtra.reportTimer = setTimeout(apLoop, 400); }
function apLoop() {
  clearTimeout(xtra.reportTimer);
  apReport().finally(() => { xtra.reportTimer = setTimeout(apLoop, audio && !audio.paused ? 5000 : 15000); });
}
for (const ev of ['play', 'pause', 'seeked', 'ended']) onAudio(ev, apReportSoon);

// Órdenes que no son de Siri/Alexa (remote.js ya hizo play, pausa, siguiente…).
window.addEventListener('ticovibes:remote', (e) => {
  const m = e.detail || {};
  const cur = state.current && state.current.kind === 'audio';
  if (m.action === 'seek' && cur) audio.currentTime = m.t || 0;
  else if (m.action === 'volume') { localStorage.setItem('volume', String(m.v)); $('#m-vol').value = m.v; applyVolume(); }
  else if (m.action === 'jump') { const it = state.byId.get(xtra.lastQueue[m.index]); if (it) playItem(it); }
  else if (m.action === 'add') {
    const items = (m.ids || []).map((id) => state.byId.get(id)).filter((x) => x && x.kind === 'audio');
    if (!items.length) return;
    if (!cur) playItem(items[0], items);
    else if (m.next) { const i = state.queue.indexOf(state.current); state.queue.splice(i + 1, 0, ...items); } else state.queue.push(...items);
    peek = null;
  } else if (m.action === 'stop' && m.transfer) xtoast(`La música pasó a ${m.to}.`);
  else if (m.action === 'play' && m.transfer) { xtoast(`Sigue aquí lo que sonaba en ${m.from}.`); if (m.volume != null) { localStorage.setItem('volume', String(m.volume)); $('#m-vol').value = m.volume; applyVolume(); } }
  else if (m.action === 'grupo') grupoApply(m.group, m.left);
  apReportSoon();
});

async function apRefresh() {
  if (!state.me || !apMe()) return null;
  const r = await xjson('GET', `/api/aparatos?yo=${encodeURIComponent(apMe().id)}`).catch(() => null);
  if (!r) return null;
  xtra.devices = r.devices || [];
  xtra.groups = r.groups || [];
  apPaintBar();
  return r;
}
function apPollLoop() {
  clearTimeout(xtra.pollTimer);
  const go = document.hidden ? Promise.resolve() : apRefresh();
  go.finally(() => { xtra.pollTimer = setTimeout(apPollLoop, 10000); });
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) apPollLoop(); });

const kindIcon = (k) => ({ iphone: '📱', android: '📱', tv: '📺', computadora: '💻', reloj: '⌚' }[k] || '🖥');
const fmtPos = (s) => (s && s.duration ? `${fmtTime(s.position)} / ${fmtTime(s.duration)}` : fmtTime((s && s.position) || 0));
function apOrder(dev, body) { return xjson('POST', `/api/aparatos/${encodeURIComponent(dev.id)}/orden`, { ...body, from: apMe().name() }).then(apRefresh).catch((e) => xtoast(e.message)); }

// «Sonando en …»: si aquí no suena nada y en otro aparato sí.
function apPaintBar() {
  let bar = $('#ap-bar');
  const hereAudio = state.current && state.current.kind === 'audio' && !audio.paused;
  const other = xtra.devices.find((d) => !d.me && d.state && d.state.id && d.state.playing);
  if (!other || hereAudio || xtra.group) { if (bar) bar.hidden = true; return; }
  if (!bar) { bar = el('div', { id: 'ap-bar', role: 'status' }); document.body.append(bar); }
  bar.hidden = false;
  const s = other.state;
  bar.replaceChildren(
    el('span', { class: 'ap-bar-icon' }, kindIcon(other.kind)),
    el('div', { class: 'ap-bar-text' }, el('strong', {}, `Sonando en ${other.name}`), el('span', {}, `${s.title}${s.artist ? ` — ${s.artist}` : ''}`)),
    el('button', { class: 'icon', title: 'Anterior', onclick: () => apOrder(other, { action: 'previous' }) }, '⏮'),
    el('button', { class: 'icon', title: s.playing ? 'Pausa' : 'Seguir', onclick: () => apOrder(other, { action: s.playing ? 'pause' : 'resume' }) }, s.playing ? '⏸' : '▶'),
    el('button', { class: 'icon', title: 'Siguiente', onclick: () => apOrder(other, { action: 'next' }) }, '⏭'),
    el('button', { title: 'Traer la música a este aparato', onclick: () => apTransfer(other.id, apMe().id) }, 'Pasar aquí'),
    el('button', { class: 'icon', title: 'Mis aparatos', onclick: openAparatos }, '🔊'));
}
function apTransfer(from, to) {
  return xjson('POST', '/api/aparatos/pasar', { from, to }).then((r) => { xtoast(`La música pasó de ${r.from} a ${r.to}.`); setTimeout(apRefresh, 1500); }).catch((e) => xtoast(e.message));
}

async function openAparatos() {
  const dlg = el('dialog', { class: 'radio-dialog ap-dialog' });
  const close = () => { clearInterval(tick); dlg.close(); dlg.remove(); };
  const body = el('div', {});
  const paint = async () => {
    await apRefresh();
    await ensureTitles([...xtra.devices.flatMap((d) => (!d.me && d.state && d.state.queue) || []), ...xtra.groups.map((g) => g.current)]);
    const me = apMe();
    const list = el('div', { class: 'ap-list' });
    for (const d of xtra.devices) {
      const s = d.state;
      const row = el('div', { class: 'ap-dev' + (d.me ? ' me' : '') },
        el('div', { class: 'ap-dev-head' }, el('span', { class: 'ap-icon' }, kindIcon(d.kind)), el('strong', {}, d.name), d.me ? el('span', { class: 'card-sub' }, ' · este aparato') : null),
        el('div', { class: 'card-sub' }, s && s.id ? `${s.playing ? '▶' : '⏸'} ${s.title}${s.artist ? ` — ${s.artist}` : ''} · ${fmtPos(s)}` : 'No está sonando música'));
      if (!d.me && s && s.id) {
        const vol = el('input', { type: 'range', min: 0, max: 1, step: 0.05, value: s.volume == null ? 1 : s.volume, 'aria-label': `Volumen de ${d.name}`,
          onchange: (e) => apOrder(d, { action: 'volume', v: Number(e.target.value) }) });
        const queueBox = el('div', { class: 'ap-queue', hidden: true });
        row.append(el('div', { class: 'toolbar' },
          el('button', { onclick: () => apOrder(d, { action: 'previous' }).then(paint) }, '⏮'),
          el('button', { onclick: () => apOrder(d, { action: s.playing ? 'pause' : 'resume' }).then(paint) }, s.playing ? '⏸ Pausa' : '▶ Seguir'),
          el('button', { onclick: () => apOrder(d, { action: 'next' }).then(paint) }, '⏭'),
          el('label', { class: 'ap-vol' }, '🔈', vol),
          el('button', { onclick: () => { queueBox.hidden = !queueBox.hidden; } }, 'Fila'),
          el('button', { onclick: () => apTransfer(d.id, me.id).then(paint) }, 'Pasar aquí'),
          state.current && state.current.kind === 'audio' ? el('button', { title: 'Agregar lo que suena aquí a su fila', onclick: () => apOrder(d, { action: 'add', ids: [state.current.id], next: true }) }, '+ Lo de aquí') : null),
        queueBox);
        (s.queue || []).forEach((id, i) => {
          const it = state.byId.get(id);
          if (!it) return;
          queueBox.append(el('button', { class: 'ap-q' + (i === s.index ? ' on' : ''), onclick: () => apOrder(d, { action: 'jump', index: i }).then(paint) },
            `${i === s.index ? '▶ ' : ''}${it.title}${it.artist ? ` — ${it.artist}` : ''}`));
        });
      }
      if (d.me && state.current && state.current.kind === 'audio') {
        const others = xtra.devices.filter((x) => !x.me);
        if (others.length) {
          const pick = el('select', { 'aria-label': 'Pasar a' }, ...others.map((x) => el('option', { value: x.id }, x.name)));
          row.append(el('div', { class: 'toolbar' }, el('span', { class: 'card-sub' }, 'Pasar la música a'), pick, el('button', { class: 'primary', onclick: () => apTransfer(me.id, pick.value).then(paint) }, 'Pasar')));
        }
      }
      list.append(row);
    }
    if (xtra.devices.length < 2) list.append(el('p', { class: 'card-sub' }, 'Abre TicoVibes en otro aparato (celular, compu o tele) con tu mismo usuario y aparecerá aquí.'));

    // Este aparato: nombre y retraso (para parlantes Bluetooth en un grupo).
    const name = el('input', { value: me.name(), maxlength: 40, 'aria-label': 'Nombre de este aparato' });
    const myDelay = (xtra.devices.find((x) => x.me) || {}).delayMs || 0;
    const delayLabel = el('span', {}, `${myDelay} ms`);
    const delay = el('input', { type: 'range', min: -500, max: 1000, step: 10, value: myDelay, 'aria-label': 'Retraso de este aparato',
      oninput: (e) => { delayLabel.textContent = `${e.target.value} ms`; },
      onchange: (e) => xjson('PUT', `/api/aparatos/${encodeURIComponent(me.id)}/retraso`, { ms: Number(e.target.value) }).then((r) => { xtra.delayMs = r.delayMs; }).catch((er) => xtoast(er.message)) });
    const mine = el('section', { class: 'ap-mine' }, el('h3', {}, 'Este aparato'),
      el('div', { class: 'toolbar' }, name, el('button', { onclick: () => {
        if (localStorage.getItem('ticovibes.dispositivo')) localStorage.setItem('ticovibes.dispositivo', name.value.trim().slice(0, 40));
        localStorage.setItem('ticovibes.aparatoNombre', name.value.trim().slice(0, 40)); me.reconnect(); apReport().then(paint);
      } }, 'Guardar nombre')),
      el('label', { class: 'sound-row' }, el('strong', {}, 'Retraso'), delay, delayLabel),
      el('p', { class: 'card-sub' }, 'Para los grupos de varios cuartos: si este aparato suena atrasado (por ejemplo con un parlante Bluetooth), súbale el retraso hasta que suene igual que los demás.'));

    body.replaceChildren(el('h3', {}, 'Mis aparatos'), list, grupoSection(paint), mine);
  };
  const tick = setInterval(() => { if (!dlg.contains(document.activeElement) || document.activeElement === dlg) paint(); }, 5000);
  dlg.append(body, el('div', { class: 'dialog-actions' }, el('button', { class: 'secondary', onclick: close }, 'Cerrar')));
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  document.body.append(dlg);
  dlg.showModal();
  paint();
}

// ======================= Grupos de varios cuartos =======================
window.ticoEnGrupo = () => !!(xtra.group && xtra.group.playing != null && (xtra.group.members || []).some((m) => m.id === apMe().id));

function grupoSection(repaint) {
  const box = el('section', { class: 'ap-groups' }, el('h3', {}, 'Grupos (varios cuartos)'),
    el('p', { class: 'card-sub' }, 'Los aparatos de un grupo suenan la misma canción al mismo tiempo, como un solo equipo de sonido en toda la casa.'));
  for (const g of xtra.groups) {
    const names = g.members.map((m) => `${m.name}${m.online ? '' : ' (desconectado)'}`).join(', ');
    const cur = g.current && state.byId.get(g.current);
    const cmd = (body) => xjson('POST', `/api/grupos/${g.id}/orden`, body).then(repaint).catch((e) => xtoast(e.message));
    const songs = state.queue.filter((x) => x.kind === 'audio');
    box.append(el('div', { class: 'ap-dev' },
      el('div', { class: 'ap-dev-head' }, el('span', { class: 'ap-icon' }, '🏠'), el('strong', {}, g.name)),
      el('div', { class: 'card-sub' }, names),
      el('div', { class: 'card-sub' }, cur ? `${g.playing ? '▶' : '⏸'} ${cur.title}${cur.artist ? ` — ${cur.artist}` : ''}` : 'Sin música'),
      el('div', { class: 'toolbar' },
        state.current && state.current.kind === 'audio' ? el('button', { class: 'primary', onclick: () => cmd({ action: 'load', queue: songs.map((x) => x.id), index: Math.max(0, songs.indexOf(state.current)), t: audio.currentTime || 0 }) }, 'Poner aquí lo que suena') : null,
        g.current ? el('button', { onclick: () => cmd({ action: 'previous' }) }, '⏮') : null,
        g.current ? el('button', { onclick: () => cmd({ action: g.playing ? 'pause' : 'resume' }) }, g.playing ? '⏸ Pausa' : '▶ Seguir') : null,
        g.current ? el('button', { onclick: () => cmd({ action: 'next' }) }, '⏭') : null,
        el('button', { onclick: () => { if (confirm(`¿Borrar el grupo «${g.name}»?`)) xjson('DELETE', `/api/grupos/${g.id}`).then(repaint).catch((e) => xtoast(e.message)); } }, 'Borrar'))));
  }
  if (xtra.devices.length >= 2) {
    const checks = xtra.devices.map((d) => el('label', { class: 'check' }, el('input', { type: 'checkbox', value: d.id, checked: true }), ` ${d.name}`));
    const name = el('input', { placeholder: 'Nombre del grupo (ej. Toda la casa)', maxlength: 40 });
    box.append(el('div', { class: 'ap-new' }, name, el('div', {}, ...checks),
      el('button', { onclick: () => {
        const members = checks.map((c) => c.querySelector('input')).filter((i) => i.checked).map((i) => i.value);
        xjson('POST', '/api/grupos', { name: name.value, members }).then(repaint).catch((e) => xtoast(e.message));
      } }, 'Crear grupo')));
  }
  return box;
}

// Reloj: la diferencia con el reloj del server, midiendo la ida y vuelta (se queda la medida más rápida).
const localNow = () => performance.timeOrigin + performance.now();
const serverNow = () => localNow() + xtra.offset;
async function syncClock(samples = 6) {
  let best = Infinity; let off = xtra.offset;
  for (let i = 0; i < samples; i++) {
    const a = localNow();
    const r = await fetch('/api/hora', { cache: 'no-store' }).then((x) => x.json()).catch(() => null);
    const b = localNow();
    if (r && b - a < best) { best = b - a; off = r.t - (a + b) / 2; }
  }
  if (best < Infinity) { xtra.offset = off; xtra.rtt = best; xtra.clockAt = Date.now(); }
}
// Dónde debería ir la canción ahora (con el retraso de este aparato: si suena atrasado, se adelanta).
function grupoTarget(g) {
  if (!g.playing) return g.anchor.pos;
  return g.anchor.pos + (serverNow() - g.anchor.at) / 1000 + (xtra.delayMs || 0) / 1000;
}
async function grupoApply(g, left) {
  const me = apMe();
  if (!g || !(g.members || []).some((m) => m.id === me.id)) {
    if (xtra.group && (!g || left === xtra.group.id || xtra.group.id === (g && g.id))) { xtra.group = null; for (const a of audioEls) a.playbackRate = 1; clearInterval(xtra.syncTimer); }
    return;
  }
  xtra.group = g;
  const mine = g.members.find((m) => m.id === me.id);
  if (mine) xtra.delayMs = mine.delayMs || 0;
  if (Date.now() - xtra.clockAt > 60000) await syncClock();
  await ensureTitles([g.current, ...(g.queue || [])]);
  if (xtra.group !== g) return; // llegó otra orden mientras tanto
  const item = g.current && state.byId.get(g.current);
  if (!item) return;
  xtra.applying++;
  try {
    if (!state.current || state.current.id !== item.id) {
      const queue = g.queue.map((id) => state.byId.get(id)).filter((x) => x && x.kind === 'audio');
      await playItem(item, queue.length ? queue : [item]);
      audio.pause();
      await new Promise((r) => (audio.readyState >= 1 ? r() : audio.addEventListener('loadedmetadata', r, { once: true })));
    }
    clearTimeout(xtra.startTimer);
    if (!g.playing) { audio.pause(); audio.currentTime = g.anchor.pos; return; }
    const wait = g.anchor.at - serverNow();
    if (wait > 30) {
      audio.pause();
      audio.currentTime = g.anchor.pos + (xtra.delayMs || 0) / 1000;
      xtra.startTimer = setTimeout(() => { xtra.applying++; audio.play().catch(() => {}).finally(() => { setTimeout(() => { xtra.applying--; }, 300); }); }, wait - (xtra.delayMs || 0));
    } else {
      audio.currentTime = grupoTarget(g) + 0.08;
      await audio.play().catch(() => {});
    }
  } finally { setTimeout(() => { xtra.applying--; }, 600); }
  clearInterval(xtra.syncTimer);
  xtra.syncTimer = setInterval(grupoCorrect, 500);
}
// Corrección suave: si va adelantado o atrasado unos milisegundos, un poquito más lento o más rápido;
// si se fue lejos (más de medio segundo), un salto.
function grupoCorrect() {
  const g = xtra.group;
  if (!g || !g.playing || audio.paused || !state.current || state.current.id !== g.current || serverNow() < g.anchor.at) { if (audio) audio.playbackRate = 1; return; }
  const diff = audio.currentTime - grupoTarget(g);
  if (Math.abs(diff) > 0.5) { xtra.applying++; audio.playbackRate = 1; audio.currentTime = grupoTarget(g) + 0.06; setTimeout(() => { xtra.applying--; }, 400); }
  else if (Math.abs(diff) > 0.02) audio.playbackRate = Math.min(1.05, Math.max(0.95, 1 - diff / 2));
  else audio.playbackRate = 1;
  if (Date.now() - xtra.clockAt > 120000) syncClock(3);
}
// Lo que hace la persona en este aparato (pausa, seguir, adelantar, otra canción) se le manda a todo el grupo.
function grupoLocal(body) {
  const g = xtra.group;
  if (!g || xtra.applying) return;
  xjson('POST', `/api/grupos/${g.id}/orden`, body).catch(() => {});
}
onAudio('pause', () => { if (xtra.group && xtra.group.playing && !audio.ended && state.current && state.current.id === xtra.group.current) grupoLocal({ action: 'pause' }); });
onAudio('play', () => { if (xtra.group && !xtra.group.playing && state.current && state.current.id === xtra.group.current) grupoLocal({ action: 'resume' }); });
onAudio('seeked', () => { const g = xtra.group; if (g && g.playing && Math.abs(audio.currentTime - grupoTarget(g)) > 2) grupoLocal({ action: 'seek', t: audio.currentTime }); });
onAudio('ended', () => { const g = xtra.group; if (g && state.current && state.current.id === g.current) xjson('POST', `/api/grupos/${g.id}/orden`, { action: 'ended', index: g.index }).catch(() => {}); });
onAudio('playing', () => {
  const g = xtra.group;
  if (!g || xtra.applying || !state.current || state.current.id === g.current) return;
  const i = g.queue.indexOf(state.current.id);
  if (i >= 0) grupoLocal({ action: 'jump', index: i });
});

// ======================= Ecualizador por salida de audio =======================
// El navegador dice el nombre de la salida (audífonos Bluetooth, parlantes…) cuando tiene permiso; con eso se
// guarda un ajuste por salida y se pone solo al cambiar. Si no lo dice, queda un ajuste para todo el aparato.
let eqOut = '';
function eqMap() { try { return JSON.parse(localStorage.getItem('eqPorSalida')) || {}; } catch { return {}; } }
function eqOutputName() { return eqOut; }
function eqRememberForOutput(g) { if (!eqOut) return; const m = eqMap(); m[eqOut] = g; localStorage.setItem('eqPorSalida', JSON.stringify(m)); }
async function eqDetectOutput() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
  const list = await navigator.mediaDevices.enumerateDevices().catch(() => []);
  const outs = list.filter((d) => d.kind === 'audiooutput');
  const def = outs.find((d) => d.deviceId === 'default') || outs[0];
  const name = def && def.label ? def.label.replace(/^(Predeterminado|Default|Por defecto|Communications)\s*-\s*/i, '').trim() : '';
  if (name === eqOut) return;
  eqOut = name;
  const saved = name && eqMap()[name];
  if (saved && Array.isArray(saved) && saved.length === 10) { localStorage.setItem('eq', JSON.stringify(saved)); applyEq(); xtoast(`Ecualizador de «${name}»`); }
}
if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) navigator.mediaDevices.addEventListener('devicechange', eqDetectOutput);
eqDetectOutput();

// ======================= Letra palabra por palabra =======================
const lyr = { panel: null, id: null, lines: [], raf: 0, cur: -1 };
async function lyricsLoad() {
  const it = state.current;
  if (!lyr.panel || !it || it.kind !== 'audio') return;
  if (lyr.id === it.id) return;
  lyr.id = it.id; lyr.cur = -1;
  const box = lyr.panel.querySelector('.lyr-body');
  box.replaceChildren(el('p', { class: 'card-sub' }, 'Buscando la letra…'));
  const r = await fetch(`/api/lyrics/${it.id}`).then((x) => x.json()).catch(() => null);
  if (lyr.id !== it.id) return;
  lyr.lines = (r && r.synced) || [];
  if (!lyr.lines.length) { box.replaceChildren(el('p', { class: 'card-sub' }, r && r.plain ? r.plain : 'Esta canción no tiene letra todavía.')); return; }
  box.replaceChildren(...lyr.lines.map((l, i) => el('div', { class: 'lyr-line', onclick: () => { audio.currentTime = l.t / 1000; } },
    ...(l.words && l.words.length ? l.words.map((w, k) => el('span', { class: 'lyr-w', 'data-k': k }, `${w.w} `)) : [l.text || '♪']))));
  lyr.panel.querySelector('.lyr-src').textContent = r.wordsFrom === 'estimado' ? 'Tiempo de cada palabra aproximado' : r.wordsFrom === 'whisper' ? 'Tiempo de cada palabra escuchado por el server' : '';
}
function lyricsTick() {
  lyr.raf = requestAnimationFrame(lyricsTick);
  if (!lyr.lines.length || !state.current || state.current.id !== lyr.id) { if (state.current && state.current.id !== lyr.id) lyricsLoad(); return; }
  const t = audio.currentTime * 1000;
  let i = -1;
  for (let k = 0; k < lyr.lines.length; k++) { if (lyr.lines[k].t <= t + 150) i = k; else break; }
  const rows = lyr.panel.querySelectorAll('.lyr-line');
  if (i !== lyr.cur) {
    rows.forEach((r, k) => r.classList.toggle('on', k === i));
    if (rows[i]) rows[i].scrollIntoView({ block: 'center', behavior: 'smooth' });
    lyr.cur = i;
  }
  const line = lyr.lines[i];
  if (line && line.words && rows[i]) {
    rows[i].querySelectorAll('.lyr-w').forEach((s, k) => {
      const w = line.words[k];
      s.classList.toggle('sung', w.t <= t);
      s.classList.toggle('now', w.t <= t && (!line.words[k + 1] || line.words[k + 1].t > t));
    });
  }
}
function toggleLyrics() {
  if (lyr.panel) { cancelAnimationFrame(lyr.raf); lyr.panel.remove(); lyr.panel = null; lyr.id = null; return; }
  lyr.panel = el('aside', { class: 'lyr-panel', 'aria-label': 'Letra' },
    el('div', { class: 'lyr-head' }, el('strong', {}, 'Letra'), el('span', { class: 'card-sub lyr-src' }), el('button', { class: 'icon', title: 'Cerrar', onclick: toggleLyrics }, '✕')),
    el('div', { class: 'lyr-body' }));
  document.body.append(lyr.panel);
  lyricsLoad();
  lyricsTick();
}

// ======================= Adivina la canción (#/adivina) =======================
const adv = { code: null, view: null, audio: null, clipFor: null, waitId: 0, timer: null };
function renderAdivina(main, code) {
  adv.waitId++;
  clearInterval(adv.timer);
  if (!code) {
    if (adv.audio) { adv.audio.pause(); adv.audio = null; }
    const rondas = el('select', { 'aria-label': 'Rondas' }, ...[5, 10, 15, 20].map((n) => el('option', { value: n, selected: n === 10 }, `${n} rondas`)));
    const de = el('select', { 'aria-label': 'Con qué música' }, el('option', { value: 'familia' }, 'Con la música de la familia'), el('option', { value: 'mia' }, 'Con mi biblioteca'));
    const msg = el('p', { class: 'error' });
    const create = (modo, juega = false) => xjson('POST', '/api/adivina', { modo, rondas: Number(rondas.value), de: de.value, juega })
      .then((g) => { location.hash = `#/adivina/${g.code}`; }).catch((e) => { msg.textContent = e.message; });
    const codeIn = el('input', { inputmode: 'numeric', maxlength: 4, placeholder: 'Código (4 números)', 'aria-label': 'Código de la partida' });
    main.append(el('div', { class: 'adv' },
      el('h2', {}, '🎯 Adivina la canción'),
      el('p', { class: 'card-sub' }, 'Suenan 10 segundos de una canción de TicoVibes y hay 4 opciones. Más rápido, más puntos.'),
      el('div', { class: 'toolbar' }, rondas, de),
      el('div', { class: 'toolbar' },
        el('button', { class: 'primary', onclick: () => create('solo') }, 'Jugar solo'),
        el('button', { onclick: () => create('grupo') }, 'Partida en grupo (esta pantalla es la tele)'),
        el('button', { onclick: () => create('grupo', true) }, 'Partida en grupo (y yo juego)')),
      el('h3', {}, 'Unirme a una partida'),
      el('p', { class: 'card-sub' }, 'Escriba el código que sale en la tele y conteste desde aquí.'),
      el('div', { class: 'toolbar' }, codeIn, el('button', { class: 'primary', onclick: () => { if (/^\d{4}$/.test(codeIn.value)) location.hash = `#/adivina/${codeIn.value}`; else msg.textContent = 'El código tiene 4 números.'; } }, 'Unirme')),
      msg));
    return;
  }
  const box = el('div', { class: 'adv' }, el('p', { class: 'card-sub' }, 'Cargando la partida…'));
  main.append(box);
  if (state.current && state.current.kind === 'audio') audio.pause(); // que no se mezcle con la música
  advStart(box, code);
}
async function advStart(box, code) {
  const my = ++adv.waitId;
  let v;
  try {
    v = await xjson('GET', `/api/adivina/${code}`);
    if (!v.joined && !v.isHost) v = await xjson('POST', `/api/adivina/${code}/unirse`);
  } catch (e) { box.replaceChildren(el('p', { class: 'error' }, e.message), el('a', { class: 'button-link', href: '#/adivina' }, 'Volver')); return; }
  advPaint(box, v);
  while (my === adv.waitId && route().view === 'adivina') {
    const n = await xjson('GET', `/api/adivina/${code}?v=${v.version}`).catch(() => null);
    if (my !== adv.waitId || route().view !== 'adivina') break;
    if (!n) { await new Promise((r) => setTimeout(r, 2000)); continue; }
    if (n.ended) { box.replaceChildren(el('p', {}, 'La partida terminó.'), el('a', { class: 'button-link', href: '#/adivina' }, 'Volver')); break; }
    v = n;
    await ensureTitles([v.song]);
    advPaint(box, v);
  }
  if (adv.audio) { adv.audio.pause(); adv.audio = null; }
}
function advPaint(box, v) {
  const host = v.isHost;
  const send = (act, body) => xjson('POST', `/api/adivina/${v.code}/${act}`, body).then(async (n) => { await ensureTitles([n.song]); if (n.version > v.version) advPaint(box, n); }).catch((e) => xtoast(e.message));
  const scores = el('ol', { class: 'adv-scores' }, ...v.players.map((p) => el('li', {}, el('strong', {}, p.name), ` ${p.score} pts`,
    p.last ? el('span', { class: p.last.ok ? 'adv-ok' : 'adv-bad' }, p.last.ok ? ` ✓ +${p.last.points}` : ' ✗') : v.phase === 'sonando' && p.answered ? ' · contestó' : '')));
  const head = el('div', { class: 'adv-head' }, el('h2', {}, '🎯 Adivina la canción'),
    v.mode === 'grupo' ? el('div', { class: 'adv-code' }, 'Código ', el('strong', {}, v.code.split('').join(' '))) : null);
  // El fragmento suena en la tele (quien creó la partida) o, si juega solo, en su aparato.
  const plays = host || v.mode === 'solo';
  if (v.phase === 'sonando' && plays && adv.clipFor !== `${v.code}:${v.round}`) {
    adv.clipFor = `${v.code}:${v.round}`;
    if (adv.audio) adv.audio.pause();
    adv.audio = new Audio(v.clip);
    adv.audio.play().catch(() => xtoast('Toque la pantalla para que suene (el navegador no dejó sonar solo).'));
  }
  if (v.phase !== 'sonando' && adv.audio && v.phase !== 'resultado') { adv.audio.pause(); }
  const parts = [head];
  if (v.phase === 'lobby') {
    parts.push(el('p', {}, 'Entren a TicoVibes en el celular → Música → Adivina la canción → Unirme, con el código ', el('strong', {}, v.code), '.'),
      el('h3', {}, v.players.length ? `Jugadores (${v.players.length})` : 'Todavía no hay jugadores'), scores,
      host ? el('div', { class: 'toolbar' }, el('button', { class: 'primary', disabled: !v.players.length, onclick: () => send('empezar') }, 'Empezar'),
        v.joined ? null : el('button', { onclick: () => send('unirse') }, 'Yo también juego')) : el('p', { class: 'card-sub' }, 'Esperando a que empiece…'));
  } else if (v.phase === 'sonando' || v.phase === 'resultado' || v.phase === 'final') {
    const open = v.phase !== 'sonando';
    const left = el('span', { class: 'adv-left' });
    if (v.phase === 'sonando') {
      const end = Date.now() + v.leftMs;
      const t = () => { left.textContent = ` · ${Math.max(0, Math.ceil((end - Date.now()) / 1000))} s`; };
      t(); clearInterval(adv.timer); adv.timer = setInterval(t, 250);
    }
    parts.push(el('p', { class: 'adv-round' }, `Ronda ${v.round + 1} de ${v.rounds}`, left),
      el('div', { class: 'adv-options' }, ...v.options.map((label, i) => {
        const mine = v.mine && v.mine.choice === i;
        const cls = 'adv-opt' + (open && i === v.correct ? ' right' : '') + (open && mine && i !== v.correct ? ' wrong' : '') + (mine ? ' mine' : '');
        return el('button', { class: cls, disabled: open || !v.joined || !!v.mine, onclick: () => send('responder', { ronda: v.round, opcion: i }) }, `${'ABCD'[i]}. ${label}`);
      })));
    if (v.mine && !open) parts.push(el('p', { class: 'card-sub' }, 'Respuesta enviada. Esperando a los demás…'));
    if (open && v.song) {
      const it = state.byId.get(v.song);
      parts.push(el('div', { class: 'adv-song' }, el('img', { src: `/art/${v.song}`, alt: '', onerror: (e) => { e.target.remove(); } }),
        el('div', {}, el('strong', {}, it ? it.title : v.options[v.correct]), it && it.artist ? el('div', { class: 'card-sub' }, it.artist) : null,
          v.mine ? el('div', { class: v.mine.ok ? 'adv-ok' : 'adv-bad' }, v.mine.ok ? `¡Bien! +${v.mine.points} puntos` : 'Esta vez no') : null)));
    }
    parts.push(el('h3', {}, v.phase === 'final' ? 'Resultado final' : 'Puntos'), scores);
    if (host) {
      parts.push(el('div', { class: 'toolbar' },
        v.phase === 'sonando' ? el('button', { onclick: () => send('siguiente') }, 'Cerrar la ronda') : null,
        v.phase === 'resultado' ? el('button', { class: 'primary', onclick: () => send('siguiente') }, 'Siguiente canción') : null,
        v.phase === 'final' ? el('button', { class: 'primary', onclick: () => { send('salir'); location.hash = '#/adivina'; } }, 'Jugar otra vez') : null,
        v.phase !== 'final' ? el('button', { onclick: () => { if (confirm('¿Terminar la partida?')) { send('salir'); location.hash = '#/adivina'; } } }, 'Terminar') : null));
    } else if (v.phase === 'final') parts.push(el('a', { class: 'button-link', href: '#/adivina' }, 'Salir'));
  }
  box.replaceChildren(...parts);
}

// ======================= Last.fm y ListenBrainz (Mi perfil) =======================
async function renderScrobble(main) {
  const box = el('section', { class: 'scrobble' });
  main.append(box);
  const paint = async () => {
    const st = await xjson('GET', '/api/me/scrobble').catch(() => null);
    if (!st) { box.replaceChildren(); return; }
    const msg = el('p', { class: 'card-sub' });
    const fail = (e) => { msg.textContent = e.message; };
    const lf = el('div', { class: 'form' }, el('h3', {}, 'Last.fm'));
    if (!st.lastfm.available) lf.append(el('p', { class: 'card-sub' }, 'El administrador todavía no puso la clave de Last.fm en TicoVibes.'));
    else if (st.lastfm.connected) {
      lf.append(el('p', {}, `Conectado como `, el('strong', {}, st.lastfm.name || 'tu cuenta'), '. Lo que escuchas aquí se envía a tu perfil de Last.fm.'),
        el('button', { onclick: () => xjson('DELETE', '/api/me/scrobble/lastfm').then(paint).catch(fail) }, 'Desconectar Last.fm'));
    } else {
      const done = el('button', { hidden: !st.lastfm.waiting, class: 'primary', onclick: () => xjson('POST', '/api/me/scrobble/lastfm/listo').then(paint).catch(fail) }, 'Ya lo autoricé');
      lf.append(el('p', { class: 'card-sub' }, 'Se abre Last.fm: entra con tu cuenta, toca «Yes, allow access» y vuelve aquí.'),
        el('div', { class: 'toolbar' }, el('button', { onclick: async () => {
          const w = window.open('', '_blank');
          try { const r = await xjson('POST', '/api/me/scrobble/lastfm/conectar'); if (w) w.location = r.url; else location.href = r.url; done.hidden = false; } catch (e) { if (w) w.close(); fail(e); }
        } }, 'Conectar con Last.fm'), done));
    }
    const lb = el('div', { class: 'form' }, el('h3', {}, 'ListenBrainz'));
    if (st.listenbrainz.connected) {
      lb.append(el('p', {}, 'Conectado como ', el('strong', {}, st.listenbrainz.name || 'tu cuenta'), '.'),
        el('button', { onclick: () => xjson('DELETE', '/api/me/scrobble/listenbrainz').then(paint).catch(fail) }, 'Desconectar ListenBrainz'));
    } else {
      const tok = el('input', { placeholder: 'Token de ListenBrainz', autocomplete: 'off', 'aria-label': 'Token de ListenBrainz' });
      lb.append(el('p', { class: 'card-sub' }, 'Copia tu token en listenbrainz.org → tu perfil → «User token» y pégalo aquí.'),
        el('div', { class: 'toolbar' }, tok, el('button', { onclick: () => xjson('PUT', '/api/me/scrobble/listenbrainz', { token: tok.value }).then(paint).catch(fail) }, 'Guardar')));
    }
    const parts = [el('h2', { class: 'row-title' }, 'Last.fm y ListenBrainz'),
      el('p', { class: 'card-sub' }, `Cuenta lo que escuchas (cuando una canción suena la mitad o 4 minutos).${st.sent ? ` Enviadas: ${st.sent}.` : ''}`), lf, lb, msg];
    if (state.me && state.me.isAdmin && !state.publicMode) parts.push(await scrobbleAdmin());
    box.replaceChildren(...parts);
  };
  paint();
}
async function scrobbleAdmin() {
  const a = await xjson('GET', '/api/admin/scrobble').catch(() => null);
  const letras = await xjson('GET', '/api/admin/letras').catch(() => null);
  const key = el('input', { placeholder: a && a.lastfm.configured ? `Clave puesta (${a.lastfm.apiKey})` : 'API key', autocomplete: 'off', 'aria-label': 'Clave de API de Last.fm' });
  const secret = el('input', { type: 'password', placeholder: 'Shared secret', autocomplete: 'off', 'aria-label': 'Secreto de Last.fm' });
  const msg = el('p', { class: 'card-sub' });
  return el('div', { class: 'form' }, el('h3', {}, 'Last.fm para toda la casa (administrador)'),
    el('p', { class: 'card-sub' }, 'Cree una cuenta de API en last.fm/api/account/create (nombre: TicoVibes) y pegue aquí la «API key» y el «Shared secret». Se guardan solo en el server.'),
    a ? el('p', { class: 'card-sub' }, `${a.lastfm.configured ? 'Last.fm listo.' : 'Falta la clave.'} Conectados: ${a.connected.lastfm} en Last.fm y ${a.connected.listenbrainz} en ListenBrainz.${a.pending ? ` Pendientes de enviar: ${a.pending}.` : ''}`) : null,
    el('div', { class: 'toolbar' }, key, secret,
      el('button', { onclick: () => xjson('PUT', '/api/admin/scrobble', { apiKey: key.value, secret: secret.value }).then(() => { msg.textContent = 'Guardado.'; key.value = ''; secret.value = ''; }).catch((e) => { msg.textContent = e.message; }) }, 'Guardar')),
    msg,
    letras ? el('p', { class: 'card-sub' }, letras.whisper ? `Letras palabra por palabra: Whisper instalado. De madrugada escucha las canciones con letra (${letras.done} listas).` : letras.install) : null);
}

// ======================= Botones y arranque =======================
{
  const right = $('.mini-right');
  right.prepend(el('button', { class: 'icon', id: 'm-lyrics', title: 'Letra (palabra por palabra)', onclick: toggleLyrics }, '🎤'),
    el('button', { class: 'icon', id: 'm-aparatos', title: 'Mis aparatos: controlar o pasar la música a otro aparato', onclick: openAparatos }, '🔊'));
  const hdr = document.querySelector('header');
  hdr.append(el('button', { id: 'aparatos-toggle', type: 'button', title: 'Mis aparatos', onclick: openAparatos }, '🔊'));
  const boot = () => { if (!state.me) return setTimeout(boot, 2000); apLoop(); apPollLoop(); };
  boot();
}
