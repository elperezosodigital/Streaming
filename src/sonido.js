// Canciones parecidas POR SONIDO (no por etiquetas), radio de una canción y «camino» entre dos canciones,
// como Plexamp y AudioMuse-AI.
//
// Cada canción tiene una «huella» que calcula el análisis de audio de fondo (src/audio-dsp.js, sin paquetes):
// energía en 8 bandas (timbre), brillo, golpes, volumen y sus cambios, BPM y las notas que más usa. Aquí se
// convierte en un vector (normalizado contra toda la biblioteca) y se compara por distancia.
//   - Parecidas: las más cercanas.
//   - Radio: va saltando de canción en canción cercana, sin alejarse mucho de la primera.
//   - Camino: de la canción A a la B en N pasos; cada paso es la canción más cercana al punto intermedio.
// Si el administrador instaló AudioMuse-AI al lado y puso su dirección (⚙ Inteligencia artificial), se le
// pregunta primero a él; si no contesta, se usa lo propio. Mientras una canción no está analizada todavía, se
// usa el parecido por etiquetas de src/mixes.js (artista, géneros, año, BPM y tono).
'use strict';

const { similarity, artistOf } = require('./mixes');
const { fold } = require('./frases');

// Peso de cada parte de la huella.
const W = { bpm: 1.6, band: 0.55, centroid: 1.2, flux: 1, fluxVar: 0.7, loud: 1, dyn: 0.8, chroma: 0.25, mode: 0.5 };

function rawVector(r) {
  const s = r && r.sound;
  if (!s || !Array.isArray(s.bands) || s.bands.length !== 8) return null;
  const chroma = Array.isArray(s.chroma) && s.chroma.length === 12 ? s.chroma : new Array(12).fill(1 / 12);
  return [
    r.bpm ? Math.log2(r.bpm / 120) : 0,
    ...s.bands.map((x) => x / 10),
    s.centroid ? Math.log2(s.centroid / 2000) : 0,
    s.flux || 0, s.fluxVar || 0, (s.loud || -20) / 10, (s.dyn || 0) / 5,
    ...chroma,
    /menor/.test(r.key || '') ? 1 : 0,
  ];
}
const WEIGHTS = [W.bpm, ...new Array(8).fill(W.band), W.centroid, W.flux, W.fluxVar, W.loud, W.dyn, ...new Array(12).fill(W.chroma), W.mode];

function dist(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) { const d = a[i] - b[i]; s += d * d; }
  return Math.sqrt(s);
}

class Sonido {
  constructor({ audioAnalysis, ia }) {
    this.analysis = audioAnalysis;
    this.ia = ia;
    this.library = null;
    this.vecs = new Map();
    this.keys = new Map(); // id -> «título|artista» (para no repetir la misma canción de otro disco)
    this.builtAt = 0;
    this.builtCount = -1;
  }

  // Rehace los vectores si cambió el análisis (como mucho cada 2 minutos mientras sigue analizando).
  ensure(library) {
    this.library = library;
    const done = this.analysis.status.done;
    if (this.vecs.size && done === this.builtCount && Date.now() - this.builtAt < 600000) return;
    if (this.vecs.size && Date.now() - this.builtAt < 120000 && this.analysis.status.running) return;
    this.build(library);
  }

  build(library) {
    const raw = new Map();
    this.keys = new Map();
    for (const it of library.items.values()) {
      if (it.kind !== 'audio') continue;
      const v = rawVector(this.analysis.result(it));
      if (v) raw.set(it.id, v);
    }
    const dims = WEIGHTS.length;
    const mean = new Array(dims).fill(0);
    const sd = new Array(dims).fill(0);
    for (const v of raw.values()) v.forEach((x, i) => { mean[i] += x; });
    mean.forEach((x, i) => { mean[i] = x / (raw.size || 1); });
    for (const v of raw.values()) v.forEach((x, i) => { sd[i] += (x - mean[i]) ** 2; });
    sd.forEach((x, i) => { sd[i] = Math.sqrt(x / (raw.size || 1)) || 1; });
    this.vecs = new Map();
    for (const [id, v] of raw) this.vecs.set(id, Float32Array.from(v, (x, i) => ((x - mean[i]) / sd[i]) * WEIGHTS[i]));
    this.builtAt = Date.now();
    this.builtCount = this.analysis.status.done;
  }

  status(library) {
    this.ensure(library);
    const songs = [...library.items.values()].filter((i) => i.kind === 'audio').length;
    return { songs, withPrint: this.vecs.size, audiomuse: !!this.ia.audiomuseUrl, analysis: this.analysis.publicStatus() };
  }

