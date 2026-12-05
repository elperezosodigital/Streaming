// Control remoto: este navegador puede recibir órdenes de Siri y Alexa
// ("pon Shrek en la Sala"). Se activa con el botón 📡 y se le pone un nombre.
// Usa las funciones de app.js (state, playItem, step, closePlayer, video, audio).
'use strict';

(() => {
  const KEY = 'ticovibes.dispositivo';
  let source = null;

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

  async function playById(id, t) {
    if (!state.byId.has(id) && typeof load === 'function') await load(); // biblioteca recién escaneada
    const it = state.byId.get(id);
    if (!it) return;
    if (t > 5) state.progress[id] = { t, updatedAt: Date.now() };
    const queue = it.showId
      ? state.items.filter((i) => i.showId === it.showId)
        .sort((a, b) => ((a.season || 0) - (b.season || 0)) || ((a.episode || 0) - (b.episode || 0)))
      : [it];
    await playItem(it, queue);
  }

  function onMessage(ev) {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.action === 'play') playById(msg.id, msg.t || 0);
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
    if (!name) return;
    // EventSource se reconecta solo si se cae la conexión.
    source = new EventSource(`/api/remote/events?device=${encodeURIComponent(name)}`);
    source.onmessage = onMessage;
  }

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
