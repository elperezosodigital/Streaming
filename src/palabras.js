// Letras resaltadas palabra por palabra (como Apple Music, Feishin o Finamp).
//
// 1. Si la letra trae el tiempo de cada palabra (LRC «mejorado», con <mm:ss.xx> antes de cada palabra), se usa tal cual.
// 2. Si no, el server reparte el tiempo de cada línea entre sus palabras, según lo largo de cada una
//    (las palabras largas duran más). Es aproximado, pero se ve bien en casi todas las canciones.
// 3. Si whisper.cpp está instalado en el server (el mismo de «¿Qué película es?», scripts/windows/instalar-whisper.ps1),
//    de madrugada (1 a 6 a. m.) escucha las canciones con letra sincronizada, de una en una y con el turno de los
//    trabajos de fondo (src/fondo.js), y guarda el tiempo real de cada palabra. Si la canción ya tiene la voz
//    separada (karaoke), usa solo la voz, que se entiende mejor.
// Los resultados de whisper quedan en data/letras-palabras.json.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { JsonStore } = require('./store');

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const PER_NIGHT = 25;
const norm = (w) => String(w || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9ñ]+/g, '');

// Peso de una palabra: sus letras y un poquito por el espacio (una palabra de 1 letra también se canta).
const weight = (w) => Math.max(1, norm(w).length) + 1.5;

// Reparte el tiempo de cada línea entre sus palabras. `durationMs`: largo de la canción (para la última línea).
function estimateWords(lines, { durationMs = null } = {}) {
  return lines.map((line, i) => {
    if (line.words && line.words.length) return line;
    const parts = String(line.text || '').split(/\s+/).filter(Boolean);
    if (!parts.length) return line;
    const next = lines.slice(i + 1).find((l) => l.t > line.t);
    const gap = (next ? next.t : (durationMs || line.t + 6000)) - line.t;
    // Una línea se canta en menos tiempo que la pausa hasta la siguiente: ~ 380 ms por sílaba aproximada,
    // y nunca más del 90 % del espacio (al final de la línea casi siempre hay un respiro).
    const letters = parts.reduce((s, w) => s + norm(w).length, 0);
    const span = Math.max(300, Math.min(gap * 0.9, Math.max(1200, letters * 140)));
    const total = parts.reduce((s, w) => s + weight(w), 0);
    let acc = 0;
    const words = parts.map((w) => { const t = Math.round(line.t + (acc / total) * span); acc += weight(w); return { t, w }; });
    return { ...line, words, estimated: true };
  });
}

// Pone en la letra los tiempos que escuchó whisper. `heard`: [{ t, w }] (ms). Va palabra por palabra, buscando
// cada palabra de la letra un poco más adelante en lo que oyó whisper; las que no encuentra se reparten entre
// las vecinas. Si casi nada coincide (otra versión, otro idioma), devuelve null.
function alignWords(lines, heard) {
  const hw = heard.map((h) => ({ ...h, n: norm(h.w) })).filter((h) => h.n);
  let j = 0; let hits = 0; let total = 0;
  const out = lines.map((line, li) => {
    const parts = String(line.text || '').split(/\s+/).filter(Boolean);
    const next = lines.slice(li + 1).find((l) => l.t > line.t);
    const end = next ? next.t : line.t + 8000;
    const words = parts.map((w) => {
      total++;
      const n = norm(w);
      // Se busca en lo que oyó whisper cerca de la línea (desde un poco antes hasta su final).
      for (let k = j; k < Math.min(hw.length, j + 12); k++) {
        const h = hw[k];
        if (h.t > end + 1500) break;
        if (h.t < line.t - 1500) { j = k + 1; continue; }
        if (n && (h.n === n || (n.length > 3 && (h.n.startsWith(n.slice(0, 4)) || n.startsWith(h.n.slice(0, 4)))))) {
          j = k + 1; hits++;
          return { t: Math.max(line.t, Math.min(end - 50, h.t)), w };
        }
      }
      return { t: null, w };
    });
    // Las que faltan: entre la anterior y la siguiente que sí se encontraron (o el principio y el final de la línea).
    for (let a = 0; a < words.length; a++) {
      if (words[a].t != null) continue;
      let b = a; while (b < words.length && words[b].t == null) b++;
      const from = a ? words[a - 1].t : line.t;
      const to = b < words.length ? words[b].t : Math.min(end, from + 400 * (b - a + 1));
      for (let k = a; k < b; k++) words[k].t = Math.round(from + ((to - from) * (k - a + (a ? 1 : 0))) / (b - a + 1));
      a = b;
    }
    for (let k = 1; k < words.length; k++) if (words[k].t < words[k - 1].t) words[k].t = words[k - 1].t;
    return parts.length ? { ...line, words } : line;
  });
  if (!total || hits / total < 0.35) return null;
  return out;
}

// Lo que escribe whisper.cpp con --output-json-full y --max-len 1 (una palabra por segmento).
function parseWhisperJson(text) {
  let data;
  try { data = JSON.parse(text); } catch { return []; }
  const out = [];
  for (const seg of data.transcription || []) {
    const t = seg.offsets && Number.isFinite(seg.offsets.from) ? seg.offsets.from : null;
    const w = String(seg.text || '').trim();
    if (t == null || !w || /^\[.*\]$|^\(.*\)$/.test(w)) continue;
    for (const part of w.split(/\s+/)) out.push({ t, w: part });
  }
  return out;
}

function run(cmd, args, ms) {
  return new Promise((resolve) => {
    let out = ''; let errText = '';
    let child;
    try { child = spawn(cmd, args, { windowsHide: true }); } catch { return resolve({ ok: false }); }
    try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch {}
    const timer = setTimeout(() => child.kill('SIGKILL'), ms);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { errText = (errText + d).slice(-4000); });
    child.on('error', () => { clearTimeout(timer); resolve({ ok: false }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ ok: code === 0, out, err: errText }); });
  });
}

