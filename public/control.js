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
      me && me.email ? el('label', { class: 'ctl-check' }, mail, ' Recibir el correo de los domingos con lo nuevo') : null);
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
  jget('/api/admin/limites').then((d) => d && limits.replaceChildren(limitsBody(d)));
  jget('/api/admin/historial').then((d) => d && history.replaceChildren(historyBody(d)));
  jget('/api/admin/bitacora').then((d) => d && logBox.replaceChildren(el('details', {}, el('summary', {}, `Ver las últimas ${d.log.length} acciones`),
    el('div', { class: 'ctl-list' }, ...d.log.map((l) => el('div', { class: 'ctl-row' },
      el('div', {}, el('strong', {}, l.action), l.who ? ` · ${l.who}` : '', el('div', { class: 'card-sub' }, [fmtWhen(l.at), l.detail, l.ip].filter(Boolean).join(' · ')))))))));
}
