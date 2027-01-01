// Administración: bibliotecas, estadísticas, recursos, respaldos y ajustes.
// Se carga antes de app.js y solo declara: usa lo de app.js (state, el, $, playItem…) cuando alguien abre la pantalla.
'use strict';

// ---------- Bibliotecas ----------
const TYPE_OPTIONS = [['movies', 'Películas'], ['shows', 'Series'], ['music', 'Música'], ['audiobooks', 'Audiolibros'], ['photos', 'Fotos familiares']];

async function renderLibraries(main) {
  const data = await fetch('/api/libraries').then((r) => r.json());
  if (route().view !== 'bibliotecas') return;
  main.replaceChildren();
  main.append(el('h2', { class: 'row-title' }, 'Bibliotecas'));

  if (!data.libraries.length) {
    main.append(el('div', { class: 'welcome' },
      el('div', { class: 'brand-big' }, el('img', { src: themeLogo(document.documentElement.dataset.theme), alt: '' }),
        el('h3', {}, '¡Pura vida! Bienvenido a TicoVibes')),
      el('p', {}, 'Para empezar, crea una biblioteca: ponle un nombre, elige si son películas, series o música, ',
        'y selecciona las carpetas de tus discos. Puedes poner varias carpetas (por ejemplo, de varios SSD) en una misma biblioteca.')));
  }

  const scanning = data.status.scanning || (data.tagStatus && data.tagStatus.running) || data.metadata.status.running;
  const statusText = data.status.scanning
    ? `Escaneando ${data.status.library || ''}…`
    : data.tagStatus && data.tagStatus.running ? `Leyendo información de archivos: ${data.tagStatus.done} de ${data.tagStatus.total}…`
    : data.metadata.status.running ? `Descargando datos de internet: ${data.metadata.status.done} de ${data.metadata.status.total}…` : '';
  main.append(el('div', { class: 'toolbar' },
    el('button', { class: 'primary', onclick: () => main.append(libraryForm()) }, '+ Agregar biblioteca'),
    data.libraries.length ? el('button', { onclick: () => startScan(null) }, 'Escanear todas') : null,
    data.libraries.length ? el('button', { title: 'Por ejemplo, si un disco cambió de letra', onclick: () => main.append(relocateForm(data)) }, 'Cambiar ruta de un disco') : null,
    data.libraries.some((l) => l.type === 'music') ? el('button', { title: 'FLAC falsos, archivos dañados, calidad por artista, álbumes incompletos y espacio', onclick: () => { location.hash = '#/estadisticas'; } }, 'Análisis y estadísticas de música') : null,
    el('button', { title: 'Procesador, memoria, discos y lo que TicoVibes hace en segundo plano', onclick: () => { location.hash = '#/recursos'; } }, 'Recursos del server'),
    el('button', { title: 'Copia de la configuración, usuarios y progreso cada noche', onclick: () => { location.hash = '#/respaldos'; } }, 'Respaldos'),
    el('button', { title: 'Quién está viendo ahora, reportes de problemas, límites por persona, aparatos, historial y correo semanal', onclick: () => { location.hash = '#/control'; } }, 'Panel de control'),
    el('button', { title: 'Guía de programación, canales 24/7, grabaciones, filas de Inicio y Trakt', onclick: () => { location.hash = '#/envivo-admin'; } }, 'TV, canales y filas de Inicio'),
    el('button', { title: 'Buscar por frases y por significado, subtítulos con IA, canciones parecidas y playlists por descripción', onclick: () => { location.hash = '#/ia'; } }, 'Inteligencia artificial'),
    el('button', { title: 'Proveedor de IA, voz del locutor, caras, fotos, traducir subtítulos, capítulos y mejorar imagen', onclick: () => { location.hash = '#/ia-servicios'; } }, 'Extras con IA'),
    el('span', { class: 'scan-status' }, statusText)));
  if (data.relocation) main.append(relocationNotice(data.relocation));
  if (data.vigilar && data.vigilar.active && data.libraries.length) {
    const last = data.vigilar.lastAuto;
    main.append(el('p', { class: 'card-sub' },
      'Lo nuevo entra solo: cuando copias, borras o renombras algo en estas carpetas, TicoVibes escanea esa biblioteca ',
      'unos minutos después (cuando termina de copiarse). El botón Escanear sigue sirviendo para hacerlo ya.',
      last ? ` Último escaneo automático: ${last.library}, ${new Date(last.at).toLocaleString('es-CR')}.` : ''));
  }

  const grid = el('div', { class: 'libs' });
  for (const lib of data.libraries) {
    const what = lib.type === 'shows' ? `${lib.shows} series · ${lib.count} episodios`
      : lib.type === 'music' ? `${lib.count} canciones` : lib.type === 'audiobooks' ? `${lib.count} audiolibros` : lib.type === 'photos' ? 'Se ven en Biblioteca → Fotos' : `${lib.count} películas`;
    grid.append(el('div', { class: 'lib' },
      el('h3', {}, lib.name),
      el('div', { class: 'card-sub' }, `${lib.typeLabel} · ${what}`),
      el('ul', { class: 'paths' }, ...lib.paths.map((x) => el('li', {}, x))),
      el('div', { class: 'actions' },
        el('button', { onclick: () => startScan(lib.id) }, 'Escanear'),
        el('button', { title: 'Volver a descargar pósters y datos de internet', onclick: () => refreshMetadata(lib.id, true) }, 'Actualizar datos'),
        el('button', { onclick: () => main.append(libraryForm(lib)) }, 'Editar'),
        el('button', { onclick: () => removeLibrary(lib) }, 'Eliminar'))));
  }
  main.append(grid);
  await renderUsersAdmin(main);
  renderMetadataSettings(main, data.metadata);
  renderMailSettings(main, data.mail || {});
  renderAppLogs(main);
  renderApnsSettings(main);
  renderIdentifySettings(main);
  renderChartSettings(main);
  const optimizing = renderOptimize(main);

  // Mientras escanea o convierte, el avance se actualiza solo (ver poll()).
  if ((scanning || optimizing) && !pollTimer) schedulePoll();
}

// ---------- Análisis del audio y estadísticas de la música (solo administrador) ----------
const QUALITY = [
  ['atmos', 'Dolby Atmos', '#8e7cff'], ['hires', 'Hi-Res', '#3fb950'], ['cd', 'Calidad CD', '#58a6ff'],
  ['perdida', 'Con pérdida (MP3/AAC)', '#d29922'], ['falso', 'FLAC falso', '#f85149'], ['desconocida', 'Sin datos', '#6e7681'],
];
function fmtBytes(b) {
  if (b == null) return '—';
  const gb = b / 1e9;
  return gb >= 1000 ? `${(gb / 1000).toFixed(2)} TB` : gb >= 10 ? `${Math.round(gb)} GB` : `${gb.toFixed(1)} GB`;
}
function fmtHours(s) {
  const h = Math.round((s || 0) / 3600);
  return h >= 48 ? `${Math.round(h / 24)} días de música` : `${h} horas de música`;
}
function fmtEta(s) {
  if (s == null) return '';
  if (s < 90) return 'menos de 2 minutos';
  const m = Math.round(s / 60);
  return m < 90 ? `unos ${m} minutos` : `unas ${Math.round(m / 60)} horas`;
}
function fmtDays(d) {
  if (d == null) return '';
  if (d > 730) return 'más de 2 años';
  if (d > 60) return `unos ${Math.round(d / 30)} meses`;
  return `unos ${d} días`;
}
function qualityBar(q, total) {
  const bar = el('div', { class: 'qbar' });
  for (const [k, label, color] of QUALITY) {
    if (!q[k]) continue;
    bar.append(el('i', { style: `width:${(100 * q[k]) / total}%;background:${color}`, title: `${label}: ${q[k]}` }));
  }
  return bar;
}
function qualityText(q) {
  return QUALITY.filter(([k]) => q[k]).map(([k, label]) => `${q[k]} ${label}`).join(' · ');
}
function songIssueList(rows, emptyText) {
  if (!rows.length) return el('p', { class: 'card-sub' }, emptyText);
  const list = el('div', { class: 'issue-list' });
  for (const r of rows.slice(0, 300)) {
    const it = state.byId.get(r.id);
    list.append(el('div', { class: 'issue' },
      el('div', { class: 'issue-main' }, el('strong', {}, r.title), el('span', { class: 'card-sub' }, ` · ${r.artist}${r.album ? ` — ${r.album}` : ''}`),
        el('div', { class: 'card-sub' }, r.why || '')),
      it ? el('button', { title: 'Escuchar', onclick: () => playItem(it, [it]) }, '▶') : null,
      it ? el('button', { title: 'Abrir el álbum', onclick: () => { location.hash = `#/musica/album/${encodeURIComponent(albumKeyOf(it))}`; } }, 'Álbum') : null));
  }
  if (rows.length > 300) list.append(el('p', { class: 'card-sub' }, `…y ${rows.length - 300} más.`));
  return list;
}
function issueGroup(title, rows, emptyText, open = false) {
  return el('details', { class: 'issue-group', open: open && rows.length ? true : null },
    el('summary', {}, el('strong', {}, title), el('span', { class: 'count' + (rows.length ? ' bad' : '') }, String(rows.length))),
    songIssueList(rows, emptyText));
}

