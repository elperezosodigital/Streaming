// Podcasts y audiolibros.
// Se carga antes de app.js y solo declara: usa lo de app.js (state, el, $, playItem…) cuando alguien abre la pantalla.
'use strict';

// ---------- Podcasts y audiolibros ----------
// Se tocan en el mismo reproductor de música (kind 'listen'), a la velocidad de cada quien, y el server guarda
// dónde quedó cada episodio o libro (también lo ven el iPhone y Android).
const listenState = { speed: 1, progress: {}, lastSave: 0 };
const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2];
async function loadListen() {
  const r = await fetch('/api/me/escuchar').then((x) => x.json()).catch(() => null);
  if (r) { listenState.speed = r.speed || 1; listenState.progress = r.progress || {}; }
}
function saveListen(done = false) {
  const it = state.current;
  if (!it || it.kind !== 'listen') return;
  const body = { key: it.key, pos: done ? it.dur || audio.duration || 0 : audio.currentTime, dur: (isFinite(audio.duration) && audio.duration) || it.dur || 0, done, track: it.track };
  listenState.progress[it.key] = { ...body, at: Date.now() };
  listenState.lastSave = Date.now();
  fetch('/api/me/escuchar', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {});
}
function setSpeed(v) {
  listenState.speed = v;
  if (state.current && state.current.kind === 'listen') for (const a of audioEls) { a.defaultPlaybackRate = v; a.playbackRate = v; }
  fetch('/api/me/escuchar', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ speed: v }) }).catch(() => {});
}
function speedPicker() {
  const sel = el('select', { title: 'Velocidad', onchange: (e) => setSpeed(Number(e.target.value)) },
    ...SPEEDS.map((v) => el('option', { value: v, selected: v === listenState.speed }, `${v}×`)));
  return el('label', { class: 'card-sub' }, 'Velocidad ', sel);
}
const leftText = (p, dur) => (p && p.done ? '✓ Escuchado' : p && p.pos > 5 && dur ? `Quedan ${fmtDuration(Math.max(60, dur - p.pos))}` : dur ? fmtDuration(dur) : '');

