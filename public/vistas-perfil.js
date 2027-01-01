// Mi perfil, amigos, Alexa y usuarios.
// Se carga antes de app.js y solo declara: usa lo de app.js (state, el, $, playItem…) cuando alguien abre la pantalla.
'use strict';

// ---------- Mi perfil: tema y PIN ----------
function renderProfile(main) {
  const me = state.me;
  if (!me) return;
  const photoMsg = el('p', { class: 'error' });
  const savePhoto = async (action) => {
    try {
      state.me = await action();
      showUserChip();
      render();
    } catch (e) { photoMsg.textContent = e.message; }
  };
  main.append(el('div', { class: 'show-head' }, avatar(me, 'avatar big-avatar'),
    el('div', {}, el('h2', {}, me.name), el('div', { class: 'card-sub' }, me.isAdmin ? 'Administrador' : 'Usuario'),
      el('div', { class: 'toolbar' },
        el('button', { onclick: () => pickPhoto((f) => savePhoto(() => uploadAvatar(f, '/api/me/avatar'))) }, me.avatar ? 'Cambiar foto' : 'Poner foto'),
        me.avatar ? el('button', { onclick: () => savePhoto(async () => (await fetch('/api/me/avatar', { method: 'DELETE' })).json()) }, 'Quitar foto') : null,
        el('button', { onclick: logout }, 'Cerrar sesión')),
      photoMsg)));
  main.append(resumenBanner());
  main.append(el('h2', { class: 'row-title' }, 'Elige tu tema'));
  setTimeout(() => { if (route().view === 'perfil') main.append(profileExtras()); }, 0);
  const grid = el('div', { class: 'themes' });
  for (const [id, label, colors] of THEMES) {
    grid.append(activate(el('div', { class: 'theme-card' + (me.theme === id ? ' on' : ''), 'data-id': id },
      el('div', { class: 'tc-scene', style: `background-image:url('${themeCard(id)}')` }, el('img', { src: themeLogo(id), alt: '' })),
      el('div', { class: 'tc-body' }, el('strong', {}, label), me.theme === id ? el('span', { class: 'card-sub' }, ' · el tuyo') : null,
        el('div', { class: 'tc-sw' }, ...colors.map((c) => el('i', { style: `background:${c}` }))))),
    async () => {
      const r = await fetch('/api/me', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ theme: id }) });
      if (r.ok) { state.me = await r.json(); applyTheme(state.me.theme); render(); }
    }));
  }
  main.append(grid);

  main.append(el('h2', { class: 'row-title' }, me.hasPin ? 'Cambiar PIN' : 'Poner PIN'));
  const cur = el('input', { type: 'password', inputmode: 'numeric', placeholder: 'PIN actual' });
  const pin = el('input', { type: 'password', inputmode: 'numeric', placeholder: me.isAdmin ? 'PIN nuevo (mínimo 6 números)' : 'PIN nuevo, mínimo 4 números (vacío = sin PIN)' });
  const msg = el('p', { class: 'card-sub' });
  const form = el('form', { class: 'form' }, me.hasPin ? cur : null, pin, msg,
    el('div', { class: 'toolbar' }, el('button', { class: 'primary', type: 'submit' }, 'Guardar PIN')));
  form.querySelectorAll('input').forEach((i) => { i.style.width = '100%'; i.style.margin = '4px 0'; i.className = 'pin-input'; });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const r = await fetch('/api/me', { method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: pin.value, currentPin: cur.value }) });
    const body = await r.json();
    msg.textContent = r.ok ? 'Listo, PIN guardado.' : body.error;
    if (r.ok) { state.me = body; cur.value = ''; pin.value = ''; }
  });
  main.append(form);
  renderEmailForm(main, me);
  renderFriends(main);
  if (!state.publicMode) renderTvApprove(main);
  renderVideoPrefs(main);
  if (!state.publicMode && typeof renderVideoTvPrefs === 'function') renderVideoTvPrefs(main); // modo cine, diálogos, clips, Trakt
  main.append(el('h2', { class: 'row-title' }, 'Música'));
  main.append(el('div', { class: 'form' }, el('label', {}, 'Volumen parejo: ', levelSelect()),
    el('p', { class: 'card-sub' }, 'Baja un poco las canciones que vienen muy fuertes, para que todas suenen parecido seguidas. «Por álbum» baja todo el disco por igual. Se guarda en este aparato.')));
  renderAlexaLink(main);
  if (typeof renderScrobble === 'function') renderScrobble(main); // Last.fm y ListenBrainz (musica-extra.js)
}