// Mientras analiza, el avance se actualiza en su lugar; al terminar se redibuja la pantalla.
let audioWatch = null;
function watchAudioStatus() {
  clearTimeout(audioWatch);
  audioWatch = setTimeout(async () => {
    if (route().view !== 'estadisticas') return;
    const d = await fetch('/api/admin/audio').then((r) => r.json()).catch(() => null);
    const span = document.querySelector('.audio-status');
    if (!d || !span) return watchAudioStatus();
    const s = d.status;
    if (!s.running) { if (!isInteracting()) render(); return; }
    span.textContent = s.waiting ? 'Esperando su turno: sigue solo cuando se pueda.'
      : `Analizando ${s.done + 1} de ${s.total}${s.current ? `: ${s.current}` : ''}${s.etaSeconds ? ` · faltan ${fmtEta(s.etaSeconds)}` : ''}`;
    watchAudioStatus();
  }, 5000);
}

// ---------- Recursos del server (solo admin) ----------
// Se actualiza en su lugar cada 5 segundos mientras la pantalla está abierta (sin redibujar todo).
let recursosTimer = null;
function meter(pct, warn = 80) {
  const v = Math.max(0, Math.min(100, Math.round(pct || 0)));
  return el('div', { class: 'meter' + (v >= warn ? ' hot' : '') }, el('div', { class: 'meter-fill', style: `width:${v}%` }));
}
function recursosBody(d) {
  const frag = document.createDocumentFragment();
  const usedMem = d.memory.total - d.memory.free;
  const cpuNow = d.cpu.now == null ? 'midiendo…' : `${d.cpu.now} %`;
  const avg = d.cpu.history.length ? Math.round(d.cpu.history.reduce((a, b) => a + b, 0) / d.cpu.history.length) : null;
  const hours = Math.floor(d.uptime / 3600);
  frag.append(el('div', { class: 'res-grid' },
    el('div', { class: 'lib' }, el('h3', {}, 'Procesador'), el('div', { class: 'card-sub' }, d.cpu.model.trim(), ` · ${d.cpu.threads} hilos`),
      meter(d.cpu.now), el('div', { class: 'res-num' }, cpuNow, avg != null ? el('span', { class: 'card-sub' }, ` · promedio de los últimos minutos ${avg} %`) : null)),
    el('div', { class: 'lib' }, el('h3', {}, 'Memoria'), el('div', { class: 'card-sub' }, `${fmtBytes(d.memory.total)} en total · TicoVibes usa ${Math.round(d.memory.ticovibes / 1e6)} MB`),
      meter((usedMem / d.memory.total) * 100, 90), el('div', { class: 'res-num' }, `${fmtBytes(usedMem)} en uso · ${fmtBytes(d.memory.free)} libres`)),
    el('div', { class: 'lib' }, el('h3', {}, 'Ahora mismo'),
      el('div', { class: 'card-sub' }, `Encendido hace ${hours >= 1 ? `${hours} h` : `${Math.round(d.uptime / 60)} min`}${d.now.encoder ? ` · convierte con ${d.now.encoder}` : ''}`),
      el('div', { class: 'res-num' }, d.now.converting ? `Convirtiendo ${d.now.converting} video${d.now.converting > 1 ? 's' : ''} en vivo`
        : d.now.watching ? 'Alguien está viendo video' : d.now.streams ? `${d.now.streams} reproducción${d.now.streams > 1 ? 'es' : ''} abierta${d.now.streams > 1 ? 's' : ''}` : 'Nadie está viendo nada'))));

  frag.append(el('h3', { class: 'row-title' }, 'Discos'));
  frag.append(el('div', { class: 'res-grid' }, ...d.disks.map((k) => el('div', { class: 'lib' + (k.lowSpace ? ' res-warn' : '') },
    el('h3', {}, k.label), el('div', { class: 'card-sub' }, k.uses.join(' · ')),
    meter(((k.total - k.free) / k.total) * 100, 95),
    el('div', { class: 'res-num' }, `${fmtBytes(k.free)} libres de ${fmtBytes(k.total)}`),
    k.lowSpace ? el('div', { class: 'error' }, 'Casi lleno: un SSD casi lleno se pone más lento y las descargas pueden fallar.') : null))));
  frag.append(saludBody(d.salud));

  const f = d.fondo;
  const why = f.paused ? 'En pausa: no se hace nada de fondo hasta que lo reanudes.'
    : f.holder ? null
    : f.waiting ? `Esperando: ${f.waiting}. Sigue solo cuando termine.`
    : d.jobs.some((j) => !j.urgent && j.pending) ? 'Libre: lo pendiente sigue en unos segundos.' : 'Nada pendiente.';
  frag.append(el('h3', { class: 'row-title' }, 'Trabajos de fondo'));
  frag.append(el('p', { class: 'card-sub' }, 'Lo que nadie está esperando va de uno en uno, con prioridad baja, y se detiene mientras alguien ve una película o se convierte un video. ',
    'Lo que alguien pidió (karaoke, versiones livianas, descargas) no espera turno.'));
  frag.append(el('div', { class: 'toolbar' },
    el('button', { onclick: async () => {
      await fetch('/api/admin/recursos', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ paused: !f.paused }) });
      refreshRecursos(true);
    } }, f.paused ? 'Reanudar trabajos de fondo' : 'Pausar trabajos de fondo'),
    why ? el('span', { class: 'card-sub' }, why) : null));
  const rows = el('div', { class: 'res-jobs' });
  for (const j of d.jobs) {
    const active = j.current && (j.urgent || f.holder === j.key);
    const state = active ? `Ahora: ${j.current}${j.sheet ? ` (hoja ${j.sheet})` : ''}` : j.pending ? `${j.pending} en espera` : 'Al día';
    rows.append(el('div', { class: 'res-job' + (active ? ' on' : '') }, el('strong', {}, j.name), el('span', { class: 'card-sub' }, state)));
  }
  frag.append(rows);
  return frag;
}
// Salud de los discos (src/discos.js). Nunca dice «sano»: dice lo que el disco o Windows reportan, o que no se sabe.
function saludBody(s) {
  const box = document.createDocumentFragment();
  box.append(el('h3', { class: 'row-title' }, 'Salud de los discos'));
  if (!s) return box;
  const when = s.at ? `Revisado ${new Date(s.at).toLocaleString('es-CR', { hour: 'numeric', minute: '2-digit', day: 'numeric', month: 'short' })}` : 'Todavía no se ha revisado.';
  const mailTxt = !s.mail.configured ? 'Avisos por correo apagados: falta configurar el correo (Resend) en ⚙ Bibliotecas.'
    : !s.mail.recipients ? 'Avisos por correo: ningún administrador tiene correo en su perfil.'
    : `Si un disco se llena o reporta fallas, se avisa por correo a ${s.mail.recipients === 1 ? 'el administrador' : `${s.mail.recipients} administradores`}.`;
  box.append(el('p', { class: 'card-sub' }, 'TicoVibes solo lee el estado que reportan los discos y Windows; no escribe ni toca nada en ellos. Revisa cada hora. ', mailTxt));
  const btn = el('button', { onclick: async () => {
    btn.disabled = true; btn.textContent = 'Revisando…';
    await fetch('/api/admin/discos/revisar', { method: 'POST' }).catch(() => null);
    refreshRecursos(true);
  } }, 'Revisar ahora');
  box.append(el('div', { class: 'toolbar' }, btn, el('span', { class: 'card-sub' }, when)));
  if (s.problems.length) {
    box.append(el('div', { class: 'lib res-warn salud-alertas' }, ...s.problems.map((p) => el('div', { class: p.level === 'falla' ? 'error' : 'salud-aviso' },
      `${p.level === 'falla' ? '🔴' : '🟡'} ${p.disk} · ${p.text}`))));
  }
  if (s.unsupported) { box.append(el('p', { class: 'card-sub' }, 'La salud SMART solo se puede leer cuando TicoVibes corre en Windows.')); return box; }
  if (s.error) box.append(el('p', { class: 'error' }, s.error));
  if (!s.disks.length) return box;
  const fmtH = (h) => (h >= 24 * 365 ? `${(h / (24 * 365)).toFixed(1).replace('.', ',')} años encendido` : `${Math.round(h / 24)} días encendido`);
  box.append(el('div', { class: 'res-grid' }, ...s.disks.map((k) => {
    const sm = k.smart || {};
    const bad = k.problems.some((p) => p.level === 'falla');
    const where = k.letters.length ? k.letters.join(' ') : k.guess ? `Probablemente ${k.guess} (por el tamaño; Windows no le da letra, así salen los discos que lee Hashido)` : 'Sin letra en Windows (así salen los discos que lee Hashido, como el SSD Mac)';
    const facts = [];
    if (k.windows.health) facts.push(`Windows: ${({ Healthy: 'sin problemas reportados', Warning: 'advertencia', Unhealthy: 'dañado' })[k.windows.health] || k.windows.health}`);
    if (sm.passed === true) facts.push('SMART: el disco no reporta fallas');
    if (sm.passed === false) facts.push('SMART: el disco avisa que puede fallar');
    const temp = sm.temp ?? k.temp; if (temp) facts.push(`${temp} °C`);
    const wear = sm.wear ?? k.wear; if (wear != null) facts.push(`gastado ${wear} %`);
    const hours = sm.hours ?? k.hours; if (hours) facts.push(fmtH(hours));
    const state = k.problems.length ? null
      : sm.standby ? 'Estaba dormido: no se despertó para leerlo. Se lee en la próxima revisión en que esté activo.'
      : !k.known ? `Windows no da la salud de este disco${/usb/i.test(k.bus) ? ' (pasa mucho con discos por USB)' : ''}. No se sabe si tiene fallas.${s.smartctl ? '' : ' Con smartmontools instalado se puede leer más (ver docs/salud-discos.md).'}`
      : !(sm.passed != null || temp || wear != null || k.readErr != null) ? `Windows no reporta problemas, pero solo ve lo básico de este disco${/usb/i.test(k.bus) ? ' (va por USB)' : ''}: no se puede saber de verdad si tiene fallas.${s.smartctl ? '' : ' Con smartmontools instalado se lee SMART completo (ver docs/salud-discos.md).'}`
      : 'Sin fallas reportadas. Esto no garantiza que el disco no pueda fallar: ten copia de lo importante.';
    return el('div', { class: 'lib' + (bad ? ' res-warn' : '') },
      el('h3', {}, k.name), el('div', { class: 'card-sub' }, [where, k.bus, k.media, k.size ? fmtBytes(k.size) : ''].filter(Boolean).join(' · ')),
      facts.length ? el('div', { class: 'res-num' }, facts.join(' · ')) : null,
      ...k.problems.map((p) => el('div', { class: p.level === 'falla' ? 'error' : 'salud-aviso' }, p.text)),
      state ? el('div', { class: 'card-sub' }, state) : null);
  })));
  return box;
}
async function refreshRecursos(force = false) {
  clearTimeout(recursosTimer);
  if (route().view !== 'recursos') return;
  const d = await fetch('/api/admin/recursos').then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const box = document.querySelector('.recursos');
  if (!box || route().view !== 'recursos') return;
  if (d && (force || !isInteracting())) box.replaceChildren(recursosBody(d));
  else if (!d && force) box.replaceChildren(el('p', { class: 'error' }, 'No pude leer los recursos del server.'));
  recursosTimer = setTimeout(refreshRecursos, 5000);
}
function renderRecursos(main) {
  main.append(el('h2', { class: 'row-title' }, 'Recursos del server'), el('div', { class: 'recursos' }, el('p', { class: 'card-sub' }, 'Cargando…')));
  refreshRecursos(true);
}