async function renderPodcasts(body) {
  await loadListen();
  const q = el('input', { type: 'search', placeholder: 'Buscar podcasts (o pegar el enlace RSS)', style: 'flex:1' });
  const found = el('div', { class: 'grid square' });
  const msg = el('p', { class: 'card-sub', 'aria-live': 'polite' });
  const subscribe = async (feedUrl) => {
    msg.textContent = 'Suscribiendo…';
    const r = await fetch('/api/me/podcasts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ feedUrl }) })
      .then((x) => x.json()).catch(() => ({ error: 'No hay conexión con el servidor' }));
    if (r.error) { msg.textContent = r.error; return; }
    location.hash = `#/musica/podcast/${r.id}`;
  };
  const search = async () => {
    const v = q.value.trim();
    if (!v) return;
    if (/^(https?|feed|itpc|pcast):\/\//i.test(v)) return subscribe(v);
    msg.textContent = 'Buscando…';
    const r = await fetch(`/api/podcasts/buscar?q=${encodeURIComponent(v)}`).then((x) => x.json()).catch(() => ({ error: 'No hay conexión con el servidor' }));
    msg.textContent = r.error || (r.results.length ? '' : 'No encontré podcasts con ese nombre.');
    found.replaceChildren(...(r.results || []).map((x) => activate(el('div', { class: 'card album-card' },
      el('img', { class: 'thumb', src: x.image || '/icon-192.png', alt: '', loading: 'lazy' }),
      el('div', { class: 'card-title' }, x.title), el('div', { class: 'card-sub' }, x.author || '')), () => subscribe(x.feedUrl))));
  };
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter') search(); });
  body.append(el('div', { class: 'music-head' }, el('h2', { class: 'music-h' }, 'Podcasts')),
    el('div', { class: 'music-actions' }, q, el('button', { class: 'primary', onclick: search }, 'Buscar')), msg, found);
  const r = await fetch('/api/me/podcasts').then((x) => x.json()).catch(() => ({ podcasts: [] }));
  const mine = r.podcasts || [];
  renderListenGoal(body);
  if (!mine.length) { body.append(el('p', { class: 'card-sub' }, 'Todavía no sigue ningún podcast. Búsquelo arriba y tóquelo para suscribirse.')); return; }
  // Lo nuevo sin escuchar de todos los que sigue.
  const fresh = mine.flatMap((f) => f.episodes.slice(0, 5).map((e) => ({ f, e }))).filter(({ f, e }) => !(listenState.progress[`e:${f.id}:${e.id}`] || {}).done)
    .sort((a, b) => (b.e.date || 0) - (a.e.date || 0)).slice(0, 10);
  if (fresh.length) {
    body.append(el('h3', { class: 'row-title' }, 'Episodios nuevos'));
    body.append(episodeList(fresh));
  }
  body.append(el('h3', { class: 'row-title' }, 'Mis podcasts'));
  const grid = el('div', { class: 'grid square' });
  for (const f of mine) grid.append(activate(el('div', { class: 'card album-card' }, el('img', { class: 'thumb', src: f.image || '/icon-192.png', alt: '', loading: 'lazy' }),
    el('div', { class: 'card-title' }, f.title), el('div', { class: 'card-sub' }, f.author || '')), () => { location.hash = `#/musica/podcast/${f.id}`; }));
  body.append(grid);
}
function episodeItem(f, e) {
  const key = `e:${f.id}:${e.id}`;
  const p = listenState.progress[key];
  return { id: `ep:${f.id}:${e.id}`, kind: 'listen', key, title: e.title, sub: f.title, art: e.image || f.image, stream: `/podcast/${f.id}/${e.id}`,
    dur: e.duration, start: p && !p.done ? p.pos : 0 };
}
function episodeList(rows) {
  const list = el('div', { class: 'song-table' });
  const queue = rows.map(({ f, e }) => episodeItem(f, e));
  rows.forEach(({ f, e }, i) => {
    const p = listenState.progress[`e:${f.id}:${e.id}`];
    list.append(activate(el('div', { class: 'playlist-pick-row' }, el('img', { class: 'thumb', src: e.image || f.image || '/icon-192.png', alt: '', loading: 'lazy' }),
      el('span', {}, el('strong', {}, e.title), el('span', { class: 'card-sub' }, ' · ', [e.date ? new Date(e.date).toLocaleDateString('es-CR') : '', leftText(p, e.duration)].filter(Boolean).join(' · ')))),
    () => playItem(queue[i], queue)));
  });
  return list;
}
async function renderPodcast(body, id) {
  await loadListen();
  const f = await fetch(`/api/podcasts/${id}`).then((x) => x.json()).catch(() => null);
  if (!f || f.error && !f.episodes) { body.append(el('p', {}, 'Ese podcast no existe.')); return; }
  body.append(el('div', { class: 'album-hero' }, el('div', { class: 'album-hero-art' }, el('img', { src: f.image || '/icon-192.png', alt: '' })),
    el('div', { class: 'album-hero-info' }, el('h2', {}, f.title), el('div', { class: 'card-sub' }, f.author || ''),
      f.description ? el('p', { class: 'card-sub' }, f.description) : null, speedPicker(),
      el('div', { class: 'playlist-tools' }, podcastAutoButton(f.id), el('button', { class: 'link-btn danger', onclick: async () => {
        await fetch(`/api/me/podcasts/${f.id}`, { method: 'DELETE' }).catch(() => {});
        location.hash = '#/musica/podcasts';
      } }, 'Dejar de seguir')))));
  body.append(episodeList(f.episodes.map((e) => ({ f, e }))));
  renderBookmarkList(body, null, (bm) => {
    const e = f.episodes.find((x) => `e:${f.id}:${x.id}` === bm.key);
    if (e) { const it = { ...episodeItem(f, e), start: bm.t }; playItem(it, [it]); }
  }, (bm) => bm.key.startsWith(`e:${f.id}:`));
}

async function renderBooks(body) {
  await loadListen();
  const r = await fetch('/api/audiolibros').then((x) => x.json()).catch(() => ({ books: [] }));
  body.append(el('div', { class: 'music-head' }, el('h2', { class: 'music-h' }, 'Audiolibros')));
  renderListenGoal(body);
  if (!r.books.length) {
    body.append(el('p', { class: 'card-sub' }, state.me && state.me.admin ? 'Todavía no hay audiolibros. En ⚙ Bibliotecas cree una biblioteca de tipo «Audiolibros» con la carpeta donde los tiene (una carpeta por libro).'
      : 'Todavía no hay audiolibros en TicoVibes.'));
    return;
  }
  const started = r.books.filter((b) => { const p = listenState.progress[`b:${b.id}`]; return p && !p.done; });
  const card = (b) => {
    const p = listenState.progress[`b:${b.id}`];
    return activate(el('div', { class: 'card album-card' }, el('img', { class: 'thumb', src: b.cover ? `/api/audiolibros/${b.id}/portada` : '/icon-192.png', alt: '', loading: 'lazy' }),
      el('div', { class: 'card-title' }, b.title), el('div', { class: 'card-sub' }, [b.author, p && p.done ? '✓ Terminado' : ''].filter(Boolean).join(' · '))),
    () => { location.hash = `#/musica/audiolibro/${b.id}`; });
  };
  if (started.length) { body.append(el('h3', { class: 'row-title' }, 'Seguir escuchando')); const g = el('div', { class: 'grid square' }); started.forEach((b) => g.append(card(b))); body.append(g); }
  body.append(el('h3', { class: 'row-title' }, 'Todos'));
  const g = el('div', { class: 'grid square' });
  r.books.forEach((b) => g.append(card(b)));
  body.append(g);
}
function bookQueue(b, from = 0, start = 0) {
  const art = b.cover ? `/api/audiolibros/${b.id}/portada` : null;
  return b.tracks.slice(from).map((t, i) => ({ id: `bk:${b.id}:${t.n}`, kind: 'listen', key: `b:${b.id}`, track: t.n, title: t.title, sub: [b.title, b.author].filter(Boolean).join(' · '),
    art, stream: `/audiolibro/${b.id}/${t.n}`, dur: t.duration, start: i === 0 ? start : 0, chapters: t.chapters || null }));
}
async function renderBook(body, id) {
  await loadListen();
  const r = await fetch('/api/audiolibros').then((x) => x.json()).catch(() => ({ books: [] }));
  const b = r.books.find((x) => x.id === id);
  if (!b) { body.append(el('p', {}, 'Ese audiolibro ya no está.')); return; }
  const p = listenState.progress[`b:${b.id}`];
  const resume = p && !p.done ? Math.min(p.track || 0, b.tracks.length - 1) : 0;
  body.append(el('div', { class: 'album-hero' }, el('div', { class: 'album-hero-art' }, el('img', { src: b.cover ? `/api/audiolibros/${b.id}/portada` : '/icon-192.png', alt: '' })),
    el('div', { class: 'album-hero-info' }, el('h2', {}, b.title), el('div', { class: 'card-sub' }, [b.author, b.duration ? fmtDuration(b.duration) : '', `${b.tracks.length} capítulos`].filter(Boolean).join(' · ')),
      el('div', { class: 'music-actions' }, el('button', { class: 'primary', onclick: () => { const q = bookQueue(b, resume, p && !p.done ? p.pos : 0); playItem(q[0], q); } },
        p && !p.done && (p.pos > 5 || resume > 0) ? `▶ Seguir (capítulo ${resume + 1})` : '▶ Escuchar')), speedPicker())));
  renderListenGoal(body);
  renderBookmarkList(body, `b:${b.id}`, (bm) => { const q = bookQueue(b, Math.min(bm.track || 0, b.tracks.length - 1), bm.t); playItem(q[0], q); });
  const list = el('div', { class: 'song-table' });
  b.tracks.forEach((t, i) => list.append(activate(el('div', { class: 'playlist-pick-row' },
    el('span', {}, el('strong', {}, `${i + 1}. ${t.title}`), el('span', { class: 'card-sub' }, t.duration ? ` · ${fmtDuration(t.duration)}` : '', p && !p.done && resume === i ? ' · aquí va' : ''))),
  () => { const q = bookQueue(b, i); playItem(q[0], q); })));
  body.append(list);
}
