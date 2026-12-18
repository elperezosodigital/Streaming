// Filas de temporada (Navidad, Halloween, Día de la Madre de Costa Rica, Semana Santa…) y filas de Inicio
// que el administrador ordena, apaga o crea desde la web (como Kometa y las filas de Jellyfin/Netflix).
// Las de temporada salen solas en sus fechas, con los títulos que calzan por palabras clave de TMDB, géneros,
// título o sinopsis. Las apps dibujan las filas en el orden que diga /api/inicio y saltan las que no conocen.
'use strict';

const path = require('path');
const crypto = require('crypto');
const { JsonStore } = require('./store');

const norm = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const clip = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
function err(message, status = 400) { return Object.assign(new Error(message), { status }); }

// Domingo de Pascua (algoritmo gregoriano anónimo).
function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return Date.UTC(y, month - 1, day);
}
// Tercer domingo de junio (Día del Padre en Costa Rica).
function fathersDay(y) {
  const first = new Date(Date.UTC(y, 5, 1)).getUTCDay();
  return Date.UTC(y, 5, 1 + ((7 - first) % 7) + 14);
}
const DAY = 86400000;
// Fecha de Costa Rica (UTC-6) como medianoche UTC de ese día.
function crDay(ms) { const d = new Date(ms - 6 * 3600000); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); }

// kw: palabras clave de TMDB (en inglés); text: pedazos que se buscan en título y sinopsis (sin tildes);
// genres: géneros que por sí solos alcanzan (en español o inglés).
const SEASONS = [
  { key: 'navidad', title: 'Navidad en familia', range: (y) => [[Date.UTC(y, 11, 1), Date.UTC(y, 11, 31)], [Date.UTC(y, 0, 1), Date.UTC(y, 0, 6)]],
    kw: ['christmas', 'santa claus', 'christmas eve', 'christmas tree', 'reindeer', 'christmas party', 'north pole', 'grinch', 'nativity'],
    text: ['navidad', 'navide', 'santa claus', 'papa noel', 'nochebuena', 'noche buena', 'grinch', 'christmas', 'polo norte', 'reyes magos'] },
  { key: 'finano', title: 'Fin de año', range: (y) => [[Date.UTC(y, 11, 26), Date.UTC(y, 11, 31)]],
    kw: ["new year's eve", 'new year', 'new year party'], text: ['ano nuevo', 'fin de ano', 'nochevieja'] },
  { key: 'sanvalentin', title: 'San Valentín', range: (y) => [[Date.UTC(y, 1, 1), Date.UTC(y, 1, 14)]],
    kw: ["valentine's day", 'romance', 'love at first sight', 'romantic comedy'], text: ['san valentin', 'enamorad'], genres: ['romance'] },
  { key: 'semanasanta', title: 'Semana Santa', range: (y) => { const e = easter(y); return [[e - 7 * DAY, e]]; },
    kw: ['jesus christ', 'bible', 'biblical epic', 'christianity', 'moses', 'crucifixion', 'apostle', 'resurrection', 'old testament', 'new testament'],
    text: ['jesus', 'cristo', 'biblia', 'biblic', 'moises', 'apostol', 'crucifi', 'resurreccion', 'mesias'] },
  { key: 'padre', title: 'Día del Padre', range: (y) => { const f = fathersDay(y); return [[f - 13 * DAY, f]]; },
    kw: ['father son relationship', 'father daughter relationship', 'single father', 'fatherhood', 'father'], text: ['su padre', 'su papa', 'paternidad'] },
  { key: 'vacaciones', title: 'Vacaciones de medio año', range: (y) => [[Date.UTC(y, 5, 29), Date.UTC(y, 6, 14)]],
    kw: ['summer vacation', 'summer camp', 'road trip'], text: ['vacaciones', 'campamento'], genres: ['animacion', 'animation', 'familia', 'family'] },
  { key: 'madre', title: 'Día de la Madre', range: (y) => [[Date.UTC(y, 7, 1), Date.UTC(y, 7, 15)]],
    kw: ['mother daughter relationship', 'mother son relationship', 'single mother', 'motherhood', 'mother'], text: ['su madre', 'su mama', 'maternidad', 'una madre', 'una mama'] },
  { key: 'patria', title: 'Mes de la Patria', range: (y) => [[Date.UTC(y, 8, 1), Date.UTC(y, 8, 15)]],
    kw: ['costa rica', 'central america', 'latin america', 'independence'], text: ['costa rica', 'tico', 'costarricense', 'independencia'] },
  { key: 'halloween', title: 'Noche de Halloween', range: (y) => [[Date.UTC(y, 9, 15), Date.UTC(y, 10, 2)]],
    kw: ['halloween', 'witch', 'ghost', 'haunted house', 'zombie', 'vampire', 'trick or treating', 'monster', 'haunting'],
    text: ['halloween', 'bruja', 'fantasma', 'zombi', 'vampir', 'embrujad', 'monstruo'], genres: ['terror', 'horror'] },
];

