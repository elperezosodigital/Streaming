// Sugerencias de limpieza (como Maintainerr, pero sin borrar nada): el administrador pone reglas
// (nadie la ha visto en N meses, pesa más de X GB, tiene nota baja o a la familia no le gustó) y TicoVibes
// le sugiere películas y series que cumplen TODAS las reglas que encendió. Las que él marca aparecen a todos
// en una fila «Se va pronto» con la fecha de salida (período de gracia), para que quien quiera verla la vea.
// TicoVibes nunca borra archivos: cuando llega la fecha, el administrador decide y la quita él desde Windows.
'use strict';

const path = require('path');
const { JsonStore } = require('./store');

const DAY = 86400000;
const MONTH = 30 * DAY;
const GB = 1024 ** 3;
const DEFAULT_RULES = { meses: 12, gb: 0, nota: 0, noGusto: false, gracia: 30 };

class Limpieza {
  constructor({ dataDir, now = () => Date.now() }) {
    this.store = new JsonStore(path.join(dataDir, 'limpieza.json'));
    this.now = now;
  }

  rules() { return { ...DEFAULT_RULES, ...(this.store.get('rules') || {}) }; }
  marks() { return this.store.get('marks') || {}; }
  kept() { return this.store.get('kept') || {}; }

  saveRules(body = {}) {
    const r = this.rules();
    const num = (v, min, max, msg) => {
      const n = Number(v);
      if (!(n >= min && n <= max)) throw Object.assign(new Error(msg), { status: 400 });
      return n;
    };
    if (body.meses !== undefined) r.meses = Math.floor(num(body.meses, 0, 120, 'Los meses van de 0 (apagado) a 120'));
    if (body.gb !== undefined) r.gb = num(body.gb, 0, 500, 'Los GB van de 0 (apagado) a 500');
    if (body.nota !== undefined) r.nota = num(body.nota, 0, 10, 'La nota va de 0 (apagado) a 10');
    if (body.noGusto !== undefined) r.noGusto = !!body.noGusto;
    if (body.gracia !== undefined) r.gracia = Math.floor(num(body.gracia, 1, 365, 'El período de gracia va de 1 a 365 días'));
    this.store.set('rules', r);
    this.store.saveNow();
    return r;
  }

  // Películas sueltas y series enteras, con su tamaño, cuándo se vio por última vez y su nota.
  // lastWatched: Map id de archivo -> fecha. ratings: [{ id -> 1 | 2 | -1 }] de cada usuario.
  titles(library, { lastWatched = new Map(), ratings = [] } = {}) {
    const out = new Map();
    const opinion = (id) => {
      let up = 0; let down = 0;
      for (const r of ratings) { const v = r && r[id]; if (v > 0) up++; else if (v < 0) down++; }
      return { up, down };
    };
    for (const it of library.items.values()) {
      if (it.kind !== 'video') continue;
      if (it.category === 'movie') {
        out.set(it.id, { id: it.id, kind: 'movie', title: `${it.title || 'Película'}${it.year ? ` (${it.year})` : ''}`, size: it.size || 0,
          added: it.mtime || 0, watched: lastWatched.get(it.id) || 0, rating: it.rating ?? null, files: 1, ...opinion(it.id) });
      } else if (it.category === 'show' && it.showId) {
        const sh = library.shows.get(it.showId);
        let t = out.get(it.showId);
        if (!t) {
          t = { id: it.showId, kind: 'show', title: (sh && sh.name) || it.showName || 'Serie', size: 0, added: 0, watched: 0,
            rating: sh ? sh.rating ?? null : null, files: 0, ...opinion(it.showId) };
          out.set(it.showId, t);
        }
        t.size += it.size || 0;
        t.files += 1;
        t.added = Math.max(t.added, it.mtime || 0);
        t.watched = Math.max(t.watched, lastWatched.get(it.id) || 0);
      }
    }
    return out;
  }