// ---------- Respaldos (solo admin) ----------
// Un .zip por noche con la configuración, los usuarios, el progreso y las playlists (src/respaldo.js).
const fmtSmall = (b) => (b < 1e6 ? `${Math.max(1, Math.round(b / 1024))} KB` : b < 1e9 ? `${(b / 1e6).toFixed(1)} MB` : fmtBytes(b));
function respaldosBody(d, box) {
  const frag = document.createDocumentFragment();
  const s = d.settings;
  const when = (t) => new Date(t).toLocaleString('es-CR', { dateStyle: 'medium', timeStyle: 'short' });
  const last = d.last;
  const msg = el('span', { class: 'card-sub' });
  const reload = async (r) => {
    const j = await r.json().catch(() => ({}));
    if (j.settings) box.replaceChildren(respaldosBody(j, box));
    if (j.error) box.prepend(el('p', { class: 'error' }, j.error));
  };
  frag.append(el('div', { class: 'res-grid' },
    el('div', { class: 'lib' + (last && !last.ok ? ' res-warn' : '') }, el('h3', {}, 'Último respaldo'),
      ...(!last ? [el('div', { class: 'res-num' }, 'Todavía no hay ninguno')]
        : last.ok ? [el('div', { class: 'res-num' }, when(last.at)), el('div', { class: 'card-sub' }, `${last.count} archivos · ${fmtSmall(last.size)}`)]
        : [el('div', { class: 'res-num' }, `Falló el ${when(last.at)}`), el('div', { class: 'error' }, last.error),
          d.lastOk ? el('div', { class: 'card-sub' }, `El último bueno es del ${when(d.lastOk.at)}.`) : null])),
    el('div', { class: 'lib' }, el('h3', {}, 'Cuándo'),
      el('div', { class: 'res-num' }, s.enabled ? `Todas las noches a las ${s.hour}:00` : 'Apagado'),
      el('div', { class: 'card-sub' }, `Guarda los últimos ${s.keep}. Si el server estaba apagado a esa hora, lo hace al encender.`))));
  frag.append(el('div', { class: 'toolbar' },
    el('button', { class: 'primary', disabled: d.running, onclick: async (e) => {
      e.target.disabled = true; msg.textContent = 'Respaldando…';
      await reload(await fetch('/api/admin/respaldos/ahora', { method: 'POST' }));
    } }, d.running ? 'Respaldando…' : 'Respaldar ahora'), msg));

  frag.append(el('h3', { class: 'row-title' }, 'Respaldos guardados'));
  if (!d.files.length) frag.append(el('p', { class: 'card-sub' }, `No hay respaldos en ${s.folder}.`));
  else frag.append(el('div', { class: 'res-jobs' }, ...d.files.map((f) => el('div', { class: 'res-job' },
    el('strong', {}, f.day), el('span', { class: 'card-sub' }, fmtSmall(f.size), ' · ',
      el('a', { href: `/api/admin/respaldos/${f.name}`, download: f.name }, 'Bajar'))))));

  const folder = el('input', { type: 'text', value: s.folder, style: 'width:100%' });
  const keep = el('input', { type: 'number', min: 1, max: 365, value: s.keep, style: 'width:6em' });
  const hour = el('input', { type: 'number', min: 0, max: 23, value: s.hour, style: 'width:5em' });
  const on = el('input', { type: 'checkbox' }); on.checked = s.enabled;
  frag.append(el('h3', { class: 'row-title' }, 'Ajustes'),
    el('div', { class: 'lib' },
      el('label', {}, 'Carpeta donde se guardan', folder),
      el('div', { class: 'toolbar' },
        el('label', {}, 'Guardar los últimos ', keep, ' días'),
        el('label', {}, 'Hora ', hour, ' (0 a 23)'),
        el('label', {}, on, ' Respaldar cada noche'),
        el('button', { onclick: async () => {
          await reload(await fetch('/api/admin/respaldos', { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ folder: folder.value, keep: Number(keep.value), hour: Number(hour.value), enabled: on.checked }) }));
        } }, 'Guardar'))));

  frag.append(el('h3', { class: 'row-title' }, 'Subirlos a Google Drive'),
    el('p', { class: 'card-sub' }, 'En el server, abre Google Drive para computadoras → ⚙ Preferencias → Mi computadora → Agregar carpeta, ',
      'elige ', el('strong', {}, s.folder), ' y marca «Sincronizar con Google Drive». Cada respaldo nuevo se sube solo, y los viejos que se borran aquí se van a la papelera de Drive. ',
      'Los respaldos llevan las claves que pusiste en TicoVibes (TMDB, correo, Shazam): no compartas esa carpeta.'),
    el('h3', { class: 'row-title' }, 'Cómo restaurar'),
    el('p', { class: 'card-sub' }, 'En el server, PowerShell como administrador: ',
      el('code', {}, 'irm https://raw.githubusercontent.com/elperezosodigital/Streaming/main/scripts/windows/restaurar-respaldo.ps1 | iex'),
      '. Detiene TicoVibes, guarda lo de ahora en una carpeta aparte, pone el respaldo más nuevo y vuelve a arrancar. ',
      'Las carátulas, miniaturas y demás se rehacen solas.'));
  return frag;
}
async function renderRespaldos(main) {
  const box = el('div', { class: 'recursos' }, el('p', { class: 'card-sub' }, 'Cargando…'));
  main.append(el('h2', { class: 'row-title' }, 'Respaldos'), box);
  const r = await fetch('/api/admin/respaldos').catch(() => null);
  if (route().view !== 'respaldos') return;
  const d = r && r.ok ? await r.json() : null;
  box.replaceChildren(d ? respaldosBody(d, box) : el('p', { class: 'error' }, 'No pude leer los respaldos.'));
}