function activeSeasons(when) {
  const day = crDay(when);
  const y = new Date(day).getUTCFullYear();
  return SEASONS.filter((s) => s.range(y).some(([a, b]) => day >= a && day <= b));
}

function matches(season, t) {
  const kws = (t.keywords || []).map(norm);
  if (season.kw.some((k) => kws.includes(k))) return 3;
  const genres = (t.genres || []).map(norm);
  if (season.genres && season.genres.some((g) => genres.includes(g))) return 2;
  const text = ` ${norm(t.title || t.name)} ${norm(t.plot)} `;
  if (season.text.some((w) => text.includes(w))) return 1;
  return 0;
}

// Títulos (películas y series) de una temporada, los que más calzan primero.
function seasonTitles(season, { items, shows }) {
  const out = [];
  for (const it of items) if (it.kind === 'video' && it.category === 'movie') { const s = matches(season, it); if (s) out.push({ id: it.id, type: 'movie', s, r: it.rating || 0 }); }
  for (const sh of shows) { const s = matches(season, sh); if (s) out.push({ id: sh.id, type: 'show', s, r: sh.rating || 0 }); }
  return out.sort((a, b) => b.s - a.s || b.r - a.r).slice(0, 40).map(({ id, type }) => ({ id, type }));
}

// Filas que las apps saben dibujar. «temporada» se reparte en una fila por cada temporada activa.
const ROWS = [
  ['continuar', 'Continuar viendo'],
  ['temporada', 'De temporada'],
  ['canales', 'Canales TicoVibes'],
  ['escenas', 'Escenas compartidas'],
  ['recomendadas', 'Recomendadas para ti'],
  ['recientes', 'Agregado recientemente'],
];
const CUSTOM_RULES = ['genero', 'decada', 'saga', 'palabra'];

function customTitles(row, { items, shows }) {
  const v = norm(row.value);
  const pick = (t) => {
    if (row.rule === 'genero') return (t.genres || []).some((g) => norm(g) === v);
    if (row.rule === 'decada') { const d = Number(row.value); return t.year >= d && t.year <= d + 9; }
    if (row.rule === 'saga') return norm(t.collection) === v || norm(t.title || t.name).includes(v);
    if (row.rule === 'palabra') return (t.keywords || []).some((k) => norm(k) === v) || ` ${norm(t.title || t.name)} ${norm(t.plot)} `.includes(v);
    return false;
  };
  const out = [];
  for (const it of items) if (it.kind === 'video' && it.category === 'movie' && pick(it)) out.push({ id: it.id, type: 'movie', r: it.rating || 0, y: it.year || 0 });
  if (row.rule !== 'saga') for (const sh of shows) if (pick(sh)) out.push({ id: sh.id, type: 'show', r: sh.rating || 0, y: sh.year || 0 });
  out.sort(row.rule === 'saga' ? (a, b) => a.y - b.y : (a, b) => b.r - a.r);
  return out.slice(0, 40).map(({ id, type }) => ({ id, type }));
}

class Filas {
  constructor({ dataDir, now = () => Date.now() } = {}) {
    this.store = new JsonStore(path.join(dataDir, 'inicio.json'));
    this.now = now;
  }

