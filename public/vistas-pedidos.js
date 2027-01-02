// Identificar (buscar en internet) y Pedidos.
// Se carga antes de app.js y solo declara: usa lo de app.js (state, el, $, playItem…) cuando alguien abre la pantalla.
'use strict';

// ---------- Identificar: buscar en internet una canción, película o serie y pedirla ----------
const ID_TYPES = [['cancion', 'Canción', 'Ej.: Debi Nova - Gran Ola'], ['pelicula', 'Película', 'Ej.: Coco'], ['serie', 'Serie', 'Ej.: La Casa de Papel']];
function openIdentifyDialog(type = 'cancion', query = '') {
  const dlg = el('dialog', { class: 'radio-dialog identify-dialog' });
  const tabs = el('div', { class: 'radio-tabs' });
  const input = el('input', { type: 'search', maxlength: 150, autocomplete: 'off' });
  input.value = query;
  const go = el('button', { class: 'primary', type: 'submit' }, 'Buscar');
  const results = el('div', { class: 'radio-results id-results' });
  const help = el('p', { class: 'card-sub' });
  let added = false;
  const close = () => { dlg.close(); dlg.remove(); if (added && route().sub === 'pedidos') render(); };
  const setType = (t) => {
    type = t;
    const [, label, ph] = ID_TYPES.find(([v]) => v === t);
    input.placeholder = ph;
    help.textContent = t === 'cancion'
      ? 'Escribe lo que te acuerdes: el nombre, un pedazo del nombre o «artista - canción». Toca la correcta para pedirla.'
      : `Escribe el nombre de la ${label.toLowerCase()} (en español o en inglés). Toca la correcta para pedirla.`;
    tabs.querySelectorAll('.radio-tab').forEach((b) => b.classList.toggle('active', b.dataset.t === t));
    results.replaceChildren();
    if (input.value.trim().length >= 2) search();
  };
  const ask = async (btn, r, kind) => {
    btn.disabled = true;
    const body = kind === 'album'
      ? { kind, artist: r.artist, title: r.album, year: r.year, image: r.image }
      : { kind, artist: r.artist || '', title: r.title, year: r.year, image: r.image, extId: r.extId };
    const res = await fetch('/api/requests', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const out = await res.json().catch(() => ({}));
    if (res.ok) { btn.textContent = 'Pedido ✓'; btn.className = 'secondary'; added = true; state.requestsPending += state.me && state.me.isAdmin ? 1 : 0; }
    else { btn.disabled = false; alert(out.error || 'No se pudo pedir'); }
  };
  const row = (r) => {
    const sub = r.type === 'cancion'
      ? [r.artist, r.album, r.year].filter(Boolean).join(' · ')
      : [r.year, r.original].filter(Boolean).join(' · ');
    const actions = el('div', { class: 'id-actions' });
    if (r.have) actions.append(el('span', { class: 'req-status agregado' }, 'Ya está'));
    const pedir = el('button', { class: r.have ? 'secondary' : 'primary' }, 'Pedir');
    pedir.addEventListener('click', () => ask(pedir, r, r.type));
    actions.append(pedir);
    if (r.type === 'cancion' && r.album && r.album !== r.title) {
      const alb = el('button', { class: 'secondary', title: `Pedir el álbum «${r.album}» entero` }, 'Pedir álbum');
      alb.addEventListener('click', () => ask(alb, r, 'album'));
      actions.append(alb);
    }
    const img = el('img', { src: r.image || '', alt: '', loading: 'lazy' });
    img.addEventListener('error', () => { img.style.visibility = 'hidden'; });
    return el('div', { class: `radio-row id-row ${r.type}` }, img,
      el('div', { class: 'radio-row-text' }, el('div', { class: 'card-title' }, r.title),
        el('div', { class: 'card-sub' }, sub),
        r.overview ? el('div', { class: 'id-overview' }, r.overview) : null),
      actions);
  };
  let seq = 0;
  const search = async () => {
    const q = input.value.trim();
    if (q.length < 2) return;
    const mine = ++seq;
    results.replaceChildren(el('p', { class: 'card-sub' }, 'Buscando en internet…'));
    const res = await fetch(`/api/identify?type=${type}&q=${encodeURIComponent(q)}`).catch(() => null);
    const out = res ? await res.json().catch(() => ({})) : { error: 'Sin conexión con TicoVibes' };
    if (mine !== seq) return;
    if (!res || !res.ok) { results.replaceChildren(el('p', { class: 'error' }, out.error || 'No se pudo buscar')); return; }
    if (!out.results.length) {
      results.replaceChildren(el('p', { class: 'card-sub' }, 'No encontré nada con eso. Prueba con otras palabras, o pídelo a mano en el formulario de Pedidos.'));
      return;
    }
    results.replaceChildren(...out.results.map(row));
    // La canción es de una banda sonora: se propone la película o serie para pedirla.
    if (out.related && out.related.length) {
      results.append(el('div', { class: 'card-sub id-related' }, '🎬 Esta canción sale en una banda sonora. ¿Buscabas la película o la serie?'),
        ...out.related.map(row));
    }
  };
  for (const [v, label] of ID_TYPES) {
    const b = el('button', { class: 'radio-tab', type: 'button' }, label);
    b.dataset.t = v;
    b.addEventListener('click', () => setType(v));
    tabs.append(b);
  }
  const form = el('form', { class: 'id-search' }, input, go);
  form.addEventListener('submit', (e) => { e.preventDefault(); search(); });
  dlg.append(el('h3', {}, '🔎 Identificar y pedir'), tabs, help, form, results,
    el('div', { class: 'dialog-actions' }, el('button', { class: 'secondary', onclick: close }, 'Listo')));
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  document.body.append(dlg);
  dlg.showModal();
  setType(type);
  input.focus();
}
function identifyButton(type, label) {
  return el('button', { class: 'secondary id-open', onclick: () => openIdentifyDialog(type) }, `🔎 ${label}`);
}

// ---------- Pedidos ----------
const REQ_KINDS = [['album', 'Álbum'], ['cancion', 'Canción'], ['artista', 'Artista'], ['pelicula', 'Película'], ['serie', 'Serie']];
const REQ_STATUS = { pendiente: 'Pendiente', agregado: 'Agregado ✓', rechazado: 'Rechazado' };

// Formulario chico para corregir artista, nombre o año de un pedido. Al guardar, el server lo vuelve a
// comparar con la biblioteca y, si ya está, lo pasa solo a «Agregado».
function requestEditor(x, call) {
  const video = x.kind === 'pelicula' || x.kind === 'serie';
  const fields = [];
  const artist = video ? null : el('input', { type: 'text', value: x.artist || '', maxlength: 120, placeholder: 'Artista' });
  const title = x.kind === 'artista' ? null : el('input', { type: 'text', value: x.title || '', maxlength: 160, placeholder: 'Nombre' });
  const year = video ? el('input', { type: 'text', value: x.year || '', maxlength: 4, inputmode: 'numeric', placeholder: 'Año', class: 'req-year' }) : null;
  if (artist) fields.push(artist);
  if (title) fields.push(title);
  if (year) fields.push(year);
  const form = el('form', { class: 'req-edit', hidden: true },
    el('div', { class: 'card-sub' }, 'Escríbelo igual que en la biblioteca: si coincide, pasa solo a «Agregado».'),
    el('div', { class: 'req-edit-fields' }, ...fields),
    el('div', { class: 'toolbar' }, el('button', { class: 'primary', type: 'submit' }, 'Guardar'),
      el('button', { type: 'button', onclick: () => { form.hidden = true; } }, 'Cancelar')));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const data = {};
    if (artist) data.artist = artist.value;
    if (title) data.title = title.value;
    if (year) data.year = year.value;
    call('PUT', x.id, data);
  });
  return form;
}