// Correo para recuperar la contraseña si se le olvida.
function renderEmailForm(main, me) {
  main.append(el('h2', { class: 'row-title' }, 'Tu correo'));
  const email = el('input', { type: 'email', placeholder: 'tu@correo.com', value: me.email || '', autocomplete: 'email' });
  const cur = el('input', { type: 'password', inputmode: 'numeric', placeholder: 'Tu PIN actual (para cambiar el correo)' });
  const msg = el('p', { class: 'card-sub' });
  const form = el('form', { class: 'form' },
    el('p', { class: 'card-sub' }, 'Con este correo y tu PIN entras a TicoVibes. Si se te olvida el PIN, te mandamos aquí un link para poner uno nuevo. Solo lo ven tus amigos cuando te agregan.'),
    email, me.hasPin ? cur : null, msg,
    el('div', { class: 'toolbar' }, el('button', { class: 'primary', type: 'submit' }, 'Guardar correo')));
  form.querySelectorAll('input').forEach((i) => { i.style.width = '100%'; i.style.margin = '4px 0'; });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const r = await fetch('/api/me', { method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email.value.trim(), currentPin: cur.value }) });
    const body = await r.json();
    msg.textContent = r.ok ? 'Listo, correo guardado.' : body.error;
    if (r.ok) { state.me = body; cur.value = ''; }
  });
  main.append(form);
}

// Ventana al entrar para quien no tiene correo (o PIN): no se puede cerrar hasta guardarlos.
function openCompleteAccount(me) {
  if (document.querySelector('dialog.complete-dialog')) return;
  const dlg = el('dialog', { class: 'radio-dialog complete-dialog' });
  const email = el('input', { type: 'email', placeholder: 'tu@correo.com', autocomplete: 'email', autocapitalize: 'off' });
  const min = me.isAdmin ? 6 : 4;
  const pin = el('input', { type: 'password', inputmode: 'numeric', autocomplete: 'new-password', placeholder: `PIN nuevo (${min} números o más)` });
  const pin2 = el('input', { type: 'password', inputmode: 'numeric', autocomplete: 'new-password', placeholder: 'Repite el PIN' });
  const err = el('p', { class: 'error', role: 'alert' });
  const btn = el('button', { class: 'primary', type: 'submit' }, 'Guardar');
  const form = el('form', { class: 'complete-form' },
    el('h3', {}, me.needsEmail ? 'Pon tu correo electrónico' : 'Ponle un PIN a tu cuenta'),
    el('p', { class: 'card-sub' }, me.needsEmail
      ? 'Desde ahora se entra a TicoVibes con el correo y el PIN. Escríbelo una vez y queda guardado; también sirve para recuperar el PIN si se te olvida.'
      : 'Desde ahora se entra a TicoVibes con el correo y el PIN.'),
    me.needsEmail ? email : null, me.needsPin ? pin : null, me.needsPin ? pin2 : null, err,
    el('div', { class: 'dialog-actions' }, btn));
  form.querySelectorAll('input').forEach((i) => { i.style.width = '100%'; i.style.margin = '4px 0'; });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    if (me.needsPin) {
      if (!/^\d+$/.test(pin.value) || pin.value.length < min) { err.textContent = `El PIN debe tener ${min} números o más`; return; }
      if (pin.value !== pin2.value) { err.textContent = 'Los PIN no coinciden'; return; }
    }
    btn.disabled = true;
    try {
      const r = await fetch('/api/me/completar', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.value.trim(), pin: pin.value }) });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) { err.textContent = body.error || 'No se pudo guardar'; return; }
      state.me = { ...state.me, email: body.email, hasPin: body.hasPin, needsEmail: false, needsPin: false };
      dlg.close(); dlg.remove();
    } finally { btn.disabled = false; }
  });
  dlg.addEventListener('cancel', (e) => e.preventDefault()); // Escape no la cierra
  dlg.append(form);
  document.body.append(dlg);
  dlg.showModal();
  setTimeout(() => (me.needsEmail ? email : pin).focus(), 0);
}

