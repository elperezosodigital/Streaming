// Marcas de las series: dónde empieza y termina la intro y dónde empiezan los créditos de cada episodio,
// para el botón «Omitir intro» y la cuenta regresiva al siguiente episodio (como Netflix).
//
// De dónde salen, en este orden:
//   1. Capítulos del archivo (muchos MKV traen «Intro», «Opening», «Credits», «Ending»…).
//   2. El sonido: la intro y los créditos de una serie suenan igual en todos los episodios de una temporada.
//      Se saca una «huella» del audio de los primeros minutos (y de los últimos) de cada episodio y se busca
//      el pedazo que se repite entre dos episodios vecinos. Todo en JavaScript, sin programas extra.
// Corre en segundo plano después de cada escaneo, un episodio a la vez, y espera si se está convirtiendo video.
'use strict';

const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { JsonStore } = require('./store');
const { makeFft } = require('./audio-dsp');

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe';
const VERSION = 1;
const RATE = 8000; // muestras por segundo (basta para la huella)
const WIN = 2048; // tamaño de cada ventana (0,256 s)
const HOP = 800; // una huella cada 0,1 s
const HOP_S = HOP / RATE;
const INTRO_MAX_WINDOW = 480; // se buscan las intros en los primeros 8 minutos
const TAIL_WINDOW = 360; // y los créditos en los últimos 6
const MIN_INTRO = 12; const MAX_INTRO = 150;
const MIN_CREDITS = 15;

// ---------- Huella del sonido ----------
// 17 bandas entre 250 y 3000 Hz. Cada bit dice si la diferencia de energía entre dos bandas vecinas subió o bajó
// respecto del cuadro anterior (huella de Haitsma y Kalker). -1 = silencio (no se compara).
const BANDS = 17;
const fft = makeFft(WIN);
const edges = Array.from({ length: BANDS + 1 }, (_, i) => Math.round((250 * Math.pow(3000 / 250, i / BANDS)) * WIN / RATE));

function fingerprint(samples) {
  const frames = Math.max(0, Math.floor((samples.length - WIN) / HOP) + 1);
  const out = new Int32Array(frames);
  const power = new Float64Array(WIN / 2 + 1);
  const buf = new Float64Array(WIN);
  let prev = null;
  for (let f = 0; f < frames; f++) {
    const off = f * HOP;
    for (let i = 0; i < WIN; i++) buf[i] = samples[off + i];
    fft(buf, 0, power);
    const e = new Float64Array(BANDS);
    let total = 0;
    for (let b = 0; b < BANDS; b++) {
      let s = 0;
      for (let k = edges[b]; k < edges[b + 1]; k++) s += power[k];
      e[b] = s; total += s;
    }
    if (prev && total > 1e-4 * WIN) {
      let h = 0;
      for (let b = 0; b < BANDS - 1; b++) if ((e[b] - e[b + 1]) - (prev[b] - prev[b + 1]) > 0) h |= 1 << b;
      out[f] = h;
    } else out[f] = -1;
    prev = e;
  }
  return out;
}

const POP = new Uint8Array(1 << 16);
for (let i = 1; i < POP.length; i++) POP[i] = POP[i >> 1] + (i & 1);

// Busca el pedazo más largo que suena igual en las dos huellas. Devuelve segundos en cada una o null.
function findShared(a, b, { minSecs = MIN_INTRO, maxSecs = Infinity } = {}) {
  if (!a.length || !b.length) return null;
  // Posiciones de cada huella en "a" (las que se repiten demasiado, como el ruido de fondo, no sirven).
  const where = new Map();
  for (let j = 0; j < a.length; j++) {
    if (a[j] < 0) continue;
    const list = where.get(a[j]);
    if (list) { if (list.length < 40) list.push(j); } else where.set(a[j], [j]);
  }
  const votes = new Map();
  for (let i = 0; i < b.length; i++) {
    if (b[i] < 0) continue;
    const list = where.get(b[i]);
    if (!list || list.length >= 40) continue;
    for (const j of list) votes.set(j - i, (votes.get(j - i) || 0) + 1);
  }
  const offsets = [...votes.entries()].sort((x, y) => y[1] - x[1]).slice(0, 8).filter(([, v]) => v >= 8).map(([o]) => o);
  const smooth = Math.round(2 / HOP_S); // promedio de 2 s
  let best = null;
  for (const off of offsets) {
    const i0 = Math.max(0, -off); const i1 = Math.min(b.length, a.length - off);
    if (i1 - i0 < minSecs / HOP_S) continue;
    const ok = new Uint8Array(i1 - i0);
    for (let i = i0; i < i1; i++) {
      const x = a[i + off]; const y = b[i];
      ok[i - i0] = x >= 0 && y >= 0 && POP[(x ^ y) & 0xffff] <= 4 ? 1 : 0;
    }
    // Promedio móvil: un pedazo cuenta si al menos 45 % de sus cuadros coincide (la voz encima no lo rompe).
    let sum = 0; let runStart = -1;
    const flush = (end) => {
      if (runStart < 0) return;
      const len = (end - runStart) * HOP_S;
      if (len >= minSecs && len <= maxSecs && (!best || len > best.len)) {
        best = { len, bStart: (runStart + i0) * HOP_S, bEnd: (end + i0) * HOP_S, aStart: (runStart + i0 + off) * HOP_S, aEnd: (end + i0 + off) * HOP_S };
      }
      runStart = -1;
    };
    for (let k = 0; k < ok.length; k++) {
      sum += ok[k];
      if (k >= smooth) sum -= ok[k - smooth];
      const inRun = k >= smooth - 1 && sum / smooth >= 0.45;
      if (inRun && runStart < 0) runStart = Math.max(0, k - smooth + 1);
      if (!inRun && runStart >= 0) flush(k);
    }
    flush(ok.length);
  }
  if (!best) return null;
  const r = (n) => Math.round(n * 10) / 10;
  return { aStart: r(best.aStart), aEnd: r(best.aEnd), bStart: r(best.bStart), bEnd: r(best.bEnd) };
}

