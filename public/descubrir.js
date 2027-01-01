'use strict';
// Netflix 2/3 en la web: me gusta / no es para mí, «Porque viste…», tráileres y perfil infantil.
// Usa las ayudas de app.js (el, activate, state, renderRecent, playItem, route).

const KIDS_LABEL = { 7: 'Infantil (hasta 7 años)', 12: 'Hasta 12 años', 16: 'Hasta 16 años' };
let myRatings = null;
async function loadRatings() {
  if (myRatings) return myRatings;
  myRatings = await fetch('/api/me/ratings').then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
  return myRatings;
}

// Tres botones como en Netflix: No es para mí · Me gusta · Me encanta. Tocar el elegido lo quita.
function rateButtons(id) {
  const box = el('div', { class: 'rate', role: 'group', 'aria-label': 'Calificar' });
  const opts = [[-1, '👎', 'No es para mí'], [1, '👍', 'Me gusta'], [2, '👍👍', '¡Me encanta!']];
  const draw = () => {
    const v = (myRatings || {})[id] || 0;
    box.replaceChildren(...opts.map(([val, icon, label]) => el('button', { class: 'rate-btn' + (v === val ? ' on' : ''), title: label, 'aria-pressed': String(v === val),
      onclick: async (e) => {
        e.stopPropagation();
        const next = v === val ? 0 : val;
        const r = await fetch(`/api/me/ratings/${id}`, { method: next ? 'PUT' : 'DELETE', headers: { 'Content-Type': 'application/json' }, body: next ? JSON.stringify({ value: next }) : undefined });
        if (r.ok) { myRatings = await r.json(); draw(); }
      } }, el('span', { 'aria-hidden': 'true' }, icon), el('span', { class: 'rate-label' }, label))));
  };
  loadRatings().then(draw);
  draw();
  return box;
}

function hasTrailer(t) { return !!(t && (t.trailerExt || t.trailerKey)); }

// Tráiler en grande, con sonido.
function openTrailer(t) {
  const close = () => { dlg.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  const media = t.trailerExt
    ? el('video', { src: `/trailer/${t.id}`, controls: true, autoplay: true, playsinline: true })
    : el('iframe', { src: `https://www.youtube-nocookie.com/embed/${encodeURIComponent(t.trailerKey)}?autoplay=1&rel=0`, allow: 'autoplay; fullscreen; picture-in-picture', allowfullscreen: true, title: `Tráiler de ${t.title || t.name}` });
  const dlg = el('div', { class: 'trailer-dlg', onclick: (e) => { if (e.target === dlg) close(); } },
    el('div', { class: 'trailer-box' }, el('button', { class: 'trailer-close', title: 'Cerrar', onclick: close }, '✕'), media));
  document.body.append(dlg);
  document.addEventListener('keydown', onKey);
}
function trailerButton(t) {
  return hasTrailer(t) ? el('button', { class: 'secondary', onclick: (e) => { e.stopPropagation(); openTrailer(t); } }, '▶ Tráiler') : null;
}

// Portada: después de 3 s el tráiler se reproduce solo, sin sonido, sobre la imagen (como Netflix).
function heroTrailer(box, t) {
  if (!hasTrailer(t) || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  setTimeout(() => {
    if (!box.isConnected) return;
    let media;
    if (t.trailerExt) {
      media = el('video', { class: 'hero-trailer', src: `/trailer/${t.id}`, autoplay: true, muted: true, playsinline: true });
      media.muted = true;
      media.addEventListener('ended', () => media.remove());
      media.addEventListener('error', () => media.remove());
    } else {
      media = el('iframe', { class: 'hero-trailer', src: `https://www.youtube-nocookie.com/embed/${encodeURIComponent(t.trailerKey)}?autoplay=1&mute=1&controls=0&rel=0&playsinline=1&modestbranding=1`,
        allow: 'autoplay', tabindex: '-1', title: '', 'aria-hidden': 'true' });
      setTimeout(() => media.remove(), 150000); // que no se quede para siempre
    }
    box.prepend(el('div', { class: 'hero-frame' }, media)); // el marco recorta el tráiler al tamaño del cuadro
    box.classList.add('with-trailer');
    if (t.trailerExt) {
      const btn = el('button', { class: 'hero-mute', title: 'Sonido', onclick: (e) => { e.stopPropagation(); media.muted = !media.muted; btn.textContent = media.muted ? '🔇' : '🔊'; } }, '🔇');
      box.append(btn);
    }
  }, 3000);
}

// Filas «Recomendado para ti» y «Porque viste…» para Películas (type movie) o Series (type show).
async function renderRecsRows(slot, type) {
  const ctx = screenCatalogContext();
  const data = await fetch('/api/me/recommendations').then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (!data || !slot.isConnected || !ctx.active()) return;
  let resolved=null;
  if (partialHome) {
    try { resolved=await TicoCatalogPages.details(ctx.request,data.rows.flatMap(row=>row.titles.filter(t=>t.type===type).slice(0,20).map(t=>t.id)),ctx.active); }
    catch (e) { screenCatalogError(slot,e,ctx,render); return; }
  }
  if(!ctx.active())return;
  const movies = state.items.filter((i) => i.category === 'movie');
  for (const row of data.rows) {
    const list = row.titles.filter((t) => t.type === type).slice(0,20).map((t) => {
      if (t.type === 'show') {
        const s = resolved ? resolved.get(t.id):state.showById.get(t.id);
        return s && { id: s.id, title: s.name, sub: s.year || '', open: () => { location.hash = `#/series/${s.id}`; } };
      }
      const it = resolved ? resolved.get(t.id):state.byId.get(t.id);
      return it && { id: it.id, title: it.title, sub: it.year || '', open: () => playItem(it, resolved ? [it] : movies) };
    }).filter(Boolean);
    if (list.length >= 3) renderRecent(slot, list.slice(0, 20), row.title);
  }
}

// Ajustes del administrador: perfil infantil.
function kidsSelect(u, onPick) {
  const sel = el('select', { title: 'Perfil infantil', onchange: () => onPick(Number(sel.value)) },
    el('option', { value: '0' }, 'Perfil de adulto'),
    ...Object.entries(KIDS_LABEL).map(([k, label]) => el('option', { value: k }, label)));
  sel.value = String(u.kids || 0);
  sel.disabled = !!u.isAdmin;
  return sel;
}
