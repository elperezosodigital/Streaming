// Buscar por una frase de diálogo y saltar a la escena (como «Alexa, ¿en qué película dicen…?»).
// Se arma un índice con el texto de todos los subtítulos de la biblioteca (los .srt sueltos, los internos que ya
// sacó src/subtitulos.js y los generados por IA), con el minuto de cada línea. Es solo texto: liviano, sin IA.
//
// En disco, por video: data\frases\<id>.json (las líneas con su tiempo) y data\frases\<id>.txt (sus palabras).
// En memoria solo queda qué videos tienen cada palabra; las líneas se leen del disco al buscar.
'use strict';

const fs = require('fs');
const path = require('path');
const { JsonStore } = require('./store');

const VERSION = 1;
const STOP = new Set('a al de del el en es la las lo los que se un una y o the a an of to is it in you i'.split(' '));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Texto para comparar: sin tildes, sin mayúsculas, sin etiquetas (<i>, {\an8}) ni signos.
function fold(s) {
  return String(s || '').replace(/<[^>]*>|\{[^}]*\}/g, ' ').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}
function words(s) { return fold(s).split(' ').filter((w) => w.length > 1 || /\d/.test(w)); }

// Lee un .srt o .vtt (UTF-8, o Windows-1252 como muchos en español).
function readSubText(file) {
  const buf = fs.readFileSync(file);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { return new TextDecoder('windows-1252').decode(buf); }
}

function parseTime(s) {
  const m = /(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/.exec(s);
  if (!m) return null;
  return Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, '0')) / 1000;
}

// Líneas de un .srt/.vtt: [{ start, end, text }] (texto ya limpio, en una sola línea).
function parseCues(text) {
  const out = [];
  const lines = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*(\S+)\s+-->\s+(\S+)/.exec(lines[i]);
    if (!m) continue;
    const start = parseTime(m[1]);
    const end = parseTime(m[2]);
    if (start == null || end == null) continue;
    const body = [];
    while (i + 1 < lines.length && lines[i + 1].trim() !== '') {
      if (/-->/.test(lines[i + 1])) break;
      body.push(lines[++i]);
    }
    const t = body.join(' ').replace(/<[^>]*>|\{[^}]*\}/g, '').replace(/\s+/g, ' ').trim();
    if (t) out.push({ start, end: Math.max(end, start), text: t });
  }
  return out;
}

// Cómo se llama el video en los resultados.
function labelOf(it) {
  if (it.showId) {
    const code = it.episode != null ? `T${it.season}:E${it.episode}` : it.season != null ? `T${it.season}` : '';
    return { title: it.showName || 'Serie', sub: [code, it.title].filter(Boolean).join(' · ') };
  }
  return { title: it.title || 'Video', sub: it.year ? String(it.year) : '' };
}

class Frases {
  constructor({ dataDir }) {
    this.dir = path.join(dataDir, 'frases');
    this.store = new JsonStore(path.join(dataDir, 'frases.json'));
    this.postings = new Map(); // palabra -> [número de video]
    this.docs = [];            // número -> id del video (null si se quitó)
    this.docOf = new Map();    // id -> número
    this.cache = new Map();    // id -> líneas (las últimas que se leyeron)
    this.loaded = false;
    this.running = false;
    this.pending = 0;
    this.lib = null;
    this.shift = () => null; // lo pone el server: ajuste automático de cada subtítulo (src/sincronizar.js)
  }

  // Qué subtítulos entran: uno por idioma (no los «forzados», que son solo unas líneas).
  tracksOf(item) {
    const out = [];
    const seen = new Set();
    (item.subtitles || []).forEach((s, i) => {
      const file = (item.subFiles || [])[i];
      if (!file || s.forced) return;
      const lang = s.lang || 'und';
      if (seen.has(lang)) return;
      seen.add(lang);
      out.push({ n: i, lang: s.lang || null, file });
    });
    return out;
  }

  sigOf(item) {
    const parts = [VERSION];
    for (const t of this.tracksOf(item)) {
      try { const st = fs.statSync(t.file); parts.push(`${t.n}:${st.size}:${Math.round(st.mtimeMs)}`); } catch { parts.push(`${t.n}:x`); }
    }
    return parts.join('|');
  }

  addDoc(id, list) {
    const old = this.docOf.get(id);
    if (old != null) this.docs[old] = null;
    const n = this.docs.length;
    this.docs.push(id);
    this.docOf.set(id, n);
    for (const w of list) {
      let p = this.postings.get(w);
      if (!p) { p = []; this.postings.set(w, p); }
      p.push(n);
    }
  }

  dropDoc(id) {
    const old = this.docOf.get(id);
    if (old != null) this.docs[old] = null;
    this.docOf.delete(id);
    this.cache.delete(id);
  }

  // Después de cada escaneo (y cuando cambian los subtítulos): pone al día el índice, de a poco.
  start(lib) {
    this.lib = lib;
    if (this.running) { this.again = true; return; }
    this.running = true;
    this.run().catch((err) => console.error('[frases]', err.message)).finally(() => {
      this.running = false;
      if (this.again) { this.again = false; this.start(this.lib); }
    });
  }