async function renderStats(main) {
  const get = (u) => fetch(u).then(async (r) => (r.ok ? r.json() : { error: (await r.json().catch(() => ({}))).error || `Error ${r.status}` })).catch(() => ({ error: 'Sin conexión' }));
  main.append(el('h2', { class: 'row-title' }, 'Análisis y estadísticas de la música'), el('p', { class: 'card-sub' }, 'Cargando…'));
  const [audioData, stats, listasData] = await Promise.all([get('/api/admin/audio'), get('/api/admin/music/stats'), get('/api/admin/listas/stats')]);
  if (route().view !== 'estadisticas') return;
  main.replaceChildren(el('h2', { class: 'row-title' }, 'Análisis y estadísticas de la música'));
  if (audioData.error) { main.append(el('p', { class: 'error' }, audioData.error)); return; }

  // ----- Análisis del audio -----
  const st = audioData.status; const rep = audioData.report;
  const statusText = !audioData.ffmpeg ? 'Necesita ffmpeg instalado en el servidor.'
    : st.paused ? `En pausa. Analizadas ${rep.analyzed} de ${rep.songs} canciones.`
    : st.waiting ? `Esperando su turno (se está viendo o convirtiendo un video, u otro trabajo de fondo va primero). Sigue solo (${rep.analyzed} de ${rep.songs}).`
    : st.running ? `Analizando ${st.done + 1} de ${st.total}${st.current ? `: ${st.current}` : ''}${st.etaSeconds ? ` · faltan ${fmtEta(st.etaSeconds)}` : ''}`
    : rep.analyzed === rep.songs ? `Listo: las ${rep.songs} canciones están analizadas.` : `Analizadas ${rep.analyzed} de ${rep.songs} canciones.`;
  main.append(el('p', { class: 'card-sub' },
    'TicoVibes escucha cada canción en segundo plano, una a la vez y con prioridad baja, y se detiene mientras convierte un video o alguien ve una película. ',
    'Revisa si los FLAC son de verdad, si hay archivos dañados, mide el volumen para igualarlo, y calcula BPM y tono (aproximados).'));
  main.append(el('div', { class: 'toolbar' },
    audioData.ffmpeg ? el('button', { onclick: async () => {
      await fetch('/api/admin/audio/pause', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ paused: !st.paused }) });
      render();
    } }, st.paused ? 'Seguir analizando' : 'Pausar') : null,
    audioData.ffmpeg ? el('button', { title: 'Por ejemplo, después de reemplazar muchos archivos', onclick: async (e) => {
      if (e.target.dataset.sure !== '1') { e.target.dataset.sure = '1'; e.target.textContent = '¿Seguro? Toca otra vez'; return; }
      await fetch('/api/admin/audio/reanalyze', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ all: true }) });
      render();
    } }, 'Volver a analizar todo') : null,
    el('span', { class: 'scan-status audio-status' }, statusText)));
  if (st.running && !st.paused) watchAudioStatus(rep.analyzed);
  if (st.acoustidError) main.append(el('p', { class: 'error' }, `AcoustID: ${st.acoustidError}`));

  main.append(issueGroup('FLAC falsos', rep.fakes, 'Ninguno. Todos los FLAC analizados llegan a las frecuencias altas.', true));
  main.append(issueGroup('FLAC sospechosos', rep.suspects, 'Ninguno.'));
  main.append(el('p', { class: 'card-sub hint' }, 'Un FLAC falso es un MP3 o AAC convertido a FLAC: pesa como FLAC pero suena como MP3, y se nota porque el sonido se corta de golpe arriba de los 16-20 kHz. ',
    '"Sospechoso" puede ser un MP3 de 320 kbps o una grabación vieja: conviene escucharlo o buscar otra copia.'));
  main.append(issueGroup('Archivos dañados', rep.damaged, 'Ninguno: todo se decodifica completo y sin errores.', true));
  main.append(issueGroup('Silencios a mitad de la canción', rep.gaps, 'Ninguno.'));
  if (rep.acoustidChecked || audioData.acoustid.enabled) {
    main.append(issueGroup('No coincide con AcoustID', rep.acoustid, `Todo coincide (${rep.acoustidChecked} canciones confirmadas).`, true));
  }
  main.append(el('p', { class: 'card-sub hint' },
    `Igualar volumen: cada canción se mide (EBU R128) y el reproductor baja las que suenan muy fuerte hasta ${rep.targetLufs} LUFS, para que todas suenen parecido seguidas. `,
    'Cada quien lo apaga o prende en su perfil. BPM y tono salen en las listas de canciones (el número tipo 8A es el código Camelot: tonos con el mismo número o vecinos mezclan bien).'));
  main.append(acoustidForm(audioData.acoustid));

  // ----- Biblioteca -----
  if (stats.error) { main.append(el('p', { class: 'error' }, stats.error)); return; }
  const t = stats.totals;
  main.append(el('h2', { class: 'row-title' }, 'Tu biblioteca de música'));
  main.append(el('div', { class: 'libs' },
    el('div', { class: 'lib' }, el('h3', {}, `${t.songs.toLocaleString('es-CR')} canciones`), el('div', { class: 'card-sub' }, `${fmtBytes(t.bytes)} · ${fmtHours(t.seconds)}`)),
    el('div', { class: 'lib' }, el('h3', {}, `${stats.artists.length.toLocaleString('es-CR')} artistas`), el('div', { class: 'card-sub' }, `${stats.incomplete.length} álbumes incompletos`)),
    el('div', { class: 'lib' }, el('h3', {}, 'Calidad'), qualityBar(t.quality, t.songs || 1), el('div', { class: 'card-sub' }, qualityText(t.quality)))));
  if (rep.analyzed < rep.songs) main.append(el('p', { class: 'card-sub hint' }, 'Hi-Res y FLAC falsos se conocen a medida que avanza el análisis.'));

  // Por artista, con buscador y orden.
  main.append(el('h2', { class: 'row-title' }, 'Por artista'));
  const filter = el('input', { type: 'search', placeholder: 'Buscar artista', class: 'stats-filter' });
  const sortSel = el('select', {}, el('option', { value: 'songs' }, 'Más canciones'), el('option', { value: 'bytes' }, 'Más GB'),
    el('option', { value: 'name' }, 'Nombre'), el('option', { value: 'lossy' }, 'Más MP3 o falsos'), el('option', { value: 'incomplete' }, 'Álbumes incompletos'));
  const table = el('div', { class: 'artist-table' });
  const draw = () => {
    const q = filter.value.trim().toLowerCase();
    const bad = (a) => (a.quality.perdida || 0) + (a.quality.falso || 0);
    const rows = stats.artists.filter((a) => !q || a.name.toLowerCase().includes(q)).sort((a, b) => (
      sortSel.value === 'bytes' ? b.bytes - a.bytes : sortSel.value === 'name' ? a.name.localeCompare(b.name, 'es')
        : sortSel.value === 'lossy' ? bad(b) - bad(a) : sortSel.value === 'incomplete' ? b.incomplete - a.incomplete : b.songs - a.songs));
    table.replaceChildren(el('div', { class: 'artist-row head' }, el('span', {}, 'Artista'), el('span', {}, 'Canciones'), el('span', {}, 'Tamaño'), el('span', {}, 'Calidad')),
      ...rows.slice(0, 400).map((a) => el('div', { class: 'artist-row' },
        el('span', { class: 'name' }, el('a', { href: `#/musica/artista/${encodeURIComponent(a.name)}` }, a.name),
          a.incomplete ? el('span', { class: 'card-sub' }, ` · ${a.incomplete} incompleto${a.incomplete === 1 ? '' : 's'}`) : null),
        el('span', {}, String(a.songs)), el('span', {}, fmtBytes(a.bytes)),
        el('span', { title: qualityText(a.quality) }, qualityBar(a.quality, a.songs)))));
    if (rows.length > 400) table.append(el('p', { class: 'card-sub' }, `…y ${rows.length - 400} más. Usa el buscador.`));
  };
  filter.addEventListener('input', draw); sortSel.addEventListener('change', draw);
  main.append(el('div', { class: 'toolbar' }, filter, sortSel), table);
  draw();

  // Álbumes incompletos.
  main.append(el('h2', { class: 'row-title' }, `Álbumes incompletos (${stats.incomplete.length})`));
  if (!stats.incomplete.length) main.append(el('p', { class: 'card-sub' }, 'Ninguno: no faltan pistas según los números y las etiquetas.'));
  else {
    const list = el('div', { class: 'issue-list' });
    for (const al of stats.incomplete.slice(0, 300)) {
      const it = state.byId.get(al.ids[0]);
      const miss = al.missingCount ? `faltan ${al.missingCount === 1 ? 'la pista' : 'las pistas'} ${al.missing.join(', ')}${al.missingCount > al.missing.length ? '…' : ''}` : '';
      list.append(el('div', { class: 'issue' },
        el('div', { class: 'issue-main' }, el('strong', {}, al.album), el('span', { class: 'card-sub' }, ` · ${al.artist}`),
          el('div', { class: 'card-sub' }, `Tiene ${al.have} de ${al.expected}${miss ? `: ${miss}` : ''}${al.missingDiscs ? ` · faltan ${al.missingDiscs} disco${al.missingDiscs === 1 ? '' : 's'}` : ''}`)),
        it ? el('button', { onclick: () => { location.hash = `#/musica/album/${encodeURIComponent(albumKeyOf(it))}`; } }, 'Álbum') : null));
    }
    main.append(list);
  }
  main.append(el('p', { class: 'card-sub hint' }, 'Se sabe por el número de cada pista (si hay 1, 2 y 4, falta la 3) y por el total que traen las etiquetas (como "3/12"). Las pistas que faltan al final solo se ven si la etiqueta trae el total.'));

  // Espacio.
  main.append(el('h2', { class: 'row-title' }, 'Espacio en los discos'));
  const disks = el('div', { class: 'libs' });
  for (const v of stats.space.volumes) {
    const pct = v.total ? Math.round((100 * v.used) / v.total) : 0;
    const what = [['music', 'música'], ['movies', 'películas'], ['shows', 'series']].filter(([k]) => v.bytes[k]).map(([k, l]) => `${fmtBytes(v.bytes[k])} de ${l}`).join(' · ');
    const rate = v.measuredDays < 2 ? 'El ritmo de llenado se calcula con una medición por día: vuelve en unos días.'
      : v.perDay > 1e8 ? `Se llena unos ${fmtBytes(v.perDay * 7)} por semana: se llena en ${fmtDays(v.daysLeft)}.`
      : v.perDay < -1e8 ? `Se está liberando espacio (${fmtBytes(-v.perDay * 7)} por semana).` : 'Casi no ha cambiado en las últimas semanas.';
    disks.append(el('div', { class: 'lib' }, el('h3', {}, v.label),
      el('div', { class: 'meter' }, el('i', { style: `width:${pct}%`, class: pct >= 90 ? 'full' : '' })),
      el('div', { class: 'card-sub' }, `Quedan ${fmtBytes(v.free)} libres de ${fmtBytes(v.total)} (${pct}% usado)`),
      what ? el('div', { class: 'card-sub' }, `TicoVibes: ${what}`) : null,
      el('div', { class: 'card-sub' }, rate)));
  }
  main.append(disks);
  const m = stats.space.music;
  if (m.measuredDays >= 2 && m.perDay) main.append(el('p', { class: 'card-sub' }, `La música crece unos ${fmtBytes(Math.max(0, m.perDay) * 30)} por mes.`));

  // TicoVibes Listas.
  main.append(el('h2', { class: 'row-title' }, 'Listas y redes (TicoVibes Listas)'));
  if (listasData.error) main.append(el('p', { class: 'card-sub' }, listasData.error));
  else renderListasStats(main, listasData);
}