  // ¿Cumple todas las reglas encendidas? Devuelve los motivos o null.
  matches(t, rules = this.rules()) {
    const why = [];
    let active = 0;
    if (rules.meses > 0) {
      active++;
      const last = Math.max(t.watched, t.added);
      if (this.now() - last < rules.meses * MONTH) return null;
      why.push(t.watched ? `nadie la ve desde hace ${Math.floor((this.now() - t.watched) / MONTH)} meses` : `nadie la ha visto (entró hace ${Math.floor((this.now() - t.added) / MONTH)} meses)`);
    }
    if (rules.gb > 0) {
      active++;
      if (t.size < rules.gb * GB) return null;
      why.push(`pesa ${(t.size / GB).toFixed(1)} GB`);
    }
    if (rules.nota > 0) {
      active++;
      if (t.rating == null || !(Number(t.rating) < rules.nota)) return null;
      why.push(`nota ${Number(t.rating).toFixed(1)} en TMDB`);
    }
    if (rules.noGusto) {
      active++;
      if (!(t.down > 0 && t.up === 0)) return null;
      why.push(t.down === 1 ? 'a 1 persona no le gustó' : `a ${t.down} personas no les gustó`);
    }
    return active ? why : null;
  }

  // Lo que ve el administrador: sugerencias (cumplen las reglas y no están marcadas ni guardadas) y lo marcado.
  report(library, ctx) {
    const rules = this.rules();
    const titles = this.titles(library, ctx);
    this.prune(titles);
    const marks = this.marks();
    const kept = this.kept();
    const suggestions = [];
    for (const t of titles.values()) {
      if (marks[t.id] || kept[t.id]) continue;
      const why = this.matches(t, rules);
      if (why) suggestions.push({ ...t, why });
    }
    suggestions.sort((a, b) => b.size - a.size);
    const marked = Object.entries(marks).map(([id, m]) => {
      const t = titles.get(id) || {};
      return { ...m, id, size: t.size ?? m.size, watchedAfter: t.watched > m.at, overdue: m.until < this.now() };
    }).sort((a, b) => a.until - b.until);
    const keptList = Object.entries(kept).map(([id, k]) => ({ id, title: (titles.get(id) || {}).title || k.title || id, at: k.at }));
    return { rules, suggestions, marked, kept: keptList,
      totals: { suggestedBytes: suggestions.reduce((n, t) => n + t.size, 0), markedBytes: marked.reduce((n, t) => n + (t.size || 0), 0) } };
  }

  // Lo marcado que ya no está en la biblioteca (el administrador ya lo quitó) sale solo de la lista.
  prune(titles) {
    const marks = this.marks();
    let changed = false;
    for (const id of Object.keys(marks)) if (!titles.has(id)) { delete marks[id]; changed = true; }
    if (changed) this.store.set('marks', marks);
  }

  mark(ids, library, ctx, by = '') {
    const titles = this.titles(library, ctx);
    const marks = this.marks();
    const until = this.now() + this.rules().gracia * DAY;
    let n = 0;
    for (const id of [].concat(ids || [])) {
      const t = titles.get(id);
      if (!t || marks[id]) continue;
      marks[id] = { kind: t.kind, title: t.title, size: t.size, at: this.now(), until, by: String(by).slice(0, 60) };
      n++;
    }
    this.store.set('marks', marks);
    this.store.saveNow();
    return n;
  }

  // Quitar la marca; con keep, además no se vuelve a sugerir nunca.
  unmark(id, { keep = false, title = '' } = {}) {
    const marks = this.marks();
    const had = !!marks[id];
    const t = marks[id];
    delete marks[id];
    this.store.set('marks', marks);
    if (keep) {
      const kept = this.kept();
      kept[id] = { at: this.now(), title: (t && t.title) || title };
      this.store.set('kept', kept);
    }
    this.store.saveNow();
    return had || keep;
  }

  unkeep(id) {
    const kept = this.kept();
    const had = !!kept[id];
    delete kept[id];
    this.store.set('kept', kept);
    this.store.saveNow();
    return had;
  }

  // La fila «Se va pronto» de cada persona: id de la película o de la serie y la fecha de salida.
  leaving(canSee = () => true) {
    return Object.entries(this.marks()).filter(([id]) => canSee(id))
      .map(([id, m]) => ({ id, kind: m.kind, hasta: m.until })).sort((a, b) => a.hasta - b.hasta);
  }
}

module.exports = { Limpieza, DEFAULT_RULES };