  song(it) {
    return { id: it.id, title: it.title, artist: it.artist || it.albumArtist || String(it.folder || '').split(' / ')[0] || '', album: it.album || '', duration: it.duration || null, bpm: it.bpm || null, key: it.key || null };
  }

  // Lo más cercano a un vector (sin las de `skip`).
  nearest(vec, { skip = new Set(), k = 20, allowed = () => true } = {}) {
    const out = [];
    for (const [id, v] of this.vecs) {
      if (skip.has(id)) continue;
      const it = this.library.items.get(id);
      if (!it || !allowed(it)) continue;
      out.push([id, dist(vec, v)]);
    }
    out.sort((a, b) => a[1] - b[1]);
    return out.slice(0, k);
  }

  // Sin huella: parecido por etiquetas.
  byTags(seed, { skip = new Set(), k = 30, allowed = () => true } = {}) {
    const out = [];
    for (const it of this.library.items.values()) {
      if (it.kind !== 'audio' || skip.has(it.id) || !allowed(it)) continue;
      const s = similarity(seed, it);
      if (s > 0.5) out.push([it.id, s]);
    }
    return out.sort((a, b) => b[1] - a[1]).slice(0, k);
  }

  // La misma canción en otro disco (versión de álbum y de recopilación) no cuenta como «parecida».
  songKey(it) {
    let k = this.keys.get(it.id);
    if (k === undefined) { k = `${fold(it.title)}|${artistOf(it)}`; this.keys.set(it.id, k); }
    return k;
  }
  sameSong(a, b) { return this.songKey(a) === this.songKey(b); }