class Palabras {
  constructor({ dataDir, dialogo = null, karaoke = null, lyrics = null, now = () => new Date() } = {}) {
    this.store = new JsonStore(path.join(dataDir, 'letras-palabras.json'));
    this.dialogo = dialogo; // trae la detección de whisper.cpp
    this.karaoke = karaoke;
    this.lyrics = lyrics;
    this.fondo = null;
    this.library = null;
    this.playsOf = () => 0; // lo pone el server: cuántas veces se ha escuchado cada canción en la casa
    this.now = now;
    this.timer = null;
    this.running = false;
    this.status = { done: 0, lastRun: null, current: null };
  }

  // La letra que va a las apps: con el tiempo de cada palabra (del archivo, de whisper o estimado).
  enhance(item, l) {
    if (!l || !Array.isArray(l.synced) || !l.synced.length) return l;
    if (l.synced.some((x) => x.words && x.words.length)) return { ...l, wordsFrom: 'archivo' };
    const w = this.store.get(item.id);
    if (w && w.size === item.size && Array.isArray(w.lines) && w.lines.length === l.synced.length) {
      return { ...l, synced: l.synced.map((x, i) => (w.lines[i] && w.lines[i].length ? { ...x, words: w.lines[i] } : x)), wordsFrom: 'whisper' };
    }
    return { ...l, synced: estimateWords(l.synced, { durationMs: item.duration ? item.duration * 1000 : null }), wordsFrom: 'estimado' };
  }

  info() {
    const st = this.dialogo ? this.dialogo.status() : { ready: false };
    return { whisper: !!st.ready, done: Object.keys(this.store.all()).length, ...this.status,
      install: st.ready ? null : 'Para tiempos reales por palabra, instala Whisper en el server: scripts\\windows\\instalar-whisper.ps1 (el mismo de «¿Qué película es?»). Sin él, el tiempo de cada palabra se estima.' };
  }

  // Revisa cada media hora; trabaja solo de madrugada.
  start(library) {
    this.library = library;
    if (this.timer) return;
    this.timer = setInterval(() => this.tick().catch((e) => console.error('[letras]', e.message)), 30 * 60000);
    if (this.timer.unref) this.timer.unref();
  }

  night() { const h = this.now().getHours(); return h >= 1 && h < 6; }

  // Canciones con letra sincronizada (sin palabras) que todavía no pasaron por whisper; primero las más escuchadas.
  candidates() {
    if (!this.library || !this.lyrics) return [];
    const out = [];
    for (const it of this.library.items.values()) {
      if (it.kind !== 'audio') continue;
      const done = this.store.get(it.id);
      if (done && done.size === it.size) continue;
      let c;
      try { c = JSON.parse(fs.readFileSync(this.lyrics.cacheFile(it.id), 'utf8')); } catch { c = null; }
      const own = c ? null : this.lyrics.sidecar(it);
      const l = own || (c && c.found ? c.lyrics : null);
      if (!l || !l.synced || !l.synced.length || l.synced.some((x) => x.words)) continue;
      out.push({ it, l, plays: this.playsOf(it.id) || 0 });
    }
    out.sort((a, b) => b.plays - a.plays);
    return out;
  }

  async tick(force = false) {
    if (this.running || (!force && !this.night()) || !this.dialogo) return 0;
    const st = await this.dialogo.ensure();
    if (!st.ready) return 0;
    this.running = true;
    let n = 0;
    try {
      for (const { it, l } of this.candidates().slice(0, PER_NIGHT)) {
        if (!force && !this.night()) break;
        if (this.fondo && !this.fondo.take('letras')) break; // alguien ve video o hay otro trabajo: mañana sigue
        this.status.current = it.title;
        try {
          const heard = await this.listen(it);
          const lines = heard.length ? alignWords(l.synced, heard) : null;
          this.store.set(it.id, { size: it.size, at: Date.now(), lines: lines ? lines.map((x) => x.words || []) : null });
          n++;
        } finally { if (this.fondo) this.fondo.free('letras'); }
      }
    } finally {
      this.running = false;
      this.status.current = null;
      this.status.done += n;
      this.status.lastRun = Date.now();
      this.store.saveNow();
    }
    return n;
  }

  // whisper.cpp con una palabra por segmento. Si hay voz separada del karaoke, se usa esa.
  async listen(it) {
    const voz = this.karaoke && this.karaoke.fresh && this.karaoke.fresh(it, this.karaoke.record(it.id)) ? this.karaoke.file(it.id, 'voz') : it.file;
    const tmp = path.join(os.tmpdir(), `tv-letras-${crypto.randomBytes(6).toString('hex')}`);
    try {
      const conv = await run(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-i', voz, '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', `${tmp}.wav`], 300000);
      if (!conv.ok) return [];
      const threads = String(Math.max(1, Math.min(4, os.cpus().length - 2)));
      const r = await run(this.dialogo.tool, ['-m', this.dialogo.model, '-f', `${tmp}.wav`, '-l', 'auto', '-ml', '1', '-sow', '-ojf', '-of', tmp, '-np', '-t', threads], 30 * 60000);
      if (!r.ok) return [];
      return parseWhisperJson(fs.readFileSync(`${tmp}.json`, 'utf8'));
    } catch { return []; } finally {
      for (const ext of ['.wav', '.json']) fs.rm(tmp + ext, { force: true }, () => {});
    }
  }
}

module.exports = { Palabras, estimateWords, alignWords, parseWhisperJson };