  async run() {
    fs.mkdirSync(this.dir, { recursive: true });
    const videos = [...this.lib.items.values()].filter((i) => i.kind === 'video');
    const alive = new Set(videos.map((i) => i.id));
    for (const id of Object.keys(this.store.all())) {
      if (alive.has(id)) continue;
      this.store.delete(id); this.dropDoc(id);
      for (const ext of ['.json', '.txt']) fs.rm(path.join(this.dir, id + ext), { force: true }, () => {});
    }
    const todo = [];
    let k = 0;
    for (const it of videos) {
      const sig = this.sigOf(it);
      const saved = this.store.get(it.id);
      if (saved === sig) {
        if (!this.loaded && !this.docOf.has(it.id)) {
          try { this.addDoc(it.id, fs.readFileSync(path.join(this.dir, `${it.id}.txt`), 'utf8').split(' ').filter(Boolean)); } catch { todo.push(it); }
        }
      } else todo.push(it);
      if (++k % 50 === 0) await sleep(0);
    }
    this.loaded = true;
    this.pending = todo.length;
    let done = 0;
    for (const it of todo) {
      try { this.indexOne(it); } catch (err) { console.warn(`[frases] ${it.title}: ${err.message}`); }
      this.pending--;
      if (++done % 10 === 0) await sleep(5);
    }
    this.store.saveNow();
    if (done) console.log(`[frases] ${done} videos agregados al buscador de diálogos`);
  }

  indexOne(item) {
    const cues = [];
    for (const t of this.tracksOf(item)) {
      let list;
      try { list = parseCues(readSubText(t.file)); } catch { continue; }
      for (const c of list) cues.push([Math.round(c.start * 10) / 10, c.text, t.n]);
    }
    const sig = this.sigOf(item);
    if (!cues.length) { this.dropDoc(item.id); this.store.set(item.id, sig); return; }
    const vocab = new Set();
    for (const c of cues) for (const w of words(c[1])) vocab.add(w);
    fs.writeFileSync(path.join(this.dir, `${item.id}.json`), JSON.stringify({ v: VERSION, cues }));
    fs.writeFileSync(path.join(this.dir, `${item.id}.txt`), [...vocab].join(' '));
    this.cache.delete(item.id);
    this.addDoc(item.id, vocab);
    this.store.set(item.id, sig);
  }

  cuesOf(id) {
    let c = this.cache.get(id);
    if (!c) {
      try { c = JSON.parse(fs.readFileSync(path.join(this.dir, `${id}.json`), 'utf8')).cues.map((x) => ({ t: x[0], text: x[1], n: x[2], f: ` ${fold(x[1])} ` })); } catch { c = []; }
      this.cache.set(id, c);
      while (this.cache.size > 60) this.cache.delete(this.cache.keys().next().value);
    }
    return c;
  }

  status() {
    return { indexed: this.docs.filter(Boolean).length, pending: this.pending, running: this.running };
  }

  // Busca una frase. allowed(item): si esa persona puede ver ese video (perfiles infantiles).
  search(q, { allowed = () => true, limit = 30 } = {}) {
    let toks = [...new Set(words(q))];
    if (toks.length > 1) { const strong = toks.filter((w) => !STOP.has(w)); if (strong.length) toks = strong; }
    if (!toks.length || fold(q).length < 3) return [];
    const phrase = ` ${fold(q)} `;
    // La última palabra puede estar a medio escribir: también cuentan las que empiezan así.
    const last = toks[toks.length - 1];
    const lists = toks.map((w, i) => {
      const exact = this.postings.get(w) || [];
      if (i !== toks.length - 1 || w.length < 3) return exact;
      const more = new Set(exact);
      let n = 0;
      for (const [word, p] of this.postings) {
        if (word.length > w.length && word.startsWith(last)) { for (const d of p) more.add(d); if (++n >= 60) break; }
      }
      return [...more];
    });
    const need = toks.length >= 3 ? toks.length - 1 : toks.length;
    const count = new Map();
    for (const list of lists) for (const d of new Set(list)) count.set(d, (count.get(d) || 0) + 1);
    const cands = [...count].filter(([d, c]) => c >= need && this.docs[d]).sort((a, b) => b[1] - a[1]).slice(0, 200);
    const out = [];
    for (const [d] of cands) {
      const id = this.docs[d];
      const item = this.lib && this.lib.items.get(id);
      if (!item || !allowed(item)) continue;
      const cues = this.cuesOf(id);
      const hits = [];
      for (let i = 0; i < cues.length; i++) {
        const c = cues[i];
        const both = c.f + (cues[i + 1] && cues[i + 1].n === c.n ? cues[i + 1].f.slice(1) : '');
        let score = 0;
        if (c.f.includes(phrase)) score = 3;
        else if (both.includes(phrase)) score = 2.6;
        else {
          // Las palabras sueltas: en esta línea, o en esta y la siguiente (vale un poco menos).
          const count = (txt) => toks.reduce((n, w, j) => n + (txt.includes(` ${w} `) || (j === toks.length - 1 && txt.includes(` ${w}`)) ? 1 : 0), 0);
          const one = count(c.f);
          if (one >= need) score = (2 * one) / toks.length;
          else if (both.length > c.f.length) { const two = count(both); if (two >= need) score = (1.6 * two) / toks.length; }
        }
        if (score > 0) hits.push({ score, c });
      }
      hits.sort((a, b) => b.score - a.score);
      const label = labelOf(item);
      for (const h of hits.slice(0, 2)) {
        const sh = this.shift(item, h.c.n);
        const t = Math.max(0, sh ? h.c.t * (sh.scale || 1) + (sh.offset || 0) : h.c.t);
        out.push({ id, title: label.title, sub: label.sub, showId: item.showId || null, line: h.c.text, t: Math.round(t), score: h.score });
      }
    }
    return out.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title, 'es')).slice(0, limit);
  }
}

module.exports = { Frases, parseCues, readSubText, fold, words, labelOf };
