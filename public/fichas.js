// Ficha de cada película (con sus versiones, extras y saga), sagas con las películas que faltan,
// insignias de los pósters, las dos calificaciones, «Quitar de Continuar viendo» y «Entrar en una tele».
// Usa lo de app.js (state, el, $, thumb, playItem…).
'use strict';

// ---------- Varias versiones de un título (4K, 1080p, doblada, edición del director) ----------
// La ficha principal de una versión (o la misma, si no tiene otras).
function mainOf(it) { return (it && state.versionMain.get(it.id)) || it; }
// Ids de todas las versiones: comparten un solo progreso.
function versionIds(it) {
  const m = mainOf(it);
  return m && m.versions ? m.versions.map((v) => v.id) : [it.id];
}
// La elección se recuerda por título (película) o por serie (todos sus episodios en la misma versión).
const versionKey = (it) => `tv-version:${it.showId || it.id}`;
function preferredVersion(it) {
  const m = mainOf(it);
  if (!m || !m.versions || m.versions.length < 2) return it;
  if (it !== m) return it; // ya es una versión elegida a mano
  const label = localStorage.getItem(versionKey(m));
  return (label && m.versions.find((v) => v.versionLabel === label)) || m.versions[0];
}
function setVersionPref(it, label) {
  if (label) localStorage.setItem(versionKey(it), label); else localStorage.removeItem(versionKey(it));
}
const fmtSize = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1).replace('.', ',')} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`);

// Selector de versión de una película.
function movieVersionSelect(it) {
  if (!it.versions || it.versions.length < 2) return null;
  const cur = preferredVersion(it);
  const sel = el('select', { class: 'version-select', title: 'Versión' },
    ...it.versions.map((v) => el('option', { value: v.id, selected: v.id === cur.id },
      [v.versionLabel, v.duration ? fmtDuration(v.duration) : '', v.size ? fmtSize(v.size) : ''].filter(Boolean).join(' · '))));
  sel.addEventListener('change', () => setVersionPref(it, (it.versions.find((v) => v.id === sel.value) || {}).versionLabel));
  return el('label', { class: 'version-pick' }, el('span', {}, 'Versión'), sel);
}

// Selector de versión de una serie: vale para todos sus episodios que la tengan.
function versionPicker(showId, eps) {
  const labels = [...new Set(eps.flatMap((e) => (e.versions || []).map((v) => v.versionLabel)))];
  if (labels.length < 2) return null;
  const key = `tv-version:${showId}`;
  const sel = el('select', { class: 'version-select', title: 'Versión de los episodios' },
    el('option', { value: '' }, 'La mejor que haya'),
    ...labels.map((l) => el('option', { value: l, selected: localStorage.getItem(key) === l }, l)));
  sel.addEventListener('change', () => { if (sel.value) localStorage.setItem(key, sel.value); else localStorage.removeItem(key); });
  return el('label', { class: 'version-pick' }, el('span', {}, 'Versión de los episodios'), sel);
}

// ---------- Insignias y calificaciones ----------
const BADGE_CLASS = { '4K': 'b-4k', HDR: 'b-hdr', 'Dolby Vision': 'b-dv', Atmos: 'b-atmos', Nuevo: 'b-new' };
const BADGE_TEXT = { 'Dolby Vision': 'DV' };
function badgeStrip(list, mode = '') {
  return el('div', { class: `pbadges ${mode}`.trim() },
    ...list.map((b) => el('span', { class: `pbadge ${BADGE_CLASS[b] || ''}`, title: b }, mode === 'inline' ? b : (BADGE_TEXT[b] || b))));
}
// «★ 7,8 TMDB · 👍 90 % familia»: las dos calificaciones, si existen.
function ratingsText(x) {
  return [x.rating ? `★ ${String(x.rating).replace('.', ',')} TMDB` : '',
    x.familia ? `👍 ${x.familia.pct} % familia` : ''].filter(Boolean).join(' · ');
}

// ---------- Quitar de «Continuar viendo» sin perder el progreso ----------
async function hideFromContinue(it) {
  // De una serie se esconde el último episodio que se tocó (es el que la pone en la fila).
  let id = it.continueProgressId || it.id;
  if (it.showId && !it.continueProgressId) {
    const eps = new Set(episodesOf(it.showId).flatMap((e) => versionIds(e)));
    const last = Object.entries(state.progress).filter(([k]) => eps.has(k)).sort((a, b) => b[1].updatedAt - a[1].updatedAt)[0];
    if (last) id = last[0];
  }
  for (const v of versionIds(state.byId.get(id) || state.versionMain.get(id) || { id })) {
    if (state.progress[v]) state.progress[v] = { ...state.progress[v], hidden: true };
  }
  render();
  await fetch(`/api/progress/${id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ hide: true }) }).catch(() => {});
}