// ---------- Capítulos ----------
const INTRO_RE = /\b(intro|opening|op|apertura|entrada|cabecera|tema de apertura)\b/i;
const CREDITS_RE = /\b(credits|cr[ée]ditos|ending|ed|end credits|outro|cierre)\b/i;
function fromChapters(chapters, duration) {
  const out = {};
  for (let i = 0; i < chapters.length; i++) {
    const c = chapters[i];
    const title = String((c.tags && (c.tags.title || c.tags.TITLE)) || '');
    const start = Number(c.start_time); const end = Number(c.end_time);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    if (!out.intro && INTRO_RE.test(title) && end - start >= 5 && end - start <= 240 && start < (duration || Infinity) / 2) out.intro = [Math.round(start * 10) / 10, Math.round(end * 10) / 10];
    else if (out.credits == null && CREDITS_RE.test(title) && (!duration || start > duration / 2)) out.credits = Math.round(start * 10) / 10;
  }
  return out;
}

function readChapters(file) {
  return new Promise((resolve) => {
    execFile(FFPROBE, ['-v', 'error', '-show_chapters', '-of', 'json', file], { maxBuffer: 2 * 1024 * 1024, windowsHide: true }, (err, out) => {
      if (err) return resolve([]);
      try { resolve(JSON.parse(out).chapters || []); } catch { resolve([]); }
    });
  });
}