function renderListasStats(main, d) {
  const lists = el('div', { class: 'issue-list' });
  for (const l of d.listas || []) {
    const pct = l.total ? Math.round((100 * l.tiene) / l.total) : 0;
    lists.append(el('div', { class: 'issue' }, el('div', { class: 'issue-main' }, el('strong', {}, l.nombre),
      el('div', { class: 'card-sub' }, `Ya tiene ${l.tiene} de ${l.total} (${pct}%)${l.falta ? ` · faltan ${l.falta}` : ''}`),
      el('div', { class: 'meter' }, el('i', { style: `width:${pct}%` })))));
  }
  if (!(d.listas || []).length) lists.append(el('p', { class: 'card-sub' }, 'No hay listas todavía.'));
  main.append(lists);
  main.append(el('h3', {}, 'Qué red trae más canciones'));
  const redes = d.redes || [];
  const max = Math.max(1, ...redes.map((r) => r.canciones));
  if (!redes.length) main.append(el('p', { class: 'card-sub' }, 'Todavía no hay canciones ordenadas desde Listas.'));
  for (const r of redes) {
    main.append(el('div', { class: 'net-row' }, el('span', { class: 'name' }, r.red),
      el('div', { class: 'meter' }, el('i', { style: `width:${(100 * r.canciones) / max}%` })),
      el('span', { class: 'card-sub' }, `${r.canciones} ${r.canciones === 1 ? "canción" : "canciones"} · ${fmtBytes(r.bytes)}${r.ultimos30 ? ` · ${r.ultimos30} este mes` : ''}`)));
  }
  main.append(el('p', { class: 'card-sub hint' }, 'Cuenta las canciones que entraron a la biblioteca con "Ordenar" en TicoVibes Listas, según la carpeta de donde salieron (Soulseek, DC++, torrents, eMule).'));
}

function acoustidForm(a) {
  const key = el('input', { type: 'password', autocomplete: 'off', placeholder: a.keySaved ? 'Clave guardada ✓ (escribe otra para cambiarla)' : 'Pega aquí la clave de tu aplicación de AcoustID' });
  const on = el('input', { type: 'checkbox', checked: a.enabled || !a.keySaved });
  const msg = el('p', { class: 'card-sub' });
  const form = el('form', { class: 'form' },
    el('h3', {}, 'Confirmar que es la canción correcta (AcoustID)'),
    el('p', { class: 'card-sub' }, 'TicoVibes saca la "huella" del sonido de cada canción y la busca en AcoustID: si suena como otra canción, u otra versión (por ejemplo, en vivo), te avisa arriba.'),
    a.tool ? el('p', { class: 'card-sub' }, `Huellas: listo (${a.tool === 'fpcalc' ? 'fpcalc' : 'ffmpeg'}).`)
      : el('p', { class: 'error' }, 'Falta fpcalc en el servidor. La actualización lo instala sola en C:\\TicoVibes\\data\\bin; si no, descárgalo de acoustid.org/chromaprint y pon fpcalc.exe ahí.'),
    el('label', {}, 'Clave de AcoustID (gratis)'), key,
    el('p', { class: 'card-sub' }, 'Cómo obtenerla: entra a ', el('a', { href: 'https://acoustid.org/new-application', target: '_blank', rel: 'noopener' }, 'acoustid.org/new-application'),
      ' (con tu cuenta de MusicBrainz o Google), ponle de nombre TicoVibes y copia la "API key". Pégala solo aquí.'),
    el('label', { class: 'check' }, on, ' Revisar las canciones con AcoustID'),
    msg,
    el('div', { class: 'toolbar' }, el('button', { class: 'primary', type: 'submit' }, 'Guardar')));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = { enabled: on.checked };
    if (key.value.trim()) body.key = key.value.trim();
    const r = await fetch('/api/admin/audio/acoustid', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    msg.textContent = r.ok ? 'Guardado. Las canciones se revisan en segundo plano.' : 'No se pudo guardar.';
    key.value = '';
  });
  return form;
}