// Filtro del administrador: ver solo los pedidos de una persona ('' = todos). Se mantiene al atender un pedido.
let reqPerson = '';
function requestPeople(list) {
  const people = new Map();
  for (const x of list) {
    const p = people.get(x.userId);
    if (p) p.count += 1; else people.set(x.userId, { id: x.userId, name: x.userName || 'Sin nombre', count: 1 });
  }
  return [...people.values()].sort((a, b) => a.name.localeCompare(b.name, 'es'));
}

async function renderRequests(body) {
  const admin = state.me && state.me.isAdmin;
  body.append(el('h2', { class: 'music-h' }, 'Pedidos'),
    el('p', { class: 'card-sub' }, admin
      ? 'Lo que la familia quiere escuchar y ver. Cuando llega a la biblioteca pasa solo a Agregado; si no coincide, corrige el nombre con Editar.'
      : '¿Falta algo? Pide una canción, un álbum, un artista, una película o una serie y aquí verás cuando esté agregado.'),
    el('div', { class: 'toolbar id-toolbar' }, el('button', { class: 'primary', onclick: () => openIdentifyDialog('cancion') }, '🔎 Identificar y pedir'),
      el('span', { class: 'card-sub' }, '¿No sabes el nombre exacto? Búscalo en internet y toca el correcto.')));

  // Formulario para pedir
  const kind = el('select', {}, ...REQ_KINDS.map(([v, l]) => el('option', { value: v }, l)));
  const artist = el('input', { type: 'text', placeholder: 'Ej.: Debi Nova', maxlength: 120 });
  const title = el('input', { type: 'text', placeholder: 'Ej.: Gran Ola', maxlength: 160 });
  const titleLabel = el('label', {}, 'Nombre del álbum');
  const note = el('input', { type: 'text', placeholder: 'Opcional: versión, año, en Dolby Atmos…', maxlength: 500 });
  const err = el('p', { class: 'error' });
  const artistLabel = el('label', {}, 'Artista');
  const syncKind = () => {
    const k = kind.value;
    titleLabel.textContent = { cancion: 'Nombre de la canción', pelicula: 'Nombre de la película', serie: 'Nombre de la serie' }[k] || 'Nombre del álbum';
    title.placeholder = { pelicula: 'Ej.: Coco', serie: 'Ej.: La Casa de Papel' }[k] || 'Ej.: Gran Ola';
    title.hidden = titleLabel.hidden = k === 'artista';
    artist.hidden = artistLabel.hidden = k === 'pelicula' || k === 'serie';
  };
  kind.addEventListener('change', syncKind);
  const form = el('form', { class: 'form req-form' }, el('h3', {}, 'Pedir a mano'),
    el('label', {}, '¿Qué quieres pedir?'), kind, artistLabel, artist, titleLabel, title,
    el('label', {}, 'Nota'), note, err,
    el('div', { class: 'toolbar' }, el('button', { class: 'primary', type: 'submit' }, 'Enviar pedido')));
  form.querySelectorAll('input, select').forEach((i) => { i.style.width = '100%'; });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const r = await fetch('/api/requests', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: kind.value, artist: artist.value, title: title.value, note: note.value }) });
    const data = await r.json();
    if (!r.ok) { err.textContent = data.error; return; }
    reqPerson = '';
    location.hash = '#/musica/pedidos';
    render();
  });
  body.append(form);
  syncKind();

  const list = await fetch('/api/requests').then((r) => r.json()).catch(() => []);
  if (route().sub !== 'pedidos') return;
  const call = async (method, id, data) => {
    const r = await fetch(`/api/requests/${id}`, { method, headers: { 'Content-Type': 'application/json' }, body: data ? JSON.stringify(data) : undefined });
    if (!r.ok) alert((await r.json()).error || 'No se pudo');
    if (admin) load(); else render();
  };
  const people = admin ? requestPeople(list) : [];
  // Si a esa persona ya no le quedan pedidos, se vuelven a ver todos.
  if (!people.some((p) => p.id === reqPerson)) reqPerson = '';
  const rowsBox = el('div');
  if (people.length > 1) {
    const pick = el('select', { 'aria-label': 'Pedidos de' }, el('option', { value: '' }, `Todos (${list.length})`),
      ...people.map((p) => el('option', { value: p.id }, `${p.name} (${p.count})`)));
    pick.value = reqPerson;
    pick.addEventListener('change', () => { reqPerson = pick.value; drawRows(); });
    body.append(el('div', { class: 'toolbar req-filter' }, el('span', { class: 'card-sub' }, 'Pedidos de'), pick));
  }
  body.append(rowsBox);
  const drawRows = () => {
    rowsBox.replaceChildren();
    drawRequests(rowsBox, reqPerson ? list.filter((x) => x.userId === reqPerson) : list, admin, call);
  };
  drawRows();
}

