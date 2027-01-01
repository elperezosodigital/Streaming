// Funciones tipo Netflix al ver películas y series en la web:
// «Omitir intro», cuenta regresiva al siguiente episodio, «¿Sigues viendo?», miniaturas al adelantar,
// idioma del audio, estilo de los subtítulos e imagen en imagen. Usa lo de app.js (state, video, el, $…).
'use strict';

const VIDEO_PREFS = { audioLang: '', subLang: 'auto', subSize: 'm', subColor: 'white', subBg: 'shadow', autoNext: true, autoSkipIntro: false, soloDialogos: false };
function videoPrefs() { return { ...VIDEO_PREFS, ...((state.me && state.me.video) || {}) }; }
async function saveVideoPrefs(changes) {
  const r = await fetch('/api/me', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ video: changes }) });
  if (r.ok) { const me = await r.json(); state.me = { ...state.me, video: me.video }; applySubStyle(); }
}

// ---------- Botones sobre el video ----------
const skipBtn = el('button', { id: 'skip-intro', class: 'over-btn', hidden: true }, 'Omitir intro');
const nextCard = el('div', { id: 'next-up', hidden: true });
const stillCard = el('div', { id: 'still-watching', hidden: true });
const trickBox = el('div', { id: 'trick', hidden: true }, el('div', { class: 'trick-img' }), el('span', { class: 'trick-time' }));
$('#video-box').append(skipBtn, nextCard, stillCard);
$('#seek-wrap').style.position = 'relative';
$('#seek-wrap').append(trickBox);

// Audio, imagen en imagen, junto a la calidad.
const audioSel = el('select', { id: 'audio-lang', title: 'Idioma del audio', hidden: true });
const pipBtn = el('button', { id: 'pip', title: 'Imagen en imagen: ver en una ventanita mientras usas otra cosa', hidden: !document.pictureInPictureEnabled }, '⧉');
// Versión (4K, doblada…), velocidad y retraso de los subtítulos.
const versionSel = el('select', { id: 'version', title: 'Versión de este título', hidden: true });
const speedSel = el('select', { id: 'speed', title: 'Velocidad' },
  ...[0.5, 0.75, 1, 1.25, 1.5, 2].map((v) => el('option', { value: v, selected: v === 1 }, v === 1 ? 'Velocidad normal' : `${String(v).replace('.', ',')}×`)));
let subDelay = 0; // segundos; + = los subtítulos salen después
const subDelayText = el('span', { class: 'sub-delay-text' }, 'Subtítulos a tiempo');
const subDelayBox = el('span', { id: 'sub-delay', class: 'sub-delay', hidden: true, title: 'Si los subtítulos salen antes o después de lo que se dice' },
  el('button', { type: 'button', title: 'Subtítulos antes (−0,5 s)', onclick: () => changeSubDelay(-0.5) }, '−'),
  subDelayText,
  el('button', { type: 'button', title: 'Subtítulos después (+0,5 s)', onclick: () => changeSubDelay(0.5) }, '+'));
$('#quality').after(versionSel, audioSel, speedSel, subDelayBox, pipBtn);
speedSel.addEventListener('change', () => {
  const v = Number(speedSel.value) || 1;
  video.defaultPlaybackRate = v; video.playbackRate = v;
});
versionSel.addEventListener('change', () => {
  const cur = state.current;
  const m = cur && mainOf(cur);
  const v = m && (m.versions || []).find((x) => x.id === versionSel.value);
  if (!v || v.id === cur.id) return;
  setVersionPref(m, v.versionLabel);
  playItem(v, state.queue); // guarda el minuto antes y la otra versión sigue desde ahí (comparten el progreso)
});
function fillVersionMenu(it) {
  const m = mainOf(it);
  const list = it.kind === 'video' && m && m.versions ? m.versions : [];
  versionSel.hidden = list.length < 2;
  versionSel.replaceChildren(...list.map((v) => el('option', { value: v.id, selected: v.id === it.id }, `🎞 ${v.versionLabel}`)));
}
// Retraso de los subtítulos: se vuelven a pedir corridos (el servidor mueve los tiempos).
function changeSubDelay(d) {
  subDelay = Math.round((subDelay + d) * 10) / 10;
  subDelayText.textContent = subDelay ? `Subtítulos ${subDelay > 0 ? '+' : '−'}${String(Math.abs(subDelay)).replace('.', ',')} s` : 'Subtítulos a tiempo';
  reloadSubtitles();
}
function subtitleSrc(it, i) {
  const qs = new URLSearchParams();
  if (seekOffset) qs.set('offset', Math.floor(seekOffset));
  if (subDelay) qs.set('retraso', subDelay);
  return `/api/subs/${it.id}/${i}${qs.toString() ? `?${qs}` : ''}`;
}
function reloadSubtitles() {
  const it = state.current;
  if (!it || it.kind !== 'video') return;
  const showing = [...video.textTracks].findIndex((t) => t.mode === 'showing');
  video.querySelectorAll('track').forEach((t) => t.remove());
  (it.subtitles || []).forEach((sub, i) => {
    video.append(el('track', { kind: 'subtitles', label: sub.label, srclang: sub.lang || 'und', src: subtitleSrc(it, i) }));
  });
  [...video.textTracks].forEach((t, i) => { t.mode = i === showing ? 'showing' : 'disabled'; });
}
pipBtn.addEventListener('click', () => {
  if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {});
  else video.requestPictureInPicture().catch(() => {});
});