// ---------- Extras (escenas eliminadas, detrás de cámaras, entrevistas, cortos) ----------
function extrasSection(list) {
  const box = el('div', { class: 'extras' }, el('h2', { class: 'row-title' }, 'Extras'));
  const groups = new Map();
  for (const x of list) { if (!groups.has(x.extraType)) groups.set(x.extraType, []); groups.get(x.extraType).push(x); }
  for (const [type, items] of groups) {
    if (groups.size > 1) box.append(el('h3', { class: 'extras-type' }, type));
    const row = el('div', { class: 'row' });
    for (const x of items) {
      row.append(activate(el('div', { class: 'card extra-card' }, thumb(`/art/${x.id}`, x.title),
        el('div', { class: 'card-title' }, x.title),
        el('div', { class: 'card-sub' }, [groups.size > 1 ? '' : type, fmtDuration(x.duration)].filter(Boolean).join(' · '))),
      () => playItem(x, items)));
    }
    box.append(row);
  }
  return box;
}

// ---------- Ficha de una película ----------
function openMovie(it) { location.hash = `#/peliculas/${mainOf(it).id}`; }

async function renderMovie(main, id) {
  const it = state.byId.get(id) || state.versionMain.get(id);
  if (!it || it.category !== 'movie') { main.append(el('p', {}, 'Película no encontrada.')); return; }
  main.append(el('a', { class: 'back', href: '#/peliculas' }, '← Películas'));
  if (it.backdrop) main.append(el('div', { class: 'backdrop', style: `background-image:url('${it.backdrop}')` }));
  const p = state.progress[it.id];
  const going = p && !p.finished && p.t > 5;
  const sagaLink = el('div');
  main.append(el('div', { class: 'show-head movie-head' }, thumb(`/art/${it.id}`, it.title, { badges: it.badges, progress: progressOf(it) }),
    el('div', {},
      el('h2', {}, it.title),
      it.tagline ? el('div', { class: 'tagline' }, it.tagline) : null,
      el('div', { class: 'card-sub' }, [it.year, fmtDuration(it.duration), it.age != null ? (it.age ? `${it.age}+` : 'Todo público') : '',
        (it.genres || []).slice(0, 3).join(', ')].filter(Boolean).join(' · ')),
      ratingsText(it) ? el('div', { class: 'ratings' }, ratingsText(it)) : null,
      it.badges && it.badges.length ? badgeStrip(it.badges, 'inline') : null,
      it.plot ? el('p', {}, it.plot) : null,
      movieVersionSelect(it),
      el('div', { class: 'featured-actions' },
        el('button', { class: 'primary', onclick: () => playItem(preferredVersion(it)) }, going ? `▶ Continuar (${fmtTime(p.t)})` : '▶ Ver'),
        trailerButton(it), rateButtons(it.id), reportButton(it.id, it.title)),
      it.director ? el('div', { class: 'card-sub' }, `Dirigida por ${it.director}`) : null,
      it.cast && it.cast.length ? el('div', { class: 'card-sub' }, `Con ${it.cast.slice(0, 4).join(', ')}`) : null,
      sagaLink)));
  if (it.extras && it.extras.length) main.append(extrasSection(it.extras));
  if (it.collectionId) {
    await loadSagas();
    const sg = (state.sagas || []).find((x) => x.id === it.collectionId);
    if (sg) sagaLink.append(el('a', { class: 'saga-link', href: `#/sagas/${sg.id}` }, `Parte de «${sg.name}» · ${sg.items.length} de ${sg.total} →`));
  }
}