// Audio mono a 8 kHz de un pedazo del archivo.
function readPcm(file, { start = null, fromEnd = null, seconds }) {
  return new Promise((resolve) => {
    const args = ['-v', 'error', '-nostdin'];
    if (fromEnd) args.push('-sseof', `-${fromEnd}`);
    else if (start) args.push('-ss', String(start));
    args.push('-i', file, '-t', String(seconds), '-map', '0:a:0', '-vn', '-sn', '-ac', '1', '-ar', String(RATE), '-f', 's16le', 'pipe:1');
    const ff = spawn(FFMPEG, args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    lowPriority(ff);
    const chunks = [];
    ff.stdout.on('data', (d) => chunks.push(d));
    ff.on('error', () => resolve(null));
    ff.on('close', () => {
      const buf = Buffer.concat(chunks);
      if (buf.length < RATE * 4) return resolve(null);
      const n = Math.floor(buf.length / 2);
      const s = new Float32Array(n);
      for (let i = 0; i < n; i++) s[i] = buf.readInt16LE(i * 2) / 32768;
      resolve(s);
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Prioridad baja: quien está viendo algo siempre gana.
function lowPriority(child) {
  try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* sigue normal */ }
}

class Marcas {
  constructor({ dataDir }) {
    this.store = new JsonStore(path.join(dataDir, 'marcas.json'));
    this.enabled = false;
    this.blocked = () => false;
    this.fondo = null; // turno de los trabajos de fondo (src/fondo.js), lo pone el server
    this.running = false;
    this.status = { running: false, done: 0, total: 0 };
  }

  valid(item) {
    const m = this.store.get(item.id);
    return m && m.v === VERSION && m.size === item.size && m.mtime === item.mtime ? m : null;
  }

  // Pone item.intro = [inicio, fin] e item.credits = segundo en que empiezan los créditos.
  apply(lib) {
    for (const item of lib.items.values()) {
      if (!item.showId) continue;
      const m = this.valid(item);
      item.intro = m && m.intro ? m.intro : undefined;
      item.credits = m && m.credits != null ? m.credits : undefined;
    }
  }

  start(lib) {
    if (!this.enabled) return;
    if (this.running) { this.again = lib; return; }
    this.running = true;
    this.run(lib).catch((err) => console.error('[marcas]', err)).finally(() => {
      this.running = false;
      this.status.running = false;
      const again = this.again; this.again = null;
      if (again) this.start(again);
    });
  }

  async run(lib) {
    // Temporadas con algún episodio sin revisar.
    const seasons = new Map();
    for (const it of lib.items.values()) {
      if (!it.showId || it.kind !== 'video') continue;
      const k = `${it.showId}|${it.season}`;
      if (!seasons.has(k)) seasons.set(k, []);
      seasons.get(k).push(it);
    }
    const todo = [...seasons.values()].filter((eps) => eps.some((e) => !this.valid(e)));
    this.status = { running: true, done: 0, total: todo.reduce((n, eps) => n + eps.filter((e) => !this.valid(e)).length, 0) };
    if (!todo.length) return;
    const started = Date.now();
    let found = 0;
    for (const eps of todo) {
      eps.sort((x, y) => (x.episode ?? 0) - (y.episode ?? 0));
      const cache = new Map();
      for (let i = 0; i < eps.length; i++) {
        const ep = eps[i];
        if (this.valid(ep)) continue;
        await this.turn();
        let res;
        try { res = await this.analyze(ep, eps, i, cache); } finally { if (this.fondo) this.fondo.free('marcas'); }
        this.store.set(ep.id, { v: VERSION, size: ep.size, mtime: ep.mtime, ...res });
        if (res.intro || res.credits != null) found++;
        ep.intro = res.intro || undefined;
        ep.credits = res.credits != null ? res.credits : undefined;
        this.status.done++;
      }
      this.store.saveNow();
    }
    console.log(`[marcas] ${this.status.done} episodios revisados (${found} con intro o créditos) en ${Math.round((Date.now() - started) / 1000)} s`);
  }

  async turn() {
    if (this.fondo) await this.fondo.wait('marcas');
    else while (this.blocked()) await sleep(30000);
  }

  async prints(ep, cache) {
    if (cache.has(ep.id)) return cache.get(ep.id);
    const duration = ep.duration || 0;
    const introLen = Math.round(Math.min(INTRO_MAX_WINDOW, duration ? duration * 0.35 : INTRO_MAX_WINDOW));
    const tailLen = Math.round(Math.min(TAIL_WINDOW, duration ? duration * 0.3 : TAIL_WINDOW));
    const head = await readPcm(ep.file, { seconds: introLen });
    await sleep(0);
    const tail = duration > tailLen * 2 ? await readPcm(ep.file, { fromEnd: tailLen, seconds: tailLen }) : null;
    const p = { head: head ? fingerprint(head) : new Int32Array(0), tail: tail ? fingerprint(tail) : new Int32Array(0),
      tailStart: tail ? duration - tail.length / RATE : null };
    cache.set(ep.id, p);
    // En una temporada larga no hace falta guardar todas las huellas: solo las de los vecinos.
    if (cache.size > 4) cache.delete(cache.keys().next().value);
    return p;
  }

  async analyze(ep, eps, i, cache) {
    const res = { intro: null, credits: null, src: null };
    const ch = fromChapters(await readChapters(ep.file), ep.duration);
    if (ch.intro) { res.intro = ch.intro; res.src = 'capitulos'; }
    if (ch.credits != null) { res.credits = ch.credits; res.src = 'capitulos'; }
    if ((res.intro && res.credits != null) || eps.length < 2) return res;
    const mine = await this.prints(ep, cache);
    // Vecinos para comparar: el siguiente, el anterior y uno más allá.
    const others = [eps[i + 1], eps[i - 1], eps[i + 2], eps[i - 2]].filter(Boolean);
    for (const other of others) {
      if (res.intro && res.credits != null) break;
      await this.turn();
      const theirs = await this.prints(other, cache);
      if (!res.intro) {
        const s = findShared(mine.head, theirs.head, { minSecs: MIN_INTRO, maxSecs: MAX_INTRO });
        if (s) { res.intro = [s.aStart < 3 ? 0 : s.aStart, s.aEnd]; res.src = res.src || 'audio'; }
      }
      if (res.credits == null && mine.tailStart != null && theirs.tail.length) {
        const s = findShared(mine.tail, theirs.tail, { minSecs: MIN_CREDITS });
        if (s) { res.credits = Math.round((mine.tailStart + s.aStart) * 10) / 10; res.src = res.src || 'audio'; }
      }
    }
    return res;
  }
}

module.exports = { Marcas, fingerprint, findShared, fromChapters, HOP_S };