// ---------- Estilo de los subtítulos ----------
const SUB_SIZES = { s: '80%', m: '100%', l: '130%', xl: '160%' };
const SUB_COLORS = { white: '#fff', yellow: '#ffe14d', cyan: '#6ff', green: '#7f7' };
function applySubStyle() {
  const p = videoPrefs();
  const s = document.documentElement.style;
  s.setProperty('--cue-size', SUB_SIZES[p.subSize] || '100%');
  s.setProperty('--cue-scale', String(parseInt(SUB_SIZES[p.subSize] || '100', 10) / 100));
  s.setProperty('--cue-color', SUB_COLORS[p.subColor] || '#fff');
  s.setProperty('--cue-bg', p.subBg === 'box' ? 'rgba(0,0,0,.75)' : 'transparent');
  s.setProperty('--cue-shadow', p.subBg === 'none' ? 'none' : '0 0 4px #000, 0 0 2px #000');
}
applySubStyle();

// Subtítulos según lo que prefiere la persona: «auto» = español si el audio no es español.
function pickSubtitles(it) {
  const p = videoPrefs();
  const tracks = [...video.textTracks];
  tracks.forEach((t) => { t.mode = 'disabled'; });
  if (!it.subtitles || !it.subtitles.length || p.subLang === 'off') return;
  const audioLang = currentAudioLang(it);
  let want = p.subLang;
  if (want === 'auto') { if (audioLang === 'es') { // en español solo los «forzados» (partes en otro idioma)
    const i = it.subtitles.findIndex((s) => s.forced && (s.lang || '').startsWith('es'));
    if (i >= 0 && tracks[i]) tracks[i].mode = 'showing';
    return;
  } want = 'es'; }
  const i = it.subtitles.findIndex((s) => !s.forced && (s.lang || '').startsWith(want));
  if (i >= 0 && tracks[i]) tracks[i].mode = 'showing';
}

// ---------- Idioma del audio ----------
let audioPick = 0;
function currentAudioLang(it) {
  const t = (it.audioTracks || []).find((x) => x.n === audioPick);
  return t ? t.lang : it.audioLang || null;
}
function startAudioFor(it) {
  const tracks = it.audioTracks || [];
  const want = videoPrefs().audioLang;
  const match = want ? tracks.find((t) => t.lang === want) : null;
  return match ? match.n : 0;
}
function fillAudioMenu(it) {
  const tracks = it && it.kind === 'video' ? it.audioTracks || [] : [];
  audioSel.hidden = tracks.length < 2 || !state.ffmpeg;
  if (audioSel.hidden) return;
  audioSel.replaceChildren(...tracks.map((t) => el('option', { value: t.n, selected: t.n === audioPick }, `🔊 ${t.label}`)));
}
audioSel.addEventListener('change', () => {
  audioPick = Number(audioSel.value) || 0;
  setSource(state.current, position());
});

// ---------- Intro, créditos y siguiente episodio ----------
let autoNexts = 0; // episodios seguidos que empezaron solos (para preguntar «¿Sigues viendo?»)
let nextTimer = null;
let nextShownFor = null;
let skippedIntroFor = null;
let userTouched = Date.now();
['click', 'keydown', 'pointerdown'].forEach((t) => document.addEventListener(t, () => { userTouched = Date.now(); autoNexts = 0; }, true));