// Amigos: solo ellos ven tus playlists compartidas, lo que escuchas y lo que ves. Se agregan por correo.
async function renderFriends(main) {
  const box = el('section', { class: 'friends' });
  main.append(box);
  const email = el('input', { type: 'email', placeholder: 'Correo de tu amigo', autocomplete: 'off', autocapitalize: 'off' });
  email.style.width = '100%';
  const msg = el('p', { class: 'card-sub', role: 'status' });
  const list = el('div');
  const api = async (method, url, body) => {
    const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || 'No se pudo');
    return data;
  };
  const row = (who, sub, ...buttons) => el('div', { class: 'friend-row' }, who ? avatar(who) : el('span', { class: 'avatar' }, '✉'),
    el('div', { class: 'friend-text' }, el('strong', {}, who ? who.name : sub), who && sub ? el('div', { class: 'card-sub' }, sub) : null),
    el('div', { class: 'toolbar' }, ...buttons));
  const draw = (d) => {
    list.replaceChildren();
    const act = (label, fn, cls = '') => el('button', { class: cls, onclick: async () => {
      try { draw(await fn()); msg.textContent = ''; } catch (e) { msg.textContent = e.message; }
    } }, label);
    if (d.incoming.length) {
      list.append(el('h3', { class: 'row-title' }, 'Te quieren agregar'));
      for (const r of d.incoming) list.append(row(r.user, 'Quiere ser tu amigo',
        act('Aceptar', () => api('POST', `/api/me/friends/requests/${r.id}/accept`), 'primary'),
        act('Rechazar', () => api('DELETE', `/api/me/friends/requests/${r.id}`))));
    }
    list.append(el('h3', { class: 'row-title' }, d.friends.length ? `Tus amigos (${d.friends.length})` : 'Tus amigos'));
    if (!d.friends.length) list.append(el('p', { class: 'card-sub' }, 'Todavía no tienes amigos en TicoVibes.'));
    for (const f of d.friends) list.append(row(f, '', act('Quitar', async () => {
      if (!confirm(`¿Quitar a ${f.name} de tus amigos? Ya no verán lo del otro.`)) return d;
      return api('DELETE', `/api/me/friends/${f.id}`);
    })));
    if (d.outgoing.length) {
      list.append(el('h3', { class: 'row-title' }, 'Esperando respuesta'));
      for (const r of d.outgoing) list.append(row(null, r.email, act('Cancelar', () => api('DELETE', `/api/me/friends/requests/${r.id}`))));
    }
  };
  const form = el('form', { class: 'form' }, email, el('div', { class: 'toolbar' }, el('button', { class: 'primary', type: 'submit' }, 'Mandar solicitud')));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!email.value.trim()) return;
    try { const d = await api('POST', '/api/me/friends', { email: email.value.trim() }); draw(d); msg.textContent = d.message; email.value = ''; }
    catch (err) { msg.textContent = err.message; }
  });
  box.append(el('h2', { class: 'row-title' }, 'Amigos'),
    el('p', { class: 'card-sub' }, 'Nadie ve lo tuyo (playlists compartidas, lo que escuchas y lo que ves) a menos que sea tu amigo. Agrega a alguien con su correo: cuando acepte, se ven los dos.'),
    form, msg, list);
  try { draw(await api('GET', '/api/me/friends')); } catch (e) { msg.textContent = e.message; }
}