// ----- Versiones livianas (1080p preparadas por adelantado) -----
// ----- Metadatos de internet -----
async function refreshMetadata(libraryId, force) {
  await fetch('/api/metadata/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ libraryId, force }) });
  clearTimeout(pollTimer);
  pollTimer = setTimeout(poll, 500);
}

const deeplMsg = (t) => (t.ok ? `✓ DeepL funciona: «Free your mind» → «${t.text}»` : `⚠ ${t.error}`);

function renderMetadataSettings(main, md) {
  main.append(el('h2', { class: 'row-title' }, 'Datos de internet'));
  const key = el('input', { type: 'password', autocomplete: 'off',
    placeholder: md.tmdbConfigured ? 'Clave guardada ✓ (escribe otra para cambiarla)' : 'Pega aquí tu clave de TMDB' });
  const deepl = el('input', { type: 'password', autocomplete: 'off',
    placeholder: md.deeplConfigured ? 'Clave guardada ✓ (escribe otra para cambiarla)' : 'Opcional: pega aquí tu clave de DeepL' });
  const lang = el('select', {}, ...[['es-MX', 'Español (Latinoamérica)'], ['es-ES', 'Español (España)'], ['en-US', 'Inglés']]
    .map(([v, l]) => el('option', { value: v, selected: md.language === v }, l)));
  const music = el('input', { type: 'checkbox', checked: md.musicMetadata });
  // Traducción de letras de canciones: DeepL (la misma clave de arriba) o un LibreTranslate propio.
  const trans = el('select', {}, ...[['auto', 'Automático (DeepL si hay clave; si no, LibreTranslate)'], ['deepl', 'DeepL'], ['libre', 'LibreTranslate'], ['off', 'Apagado']]
    .map(([v, l]) => el('option', { value: v, selected: (md.lyricsTranslatorSetting || 'auto') === v }, l)));
  const libreUrl = el('input', { type: 'url', placeholder: 'Ej.: http://192.168.1.20:5000', value: md.libreUrl || '' });
  const libreKey = el('input', { type: 'password', autocomplete: 'off', placeholder: md.libreKeyConfigured ? 'Clave guardada ✓ (opcional)' : 'Opcional: clave de LibreTranslate' });
  const msg = el('p', { class: 'card-sub' }, md.status.error ? `⚠ ${md.status.error}` : '');
  const form = el('form', { class: 'form' },
    el('p', { class: 'card-sub' },
      'Como en Jellyfin, TicoVibes puede bajar de internet los pósters, fondos, sinopsis, géneros y nombres de episodios. ',
      'Lo que ya tengas en tus carpetas (poster.jpg, .nfo) se respeta.'),
    el('label', {}, 'Clave de TMDB, para películas y series (gratis)'), key,
    el('p', { class: 'card-sub' }, 'Cómo obtenerla: crea una cuenta en ',
      el('a', { href: 'https://www.themoviedb.org/signup', target: '_blank', rel: 'noopener' }, 'themoviedb.org'),
      ', entra a ', el('a', { href: 'https://www.themoviedb.org/settings/api', target: '_blank', rel: 'noopener' }, 'Ajustes → API'),
      ', pide una clave para uso personal y copia la "Clave de API" o el "Token de acceso de lectura". Pégala solo aquí.'),
    el('label', {}, 'Clave de DeepL, para traducir lemas que solo están en inglés (opcional, gratis)'), deepl,
    el('p', { class: 'card-sub' }, 'Cómo obtenerla: crea una cuenta ',
      el('a', { href: 'https://www.deepl.com/pro-api', target: '_blank', rel: 'noopener' }, 'DeepL API Free'),
      ' (500.000 letras al mes sin costo) y copia la clave de la sección "Claves de API". Pégala solo aquí.'),
    el('div', { class: 'toolbar' }, el('button', { type: 'button', onclick: async () => {
      msg.textContent = 'Probando DeepL…';
      const r = await fetch('/api/metadata/deepl-test', { method: 'POST' });
      msg.textContent = deeplMsg(r.ok ? await r.json() : { ok: false, error: 'No se pudo probar' });
    } }, 'Probar DeepL')),
    el('label', {}, 'Traducir letras de canciones con'), trans,
    el('p', { class: 'card-sub' }, `Ahora: ${md.lyricsTranslator === 'deepl' ? 'DeepL' : md.lyricsTranslator === 'libre' ? 'LibreTranslate' : 'apagado'}. Cada letra se traduce una sola vez y queda guardada en el server. `,
      'LibreTranslate es gratis y se puede instalar en la misma compu (', el('a', { href: 'https://github.com/LibreTranslate/LibreTranslate', target: '_blank', rel: 'noopener' }, 'cómo instalarlo'), ').'),
    el('label', {}, 'Dirección de LibreTranslate (opcional)'), libreUrl, libreKey,
    el('label', {}, 'Idioma de los datos'), lang,
    el('label', { class: 'check' }, music, ' Bajar portadas de álbumes de MusicBrainz (no necesita clave)'),
    msg,
    el('div', { class: 'toolbar' },
      el('button', { class: 'primary', type: 'submit' }, 'Guardar y descargar'),
      el('button', { type: 'button', onclick: () => refreshMetadata(null, true) }, 'Volver a descargar todo')));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = { language: lang.value, musicMetadata: music.checked, lyricsTranslator: trans.value, libreUrl: libreUrl.value.trim() };
    if (libreKey.value.trim()) body.libreKey = libreKey.value.trim();
    if (key.value.trim()) body.tmdbKey = key.value.trim();
    if (deepl.value.trim()) body.deeplKey = deepl.value.trim();
    const r = await fetch('/api/metadata', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const saved = r.ok ? await r.json() : {};
    key.value = ''; deepl.value = ''; libreKey.value = '';
    msg.textContent = saved.deeplTest ? deeplMsg(saved.deeplTest) : (r.ok ? '✓ Guardado. Descargando datos…' : '⚠ No se pudo guardar');
    if (saved.deeplConfigured) deepl.placeholder = 'Clave guardada ✓ (escribe otra para cambiarla)';
    refreshMetadata(null, false);
  });
  main.append(form);
}

// Registro de fallas que mandan las apps (Perfil → «Enviar registro» en la tele o el celular).
async function renderAppLogs(main) {
  const box = el('div', {});
  main.append(el('h2', { class: 'row-title' }, 'Registro de fallas de las apps'), box);
  const r = await fetch('/api/admin/applogs');
  const { logs = [] } = r.ok ? await r.json() : {};
  if (!logs.length) { box.append(el('p', { class: 'card-sub' }, 'Todavía ninguna app mandó su registro. En la app: Perfil → «Registro de fallas» → «Enviar al servidor».')); return; }
  for (const l of logs) {
    const pre = el('textarea', { readonly: true, rows: 12, style: 'width:100%;font-family:monospace;font-size:12px' });
    pre.value = l.text;
    box.append(el('p', { class: 'card-sub' }, `${l.name} · ${new Date(l.at).toLocaleString()}`), pre,
      el('div', { class: 'toolbar' }, el('button', { type: 'button', onclick: () => { pre.select(); navigator.clipboard?.writeText(l.text); } }, 'Copiar')));
  }
}

// Correo con Resend: para mandar el link de "olvidé mi contraseña".
function renderMailSettings(main, ms) {
  main.append(el('h2', { class: 'row-title' }, 'Correo (recuperar contraseñas)'));
  const key = el('input', { type: 'password', autocomplete: 'off',
    placeholder: ms.keySaved ? 'Clave guardada ✓ (escribe otra para cambiarla)' : 'Pega aquí tu clave de Resend (empieza con re_)' });
  const from = el('input', { type: 'text', value: ms.from || '', placeholder: 'TicoVibes <no-responder@hernanshic.com>' });
  const msg = el('p', { class: 'card-sub' }, ms.configured ? '✓ Listo para mandar correos.' : 'Todavía no manda correos.');
  const form = el('form', { class: 'form' },
    el('p', { class: 'card-sub' }, 'Con esto, quien olvide su contraseña recibe un link en el correo de su perfil. ',
      'Se usa ', el('a', { href: 'https://resend.com', target: '_blank', rel: 'noopener' }, 'Resend'),
      ' (gratis hasta 3.000 correos al mes) con tu dominio verificado.'),
    el('label', {}, 'Clave de API de Resend'), key,
    el('label', {}, 'Remitente'), from,
    msg,
    el('div', { class: 'toolbar' },
      el('button', { class: 'primary', type: 'submit' }, 'Guardar'),
      el('button', { type: 'button', onclick: async () => {
        msg.textContent = 'Mandando…';
        const r = await fetch('/api/admin/mail/test', { method: 'POST' });
        const body = await r.json().catch(() => ({}));
        msg.textContent = r.ok ? `✓ Mandé una prueba a ${body.to}. Revisa tu correo.` : `⚠ ${body.error || 'No se pudo mandar'}`;
      } }, 'Mandarme una prueba')));
  [key, from].forEach((i) => { i.style.width = '100%'; });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = { from: from.value.trim() };
    if (key.value.trim()) body.resendKey = key.value.trim();
    const r = await fetch('/api/admin/mail', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await r.json().catch(() => ({}));
    key.value = '';
    msg.textContent = r.ok ? (data.configured ? '✓ Guardado. Listo para mandar correos.' : 'Guardado. Falta la clave o el remitente.') : `⚠ ${data.error}`;
  });
  main.append(form);
}

// Avisos al iPhone: la llave .p8 de Apple (Push Notifications). Android no necesita nada: pregunta solo.
function renderApnsSettings(main) {
  main.append(el('h2', { class: 'row-title' }, 'Avisos al celular'));
  const box = el('div', { class: 'form' }, el('p', { class: 'card-sub' }, 'Revisando…'));
  main.append(box);
  fetch('/api/admin/apns').then((r) => r.json()).then((d) => {
    const keyId = el('input', { type: 'text', value: d.keyId || '', placeholder: 'Key ID (10 letras y números)', maxlength: 10 });
    const teamId = el('input', { type: 'text', value: d.teamId || '', placeholder: 'Team ID (10 letras y números)', maxlength: 10 });
    const topic = el('input', { type: 'text', value: d.topic || 'com.elperezosodigital.ticovibes.app', placeholder: 'com.elperezosodigital.ticovibes.app' });
    const key = el('textarea', { rows: 4, placeholder: d.keySaved ? 'Llave guardada ✓ (pega otra para cambiarla)' : '-----BEGIN PRIVATE KEY-----…' });
    const status = () => d.configured
      ? `✓ Listo. ${d.iphones} iPhone${d.iphones === 1 ? '' : 's'} registrado${d.iphones === 1 ? '' : 's'}.${d.lastError ? ` Último error de Apple: ${d.lastError.reason}.` : ''}`
      : 'Los iPhone todavía no reciben avisos. Android ya los recibe (pregunta cada 15 minutos).';
    const msg = el('p', { class: 'card-sub' }, status());
    const form = el('form', { class: 'form' },
      el('p', { class: 'card-sub' }, 'Cada persona recibe en su celular cuando llega algo que pidió o sale un episodio nuevo de una serie que ve. ',
        'Para el iPhone hace falta una llave de Apple con «Apple Push Notifications service (APNs)»: ',
        el('a', { href: 'https://developer.apple.com/account/resources/authkeys/list', target: '_blank', rel: 'noopener' }, 'Certificates, IDs & Profiles → Keys'), '.'),
      el('label', {}, 'Key ID'), keyId, el('label', {}, 'Team ID'), teamId,
      el('label', {}, 'Identificador de la app (bundle id)'), topic,
      el('label', {}, 'Llave .p8 (ábrela con un editor de texto y pega todo)'), key,
      msg,
      el('div', { class: 'toolbar' },
        el('button', { class: 'primary', type: 'submit' }, 'Guardar'),
        el('button', { type: 'button', onclick: async () => {
          msg.textContent = 'Mandando…';
          const r = await fetch('/api/me/avisos/prueba', { method: 'POST' });
          msg.textContent = r.ok ? '✓ Mandé un aviso de prueba a tus aparatos.' : '⚠ No se pudo mandar';
        } }, 'Mandarme un aviso de prueba')));
    [keyId, teamId, topic, key].forEach((i) => { i.style.width = '100%'; });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = { keyId: keyId.value, teamId: teamId.value, topic: topic.value, key: key.value };
      const r = await fetch('/api/admin/apns', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = await r.json().catch(() => ({}));
      key.value = '';
      if (r.ok) { d = data; msg.textContent = status(); } else msg.textContent = `⚠ ${data.error}`;
    });
    box.replaceWith(form);
  }).catch(() => { box.textContent = 'No se pudo revisar los avisos.'; });
}