function nextEpisodeOf(it) {
  if (!it || !it.showId) return null;
  const local = episodesOf(it.showId);
  // Serie abierta por partes: sus episodios vienen en la fila.
  const eps = local.length ? local : state.queue.filter((e) => e.showId === it.showId);
  const main = mainOf(it); // si se ve otra versión del episodio (4K, doblado)
  const i = eps.findIndex((e) => e.id === main.id);
  return i >= 0 ? eps[i + 1] || null : null;
}

// Desde qué segundo se ofrece el siguiente: los créditos, o los últimos 25 s si no se sabe dónde empiezan.
function creditsAt(it) {
  const d = totalDuration();
  if (it.credits != null && it.credits < d) return it.credits;
  return d > 60 ? d - 25 : Infinity;
}

function hideNext() { clearInterval(nextTimer); nextTimer = null; nextCard.hidden = true; }

function showNext(it, next) {
  nextShownFor = it.id;
  const p = videoPrefs();
  let left = 10;
  const count = el('b', {}, String(left));
  const title = `${epCode(next)} · ${next.title}`;
  nextCard.replaceChildren(
    el('img', { src: `/art/${next.id}`, alt: '', onerror: (e) => { e.target.remove(); } }),
    el('div', { class: 'nu-text' }, el('span', { class: 'nu-label' }, 'Siguiente episodio'), el('strong', {}, title),
      p.autoNext ? el('span', { class: 'nu-count' }, 'Empieza en ', count, ' s') : null),
    el('div', { class: 'nu-buttons' },
      el('button', { class: 'primary', onclick: () => { hideNext(); autoNexts = 0; playItem(next); } }, '▶ Ver ahora'),
      el('button', { onclick: hideNext }, 'Ver créditos')));
  nextCard.hidden = false;
  clearInterval(nextTimer);
  if (!p.autoNext) return;
  nextTimer = setInterval(() => {
    if (video.paused) return;
    left--;
    count.textContent = String(left);
    if (left <= 0) { hideNext(); autoNexts++; playItem(next); }
  }, 1000);
}

function askStillWatching(next) {
  video.pause();
  stillCard.replaceChildren(el('strong', {}, '¿Sigues viendo?'),
    el('div', { class: 'nu-buttons' },
      el('button', { class: 'primary', onclick: () => { stillCard.hidden = true; autoNexts = 0; if (next) playItem(next); else video.play(); } }, 'Seguir viendo'),
      el('button', { onclick: () => { stillCard.hidden = true; closePlayer(); } }, 'Ya no')));
  stillCard.hidden = false;
}

video.addEventListener('timeupdate', () => {
  const it = state.current;
  if (!it || it.kind !== 'video' || upkeep) { skipBtn.hidden = true; return; }
  const t = position();
  // Omitir intro.
  const inIntro = it.intro && t >= it.intro[0] && t < it.intro[1] - 1;
  if (inIntro && videoPrefs().autoSkipIntro && skippedIntroFor !== it.id) { skippedIntroFor = it.id; seekTo(it.intro[1]); return; }
  skipBtn.hidden = !inIntro;
  // Siguiente episodio en los créditos.
  const next = nextEpisodeOf(it);
  if (next && t >= creditsAt(it) && nextShownFor !== it.id) {
    // Tres episodios seguidos sin tocar nada: «¿Sigues viendo?» (tocar algo pone autoNexts en cero).
    if (autoNexts >= 3) return askStillWatching(next);
    showNext(it, next);
  }
  if (t < creditsAt(it) - 2 && nextShownFor === it.id) { nextShownFor = null; hideNext(); }
});
skipBtn.addEventListener('click', () => { const it = state.current; if (it && it.intro) seekTo(it.intro[1]); skipBtn.hidden = true; });

// Saltar a un segundo: en videos convertidos al vuelo hay que pedir otro pedazo.
function seekTo(t) {
  if (transcoding) setSource(state.current, t); else video.currentTime = t;
}