// ---------- Sagas (colecciones de TMDB) y las películas que faltan ----------
async function loadSagas(force = false) {
  if (state.sagas && !force) return state.sagas;
  const r = await fetch('/api/sagas').then((x) => (x.ok ? x.json() : null)).catch(() => null);
  state.sagas = (r && r.sagas) || [];
  return state.sagas;
}

async function renderSagasRow(slot) {
  const sagas = await loadSagas();
  if (!sagas.length || !document.contains(slot)) return;
  const row = el('div', { class: 'row' });
  for (const sg of sagas) {
    row.append(activate(el('div', { class: 'card' }, thumb(sg.poster || `/art/${sg.items[0]}`, sg.name),
      el('div', { class: 'card-title' }, sg.name),
      el('div', { class: 'card-sub' }, sg.missing.length ? `Tienes ${sg.items.length} de ${sg.total}` : `${sg.items.length} películas`)),
    () => { location.hash = `#/sagas/${sg.id}`; }));
  }
  slot.append(el('h2', { class: 'row-title' }, 'Sagas'), row);
}

const REQUEST_STATE = { pendiente: 'Pedida: está en pedidos', agregado: 'Ya la agregaron', rechazado: 'No se pudo conseguir' };
async function renderSaga(main, id) {
  const sagas = await loadSagas();
  const sg = sagas.find((x) => String(x.id) === String(id));
  if (route().view !== 'sagas') return;
  main.append(el('a', { class: 'back', href: '#/peliculas' }, '← Películas'));
  if (!sg) { main.append(el('p', {}, 'Esa saga no está en la biblioteca.')); return; }
  if (sg.backdrop) main.append(el('div', { class: 'backdrop', style: `background-image:url('${sg.backdrop}')` }));
  main.append(el('div', { class: 'show-head' }, thumb(sg.poster || `/art/${sg.items[0]}`, sg.name),
    el('div', {}, el('h2', {}, sg.name),
      el('div', { class: 'card-sub' }, sg.missing.length ? `Tienes ${sg.items.length} de ${sg.total} películas` : `Las ${sg.items.length} películas`),
      sg.overview ? el('p', {}, sg.overview) : null)));
  await ensureTitles(sg.items);
  if (route().view !== 'sagas') return;
  const movies = sg.items.map((x) => state.byId.get(x)).filter(Boolean);
  const grid = el('div', { class: 'grid' });
  for (const it of movies) {
    grid.append(activate(el('div', { class: 'card' }, thumb(`/art/${it.id}`, it.title, { progress: progressOf(it), badges: it.badges }),
      el('div', { class: 'card-title' }, it.title), el('div', { class: 'card-sub' }, [it.year, ratingsText(it)].filter(Boolean).join(' · '))),
    () => openMovie(it)));
  }
  main.append(grid);
  if (!sg.missing.length) return;
  main.append(el('h2', { class: 'row-title' }, 'Te faltan'));
  const miss = el('div', { class: 'grid' });
  for (const x of sg.missing) {
    const status = el('div', { class: 'card-sub' });
    const btn = el('button', { class: 'primary', type: 'button' }, 'Pedir');
    const draw = () => {
      btn.hidden = !!x.request;
      status.textContent = x.request ? REQUEST_STATE[x.request.status] || x.request.status : '';
    };
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      const r = await fetch('/api/requests', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'pelicula', title: x.title, year: x.year, extId: `tmdb:movie:${x.tmdbId}`, image: x.image,
          note: `Falta de la saga «${sg.name}»` }) });
      const body = await r.json().catch(() => ({}));
      btn.disabled = false;
      if (!r.ok) { status.textContent = body.error || 'No se pudo pedir'; return; }
      x.request = { id: body.id, status: body.status };
      draw();
    });
    draw();
    const box = el('div', { class: 'thumb' }, el('div', { class: 'ph' }, x.title));
    if (x.image) box.append(el('img', { src: x.image, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', onerror: (e) => e.target.remove() }));
    miss.append(el('div', { class: 'card missing-card' }, box, el('div', { class: 'card-title' }, x.title),
      el('div', { class: 'card-sub' }, x.year || ''), status, btn));
  }
  main.append(miss);
}

// ---------- Entrar en una tele con un código ----------
// En la tele (o en un navegador donde no quieras escribir el PIN): se muestra un código y se aprueba desde el celular.
function showTvCode(box, brand) {
  const codeEl = el('div', { class: 'tv-code', 'aria-live': 'polite' }, '··· ···');
  const msg = el('p', { class: 'card-sub' }, 'Pidiendo un código…');
  let alive = true;
  let timer = null;
  const stop = () => { alive = false; clearTimeout(timer); };
  box.append(brand, el('div', { class: 'login-box tv-code-box' },
    el('strong', {}, 'Entrar con un código'),
    el('span', { class: 'card-sub' }, 'En tu celular abre TicoVibes → Perfil → «Entrar en una tele» y escribe este código:'),
    codeEl, msg,
    el('button', { type: 'button', class: 'link-button', onclick: () => { stop(); box.replaceChildren(); showLoginForm(box, brand); } }, 'Mejor entrar con correo y PIN')));
  const start = async () => {
    if (!alive) return;
    const r = await fetch('/api/tele/codigo', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device: 'Navegador en la tele' }) }).catch(() => null);
    const body = r ? await r.json().catch(() => ({})) : {};
    if (!r || !r.ok) { msg.textContent = body.error || 'No se pudo pedir un código. Revisa la conexión con el servidor.'; return; }
    codeEl.textContent = `${body.code.slice(0, 3)} ${body.code.slice(3)}`;
    const until = Date.now() + body.expiresIn * 1000;
    const poll = async () => {
      if (!alive || !document.contains(codeEl)) return;
      if (Date.now() > until) { msg.textContent = 'El código venció. Pidiendo otro…'; return start(); }
      const st = await fetch('/api/tele/codigo/estado', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ secret: body.secret }) }).then((x) => x.json()).catch(() => null);
      if (!alive) return;
      if (st && st.status === 'aprobado') {
        stop();
        if (st.user && st.user.theme) applyTheme(st.user.theme);
        box.hidden = true;
        load();
        return;
      }
      if (st && st.status === 'vencido') return start();
      const min = Math.max(1, Math.ceil((until - Date.now()) / 60000));
      msg.textContent = `Esperando la aprobación… el código vence en ${min} min.`;
      timer = setTimeout(poll, 3000);
    };
    poll();
  };
  start();
}

// Perfil: aprobar el código que muestra una tele.
function renderTvApprove(main) {
  const code = el('input', { type: 'text', placeholder: 'Código de 6 letras', maxlength: 7, autocapitalize: 'characters',
    autocomplete: 'off', class: 'tv-code-input' });
  const msg = el('p', { class: 'card-sub' }, 'La tele muestra un código cuando eliges «Entrar con un código». Escríbelo aquí y la tele queda con tu usuario.');
  const form = el('form', { class: 'form' }, code, msg, el('div', { class: 'toolbar' }, el('button', { class: 'primary', type: 'submit' }, 'Aprobar')));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const r = await fetch('/api/tele/aprobar', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: code.value }) });
    const body = await r.json().catch(() => ({}));
    msg.textContent = r.ok ? `Listo: «${body.device}» ya entró con tu usuario. La puedes cerrar en «Mis aparatos».` : (body.error || 'No se pudo aprobar');
    if (r.ok) code.value = '';
  });
  main.append(el('h2', { class: 'row-title' }, 'Entrar en una tele'), form);
}