  // ---------- AudioMuse-AI (opcional) ----------
  async audiomuse(pathname, params) {
    const url = new URL(this.ia.audiomuseUrl + pathname);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`AudioMuse-AI respondió ${res.status}`);
    return res.json();
  }
  async museId(it) {
    const r = await this.audiomuse('/api/search_tracks', { title: it.title || '', artist: it.artist || it.albumArtist || '' });
    const list = Array.isArray(r) ? r : r.results || r.tracks || [];
    const hit = list.find((x) => fold(x.title) === fold(it.title)) || list[0];
    return hit ? hit.item_id || hit.id : null;
  }
  museMap(list) {
    const idx = new Map();
    for (const it of this.library.items.values()) if (it.kind === 'audio') idx.set(`${fold(it.title)}|${fold(it.artist || it.albumArtist)}`, it);
    const out = [];
    for (const x of list) {
      const it = idx.get(`${fold(x.title)}|${fold(x.author || x.artist)}`);
      if (it && !out.includes(it)) out.push(it);
    }
    return out;
  }

  // ---------- Lo que piden las apps ----------
  async similar(id, { size = 25, allowed = () => true } = {}) {
    const seed = this.library.items.get(id);
    if (!seed || seed.kind !== 'audio') return null;
    if (this.ia.audiomuseUrl) {
      try {
        const mid = await this.museId(seed);
        if (mid) {
          const r = await this.audiomuse('/api/similar_tracks', { item_id: mid, n: String(size + 5) });
          const list = this.museMap(Array.isArray(r) ? r : r.results || r.tracks || []).filter((it) => it.id !== id && allowed(it) && !this.sameSong(seed, it));
          if (list.length >= 3) return { mode: 'audiomuse', songs: list.slice(0, size).map((it) => this.song(it)) };
        }
      } catch { /* sigue con lo propio */ }
    }
    const v = this.vecs.get(id);
    const ok = (it) => allowed(it) && !this.sameSong(seed, it);
    if (v) {
      const near = this.nearest(v, { skip: new Set([id]), k: size * 2, allowed: ok });
      // Que no sea solo el mismo artista: como mucho 3.
      const count = new Map();
      const out = [];
      for (const [nid] of near) {
        const it = this.library.items.get(nid);
        const a = artistOf(it);
        if ((count.get(a) || 0) >= 3) continue;
        count.set(a, (count.get(a) || 0) + 1);
        out.push(it);
        if (out.length >= size) break;
      }
      return { mode: 'sonido', songs: out.map((it) => this.song(it)) };
    }
    return { mode: 'etiquetas', songs: this.byTags(seed, { skip: new Set([id]), k: size, allowed: ok }).map(([nid]) => this.song(this.library.items.get(nid))),
      note: 'Esta canción todavía no se ha analizado: van parecidas por artista, género y ritmo.' };
  }

  // Radio de una canción: una fila larga que va de parecida en parecida sin alejarse de la primera.
  async radio(id, { size = 50, allowed = () => true, rand = Math.random } = {}) {
    const seed = this.library.items.get(id);
    if (!seed || seed.kind !== 'audio') return null;
    const sv = this.vecs.get(id);
    if (!sv) {
      const sim = await this.similar(id, { size, allowed });
      return { ...sim, songs: [this.song(seed), ...sim.songs] };
    }
    const used = new Set([id]);
    const out = [seed];
    let cur = sv;
    while (out.length < size) {
      const target = Float32Array.from(sv, (x, i) => 0.55 * x + 0.45 * cur[i]);
      const prevArtist = artistOf(out[out.length - 1]);
      const keys = new Set(out.map((o) => this.songKey(o)));
      const near = this.nearest(target, { skip: used, k: 8, allowed: (it) => artistOf(it) !== prevArtist && !keys.has(this.songKey(it)) && allowed(it) });
      if (!near.length) break;
      // Al azar entre las más cercanas (las más cercanas salen más).
      const weights = near.map(([, d], i) => 1 / (1 + d + i * 0.3));
      let r = rand() * weights.reduce((a, b) => a + b, 0);
      let pick = near[0][0];
      for (let i = 0; i < near.length; i++) { r -= weights[i]; if (r <= 0) { pick = near[i][0]; break; } }
      used.add(pick);
      out.push(this.library.items.get(pick));
      cur = this.vecs.get(pick);
    }
    return { mode: 'sonido', songs: out.map((it) => this.song(it)) };
  }

  // Camino de A a B: steps canciones en total (con A y B).
  async path(fromId, toId, { steps = 12, allowed = () => true } = {}) {
    const a = this.library.items.get(fromId);
    const b = this.library.items.get(toId);
    if (!a || !b || a.kind !== 'audio' || b.kind !== 'audio') return null;
    steps = Math.max(3, Math.min(40, steps));
    if (this.ia.audiomuseUrl) {
      try {
        const [ma, mb] = [await this.museId(a), await this.museId(b)];
        if (ma && mb) {
          const r = await this.audiomuse('/api/find_path', { start_song_id: ma, end_song_id: mb, max_steps: String(steps) });
          const list = this.museMap(r.path || r.results || (Array.isArray(r) ? r : [])).filter(allowed);
          if (list.length >= 3) return { mode: 'audiomuse', songs: list.map((it) => this.song(it)) };
        }
      } catch { /* sigue con lo propio */ }
    }
    const va = this.vecs.get(fromId);
    const vb = this.vecs.get(toId);
    if (!va || !vb) {
      return { mode: 'etiquetas', note: 'Una de las dos canciones todavía no se ha analizado: el camino va por artista y género.',
        songs: this.tagPath(a, b, steps, allowed).map((it) => this.song(it)) };
    }
    const used = new Set([fromId, toId]);
    const mid = [];
    let prev = va;
    for (let i = 1; i < steps - 1; i++) {
      const f = i / (steps - 1);
      // El punto intermedio, con un poco de la canción anterior para que el paso sea suave.
      const target = Float32Array.from(va, (x, j) => 0.8 * ((1 - f) * x + f * vb[j]) + 0.2 * prev[j]);
      const near = this.nearest(target, { skip: used, k: 1, allowed: (it) => allowed(it) && ![a, b, ...mid].some((o) => this.sameSong(o, it)) });
      if (!near.length) break;
      used.add(near[0][0]);
      mid.push(this.library.items.get(near[0][0]));
      prev = this.vecs.get(near[0][0]);
    }
    return { mode: 'sonido', songs: [a, ...mid, b].map((it) => this.song(it)) };
  }

  tagPath(a, b, steps, allowed) {
    const used = new Set([a.id, b.id]);
    const mid = [];
    for (let i = 1; i < steps - 1; i++) {
      const f = i / (steps - 1);
      let best = null; let bs = -1;
      for (const it of this.library.items.values()) {
        if (it.kind !== 'audio' || used.has(it.id) || !allowed(it)) continue;
        const s = (1 - f) * similarity(a, it) + f * similarity(b, it);
        if (s > bs) { bs = s; best = it; }
      }
      if (!best) break;
      used.add(best.id); mid.push(best);
    }
    return [a, ...mid, b];
  }
}

module.exports = { Sonido, rawVector, dist };