// ---------- Miniaturas al adelantar ----------
const trick = { id: null, info: null };
async function loadTrick(it) {
  trick.id = it.id; trick.info = null;
  if (it.kind !== 'video' || state.publicMode) return;
  for (let i = 0; i < 3 && trick.id === it.id; i++) {
    const r = await fetch(`/api/trickplay/${it.id}`).then((x) => x.json()).catch(() => null);
    if (trick.id !== it.id) return;
    if (r && r.ready) { trick.info = r; return; }
    await new Promise((ok) => setTimeout(ok, 60000)); // se están haciendo: preguntar otra vez en un minuto
  }
}
// Nombre del capítulo en ese segundo (si el archivo trae capítulos con nombre).
function chapterAt(it, sec) {
  const list = (it && it.chapters) || [];
  let found = null;
  for (const c of list) { if (c.start <= sec + 0.5) found = c; else break; }
  return found ? found.title : '';
}
function showTrick(sec, x) {
  const info = trick.info;
  const it = state.current;
  const chapter = chapterAt(it, sec);
  if (!info || trick.id !== (it && it.id)) {
    // Sin miniaturas: igual se muestra el capítulo y el tiempo.
    if (!chapter) { trickBox.hidden = true; return; }
    trickBox.firstChild.style.display = 'none';
    trickBox.lastChild.textContent = `${fmtTime(sec)} · ${chapter}`;
    trickBox.style.left = `${Math.max(0, x - 80)}px`;
    trickBox.hidden = false;
    return;
  }
  trickBox.firstChild.style.display = '';
  const n = Math.min(info.count - 1, Math.max(0, Math.floor(sec / info.interval)));
  const per = info.cols * info.rows;
  const sheet = Math.floor(n / per); const k = n % per;
  const img = trickBox.firstChild;
  img.style.width = `${info.width}px`; img.style.height = `${info.height}px`;
  img.style.backgroundImage = `url(/trickplay/${trick.id}/${sheet}.jpg)`;
  img.style.backgroundPosition = `-${(k % info.cols) * info.width}px -${Math.floor(k / info.cols) * info.height}px`;
  trickBox.lastChild.textContent = chapter ? `${fmtTime(sec)} · ${chapter}` : fmtTime(sec);
  trickBox.style.left = `${Math.max(0, x - info.width / 2)}px`;
  trickBox.hidden = false;
}
const seekEl = $('#seek');
function seekHover(e) {
  const r = seekEl.getBoundingClientRect();
  const frac = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
  showTrick(frac * Number(seekEl.max || 0), e.clientX - $('#seek-wrap').getBoundingClientRect().left);
}
seekEl.addEventListener('pointermove', seekHover);
seekEl.addEventListener('pointerleave', () => { trickBox.hidden = true; });
seekEl.addEventListener('input', () => {
  const r = seekEl.getBoundingClientRect();
  const x = r.left + (Number(seekEl.value) / Math.max(1, Number(seekEl.max))) * r.width;
  showTrick(Number(seekEl.value), x - $('#seek-wrap').getBoundingClientRect().left);
});

// Cada vez que empieza un video (lo llama playItem en app.js).
function videoStarted(it) {
  hideNext(); stillCard.hidden = true; skipBtn.hidden = true; nextShownFor = null;
  const isVideo = it.kind === 'video';
  speedSel.hidden = !isVideo;
  subDelayBox.hidden = !isVideo || !(it.subtitles && it.subtitles.length);
  if (!isVideo) { audioSel.hidden = true; pipBtn.hidden = true; versionSel.hidden = true; return; }
  video.defaultPlaybackRate = Number(speedSel.value) || 1;
  fillVersionMenu(it);
  pipBtn.hidden = !document.pictureInPictureEnabled;
  fillAudioMenu(it);
  loadTrick(it);
}