// Alexa: cada persona une su Echo a su perfil diciéndole un código de 4 números.
async function renderAlexaLink(main) {
  const info = await fetch('/api/me/alexa').then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (!info || !info.enabled) return;
  const box = el('section', { class: 'alexa-link' });
  const status = el('p', { class: 'card-sub' });
  const codeArea = el('div');
  const showStatus = (n) => {
    status.textContent = n ? `Tienes ${n === 1 ? 'un dispositivo Alexa vinculado' : `${n} dispositivos Alexa vinculados`} a tu perfil.`
      : 'Ningún dispositivo Alexa usa tu perfil todavía.';
    unlink.hidden = !n;
  };
  const unlink = el('button', { onclick: async () => {
    if (!confirm('¿Desvincular tus dispositivos Alexa?')) return;
    const r = await fetch('/api/me/alexa', { method: 'DELETE' });
    if (r.ok) showStatus(0);
  } }, 'Desvincular');
  const getCode = el('button', { class: 'primary', onclick: async () => {
    const r = await fetch('/api/me/alexa', { method: 'POST' });
    if (!r.ok) return;
    const { code } = await r.json();
    codeArea.replaceChildren(
      el('div', { class: 'alexa-code' }, code.split('').join(' ')),
      el('p', {}, 'Dile a tu Echo: ', el('strong', {}, `"Alexa, pídele a tico vibes vincular el código ${code}"`)),
      el('p', { class: 'card-sub' }, 'El código sirve 10 minutos y una sola vez.'));
  } }, 'Vincular Alexa');
  showStatus(info.linked);
  box.append(el('h2', { class: 'row-title' }, 'Alexa'),
    el('p', { class: 'card-sub' }, 'Vincula tu Echo para que use tu perfil: al pedirle una serie, sigue donde tú ibas.'),
    status, el('div', { class: 'toolbar' }, getCode, unlink), codeArea);
  if (state.me && state.me.isAdmin && !state.publicMode) box.append(...alexaAdminTools());
  main.append(box);
}

// Solo admin: bajar el modelo de Alexa con los nombres de la biblioteca y ver qué ha oído Alexa.
function alexaAdminTools() {
  const idioma = el('select', {}, ...['es-US', 'es-MX', 'es-ES'].map((v) => el('option', { value: v }, v)));
  const bajar = el('button', { onclick: () => { location.href = `/api/admin/alexa-modelo?idioma=${idioma.value}`; } }, 'Bajar modelo de Alexa');
  const list = el('div', { class: 'voz-historial' });
  const ver = el('button', { onclick: async () => {
    const rows = await fetch('/api/admin/voz').then((r) => (r.ok ? r.json() : [])).catch(() => []);
    if (!rows.length) { list.replaceChildren(el('p', { class: 'card-sub' }, 'Todavía no hay nada.')); return; }
    list.replaceChildren(...rows.slice(0, 40).map((x) => el('p', { class: 'card-sub' },
      `${new Date(x.at).toLocaleString('es-CR', { dateStyle: 'short', timeStyle: 'short' })} · `,
      el('strong', {}, x.event === 'fallo' ? 'No pudo sonar' : x.event === 'no entendió' ? 'No entendió la frase' : `«${x.heard || ''}»`),
      ` → ${x.error || x.result || ''}`)));
  } }, 'Lo que oyó Alexa');
  return [
    el('h3', {}, 'Que Alexa entienda mejor (administrador)'),
    el('p', { class: 'card-sub' }, 'El modelo trae los artistas, álbumes y canciones de tu biblioteca. Pégalo en la consola de Alexa ' +
      '(Build → Interaction Model → JSON Editor), toca Save y Build. Repítelo cuando agregues mucha música.'),
    el('div', { class: 'toolbar' }, idioma, bajar, ver), list,
  ];
}

