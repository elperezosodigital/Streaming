// Tu año en TicoVibes.
// Se carga antes de app.js y solo declara: usa lo de app.js (state, el, $, playItem…) cuando alguien abre la pantalla.
'use strict';

// ---------- Tu año en TicoVibes: resumen anual de lo que escuchó cada persona ----------
// Diseño propio: secciones de pantalla completa con la escena y los colores del tema de cada usuario.
function resumenBanner() {
  const y = new Date().getFullYear();
  return activate(el('div', { class: 'resumen-banner' },
    el('img', { src: themeLogo(state.me && state.me.theme || 'volcan'), alt: '' }),
    el('div', {}, el('strong', {}, `Tu ${y} en TicoVibes`),
      el('span', { class: 'card-sub' }, 'Tus canciones, artistas y momentos del año, hasta hoy.'))),
  () => { location.hash = `#/resumen/${y}`; });
}

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'set', 'oct', 'nov', 'dic'];
const fmtNum = (n) => Number(n || 0).toLocaleString('es-CR');
function fmtFecha(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} de ${['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'setiembre', 'octubre', 'noviembre', 'diciembre'][m - 1]}`;
}
const fmtHora = (h) => `${((h + 11) % 12) + 1}:00 ${h < 12 ? 'a. m.' : 'p. m.'}`;

async function renderResumen(main, arg) {
  const year = Number(arg) || new Date().getFullYear();
  main.append(el('p', { class: 'card-sub' }, 'Armando tu resumen…'));
  const r = await fetch(`/api/me/resumen?year=${year}`).then((x) => (x.ok ? x.json() : null)).catch(() => null);
  if (r) await ensureTitles((r.topSongs || []).map((s) => s.id));
  if (route().view !== 'resumen') return;
  main.replaceChildren();
  if (!r) { main.append(el('p', { class: 'card-sub' }, 'No se pudo cargar tu resumen.')); return; }
  const name = state.me ? state.me.name : '';
  const art = (id) => el('img', { class: 'rs-art', src: `/art/${id}`, alt: '', loading: 'lazy', onerror: (e) => { e.target.style.visibility = 'hidden'; } });
  const wrap = el('div', { class: 'resumen' });
  const sec = (cls, ...kids) => { const s = el('section', { class: `rs ${cls}` }, el('div', { class: 'rs-in' }, ...kids)); wrap.append(s); return s; };
  const kicker = (t) => el('div', { class: 'rs-kicker' }, t);
  const years = el('div', {}, r.years.length > 1 ? el('div', { class: 'rs-years' }, ...r.years.map((y) => el('a', { href: `#/resumen/${y}`, class: y === r.year ? 'on' : '' }, String(y)))) : null,
    resumenTabs('anio'));

  // 1. Portada
  sec('rs-cover', el('img', { class: 'rs-logo', src: themeLogo(state.me && state.me.theme || 'volcan'), alt: '' }),
    kicker(r.complete ? 'Tu año completo' : 'Tu año hasta hoy'),
    el('h1', {}, `${name}, este fue tu ${r.year}`),
    el('p', {}, r.plays ? 'Baja para ver lo que sonó en tu vida.' : 'Todavía no has escuchado música este año en TicoVibes. Dale play y aquí se va armando tu resumen.'),
    years);
  if (!r.plays) { main.append(wrap); return; }

  // 2. Minutos
  const days = r.minutes / 1440;
  sec('rs-big', kicker('Escuchaste'),
    el('div', { class: 'rs-num' }, fmtNum(r.minutes)), el('h2', {}, 'minutos de música'),
    el('p', {}, `${fmtNum(r.plays)} reproducciones de ${fmtNum(r.songs)} canciones, ${fmtNum(r.artists)} artistas y ${fmtNum(r.albums)} álbumes.`
      + (days >= 1 ? ` Eso es como ${days >= 2 ? `${Math.floor(days)} días` : 'un día entero'} sin parar.` : '')),
    r.house && r.house.people > 1 && r.house.listenedMoreThan ? el('p', { class: 'rs-note' }, `Escuchaste más que ${r.house.listenedMoreThan} de tus ${r.house.people - 1} amigos.`) : null);

  // 3. Primera canción del año
  if (r.firstSong) sec('rs-first', kicker('Así arrancó tu año'), art(r.firstSong.id),
    el('h2', {}, r.firstSong.title), el('p', {}, `${r.firstSong.artist} · el ${fmtFecha(new Date(r.firstSong.at).toISOString().slice(0, 10))}`));

  // 4. Artista n.º 1 y top 5
  const a0 = r.topArtists[0];
  if (a0) sec('rs-artist', kicker('Tu artista del año'), a0.cover ? art(a0.cover) : null, el('h2', { class: 'rs-huge' }, a0.name),
    el('p', {}, `${fmtNum(a0.minutes)} minutos · ${fmtNum(a0.plays)} reproducciones · ${a0.songs} ${a0.songs === 1 ? 'canción' : 'canciones'}`),
    r.house && r.house.topFan ? el('p', { class: 'rs-note' }, `Ninguno de tus amigos escuchó a ${a0.name} tanto como tú.`) : null);
  const list = (rows) => el('ol', { class: 'rs-list' }, ...rows.map((x, i) => el('li', {}, el('span', { class: 'rs-pos' }, String(i + 1)),
    x.cover ? art(x.cover) : null, el('div', {}, el('strong', {}, x.title), el('span', { class: 'card-sub' }, x.sub)))));
  if (r.topArtists.length > 1) sec('rs-top', kicker('Tus artistas'), el('h2', {}, 'Los que más sonaron'),
    list(r.topArtists.map((x) => ({ title: x.name, sub: `${fmtNum(x.minutes)} min`, cover: x.cover }))));

  // 5. Canciones (con botón para escucharlas)
  const songs = r.topSongs.map((s) => state.byId.get(s.id)).filter(Boolean);
  sec('rs-top', kicker('Tus canciones'), el('h2', {}, `Tu top ${Math.min(r.topSongs.length, 10)}`),
    list(r.topSongs.slice(0, 10).map((x) => ({ title: x.title, sub: `${x.artist} · ${x.plays} ${x.plays === 1 ? 'vez' : 'veces'}`, cover: x.id }))),
    songs.length ? el('div', { class: 'toolbar' }, el('button', { class: 'primary', onclick: () => playSurprise(songs) }, '▶ Escuchar tu top')) : null);

  // 6. Álbumes y géneros
  if (r.topAlbums.length) sec('rs-top', kicker('Tus álbumes'), el('h2', {}, 'Discos de cabecera'),
    list(r.topAlbums.map((x) => ({ title: x.name, sub: `${x.artist} · ${fmtNum(x.minutes)} min`, cover: x.cover }))));
  if (r.topGenres.length) sec('rs-genres', kicker('Tus géneros'), el('h2', {}, 'Lo tuyo'),
    el('div', { class: 'rs-bars' }, ...r.topGenres.map((g) => el('div', { class: 'rs-bar' },
      el('span', {}, g.name), el('i', { style: `width:${Math.max(6, g.share)}%` }), el('b', {}, `${g.share}%`)))));

  // 7. Momentos: meses, hora favorita, mejor día y racha
  const maxM = Math.max(1, ...r.months);
  const topMonth = r.months.indexOf(Math.max(...r.months));
  sec('rs-moments', kicker('Tus momentos'), el('h2', {}, `Tu mes fue ${['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'setiembre', 'octubre', 'noviembre', 'diciembre'][topMonth]}`),
    el('div', { class: 'rs-months' }, ...r.months.map((m, i) => el('div', { class: 'rs-month' + (i === topMonth ? ' on' : '') },
      el('i', { style: `height:${Math.round((m / maxM) * 100)}%`, title: `${fmtNum(m)} min` }), el('span', {}, MESES[i])))),
    el('div', { class: 'rs-facts' },
      r.favoriteTime ? el('div', {}, el('b', {}, `En la ${r.favoriteTime.part}`), el('span', {}, `sobre todo a las ${fmtHora(r.favoriteTime.hour)}`)) : null,
      r.bestDay ? el('div', {}, el('b', {}, fmtFecha(r.bestDay.date)), el('span', {}, `tu día con más música: ${fmtNum(r.bestDay.minutes)} min`)) : null,
      r.streak > 1 ? el('div', {}, el('b', {}, `${r.streak} días seguidos`), el('span', {}, 'tu racha más larga escuchando')) : null));

  // 8. Radio y películas/series (en casa)
  if (r.station || r.video) sec('rs-extra', kicker('Además'),
    r.station ? el('div', { class: 'rs-fact' }, el('img', { class: 'rs-art small', src: `/api/radio/${r.station.id}/logo`, alt: '', onerror: (e) => { e.target.style.visibility = 'hidden'; } }),
      el('div', {}, el('b', {}, r.station.name), el('span', {}, `tu emisora: la pusiste ${r.station.times} ${r.station.times === 1 ? 'vez' : 'veces'}`))) : null,
    r.video && r.video.movies ? el('div', { class: 'rs-fact' }, el('div', {}, el('b', {}, `${r.video.movies} ${r.video.movies === 1 ? 'película' : 'películas'}`), el('span', {}, 'vistas completas'))) : null,
    r.video && r.video.topShow ? el('div', { class: 'rs-fact' }, el('img', { class: 'rs-art small', src: `/art/${r.video.topShow.showId}`, alt: '', onerror: (e) => { e.target.style.visibility = 'hidden'; } }),
      el('div', {}, el('b', {}, r.video.topShow.name), el('span', {}, `tu serie del año · ${r.video.episodes} ${r.video.episodes === 1 ? 'episodio terminado' : 'episodios terminados'}`))) : null);

  // 9. Tu estilo y tarjeta final
  if (r.style) sec('rs-style', kicker('Tu estilo'), el('h2', { class: 'rs-huge' }, r.style.name), el('p', {}, r.style.text));
  sec('rs-card', el('div', { class: 'rs-final' },
    el('div', { class: 'rs-final-head' }, el('img', { src: themeLogo(state.me && state.me.theme || 'volcan'), alt: '' }),
      el('div', {}, el('strong', {}, `${name} · ${r.year}`), el('span', { class: 'card-sub' }, 'TicoVibes'))),
    el('div', { class: 'rs-final-grid' },
      el('div', {}, el('span', { class: 'card-sub' }, 'Artistas'), el('ol', {}, ...r.topArtists.slice(0, 5).map((x) => el('li', {}, x.name)))),
      el('div', {}, el('span', { class: 'card-sub' }, 'Canciones'), el('ol', {}, ...r.topSongs.slice(0, 5).map((x) => el('li', {}, x.title))))),
    el('div', { class: 'rs-final-grid' },
      el('div', {}, el('span', { class: 'card-sub' }, 'Minutos'), el('b', {}, fmtNum(r.minutes))),
      el('div', {}, el('span', { class: 'card-sub' }, 'Estilo'), el('b', {}, r.style ? r.style.name : '—')))),
    years);
  main.append(wrap);
}