// ---------- Perfil: cómo me gusta ver ----------
function renderVideoPrefs(main) {
  const p = videoPrefs();
  const select = (key, options) => {
    const s = el('select', {}, ...options.map(([v, l]) => el('option', { value: v, selected: p[key] === v }, l)));
    s.addEventListener('change', () => saveVideoPrefs({ [key]: s.value }));
    return s;
  };
  const check = (key, text) => {
    const c = el('input', { type: 'checkbox', checked: p[key] });
    c.addEventListener('change', () => saveVideoPrefs({ [key]: c.checked }));
    return el('label', { class: 'check' }, c, ' ', text);
  };
  const row = (label, input) => el('label', { class: 'pref-row' }, el('span', {}, label), input);
  const sample = el('div', { class: 'sub-sample' }, el('span', {}, 'Así se ven tus subtítulos'));
  main.append(el('h2', { class: 'row-title' }, 'Películas y series'),
    el('div', { class: 'form video-prefs' },
      row('Idioma del audio', select('audioLang', [['', 'El original de cada película'], ['es', 'Español'], ['en', 'Inglés'], ['pt', 'Portugués'], ['fr', 'Francés'], ['it', 'Italiano'], ['ja', 'Japonés'], ['ko', 'Coreano']])),
      row('Subtítulos', select('subLang', [['auto', 'En español si el audio no es español'], ['es', 'Siempre en español'], ['en', 'Siempre en inglés'], ['off', 'Sin subtítulos']])),
      row('Tamaño de la letra', select('subSize', [['s', 'Pequeña'], ['m', 'Normal'], ['l', 'Grande'], ['xl', 'Muy grande']])),
      row('Color de la letra', select('subColor', [['white', 'Blanca'], ['yellow', 'Amarilla'], ['cyan', 'Celeste'], ['green', 'Verde']])),
      row('Fondo', select('subBg', [['shadow', 'Sombra'], ['box', 'Caja oscura'], ['none', 'Nada']])),
      sample,
      check('autoNext', 'Pasar solo al siguiente episodio (cuenta regresiva de 10 s en los créditos)'),
      check('autoSkipIntro', 'Saltar las intros solo, sin tocar «Omitir intro»'),
      check('soloDialogos', 'Subtítulos solo con diálogos: sin descripciones de sonidos como [música], (risas) o ♪'),
      el('p', { class: 'card-sub' }, 'Se guarda en tu perfil: vale para la web, el iPhone, Android y la Fire TV.')));
}

// ---------- App de computadora (Windows / Mac) ----------
// Dentro de la app TicoVibes para computadora, las películas y series se abren en mpv con el archivo
// ORIGINAL (4K HDR, Dolby Vision, audio sin tocar): la computadora hace el trabajo y el server solo manda
// el archivo, sin convertir. La app avisa por dónde va y aquí se guarda el avance como siempre.
const desktop = window.ticoDesktop || null;
let desktopItem = null;

function desktopPlay(it) {
  const p = state.progress[it.id];
  const start = p && !p.finished && p.t > 5 ? p.t : 0;
  const prefs = videoPrefs();
  desktopItem = it;
  desktop.play({
    id: it.id,
    title: it.showId ? `${it.showName} · ${epCode(it)} · ${it.title}` : it.title,
    url: `${location.origin}/stream/${it.id}?direct=1`,
    start,
    duration: it.duration || 0,
    audioLang: currentAudioLangPref(it, prefs.audioLang),
    subLang: prefs.subLang,
    // Los subtítulos que vienen dentro del archivo mpv ya los ve; aquí van los de afuera (.srt junto al video).
    subs: (it.subtitles || []).map((s, i) => ({ i, s })).filter(({ s }) => !s.embedded)
      .map(({ i, s }) => ({ url: `${location.origin}/api/subs/${it.id}/${i}`, label: s.label || s.lang || 'Subtítulos', lang: s.lang || '' })),
    intro: it.intro || null,
    autoSkipIntro: !!prefs.autoSkipIntro,
  });
}

function currentAudioLangPref(it, want) {
  if (want) return want;
  return it.audioLang || '';
}

if (desktop) {
  document.documentElement.classList.add('desktop-app');
  desktop.onProgress(({ id, t, duration, ended }) => {
    if (!id) return;
    const finished = duration > 0 && t > duration - Math.max(30, duration * 0.05);
    state.progress[id] = finished ? { t: 0, duration, finished: true, updatedAt: Date.now() } : { t, duration, updatedAt: Date.now() };
    fetch(`/api/progress/${id}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ t, duration }), keepalive: true,
    }).catch(() => {});
    if (!ended) return;
    const it = desktopItem && desktopItem.id === id ? desktopItem : null;
    desktopItem = null;
    // Terminó el episodio: el siguiente, si así lo tiene en sus preferencias.
    const next = finished && it && videoPrefs().autoNext ? nextEpisodeOf(it) : null;
    if (next) playItem(next, state.queue);
    else if (typeof render === 'function') render();
  });
}
