// Reproductor web: lista la biblioteca y reproduce videos y música.
'use strict';

const $ = (sel) => document.querySelector(sel);
const state = { items: [], kind: 'video', query: '', current: null, queue: [], ffmpeg: false };
const video = $('#video');
const audio = $('#audio');

function fmtSize(bytes) {
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (bytes >= 1024 && i < u.length - 1) { bytes /= 1024; i++; }
  return `${bytes.toFixed(i ? 1 : 0)} ${u[i]}`;
}
function fmtTime(s) {
  s = Math.max(0, Math.floor(s || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  Object.assign(node, attrs);
  node.append(...children);
  return node;
}

async function load() {
  $('#status').textContent = 'Cargando biblioteca…';
  const res = await fetch('/api/library');
  const data = await res.json();
  state.items = data.items;
  state.ffmpeg = data.ffmpeg;
  render();
}

function visibleItems() {
  const q = state.query.toLowerCase();
  return state.items.filter((it) => it.kind === state.kind &&
    (!q || it.title.toLowerCase().includes(q) || it.folder.toLowerCase().includes(q)));
}

function render() {
  const list = $('#list');
  list.replaceChildren();
  const items = visibleItems();
  const groups = new Map();
  for (const it of items) {
    if (!groups.has(it.folder)) groups.set(it.folder, []);
    groups.get(it.folder).push(it);
  }
  for (const [folder, its] of groups) {
    const group = el('section', { className: 'group' }, el('h2', { textContent: folder }));
    for (const it of its) {
      const note = it.needsTranscode ? (state.ffmpeg ? ' · se convierte' : ' · necesita ffmpeg') : '';
      const row = el('div', { className: 'item' + (state.current && state.current.id === it.id ? ' playing' : '') },
        el('span', { textContent: it.title }),
        el('span', { className: 'meta', textContent: `${it.ext.toUpperCase()} · ${fmtSize(it.size)}${note}` }));
      row.addEventListener('click', () => play(it, its));
      group.append(row);
    }
    list.append(group);
  }
  const what = state.kind === 'video' ? 'videos' : 'canciones';
  $('#status').textContent = items.length ? `${items.length} ${what}` : `No hay ${what}. Revisa las carpetas en config.json y pulsa Actualizar.`;
}

// ---------- Reproducción ----------
let seekOffset = 0;   // para videos convertidos: segundo en el que empezó el stream
let seekDuration = 0;

async function play(item, queue) {
  state.current = item;
  if (queue) state.queue = queue;
  $('#player').hidden = false;
  $('#now-title').textContent = item.title;
  $('#now-folder').textContent = item.folder;
  document.title = `${item.title} · Mi Streaming`;

  const isVideo = item.kind === 'video';
  video.hidden = !isVideo;
  audio.hidden = isVideo;
  $('#audio-controls').hidden = isVideo;
  const other = isVideo ? audio : video;
  other.pause();
  other.removeAttribute('src'); // corta el stream anterior (y ffmpeg si estaba convirtiendo)
  other.load();

  const media = isVideo ? video : audio;
  $('#seek-wrap').hidden = !item.needsTranscode;
  seekOffset = 0;
  if (item.needsTranscode) {
    // El stream convertido no permite adelantar con la barra nativa: usamos la nuestra.
    const info = await fetch(`/api/info/${item.id}`).then((r) => r.json()).catch(() => ({}));
    seekDuration = info.duration || 0;
    $('#seek').max = Math.floor(seekDuration);
    $('#seek').value = 0;
  }
  media.src = `/stream/${item.id}`;
  media.play().catch(() => {});
  render();

  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: item.title, album: item.folder });
  }
}

function step(dir) {
  if (!state.current || !state.queue.length) return;
  let i;
  if ($('#shuffle').checked) i = Math.floor(Math.random() * state.queue.length);
  else i = state.queue.findIndex((it) => it.id === state.current.id) + dir;
  if (i >= 0 && i < state.queue.length) play(state.queue[i]);
}

audio.addEventListener('ended', () => step(1));
$('#next').addEventListener('click', () => step(1));
$('#prev').addEventListener('click', () => step(-1));
if ('mediaSession' in navigator) {
  navigator.mediaSession.setActionHandler('nexttrack', () => step(1));
  navigator.mediaSession.setActionHandler('previoustrack', () => step(-1));
}

// Barra de avance para videos convertidos con ffmpeg
video.addEventListener('timeupdate', () => {
  if (!state.current || !state.current.needsTranscode) return;
  const t = seekOffset + video.currentTime;
  if (!$('#seek').matches(':active')) $('#seek').value = Math.floor(t);
  $('#seek-time').textContent = `${fmtTime(t)} / ${fmtTime(seekDuration)}`;
});
$('#seek').addEventListener('change', (e) => {
  seekOffset = Number(e.target.value);
  video.src = `/stream/${state.current.id}?t=${seekOffset}`;
  video.play().catch(() => {});
});

// ---------- Controles ----------
document.querySelectorAll('.tab').forEach((btn) => btn.addEventListener('click', () => {
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b === btn));
  state.kind = btn.dataset.kind;
  render();
}));
$('#search').addEventListener('input', (e) => { state.query = e.target.value; render(); });
$('#rescan').addEventListener('click', async () => {
  $('#status').textContent = 'Escaneando carpetas…';
  await fetch('/api/rescan', { method: 'POST' });
  load();
});

load();