// ---------- Usuarios (solo administrador) ----------
async function renderUsersAdmin(main) {
  const list = await fetch('/api/admin/users').then((r) => r.json());
  const section = el('section', { class: 'users-admin' });
  section.append(el('h2', { class: 'row-title' }, `Usuarios (${list.length})`),
    el('p', { class: 'card-sub' }, 'Cada persona tiene su propio "Continuar viendo" y su tema. El PIN es opcional, menos para administradores.'));
  const themeName = (id) => (THEMES.find(([t]) => t === id) || [, id])[1];
  const call = async (method, path, body) => {
    const r = await fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    if (!r.ok) alert((await r.json()).error || 'No se pudo');
    load();
  };
  for (const u of list) {
    section.append(el('div', { class: 'urow' }, avatar(u),
      el('div', { class: 'uname' }, el('strong', {}, u.name),
        el('div', { class: 'card-sub' }, [u.isAdmin ? 'Administrador' : u.kids ? KIDS_LABEL[u.kids] : 'Usuario', u.hasPin ? 'con PIN' : 'sin PIN', themeName(u.theme), u.email || 'sin correo'].join(' · '))),
      kidsSelect(u, (k) => call('PUT', `/api/admin/users/${u.id}`, { kids: k })),
      el('button', { onclick: () => pickPhoto(async (f) => { try { await uploadAvatar(f, `/api/admin/users/${u.id}/avatar`); } catch (e) { alert(e.message); } load(); }) }, 'Foto'),
      el('button', { onclick: () => { const v = prompt(`PIN nuevo para ${u.name}${u.isAdmin ? '' : ' (vacío = sin PIN)'}:`); if (v !== null) call('PUT', `/api/admin/users/${u.id}`, { pin: v }); } }, 'PIN'),
      el('button', { onclick: () => { const v = prompt(`Correo de ${u.name} para recuperar la contraseña (vacío = sin correo):`, u.email || ''); if (v !== null) call('PUT', `/api/admin/users/${u.id}`, { email: v.trim() }); } }, 'Correo'),
      el('button', { onclick: () => call('PUT', `/api/admin/users/${u.id}`, { isAdmin: !u.isAdmin }) }, u.isAdmin ? 'Quitar admin' : 'Hacer admin'),
      u.id === state.me.id ? null : el('button', { onclick: () => { if (confirm(`¿Eliminar a ${u.name}? Se borra su progreso.`)) call('DELETE', `/api/admin/users/${u.id}`); } }, 'Eliminar')));
  }
  const name = el('input', { type: 'text', placeholder: 'Nombre' });
  const pin = el('input', { type: 'password', inputmode: 'numeric', placeholder: 'PIN (opcional, mínimo 4 números; 6 si es administrador)' });
  const isAdmin = el('input', { type: 'checkbox' });
  const kids = kidsSelect({ kids: 0 }, () => { if (Number(kids.value)) isAdmin.checked = false; });
  const email = el('input', { type: 'email', placeholder: 'Correo (opcional, para recuperar la contraseña)' });
  email.style.width = '100%';
  const form = el('form', { class: 'form' }, el('h3', {}, 'Agregar usuario'),
    el('label', {}, 'Nombre'), name, el('label', {}, 'PIN'), pin, el('label', {}, 'Correo'), email,
    el('label', { class: 'check' }, isAdmin, ' Administrador'),
    el('label', {}, 'Perfil infantil (solo ve películas y series para esa edad)'), kids,
    el('div', { class: 'toolbar' }, el('button', { class: 'primary', type: 'submit' }, 'Agregar')));
  pin.style.width = '100%';
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    call('POST', '/api/admin/users', { name: name.value, pin: pin.value, isAdmin: isAdmin.checked && !Number(kids.value), email: email.value.trim(), kids: Number(kids.value) });
  });
  section.append(form);
  main.append(section);
}