// Identificar por audio: estado de Whisper (diálogos) y la llave de ShazamKit para Android.
function renderIdentifySettings(main) {
  main.append(el('h2', { class: 'row-title' }, 'Identificar por audio'));
  const box = el('div', { class: 'form' }, el('p', { class: 'card-sub' }, 'Revisando…'));
  main.append(box);
  fetch('/api/admin/identify').then((r) => r.json()).then((d) => {
    const w = d.dialogue || {};
    const keyId = el('input', { type: 'text', value: (d.shazam && d.shazam.keyId) || '', placeholder: 'Key ID (10 letras y números)', maxlength: 10 });
    const teamId = el('input', { type: 'text', value: (d.shazam && d.shazam.teamId) || '', placeholder: 'Team ID (10 letras y números)', maxlength: 10 });
    const key = el('textarea', { rows: 4, placeholder: d.shazam && d.shazam.configured ? 'Llave guardada ✓ (pega otra para cambiarla)' : '-----BEGIN PRIVATE KEY-----…' });
    const msg = el('p', { class: 'card-sub' }, d.shazam && d.shazam.configured ? '✓ Las apps de Android ya pueden reconocer canciones con Shazam.' : 'Todavía no hay llave: en Android no sale «Escuchar canción».');
    [keyId, teamId, key].forEach((i) => { i.style.width = '100%'; });
    const form = el('form', {},
      el('p', { class: 'card-sub' }, w.ready
        ? `✓ Diálogos de películas y series: Whisper listo (${w.model}).`
        : `⚠ Diálogos de películas y series: falta ${w.tool ? 'el modelo de Whisper' : 'Whisper'} en el server. Ver docs/identificar-audio.md.`),
      el('h3', {}, 'ShazamKit para Android'),
      el('p', { class: 'card-sub' }, 'El iPhone no necesita nada. Para Android, crea en developer.apple.com una llave con «Media Services (MusicKit, ShazamKit)» y pega aquí sus datos. La llave se queda en el server.'),
      el('label', {}, 'Key ID'), keyId, el('label', {}, 'Team ID'), teamId, el('label', {}, 'Contenido del archivo .p8'), key, msg,
      el('div', { class: 'toolbar' }, el('button', { class: 'primary', type: 'submit' }, 'Guardar')));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = { keyId: keyId.value, teamId: teamId.value };
      if (key.value.trim()) body.key = key.value;
      const r = await fetch('/api/admin/identify/shazam', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const out = await r.json().catch(() => ({}));
      key.value = '';
      msg.textContent = r.ok ? '✓ Guardado. Las apps de Android ya pueden reconocer canciones con Shazam.' : `⚠ ${out.error || 'No se pudo guardar'}`;
    });
    box.replaceChildren(form);
  }).catch(() => box.replaceChildren(el('p', { class: 'card-sub' }, 'No se pudo revisar.')));
}

// Top 100 de Apple Music y Spotify: qué listas hay, cuándo se revisaron y qué se manda a Pedidos.
function renderChartSettings(main) {
  main.append(el('h2', { class: 'row-title' }, 'Top 100 en Explorar'));
  const box = el('div', { class: 'form' }, el('p', { class: 'card-sub' }, 'Revisando…'));
  main.append(box);
  const draw = (d) => {
    const check = (k, text) => { const i = el('input', { type: 'checkbox' }); i.checked = !!d[k]; i.dataset.k = k; return el('label', { class: 'check' }, i, ' ', text); };
    const msg = el('p', { class: 'card-sub' }, d.running ? 'Revisando las listas…'
      : d.lastRun ? `Última revisión: ${new Date(d.lastRun).toLocaleString('es-CR', { dateStyle: 'medium', timeStyle: 'short' })} · ${d.lists.length} listas.` : 'Todavía no se han revisado.');
    const form = el('form', {},
      el('p', { class: 'card-sub' }, 'Cada mañana después de las 6 se bajan el Top 100 Global y de Costa Rica de Apple Music y Spotify, el Top de cada género de Apple Music en Costa Rica y una playlist oficial de Spotify por género (si una se rompe, se usa otra del mismo género). Lo que no está en la biblioteca va a Pedidos (a nombre de «Top 100») y de ahí a la lista «Top 100» de TicoVibes Listas.'),
      d.appleKey ? el('p', { class: 'card-sub' }, '✓ Con la llave de Media Services: también Apple Music Global y por género.')
        : el('p', { class: 'card-sub' }, '⚠ Sin llave de Media Services (arriba, en ShazamKit) solo sale Apple Music Costa Rica. Con la llave salen también Global y los géneros (la llave necesita MusicKit).'),
      check('enabled', 'Revisar las listas todos los días'),
      check('sendToRequests', 'Mandar a Pedidos las canciones que no están'),
      check('genresToRequests', 'Incluir las listas por género en Pedidos'),
      d.lastError ? el('p', { class: 'card-sub' }, `⚠ ${d.lastError}`) : null, msg,
      el('div', { class: 'toolbar' }, el('button', { class: 'primary', type: 'submit' }, 'Guardar'),
        el('button', { class: 'secondary', type: 'button', disabled: d.running, onclick: async () => {
          await fetch('/api/admin/charts/refresh', { method: 'POST' });
          msg.textContent = 'Revisando las listas… (tarda uno o dos minutos)';
          setTimeout(() => fetch('/api/admin/charts').then((r) => r.json()).then(draw).catch(() => {}), 90000);
        } }, 'Revisar ahora')));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = {};
      form.querySelectorAll('input[type=checkbox]').forEach((i) => { body[i.dataset.k] = i.checked; });
      const r = await fetch('/api/admin/charts', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (r.ok) draw(await r.json()); else msg.textContent = '⚠ No se pudo guardar';
    });
    box.replaceChildren(form);
  };
  fetch('/api/admin/charts').then((r) => r.json()).then(draw).catch(() => box.replaceChildren(el('p', { class: 'card-sub' }, 'No se pudo revisar.')));
}

const optChecked = new Set(); // se conserva al refrescar la pantalla cada pocos segundos
const optGroups = new Map();
function groupStatus(g, optimized) {
  const jobs = g.items.map((it) => optimized[it.id]).filter(Boolean);
  const done = jobs.filter((j) => j.status === 'done').length;
  const run = jobs.find((j) => j.status === 'running');
  const queued = jobs.filter((j) => j.status === 'queued').length;
  const errors = jobs.filter((j) => j.status === 'error');
  const gb = jobs.reduce((n, j) => n + (j.size || 0), 0) / 1e9;
  let text = '';
  if (run) text = `Convirtiendo… ${Math.round((run.progress || 0) * 100)}%`;
  else if (queued) text = 'En cola';
  else if (errors.length) text = `Error: ${errors[0].error || 'no se pudo convertir'}`;
  if (done) text = [text, `${done}/${g.items.length} lista${g.items.length > 1 ? 's' : ''} (${gb.toFixed(1)} GB)`].filter(Boolean).join(' · ');
  return { jobs, done, run, queued, errors, text };
}

