// Panel de control del administrador (quién está viendo, reportes, límites, aparatos, historial, registro y
// correo semanal), «Mis aparatos» en el perfil, el botón de reportar un problema y el mensaje del administrador.
'use strict';

const jget = (u) => fetch(u).then((r) => (r.ok ? r.json() : null)).catch(() => null);
const jsend = async (method, u, body) => {
  const r = await fetch(u, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'No se pudo');
  return d;
};
const fmtWhen = (ms) => (ms ? new Date(ms).toLocaleString('es-CR', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : 'nunca');
const fmtMin = (m) => (m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`);
const Q_LABEL = { '': 'Sin tope', 480: '480p', 720: '720p', 1080: '1080p', 2160: '4K' };

// ---------- Mensaje del administrador (por ejemplo al detener lo que se estaba viendo) ----------
function showNotice(text) {
  const close = () => dlg.remove();
  const dlg = el('dialog', { class: 'notice-dialog' }, el('h3', {}, 'Mensaje del administrador'), el('p', {}, text),
    el('div', { class: 'dialog-actions' }, el('button', { class: 'primary', onclick: close }, 'Entendido')));
  document.body.append(dlg);
  dlg.showModal();
}
setInterval(async () => {
  if (!state.me || document.hidden) return;
  const m = await jget('/api/me/mensaje');
  if (m && m.text) showNotice(m.text);
}, 20000);

// ---------- Reportar un problema ----------
function openReport(itemId, title) {
  const kinds = [['subtitulos', 'Subtítulos malos o desfasados'], ['audio', 'Audio malo o en otro idioma'], ['video', 'El video se ve mal o se traba'],
    ['titulo', 'Título, portada o información equivocada'], ['episodio', 'Episodio equivocado o en desorden'], ['otro', 'Otro problema']];
  const sel = el('select', {}, ...kinds.map(([v, l]) => el('option', { value: v }, l)));
  const note = el('textarea', { rows: 3, maxlength: 300, placeholder: 'Cuéntale al administrador qué pasa (opcional)' });
  const msg = el('p', { class: 'error' });
  const close = () => dlg.remove();
  const dlg = el('dialog', { class: 'report-dialog' }, el('h3', {}, 'Reportar un problema'), el('p', { class: 'card-sub' }, title),
    el('label', {}, '¿Qué problema tiene?', sel), el('label', {}, 'Detalle', note), msg,
    el('div', { class: 'dialog-actions' }, el('button', { onclick: close }, 'Cancelar'),
      el('button', { class: 'primary', onclick: async () => {
        try { await jsend('POST', '/api/reportes', { itemId, kind: sel.value, note: note.value }); close(); showToast('Reporte enviado. El administrador lo va a revisar.'); }
        catch (e) { msg.textContent = e.message; }
      } }, 'Enviar')));
  document.body.append(dlg);
  dlg.showModal();
}
function reportButton(itemId, title) {
  if (state.publicMode) return null;
  return el('button', { class: 'secondary', title: 'Avísale al administrador si algo está mal', onclick: (e) => { e.stopPropagation(); openReport(itemId, title); } }, '⚑ Reportar un problema');
}
function showToast(text) {
  const t = el('div', { class: 'toast' }, text);
  document.body.append(t);
  setTimeout(() => t.remove(), 4000);
}

// ---------- Perfil: mis aparatos y el correo semanal ----------
function sessionRows(list, onClose) {
  return el('div', { class: 'ctl-list' }, ...list.map((s) => el('div', { class: 'ctl-row' },
    el('div', {}, el('strong', {}, s.device), s.current ? el('span', { class: 'card-sub' }, ' · este aparato') : null,
      el('div', { class: 'card-sub' }, `Entró ${fmtWhen(s.createdAt)} · última vez ${fmtWhen(s.lastSeen)}`)),
    s.current ? null : el('button', { onclick: () => onClose(s) }, 'Cerrar sesión'))));
}
function profileExtras() {
  const box = el('div');
  const draw = async () => {
    const d = await jget('/api/me/sesiones');
    const me = await jget('/api/me');
    if (!d) return;
    const mail = el('input', { type: 'checkbox', checked: me && me.boletin !== false });
    mail.addEventListener('change', () => jsend('PUT', '/api/me/boletin', { on: mail.checked }).catch(() => {}));
    box.replaceChildren(
      el('h2', { class: 'row-title' }, 'Mis aparatos'),
      el('p', { class: 'card-sub' }, 'Aquí están los aparatos donde tu cuenta sigue abierta. Si no reconoces uno, ciérralo y cambia tu PIN.'),
      sessionRows(d.sessions, async (s) => { await jsend('DELETE', `/api/me/sesiones/${s.id}`).catch(() => {}); draw(); }),
      me && me.email ? el('label', { class: 'ctl-check' }, mail, ' Recibir el correo de los domingos con lo nuevo') : null,
      typeof securityBox === 'function' ? securityBox() : null);
  };
  draw();
  return box;
}

// ---------- Panel de control ----------
let controlTimer = null;
function nowBody(d, redraw) {
  if (!d.now.length) return el('p', { class: 'card-sub' }, 'Nadie está viendo ni escuchando nada.');
  return el('div', { class: 'ctl-list' }, ...d.now.map((s) => el('div', { class: 'ctl-row' },
    el('div', {}, el('strong', {}, s.user), ` · ${s.title}`,
      el('div', { class: 'card-sub' }, [s.kind === 'video' ? 'Video' : 'Música', s.mode === 'convertido' ? `convirtiendo (${s.reason || 'sin motivo'})` : s.mode,
        s.device, s.remote ? 'fuera de casa' : 'en casa', `desde ${fmtWhen(s.startedAt)}`].filter(Boolean).join(' · '))),
    el('button', { onclick: async () => {
      const text = prompt(`Mensaje para ${s.user} (opcional):`, '');
      if (text === null) return;
      await jsend('POST', '/api/admin/ahora/detener', { key: s.key, message: text }).catch((e) => alert(e.message));
      redraw();
    } }, 'Detener'))));
}
function reportsBody(d, redraw) {
  const open = d.reports.filter((r) => r.status === 'abierto');
  const done = d.reports.filter((r) => r.status !== 'abierto').slice(0, 10);
  const row = (r) => el('div', { class: 'ctl-row' },
    el('div', {}, el('strong', {}, r.title), ` · ${r.kindLabel}`,
      el('div', { class: 'card-sub' }, `${r.user} · ${fmtWhen(r.at)}${r.note ? ` · «${r.note}»` : ''}${r.status !== 'abierto' ? ` · ${r.status}${r.answer ? `: ${r.answer}` : ''}` : ''}`)),
    r.status === 'abierto' ? el('div', { class: 'toolbar' },
      el('button', { class: 'primary', onclick: async () => {
        const a = prompt('¿Qué se arregló? (opcional, lo verá quien reportó)', '');
        if (a === null) return;
        await jsend('PUT', `/api/admin/reportes/${r.id}`, { status: 'resuelto', answer: a }).catch((e) => alert(e.message)); redraw();
      } }, 'Resuelto'),
      el('button', { onclick: async () => { await jsend('PUT', `/api/admin/reportes/${r.id}`, { status: 'descartado' }).catch(() => {}); redraw(); } }, 'Descartar'),
      // Subtítulos desfasados: se escucha el audio y se corren solos (src/sincronizar.js).
      r.kind === 'subtitulos' ? el('button', { title: 'Escucha el audio del video y corre sus subtítulos hasta que coincidan con la voz', onclick: async (e) => {
        const b = e.currentTarget;
        try {
          const d = await jsend('POST', `/api/admin/reportes/${r.id}/ajustar`);
          b.disabled = true; b.textContent = 'Ajustando…';
          showToast(`Ajustando ${d.tracks.length === 1 ? 'los subtítulos' : `${d.tracks.length} pistas de subtítulos`}. Tarda unos minutos; después marca el reporte como resuelto.`);
        } catch (err) { alert(err.message); }
      } }, 'Ajustar automáticamente') : null)
      : el('button', { onclick: async () => { await jsend('DELETE', `/api/admin/reportes/${r.id}`).catch(() => {}); redraw(); } }, 'Borrar'));
  return el('div', {}, open.length ? el('div', { class: 'ctl-list' }, ...open.map(row)) : el('p', { class: 'card-sub' }, 'No hay reportes pendientes.'),
    done.length ? el('details', {}, el('summary', {}, `Ya atendidos (${done.length})`), el('div', { class: 'ctl-list' }, ...done.map(row))) : null);
}
function limitsBody(d) {
  return el('div', { class: 'ctl-list' }, ...d.users.map((u) => {
    const videos = el('select', {}, ...[0, 1, 2, 3, 4].map((n) => el('option', { value: n, selected: u.videos === n }, n ? `${n} a la vez` : 'Sin límite')));
    const q = el('select', {}, ...['', '1080', '720', '480'].map((v) => el('option', { value: v, selected: u.remoteQ === v }, Q_LABEL[v])));
    const save = () => jsend('PUT', `/api/admin/limites/${u.id}`, { videos: Number(videos.value), remoteQ: q.value }).catch((e) => alert(e.message));
    videos.addEventListener('change', save); q.addEventListener('change', save);
    return el('div', { class: 'ctl-row' }, el('strong', {}, u.name),
      el('div', { class: 'toolbar' }, el('label', {}, 'Videos ', videos), el('label', {}, 'Calidad máxima fuera de casa ', q)));
  }));
}
function historyBody(d) {
  const max = Math.max(1, ...d.days.map((x) => x.video + x.audio));
  const chart = el('div', { class: 'ctl-chart' }, ...d.days.map((x) => el('div', { class: 'ctl-bar', title: `${x.day}: video ${fmtMin(x.video)}, música ${fmtMin(x.audio)}` },
    el('i', { class: 'a', style: `height:${Math.round((x.audio / max) * 100)}%` }), el('i', { class: 'v', style: `height:${Math.round((x.video / max) * 100)}%` }),
    el('span', {}, x.day.slice(8)))));
  return el('div', {}, el('p', { class: 'card-sub' }, 'Minutos por día de las últimas dos semanas. Abajo, video; arriba, música.'), chart,
    d.users.length ? el('p', { class: 'card-sub' }, d.users.map((u) => `${u.user}: ${fmtMin(u.minutes)}`).join(' · ')) : null,
    el('details', {}, el('summary', {}, `Últimas reproducciones (${d.recent.length})`),
      el('div', { class: 'ctl-list' }, ...d.recent.slice(0, 100).map((h) => el('div', { class: 'ctl-row' },
        el('div', {}, el('strong', {}, h.user), ` · ${h.title}`,
          el('div', { class: 'card-sub' }, `${fmtWhen(h.start)} · ${fmtMin(Math.max(1, Math.round((h.end - h.start) / 60000)))} · ${h.mode}${h.remote ? ' · fuera de casa' : ''}`)))))));
}
async function renderControl(main) {
  clearTimeout(controlTimer);
  main.append(el('a', { class: 'back', href: '#/bibliotecas' }, '← Bibliotecas'), el('h2', { class: 'row-title' }, 'Panel de control'));
  const sec = (title) => { const body = el('div', {}, el('p', { class: 'card-sub' }, 'Cargando…')); main.append(el('h3', { class: 'row-title' }, title), body); return body; };
  const now = sec('Ahora mismo');
  const reports = sec('Reportes de problemas');
  const limits = sec('Límites por persona');
  const devices = sec('Aparatos con la sesión abierta');
  const history = sec('Historial de reproducción');
  const mailBox = sec('Correo semanal con lo nuevo');
  const invBox = sec('Invitaciones por enlace');
  const permBox = sec('Bibliotecas que ve cada persona y verificación en dos pasos');
  const homeBox = sec('Señales para la casa inteligente');
  const cleanBox = sec('Sugerencias de limpieza («Se va pronto»)');
  const revBox = sec('Archivos dañados (revisión de madrugada)');
  const dupBox = sec('Duplicados');
  const logBox = sec('Registro de acciones');

  let firstNow = true;
  const drawNow = async () => {
    clearTimeout(controlTimer);
    if (route().view !== 'control') return;
    const d = await jget('/api/admin/ahora');
    if (d && (firstNow || !isInteracting())) { now.replaceChildren(nowBody(d, drawNow)); firstNow = false; }
    controlTimer = setTimeout(drawNow, 5000);
  };
  const drawReports = async () => { const d = await jget('/api/admin/reportes'); if (d) reports.replaceChildren(reportsBody(d, drawReports)); };
  const drawDevices = async () => {
    const d = await jget('/api/admin/sesiones');
    if (!d) return;
    devices.replaceChildren(...d.users.filter((u) => u.sessions.length).map((u) => el('details', {}, el('summary', {}, `${u.name} (${u.sessions.length})`),
      sessionRows(u.sessions, async (s) => { await jsend('DELETE', `/api/admin/sesiones/${s.id}`).catch(() => {}); drawDevices(); }))));
  };
  const drawMail = async () => {
    const d = await jget('/api/admin/boletin');
    if (!d) return;
    const on = el('input', { type: 'checkbox', checked: d.enabled });
    on.addEventListener('change', () => jsend('PUT', '/api/admin/boletin', { enabled: on.checked }).catch(() => {}));
    const msg = el('span', { class: 'card-sub' });
    const n = d.preview.movies.length + d.preview.shows.length + d.preview.albums.length;
    mailBox.replaceChildren(
      el('p', { class: 'card-sub' }, d.mailReady ? `Sale los domingos a las 9 a. m. a ${d.recipients} persona${d.recipients === 1 ? '' : 's'} con correo. Último envío: ${fmtWhen(d.lastSent)}.`
        : 'Falta configurar el correo (Resend) en ⚙ Bibliotecas. Mientras tanto no se manda nada.'),
      el('p', { class: 'card-sub' }, n ? `Esta semana entraron ${d.preview.movies.length} películas, ${d.preview.shows.length} series con episodios nuevos y ${d.preview.albums.length} álbumes.` : 'Esta semana todavía no ha entrado nada nuevo (si no entra nada, no se manda).'),
      el('label', { class: 'ctl-check' }, on, ' Mandar el correo semanal'),
      el('div', { class: 'toolbar' }, el('button', { onclick: async () => {
        msg.textContent = 'Enviando…';
        try { const r = await jsend('POST', '/api/admin/boletin/prueba'); msg.textContent = `Enviado a ${r.to}.`; } catch (e) { msg.textContent = e.message; }
      } }, 'Mandarme una prueba'), msg));
  };
  drawNow(); drawReports(); drawDevices(); drawMail();
  drawInvites(invBox); drawPerms(permBox); drawHome(homeBox); drawCleanup(cleanBox); drawRevision(revBox); drawDuplicates(dupBox);
  jget('/api/admin/limites').then((d) => d && limits.replaceChildren(limitsBody(d)));
  jget('/api/admin/historial').then((d) => d && history.replaceChildren(historyBody(d)));
  jget('/api/admin/bitacora').then((d) => d && logBox.replaceChildren(el('details', {}, el('summary', {}, `Ver las últimas ${d.log.length} acciones`),
    el('div', { class: 'ctl-list' }, ...d.log.map((l) => el('div', { class: 'ctl-row' },
      el('div', {}, el('strong', {}, l.action), l.who ? ` · ${l.who}` : '', el('div', { class: 'card-sub' }, [fmtWhen(l.at), l.detail, l.ip].filter(Boolean).join(' · ')))))))));
}

// replaceChildren pinta «null» si se le pasa null: esto lo salta.
const fill = (box, ...kids) => box.replaceChildren(...kids.filter((k) => k != null));

// ---------- Invitaciones por enlace ----------
const INV_KIDS = { 0: 'Adulto', 7: 'Infantil (hasta 7 años)', 12: 'Infantil (hasta 12 años)', 16: 'Infantil (hasta 16 años)' };
const INV_THEMES = { volcan: 'Volcán', carreta: 'Carreta', guaria: 'Guaria', yiguirro: 'Yigüirro', ola: 'Ola' };
async function drawInvites(box) {
  const d = await jget('/api/admin/invitaciones');
  if (!d) return;
  const days = el('select', {}, ...[1, 3, 7, 14, 30].map((n) => el('option', { value: n, selected: n === 7 }, n === 1 ? '1 día' : `${n} días`)));
  const uses = el('select', {}, ...[1, 2, 3, 5, 10].map((n) => el('option', { value: n }, n === 1 ? '1 persona' : `${n} personas`)));
  const kids = el('select', {}, ...Object.entries(INV_KIDS).map(([v, l]) => el('option', { value: v }, l)));
  const theme = el('select', {}, el('option', { value: '' }, 'Que la persona escoja'), ...(d.themes || []).map((t) => el('option', { value: t }, INV_THEMES[t] || t)));
  const note = el('input', { type: 'text', maxlength: 80, placeholder: 'Para quién es (solo lo ves tú)' });
  const email = el('input', { type: 'email', placeholder: d.mailReady ? 'Correo para mandarla (opcional)' : 'Correo (falta configurar Resend)', disabled: !d.mailReady });
  const out = el('div');
  const row = (i) => el('div', { class: 'ctl-row' },
    el('div', {}, el('strong', {}, i.note || 'Invitación'), ` · ${INV_KIDS[i.kids] || 'Adulto'}${i.theme ? ` · tema ${INV_THEMES[i.theme] || i.theme}` : ''}`,
      el('div', { class: 'card-sub' }, [`${{ activa: 'Activa', usada: 'Ya se usó', vencida: 'Venció', anulada: 'Anulada' }[i.state]}`, `${i.used} de ${i.uses}`,
        `vence ${fmtWhen(i.expires)}`, i.sentTo ? `mandada a ${i.sentTo}` : '', i.people.length ? `entró: ${i.people.map((x) => x.name).join(', ')}` : ''].filter(Boolean).join(' · '))),
    i.state === 'activa' ? el('button', { onclick: async () => { await jsend('POST', `/api/admin/invitaciones/${i.id}/anular`).catch(() => {}); drawInvites(box); } }, 'Anular')
      : el('button', { onclick: async () => { await jsend('DELETE', `/api/admin/invitaciones/${i.id}`).catch(() => {}); drawInvites(box); } }, 'Borrar'));
  box.replaceChildren(
    el('p', { class: 'card-sub' }, 'Crea un enlace para que alguien haga su propia cuenta: pone su nombre, su correo y su PIN, y después ve una guía para instalar la app y Tailscale. El enlace vence solo y sirve para las personas que digas.'),
    el('div', { class: 'toolbar' }, el('label', {}, 'Dura ', days), el('label', {}, 'Para ', uses), el('label', {}, 'Perfil ', kids), el('label', {}, 'Tema ', theme)),
    el('div', { class: 'toolbar' }, note, email, el('button', { class: 'primary', onclick: async () => {
      try {
        const r = await jsend('POST', '/api/admin/invitaciones', { days: Number(days.value), uses: Number(uses.value), kids: Number(kids.value), theme: theme.value, note: note.value, email: email.value });
        const input = el('input', { type: 'text', readonly: true, value: r.link, style: 'min-width:320px' });
        out.replaceChildren(el('div', { class: 'ctl-row' }, el('div', {}, el('strong', {}, 'Enlace listo'),
          el('div', { class: 'card-sub' }, r.sent ? (r.sent.ok ? `Se mandó a ${r.sent.to}.` : r.sent.error) : 'Cópialo y mándalo por WhatsApp o correo. Solo se muestra esta vez.')),
        el('div', { class: 'toolbar' }, input, el('button', { onclick: () => { input.select(); navigator.clipboard?.writeText(r.link).catch(() => document.execCommand('copy')); showToast('Enlace copiado'); } }, 'Copiar'))));
        drawInvitesList();
      } catch (e) { out.replaceChildren(el('p', { class: 'error' }, e.message)); }
    } }, 'Crear invitación')),
    out, el('div', { class: 'ctl-list inv-list' }));
  const drawInvitesList = async () => {
    const x = await jget('/api/admin/invitaciones');
    const list = box.querySelector('.inv-list');
    if (x && list) list.replaceChildren(...x.invitaciones.slice(0, 30).map(row));
  };
  box.querySelector('.inv-list').replaceChildren(...d.invitaciones.slice(0, 30).map(row));
}

// ---------- Bibliotecas que ve cada persona y su seguridad ----------
async function drawPerms(box) {
  const [d, all] = await Promise.all([jget('/api/admin/permisos'), jget('/api/admin/users')]);
  if (!d) return;
  const sec = new Map((all || []).map((u) => [u.id, u]));
  box.replaceChildren(el('p', { class: 'card-sub' }, 'Marca qué bibliotecas ve cada persona. Lo que no está marcado no le aparece en ninguna app (ni por búsqueda ni por enlace). Esto va además del perfil infantil. El administrador siempre ve todo.'),
    el('div', { class: 'ctl-list' }, ...d.users.map((u) => {
      const info = sec.get(u.id) || {};
      const seg = [info.dosPasos ? 'dos pasos encendidos' : '', info.llaves ? `${info.llaves} llave${info.llaves === 1 ? '' : 's'} de acceso` : ''].filter(Boolean).join(' · ');
      const msg = el('span', { class: 'card-sub' });
      const checks = d.libraries.map((l) => {
        const c = el('input', { type: 'checkbox', checked: !u.libs || u.libs.includes(l.id), disabled: u.isAdmin });
        c.addEventListener('change', async () => {
          const libs = checks.filter((x) => x.box.checked).map((x) => x.id);
          try { await jsend('PUT', `/api/admin/permisos/${u.id}`, { libs }); msg.textContent = 'Guardado'; setTimeout(() => { msg.textContent = ''; }, 2000); }
          catch (e) { msg.textContent = e.message; }
        });
        return { id: l.id, box: c, label: el('label', { class: 'ctl-lib' }, c, ` ${l.name}`) };
      });
      return el('div', { class: 'ctl-row' },
        el('div', {}, el('strong', {}, u.name), u.isAdmin ? ' · administrador' : u.kids ? ` · infantil (${u.kids})` : '',
          seg ? el('div', { class: 'card-sub' }, seg) : null),
        el('div', { class: 'toolbar' }, ...checks.map((x) => x.label), msg,
          info.dosPasos || info.llaves ? el('button', { onclick: async () => {
            if (!confirm(`¿Quitarle a ${u.name} la verificación en dos pasos y sus llaves de acceso? (Por ejemplo si perdió el celular.)`)) return;
            await jsend('DELETE', `/api/admin/users/${u.id}/seguridad`).catch((e) => alert(e.message)); drawPerms(box);
          } }, 'Quitar dos pasos y llaves') : null));
    })));
}

// ---------- Casa inteligente ----------
const HOME_EVENTS = [['empezar', 'Empieza'], ['pausa', 'Pausa'], ['seguir', 'Sigue'], ['creditos', 'Llegan los créditos'], ['terminar', 'Termina']];
async function drawHome(box) {
  const d = await jget('/api/admin/casa');
  if (!d) return;
  const userName = (id) => (d.users.find((u) => u.id === id) || {}).name || '?';
  const form = (h = null) => {
    const name = el('input', { type: 'text', maxlength: 60, placeholder: 'Nombre (por ejemplo «Luces de la sala»)', value: h ? h.name : '' });
    const url = el('input', { type: 'url', placeholder: 'http://homeassistant.local:8123/api/webhook/ticovibes', value: h ? h.url : '', style: 'min-width:340px' });
    const evs = HOME_EVENTS.map(([v, l]) => ({ v, c: el('input', { type: 'checkbox', checked: h ? h.events.includes(v) : v !== 'seguir' }), l }));
    const kinds = [['video', 'Películas y series'], ['audio', 'Música']].map(([v, l]) => ({ v, c: el('input', { type: 'checkbox', checked: h ? (h.kinds || ['video']).includes(v) : v === 'video' }), l }));
    const who = d.users.map((u) => ({ v: u.id, c: el('input', { type: 'checkbox', checked: !!(h && h.users && h.users.includes(u.id)) }), l: u.name }));
    const msg = el('p', { class: 'error' });
    const pick = (list) => list.filter((x) => x.c.checked).map((x) => x.v);
    return el('div', { class: 'ctl-row', style: 'display:block' },
      el('div', { class: 'toolbar' }, name, url),
      el('div', { class: 'toolbar' }, el('span', { class: 'card-sub' }, 'Cuándo: '), ...evs.map((x) => el('label', { class: 'ctl-lib' }, x.c, ` ${x.l}`))),
      el('div', { class: 'toolbar' }, el('span', { class: 'card-sub' }, 'Qué: '), ...kinds.map((x) => el('label', { class: 'ctl-lib' }, x.c, ` ${x.l}`))),
      el('div', { class: 'toolbar' }, el('span', { class: 'card-sub' }, 'Solo de (vacío = de todos): '), ...who.map((x) => el('label', { class: 'ctl-lib' }, x.c, ` ${x.l}`))),
      msg, el('div', { class: 'toolbar' }, el('button', { class: 'primary', onclick: async () => {
        const body = { name: name.value, url: url.value, events: pick(evs), kinds: pick(kinds), users: pick(who) };
        try { await jsend(h ? 'PUT' : 'POST', h ? `/api/admin/casa/${h.id}` : '/api/admin/casa', body); drawHome(box); } catch (e) { msg.textContent = e.message; }
      } }, h ? 'Guardar' : 'Agregar señal'), h ? el('button', { onclick: () => drawHome(box) }, 'Cancelar') : null));
  };
  const row = (h) => {
    const r = el('div', { class: 'ctl-row' });
    const status = el('span', { class: 'card-sub' }, h.last ? `${h.last.ok ? '✓ contestó' : `✗ ${h.last.error || `respondió ${h.last.status}`}`} ${fmtWhen(h.last.at)}` : '');
    const on = el('input', { type: 'checkbox', checked: h.enabled !== false });
    on.addEventListener('change', () => jsend('PUT', `/api/admin/casa/${h.id}`, { enabled: on.checked }).catch(() => {}));
    r.append(el('div', {}, el('strong', {}, h.name), ` · ${h.events.map((e) => (HOME_EVENTS.find((x) => x[0] === e) || [e, e])[1]).join(', ')}`,
      el('div', { class: 'card-sub' }, [h.url, (h.kinds || ['video']).map((k) => (k === 'audio' ? 'música' : 'video')).join(' y '), h.users && h.users.length ? `solo ${h.users.map(userName).join(', ')}` : 'de todos'].join(' · ')), status),
    el('div', { class: 'toolbar' }, el('label', { class: 'ctl-lib' }, on, ' Encendida'),
      el('button', { onclick: async () => {
        status.textContent = 'Probando…';
        try { const t = await jsend('POST', `/api/admin/casa/${h.id}/prueba`); status.textContent = t.ok ? `✓ La casa contestó (${t.status})` : `✗ ${t.error || `respondió ${t.status}`}`; }
        catch (e) { status.textContent = e.message; }
      } }, 'Probar'),
      el('button', { onclick: () => r.replaceWith(form(h)) }, 'Cambiar'),
      el('button', { onclick: async () => { if (confirm(`¿Borrar «${h.name}»?`)) { await jsend('DELETE', `/api/admin/casa/${h.id}`).catch(() => {}); drawHome(box); } } }, 'Borrar')));
    return r;
  };
  box.replaceChildren(
    el('p', { class: 'card-sub' }, 'TicoVibes le avisa a tu casa inteligente cuando alguien empieza a ver algo, lo pausa, llegan los créditos o termina (por ejemplo para bajar o subir las luces). En Home Assistant crea una automatización con el disparador «Webhook» y pega aquí su dirección. Se manda un POST con JSON: evento, quién, título, tipo (película, episodio o música) y el aparato.'),
    d.hooks.length ? el('div', { class: 'ctl-list' }, ...d.hooks.map(row)) : el('p', { class: 'card-sub' }, 'Todavía no hay señales.'),
    el('details', {}, el('summary', {}, 'Agregar una señal'), form()));
}

// ---------- Sugerencias de limpieza ----------
async function drawCleanup(box, data = null) {
  const d = data || await jget('/api/admin/limpieza');
  if (!d) return;
  const r = d.rules;
  const meses = el('input', { type: 'number', min: 0, max: 120, value: r.meses, style: 'width:70px' });
  const gb = el('input', { type: 'number', min: 0, max: 500, step: 1, value: r.gb, style: 'width:70px' });
  const nota = el('input', { type: 'number', min: 0, max: 10, step: 0.5, value: r.nota, style: 'width:70px' });
  const noGusto = el('input', { type: 'checkbox', checked: r.noGusto });
  const gracia = el('input', { type: 'number', min: 1, max: 365, value: r.gracia, style: 'width:70px' });
  const msg = el('p', { class: 'error' });
  const checks = new Map();
  const sugRow = (t) => {
    const c = el('input', { type: 'checkbox' });
    checks.set(t.id, c);
    return el('div', { class: 'ctl-row' }, el('label', { class: 'ctl-lib' }, c, ' ', el('strong', {}, t.title)),
      el('div', { class: 'card-sub' }, [t.kind === 'show' ? `serie (${t.files} episodios)` : 'película', fmtBytes(t.size), ...t.why].join(' · ')),
      el('button', { title: 'No volver a sugerirla', onclick: async () => drawCleanup(box, await jsend('POST', '/api/admin/limpieza/quitar', { id: t.id, keep: true })) }, 'Guardar siempre'));
  };
  const markRow = (m) => el('div', { class: 'ctl-row' },
    el('div', {}, el('strong', {}, m.title), ` · ${m.overdue ? 'ya pasó la fecha' : `se va el ${fmtWhen(m.until)}`}`,
      el('div', { class: 'card-sub' }, [fmtBytes(m.size || 0), `marcada ${fmtWhen(m.at)}`, m.watchedAfter ? 'alguien la vio después de marcarla' : '',
        m.overdue ? 'Bórrala tú desde Windows si quieres: TicoVibes nunca borra archivos' : ''].filter(Boolean).join(' · '))),
    el('div', { class: 'toolbar' },
      el('button', { onclick: async () => drawCleanup(box, await jsend('POST', '/api/admin/limpieza/quitar', { id: m.id })) }, 'Quitar de «Se va pronto»'),
      el('button', { onclick: async () => drawCleanup(box, await jsend('POST', '/api/admin/limpieza/quitar', { id: m.id, keep: true })) }, 'Guardar siempre')));
  fill(box,
    el('p', { class: 'card-sub' }, 'Pon reglas y TicoVibes te sugiere películas y series que cumplen TODAS las que encendiste (0 = apagada). Las que marques aparecen a todos en la fila «Se va pronto» con la fecha de salida. TicoVibes nunca borra nada: cuando llegue la fecha, tú decides y la quitas desde Windows.'),
    el('div', { class: 'toolbar' },
      el('label', {}, 'Nadie la ve hace ', meses, ' meses'), el('label', {}, 'Pesa más de ', gb, ' GB'),
      el('label', {}, 'Nota en TMDB menor a ', nota), el('label', { class: 'ctl-lib' }, noGusto, ' A la familia no le gustó (👎 y ningún 👍)'),
      el('label', {}, 'Se va en ', gracia, ' días'),
      el('button', { class: 'primary', onclick: async () => {
        try { drawCleanup(box, await jsend('PUT', '/api/admin/limpieza', { meses: Number(meses.value), gb: Number(gb.value), nota: Number(nota.value), noGusto: noGusto.checked, gracia: Number(gracia.value) })); }
        catch (e) { msg.textContent = e.message; }
      } }, 'Guardar reglas')),
    msg,
    el('h4', {}, `Sugerencias (${d.suggestions.length}${d.suggestions.length ? ` · ${fmtBytes(d.totals.suggestedBytes)}` : ''})`),
    d.suggestions.length ? el('div', {}, el('div', { class: 'ctl-list' }, ...d.suggestions.slice(0, 200).map(sugRow)),
      el('button', { class: 'primary', onclick: async () => {
        const ids = [...checks].filter(([, c]) => c.checked).map(([id]) => id);
        if (!ids.length) { msg.textContent = 'Marca al menos una'; return; }
        drawCleanup(box, await jsend('POST', '/api/admin/limpieza/marcar', { ids }));
      } }, 'Poner en «Se va pronto»')) : el('p', { class: 'card-sub' }, 'Nada cumple las reglas.'),
    el('h4', {}, `En «Se va pronto» (${d.marked.length}${d.marked.length ? ` · ${fmtBytes(d.totals.markedBytes)}` : ''})`),
    d.marked.length ? el('div', { class: 'ctl-list' }, ...d.marked.map(markRow)) : el('p', { class: 'card-sub' }, 'Nada marcado.'),
    d.kept.length ? el('details', {}, el('summary', {}, `Guardadas para siempre (${d.kept.length})`), el('div', { class: 'ctl-list' }, ...d.kept.map((k) => el('div', { class: 'ctl-row' },
      el('strong', {}, k.title), el('button', { onclick: async () => drawCleanup(box, await jsend('DELETE', `/api/admin/limpieza/guardadas/${k.id}`)) }, 'Volver a sugerirla'))))) : null);
}

// ---------- Revisión de archivos dañados ----------
let revTimer = null;
async function drawRevision(box, data = null) {
  clearTimeout(revTimer);
  const d = data || await jget('/api/admin/revision');
  if (!d) return;
  const s = d.settings;
  const hours = (v) => el('select', {}, ...Array.from({ length: 24 }, (_, h) => el('option', { value: h, selected: h === v }, fmtHour(h))));
  const from = hours(s.from); const to = hours(s.to);
  const on = el('input', { type: 'checkbox', checked: s.enabled });
  const msg = el('p', { class: 'error' });
  const save = async () => { try { drawRevision(box, await jsend('PUT', '/api/admin/revision', { enabled: on.checked, from: Number(from.value), to: Number(to.value) })); } catch (e) { msg.textContent = e.message; } };
  on.addEventListener('change', save); from.addEventListener('change', save); to.addEventListener('change', save);
  const st = d.status;
  fill(box,
    el('p', { class: 'card-sub' }, 'De madrugada, cuando nadie está viendo, ffmpeg lee un pedazo del inicio, la mitad y el final de cada película y episodio nuevo. Si da errores, aparece aquí y te llega un correo. No borra ni cambia nada.'),
    d.ffmpeg ? null : el('p', { class: 'error' }, 'Falta ffmpeg en el servidor: sin él no se puede revisar. Instálalo con scripts\\windows\\instalar.ps1.'),
    el('div', { class: 'toolbar' }, el('label', { class: 'ctl-lib' }, on, ' Revisar de madrugada'), el('label', {}, 'de ', from), el('label', {}, 'a ', to),
      el('button', { disabled: !d.ffmpeg || st.running, onclick: async () => { try { drawRevision(box, await jsend('POST', '/api/admin/revision/ahora')); } catch (e) { msg.textContent = e.message; } } }, 'Revisar ahora')),
    msg,
    el('p', { class: 'card-sub' }, [`${d.checked} de ${d.videos} videos revisados`, d.pending ? `${d.pending} por revisar` : 'todo al día', `última vez ${fmtWhen(d.lastRun)}`,
      st.running ? `revisando ${st.current || '…'} (${st.done} de ${st.total})` : '', st.waiting ? `esperando: ${st.waiting}` : ''].filter(Boolean).join(' · ')),
    d.damaged.length ? el('div', { class: 'ctl-list' }, ...d.damaged.map((x) => el('div', { class: 'ctl-row' },
      el('div', {}, el('strong', {}, x.title), el('div', { class: 'card-sub' }, `${x.file} · ${fmtBytes(x.size)} · ${fmtWhen(x.at)}`),
        el('div', { class: 'card-sub error' }, x.errors.slice(0, 3).join(' · '))),
      el('button', { onclick: async () => drawRevision(box, await jsend('POST', `/api/admin/revision/${x.id}/otra-vez`)) }, 'Volver a revisar'))))
      : el('p', { class: 'card-sub' }, 'No hay archivos dañados.'));
  if (st.running && route().view === 'control') revTimer = setTimeout(() => drawRevision(box), 5000);
}
function fmtHour(h) { return `${((h + 11) % 12) + 1}:00 ${h < 12 ? 'a. m.' : 'p. m.'}`; }

// ---------- Duplicados ----------
async function drawDuplicates(box) {
  const out = el('div');
  const KIND = { movie: 'Película', episode: 'Episodio', song: 'Canción' };
  box.replaceChildren(el('p', { class: 'card-sub' }, 'Busca películas, episodios y canciones que están más de una vez (mismo título en TMDB, mismo episodio, misma huella de AcoustID o mismo artista, título y duración). Solo te muestra cuál pesa más y cuál se ve mejor: tú decides cuál quitar desde Windows.'),
    el('button', { onclick: async () => {
      out.replaceChildren(el('p', { class: 'card-sub' }, 'Buscando…'));
      const d = await jget('/api/admin/duplicados');
      if (!d) { out.replaceChildren(el('p', { class: 'error' }, 'No se pudo buscar')); return; }
      out.replaceChildren(
        el('p', { class: 'card-sub' }, d.groups.length ? `${d.totals.movie} películas, ${d.totals.episode} episodios y ${d.totals.song} canciones repetidas. Las copias de más ocupan ${fmtBytes(d.totals.extraBytes)}.` : 'No hay duplicados.'),
        el('div', { class: 'ctl-list' }, ...d.groups.slice(0, 300).map((g) => el('details', { class: 'ctl-row', style: 'display:block' },
          el('summary', {}, el('strong', {}, g.title), ` · ${KIND[g.kind]} · ${g.copies.length} copias · ${g.how}`),
          ...g.copies.map((c, i) => el('div', { class: 'card-sub dup-copy' }, `${i === 0 ? '★ la mejor · ' : ''}${c.quality || '?'} · ${fmtBytes(c.size)}${c.library ? ` · ${c.library}` : ''}`, el('br'), el('code', {}, c.file)))))));
    } }, 'Buscar duplicados'), out);
}
