// Control remoto: este navegador puede recibir órdenes de Siri y Alexa
// ("pon Shrek en la Sala"). Se activa con el botón 📡 y se le pone un nombre.
// La misma conexión trae las órdenes de «Mis aparatos» (otro celular o compu de la persona) y de los grupos
// de varios cuartos (musica-extra.js), aunque no tenga nombre para Siri.
// Usa las funciones de app.js (state, playItem, step, closePlayer, video, audio).
'use strict';

(() => {
  const KEY = 'ticovibes.dispositivo';
  const ID_KEY = 'ticovibes.aparato';
  let source = null;
  // Id fijo de este navegador para «Mis aparatos».
  let apId = localStorage.getItem(ID_KEY);
  if (!/^[A-Za-z0-9_-]{6,40}$/.test(apId || '')) { apId = `web-${Math.random().toString(36).slice(2, 12)}`; localStorage.setItem(ID_KEY, apId); }
  function autoName() {
    const ua = navigator.userAgent;
    const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'Linux';
    const app = /Electron/.test(ua) ? 'App' : /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Navegador';
    return `${app} en ${os}`;
  }
  window.ticoAparato = {
    id: apId,
    name: () => localStorage.getItem(KEY) || localStorage.getItem('ticovibes.aparatoNombre') || autoName(),
    kind: /Electron/.test(navigator.userAgent) ? 'computadora' : 'web',
    reconnect: () => connect(),
  };

  const btn = document.createElement('button');
  btn.id = 'remote-toggle';
  btn.type = 'button';
  btn.style.cssText = 'background:none;border:1px solid var(--line);border-radius:6px;color:inherit;padding:6px 9px;cursor:pointer;font:inherit';
  document.querySelector('header').append(btn);

  function paint() {
    const name = localStorage.getItem(KEY);
    btn.textContent = name ? `📡 ${name}` : '📡';
    btn.title = name
      ? `Recibe órdenes de Siri y Alexa como "${name}". Toca para cambiar o apagar.`
      : 'Recibir órdenes de Siri y Alexa en este dispositivo';
  }

  function current() {
    return typeof state !== 'undefined' && state.current ? state.current : null;
  }
  function el() {
    const it = current();
    return it && it.kind === 'audio' ? audio : video;
  }

  async function playById(id, t, ids) {
    const generation = pollGeneration;
    const active = () => generation === pollGeneration && !!state.me;
    let it = state.byId.get(id), queue;
    if (partialHome || partialMovie) {
      // Una orden remota es independiente de la pantalla visible: consultar únicamente su cola autorizada.
      const request = async url => {
        const response = await fetch(url,{cache:'no-store'});
        if (!response.ok) throw new Error('Catálogo HTTP ' + response.status);
        return response.json();
      };
      try {
        const resolved = await TicoCatalogPages.details(request,[id,...(Array.isArray(ids) ? ids : [])],active);
        if (!active()) return;
        it = resolved.get(id);
        if (!it) return;
        if (it.kind === 'audio') queue = (ids || []).map(x=>resolved.get(x)).filter(x=>x && x.kind === 'audio');
        else if (it.showId) queue = await TicoCatalogPages.collect(request,{view:'episodes',id:it.showId},active);
      } catch (_) { return; }
      if (!active()) return;
    } else {
      if (!it && typeof load === 'function') await load({full:true});
      it = state.byId.get(id);
    }
    if (!it) return;
    if (t > 5) state.progress[id] = { t, updatedAt: Date.now() };
    // Música que viene de otro aparato: con su fila y desde el segundo donde iba.
    if (it.kind === 'audio' && (ids || t > 0)) {
      queue = queue || (ids || []).map((x) => state.byId.get(x)).filter((x) => x && x.kind === 'audio');
      await playItem(it, queue.length ? queue : [it]);
      if (t > 1) { const a = audio; const go = () => { a.currentTime = t; }; if (a.readyState >= 1) go(); else a.addEventListener('loadedmetadata', go, { once: true }); }
      return;
    }
    queue = queue && queue.length ? queue : it.showId
      ? state.items.filter((i) => i.showId === it.showId)
        .sort((a, b) => ((a.season || 0) - (b.season || 0)) || ((a.episode || 0) - (b.episode || 0)))
      : [it];
    await playItem(it, queue.length ? queue : [it]);
  }

  function onMessage(ev) {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.action === 'play') playById(msg.id, msg.t || 0, msg.queue).catch(() => {});
    else if (msg.action === 'pause') el().pause();
    else if (msg.action === 'resume') el().play().catch(() => {});
    else if (msg.action === 'stop') closePlayer();
    else if (msg.action === 'next') step(1);
    else if (msg.action === 'previous') step(-1);
    window.dispatchEvent(new CustomEvent('ticovibes:remote', { detail: msg }));
  }

  function connect() {
    if (source) source.close();
    source = null;
    const name = localStorage.getItem(KEY);
    if (typeof state !== 'undefined' && !state.me) { setTimeout(connect, 3000); return; } // todavía sin sesión
    // EventSource se reconecta solo si se cae la conexión. Sin nombre para Siri, igual llega lo de «Mis aparatos».
    const q = new URLSearchParams({ aparato: apId, nombre: window.ticoAparato.name(), tipo: window.ticoAparato.kind });
    if (name) q.set('device', name);
    source = new EventSource(`/api/remote/events?${q}`);
    source.onmessage = onMessage;
  }

  // Órdenes que llegan en el reporte de «Mis aparatos» (si la conexión en vivo estaba caída).
  window.ticoAparato.handle = (msg) => onMessage({ data: JSON.stringify(msg) });

  btn.addEventListener('click', () => {
    const now = localStorage.getItem(KEY) || '';
    const name = prompt('Nombre de este dispositivo para Siri y Alexa (ej. Sala, Cuarto, Mac).\nDéjalo vacío para apagar.', now || 'Sala');
    if (name === null) return;
    if (name.trim()) localStorage.setItem(KEY, name.trim().slice(0, 40));
    else localStorage.removeItem(KEY);
    paint();
    connect();
  });

  paint();
  connect();
})();