function renderOptimize(main) {
  if (!state.ffmpeg) return false;
  const big = (it) => it.kind === 'video' && it.width > 1920 * 1.05;
  const groups = [];
  for (const m of state.items.filter((i) => i.category === 'movie' && big(i)).sort((a, b) => cmp(a.title, b.title))) {
    groups.push({ id: m.id, title: m.title, sub: [m.year, resolutionLabel(m), m.hdr ? 'HDR' : ''].filter(Boolean).join(' · '), items: [m] });
  }
  for (const sh of state.shows) {
    const eps = state.catalog.forShow(sh.id).filter(big);
    if (eps.length) groups.push({ id: sh.id, title: sh.name, sub: `Serie · ${eps.length} episodios en 4K`, items: eps });
  }
  main.append(el('h2', { class: 'row-title' }, 'Versiones livianas (1080p)'));
  main.append(el('p', { class: 'card-sub' },
    'Marca las películas o series en 4K que quieras preparar. Se convierten de a una, con prioridad baja, ',
    `usando: ${state.encoder || 'el procesador'}. Ocupan unos 4 a 8 GB por película, en la carpeta de datos de TicoVibes. `,
    'Si la lista está vacía, espera a que termine de leer la información de los archivos.'));
  const box = el('div', { class: 'opt-list' });
  const checks = [];
  let running = false;
  optGroups.clear();
  for (const g of groups) {
    optGroups.set(g.id, g);
    const { jobs, done, run, queued, errors, text: status } = groupStatus(g, state.optimized);
    if (run || queued) running = true;
    const all = done === g.items.length;
    const cb = el('input', { type: 'checkbox', disabled: all || !!run || !!queued, checked: optChecked.has(g.id),
      onchange: (e) => { if (e.target.checked) optChecked.add(g.id); else optChecked.delete(g.id); } });
    if (!cb.disabled) checks.push({ cb, id: g.id });
    box.append(el('label', { class: 'opt-row', 'data-group': g.id }, cb,
      el('span', { class: 'opt-title' }, g.title, el('div', { class: 'card-sub' }, g.sub)),
      el('span', { class: 'opt-status' + (errors.length && !done ? ' error' : '') }, status),
      jobs.length ? el('button', { type: 'button', onclick: async (e) => {
        e.preventDefault();
        await fetch(`/api/optimize/${g.id}`, { method: 'DELETE' });
        load();
      } }, run || queued ? 'Cancelar' : 'Quitar') : null));
  }
  if (!groups.length) box.append(el('p', { class: 'card-sub' }, 'No hay videos de más de 1080p.'));
  main.append(box);
  if (checks.length) {
    main.append(el('div', { class: 'toolbar' }, el('button', { class: 'primary', onclick: async () => {
      const ids = checks.filter((c) => c.cb.checked).map((c) => c.id);
      if (!ids.length) return;
      optChecked.clear();
      await fetch('/api/optimize', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) });
      load();
    } }, 'Preparar las marcadas')));
  }
  return running;
}

// ----- Cambiar la ruta de un disco (p. ej. C:\SSD-Mac -> T:\) sin perder progreso ni datos -----
function relocationNotice(r) {
  let text;
  if (r.running) text = `Cambiando ${r.from} por ${r.to}: escaneando y pasando el progreso…`;
  else if (r.error) text = `⚠ No se pudo terminar el cambio de ${r.from} a ${r.to}: ${r.error}`;
  else if (!r.files) text = `⚠ Se cambió ${r.from} por ${r.to}, pero no se encontró ningún archivo en la ruta nueva. Revisa que el disco esté conectado y que la ruta sea la correcta.`;
  else {
    text = `✓ Listo: ${r.from} ahora es ${r.to}. ${r.files} archivos revisados; ${r.matched} tenían datos guardados ` +
      `(${r.progress} avances de usuarios, ${r.optimized} versiones livianas) y ya los tienen con la ruta nueva.`;
    if (!r.matched) text += ' Ojo: ninguno tenía datos guardados. ¿La ruta vieja está escrita igual que antes?';
  }
  return el('div', { class: 'welcome' }, el('p', {}, text));
}

function relocateForm(data) {
  document.querySelectorAll('.lib-form').forEach((f) => f.remove());
  const all = [...new Set(data.libraries.flatMap((l) => l.paths))].sort();
  const from = el('input', { type: 'text', list: 'reloc-paths', placeholder: 'Ej.: C:\\SSD-Mac' });
  const to = el('input', { type: 'text', placeholder: 'Ej.: T:\\' });
  const error = el('p', { class: 'error' });
  const form = el('form', { class: 'form lib-form' },
    el('h3', {}, 'Cambiar ruta de un disco'),
    el('p', { class: 'card-sub' },
      'Úsalo cuando un disco cambia de letra o de carpeta (por ejemplo, el SSD Mac pasa de C:\\SSD-Mac a T:\\). ',
      'Se cambia en todas las bibliotecas y se conserva el progreso de cada usuario, los datos de internet y las versiones livianas. ',
      'No uses "Editar" para esto: así se pierde el progreso.'),
    el('label', {}, 'Ruta vieja (como aparece hoy en tus bibliotecas)'), from,
    el('datalist', { id: 'reloc-paths' }, ...all.map((x) => el('option', { value: x }))),
    el('label', {}, 'Ruta nueva'), to,
    el('button', { type: 'button', onclick: async () => { const dir = await pickFolder(); if (dir) to.value = dir; } }, 'Buscar carpeta nueva…'),
    error,
    el('div', { class: 'toolbar' },
      el('button', { class: 'primary', type: 'submit' }, 'Cambiar y escanear'),
      el('button', { type: 'button', onclick: () => form.remove() }, 'Cancelar')));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.textContent = '';
    const res = await fetch('/api/libraries/relocate', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: from.value, to: to.value }) });
    const body = await res.json();
    if (!res.ok) { error.textContent = body.error || 'No se pudo cambiar'; return; }
    form.remove();
    // Esperar a que termine y recargar todo (el progreso ya viene con los id nuevos).
    const wait = async () => {
      const d = await fetch('/api/libraries').then((r) => r.json()).catch(() => null);
      if (d && d.relocation && d.relocation.running) { setTimeout(wait, 2000); return; }
      load();
    };
    load();
    setTimeout(wait, 1000);
  });
  setTimeout(() => { form.scrollIntoView({ behavior: 'smooth' }); from.focus(); }, 0);
  return form;
}

async function startScan(id) {
  await fetch(id ? `/api/libraries/${id}/scan?background=1` : '/api/rescan?background=1', { method: 'POST' });
  clearTimeout(pollTimer);
  pollTimer = setTimeout(poll, 300);
}

async function removeLibrary(lib) {
  if (!confirm(`¿Eliminar la biblioteca "${lib.name}"? Tus archivos no se borran, solo se quitan de la lista.`)) return;
  await fetch(`/api/libraries/${lib.id}`, { method: 'DELETE' });
  load();
}

function libraryForm(lib) {
  document.querySelectorAll('.lib-form').forEach((f) => f.remove());
  const paths = lib ? [...lib.paths] : [];
  const name = el('input', { type: 'text', value: lib ? lib.name : '', placeholder: 'Ej.: Películas, Series, Música' });
  const type = el('select', {}, ...TYPE_OPTIONS.map(([v, l]) => el('option', { value: v, selected: lib && lib.type === v }, l)));
  const folders = el('div');
  const error = el('p', { class: 'error' });
  const drawFolders = () => {
    folders.replaceChildren(...paths.map((x, i) => el('div', { class: 'folder' }, el('span', {}, x),
      el('button', { type: 'button', onclick: () => { paths.splice(i, 1); drawFolders(); } }, 'Quitar'))));
    if (!paths.length) folders.append(el('div', { class: 'card-sub' }, 'Todavía no hay carpetas.'));
  };
  drawFolders();
  const form = el('form', { class: 'form lib-form' },
    el('h3', {}, lib ? `Editar "${lib.name}"` : 'Nueva biblioteca'),
    el('label', {}, 'Nombre'), name,
    el('label', {}, 'Tipo de contenido'), type,
    el('label', {}, 'Carpetas'), folders,
    el('button', { type: 'button', onclick: async () => {
      const dir = await pickFolder();
      if (dir && !paths.includes(dir)) { paths.push(dir); drawFolders(); }
    } }, '+ Agregar carpeta'),
    error,
    el('div', { class: 'toolbar' },
      el('button', { class: 'primary', type: 'submit' }, lib ? 'Guardar y escanear' : 'Crear y escanear'),
      el('button', { type: 'button', onclick: () => form.remove() }, 'Cancelar')));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!name.value.trim() && !lib) name.value = TYPE_OPTIONS.find(([v]) => v === type.value)[1];
    const res = await fetch(lib ? `/api/libraries/${lib.id}` : '/api/libraries', {
      method: lib ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name.value, type: type.value, paths }),
    });
    const body = await res.json();
    if (!res.ok) { error.textContent = body.error || 'No se pudo guardar'; return; }
    form.remove();
    load();
  });
  setTimeout(() => { form.scrollIntoView({ behavior: 'smooth' }); name.focus(); }, 0);
  return form;
}

// Explorador de carpetas del servidor (unidades C:, D:... en Windows).
function pickFolder() {
  const dlg = $('#picker');
  let current = null;
  const open = async (dir) => {
    const data = await fetch(`/api/fs${dir ? `?path=${encodeURIComponent(dir)}` : ''}`).then((r) => r.json());
    current = data.path;
    $('#picker-path').textContent = data.path || 'Elige una unidad o carpeta';
    $('#picker-error').textContent = data.error || '';
    $('#picker-ok').disabled = !data.path;
    const list = $('#picker-list');
    list.replaceChildren();
    if (data.path) list.append(activate(el('li', {}, '⬆ Subir'), () => open(data.parent)));
    for (const d of data.dirs) list.append(activate(el('li', {}, `📁 ${d.name}`), () => open(d.path)));
    if (data.path && !data.dirs.length && !data.error) list.append(el('li', { class: 'card-sub' }, '(sin subcarpetas)'));
  };
  return new Promise((resolve) => {
    dlg.onclose = () => resolve(dlg.returnValue === 'ok' ? current : null);
    dlg.returnValue = '';
    open(null);
    dlg.showModal();
  });
}