  config() {
    const saved = this.store.get('rows') || [];
    const custom = this.store.get('custom') || [];
    const known = new Set([...ROWS.map(([k]) => k), ...custom.map((c) => c.key)]);
    const rows = saved.filter((r) => known.has(r.key));
    for (const [k] of ROWS) if (!rows.some((r) => r.key === k)) rows.push({ key: k, on: true });
    for (const c of custom) if (!rows.some((r) => r.key === c.key)) rows.push({ key: c.key, on: true });
    return { rows, custom, seasons: { ...(this.store.get('seasons') || {}) } };
  }

  save(body = {}) {
    const cur = this.config();
    let custom = cur.custom;
    if (Array.isArray(body.custom)) {
      custom = body.custom.slice(0, 20).map((c) => {
        if (!CUSTOM_RULES.includes(c.rule)) throw err('Cada fila propia necesita una regla: género, década, saga o palabra');
        const value = clip(c.value, 80);
        if (!value) throw err('Falta qué buscar en la fila propia');
        if (c.rule === 'decada' && !/^(19|20)\d0$/.test(value)) throw err('La década se escribe así: 1990');
        const key = /^c-[a-f0-9]{8}$/.test(c.key || '') ? c.key : `c-${crypto.randomBytes(4).toString('hex')}`;
        return { key, title: clip(c.title, 60) || value, rule: c.rule, value };
      });
    }
    const known = new Set([...ROWS.map(([k]) => k), ...custom.map((c) => c.key)]);
    let rows = cur.rows;
    if (Array.isArray(body.rows)) rows = body.rows.filter((r) => r && known.has(r.key)).map((r) => ({ key: r.key, on: r.on !== false }));
    const seasons = { ...cur.seasons };
    if (body.seasons && typeof body.seasons === 'object') {
      for (const s of SEASONS) if (['auto', 'off', 'on'].includes(body.seasons[s.key])) seasons[s.key] = body.seasons[s.key];
    }
    this.store.set('rows', rows); this.store.set('custom', custom); this.store.set('seasons', seasons);
    this.store.saveNow();
    return this.config();
  }

  // Temporadas que se ven hoy: las de su fecha (salvo apagadas) y las que el admin dejó «siempre».
  seasonsNow(when = this.now()) {
    const s = this.config().seasons;
    const act = new Set(activeSeasons(when).map((x) => x.key));
    return SEASONS.filter((x) => s[x.key] === 'on' || (s[x.key] !== 'off' && act.has(x.key)));
  }

  // Las filas de Inicio para una persona (lib = lo que ella puede ver: { items, shows }).
  home(lib, when = this.now()) {
    const cfg = this.config();
    const out = [];
    for (const r of cfg.rows) {
      if (!r.on) continue;
      if (r.key === 'temporada') {
        for (const s of this.seasonsNow(when)) {
          const titles = seasonTitles(s, lib);
          if (titles.length >= 3) out.push({ key: `temporada:${s.key}`, kind: 'titulos', title: s.title, items: titles });
        }
        continue;
      }
      const c = cfg.custom.find((x) => x.key === r.key);
      if (c) {
        const titles = customTitles(c, lib);
        if (titles.length) out.push({ key: c.key, kind: 'titulos', title: c.title, items: titles });
        continue;
      }
      const base = ROWS.find(([k]) => k === r.key);
      if (base) out.push({ key: base[0], kind: base[0], title: base[1] });
    }
    return out;
  }

  // Para la pantalla del admin: cada temporada con sus fechas de este año y cuántos títulos calzan.
  adminView(lib, when = this.now()) {
    const cfg = this.config();
    const y = new Date(crDay(when)).getUTCFullYear();
    const fmt = (ms) => new Date(ms).toISOString().slice(0, 10);
    const act = new Set(activeSeasons(when).map((x) => x.key));
    return { ...cfg, labels: Object.fromEntries([...ROWS, ...cfg.custom.map((c) => [c.key, c.title])]),
      seasonList: SEASONS.map((s) => ({ key: s.key, title: s.title, mode: cfg.seasons[s.key] || 'auto', today: act.has(s.key),
        dates: s.range(y).map(([a, b]) => `${fmt(a)} a ${fmt(b)}`), count: seasonTitles(s, lib).length })) };
  }
}

module.exports = { Filas, SEASONS, ROWS, activeSeasons, seasonTitles, easter, matches };