function drawRequests(body, list, admin, call) {
  const sections = admin
    ? [['Pendientes', list.filter((x) => x.status === 'pendiente')], ['Atendidos', list.filter((x) => x.status !== 'pendiente')]]
    : [['Mis pedidos', list]];
  for (const [label, rows] of sections) {
    body.append(el('h3', { class: 'music-h3' }, `${label} (${rows.length})`));
    if (!rows.length) { body.append(el('p', { class: 'card-sub' }, admin && label === 'Pendientes' ? 'No hay pedidos pendientes. ¡Pura vida!' : 'Todavía no hay pedidos.')); continue; }
    const box = el('div', { class: 'req-list' });
    for (const x of rows) {
      const what = x.kind === 'artista' ? x.artist : [x.title, x.artist].filter(Boolean).join(' — ') + (x.year && (x.kind === 'pelicula' || x.kind === 'serie') ? ` (${x.year})` : '');
      const kindLabel = (REQ_KINDS.find(([v]) => v === x.kind) || [, ''])[1];
      const meta = [kindLabel, admin ? `pedido por ${x.userName}` : null, new Date(x.createdAt).toLocaleDateString('es-CR')].filter(Boolean).join(' · ');
      const actions = el('div', { class: 'req-actions' });
      if (admin) {
        if (x.status !== 'agregado') actions.append(el('button', { class: 'primary', onclick: () => call('PUT', x.id, { status: 'agregado' }) }, 'Agregado'));
        if (x.status !== 'rechazado') actions.append(el('button', { onclick: () => {
          const why = prompt('¿Por qué no se puede agregar? (opcional, lo verá el usuario)', x.adminNote || '');
          if (why !== null) call('PUT', x.id, { status: 'rechazado', adminNote: why });
        } }, 'Rechazar'));
        if (x.status !== 'pendiente') actions.append(el('button', { onclick: () => call('PUT', x.id, { status: 'pendiente' }) }, 'Volver a pendiente'));
      }
      // Corregir el nombre: si no coincide con cómo está en la biblioteca, no se marca solo como agregado.
      const editor = x.status === 'pendiente' || admin ? requestEditor(x, call) : null;
      if (editor) actions.append(el('button', { onclick: () => { editor.hidden = !editor.hidden; if (!editor.hidden) editor.querySelector('input').focus(); } }, 'Editar'));
      if (admin || x.status === 'pendiente') actions.append(el('button', { onclick: () => { if (confirm('¿Borrar este pedido?')) call('DELETE', x.id); } }, 'Borrar'));
      const pic = x.image ? el('img', { class: `req-pic ${x.kind}`, src: x.image, alt: '', loading: 'lazy', onerror: (e) => e.target.remove() }) : null;
      box.append(el('div', { class: `req-row ${x.status}` }, pic,
        el('div', { class: 'req-main' },
          el('div', { class: 'req-what' }, what, el('span', { class: `req-status ${x.status}` }, REQ_STATUS[x.status] || x.status)),
          el('div', { class: 'card-sub' }, meta),
          x.note ? el('div', { class: 'req-note' }, `“${x.note}”`) : null,
          x.adminNote ? el('div', { class: 'req-note admin' }, `Respuesta: ${x.adminNote}`) : null,
          editor),
        actions));
    }
    body.append(box);
  }
}
