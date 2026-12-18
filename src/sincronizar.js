// Ajustar subtítulos desfasados automáticamente (implementación propia, parecida a ffsubsync).
//
// 1) Con ffmpeg se saca el audio del video (solo la banda de la voz, 250-3000 Hz, a 8 kHz) y se mide la energía
//    cada 20 ms: donde hay más energía que el ruido de fondo, «hay voz». Queda guardado en data\voz\<id>.bin
//    para no repetirlo con otra pista de subtítulos del mismo video.
// 2) Se prueba correr el subtítulo de -2 a +2 minutos y estirarlo con las diferencias típicas de velocidad
//    (23,976 / 24 / 25 cuadros por segundo). Gana el que más líneas pone donde hay voz.
// 3) El resultado (corrimiento y escala) se guarda en data\subs-ajustes.json y se aplica al servir el subtítulo
//    (/api/subs) y en el buscador de frases. «Deshacer» lo borra. El archivo original nunca se toca.
//
// Lo pide una persona desde el reproductor («Ajustar automáticamente») o el administrador desde un reporte de
// subtítulos: va de una vez (no espera la noche), uno a la vez, con ffmpeg en prioridad baja. Tarda unos minutos.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { JsonStore } = require('./store');
const { parseCues, readSubText } = require('./frases');

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const FRAME = 0.02; // segundos por cuadro de análisis
const RATE = 8000;
const SPF = Math.round(RATE * FRAME); // muestras por cuadro
// Escalas típicas: el subtítulo se hizo para otra velocidad de cuadros.
const SCALES = [1, 25 / 23.976, 23.976 / 25, 24 / 23.976, 23.976 / 24, 25 / 24, 24 / 25];
const MAX_SHIFT = 120; // segundos

// Energía (dB) de la banda de voz cada 20 ms.
function voiceEnergy(file, { timeoutMs = 30 * 60 * 1000 } = {}) {
  return new Promise((resolve, reject) => {
    const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-i', file, '-map', '0:a:0', '-vn', '-ac', '1', '-ar', String(RATE),
      '-af', 'highpass=f=250,lowpass=f=3000', '-f', 's16le', 'pipe:1'];
    let child;
    try { child = spawn(FFMPEG, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }); } catch (err) { return reject(err); }
    try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* sigue normal */ }
    const out = [];
    let sum = 0; let n = 0; let rest = Buffer.alloc(0); let err = '';
    child.stdout.on('data', (chunk) => {
      const data = rest.length ? Buffer.concat([rest, chunk]) : chunk;
      const usable = data.length - (data.length % 2);
      for (let i = 0; i < usable; i += 2) {
        const x = data.readInt16LE(i) / 32768;
        sum += x * x;
        if (++n === SPF) { out.push(10 * Math.log10(sum / SPF + 1e-10)); sum = 0; n = 0; }
      }
      rest = Buffer.from(data.subarray(usable));
    });
    child.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0 && !out.length) return reject(new Error(`ffmpeg no pudo leer el audio${err ? `: ${err.trim().slice(0, 160)}` : ''}`));
      resolve(Float32Array.from(out));
    });
  });
}

// ¿Hay voz en cada cuadro? Umbral entre el ruido de fondo y lo más fuerte, suavizado (sin saltos de un cuadro).
function speechFrames(db) {
  const n = db.length;
  const flags = new Uint8Array(n);
  if (!n) return flags;
  const sorted = Float32Array.from(db).sort();
  const floor = sorted[Math.floor(n * 0.1)];
  const peak = sorted[Math.min(n - 1, Math.floor(n * 0.97))];
  if (!(peak - floor > 6)) return flags; // todo parejo: no se puede saber
  const thr = floor + 0.4 * (peak - floor);
  for (let i = 0; i < n; i++) flags[i] = db[i] > thr ? 1 : 0;
  // Cerrar huecos cortos (pausas entre palabras, < 200 ms) y quitar golpes sueltos (< 60 ms).
  const out = Uint8Array.from(flags);
  let i = 0;
  while (i < n) {
    if (out[i]) { i++; continue; }
    let j = i;
    while (j < n && !out[j]) j++;
    if (i > 0 && j < n && j - i <= 10) out.fill(1, i, j);
    i = j;
  }
  i = 0;
  while (i < n) {
    if (!out[i]) { i++; continue; }
    let j = i;
    while (j < n && out[j]) j++;
    if (j - i <= 3) out.fill(0, i, j);
    i = j;
  }
  return out;
}

// Busca el corrimiento y la escala que mejor ponen las líneas donde hay voz.
// cues: [{ start, end }] en segundos. speech: Uint8Array (1 = voz) de cuadros de FRAME segundos.
function align(cues, speech, { maxShift = MAX_SHIFT, scales = SCALES } = {}) {
  const n = speech.length;
  if (!n || !cues.length) return null;
  if (cues.length < 8) return { offset: 0, scale: 1, changed: false, few: true, before: 0, after: 0 };
  let mean = 0;
  for (let i = 0; i < n; i++) mean += speech[i];
  mean /= n;
  // Suma acumulada de la voz «centrada»: así no gana correr todo fuera del video.
  const P = new Float64Array(n + 1);
  const V = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) { P[i + 1] = P[i] + speech[i] - mean; V[i + 1] = V[i] + speech[i]; }
  const clip = (f) => (f < 0 ? 0 : f > n ? n : f);
  const starts = Float64Array.from(cues, (c) => c.start);
  const ends = Float64Array.from(cues, (c) => c.end);
  const score = (scale, off) => {
    let s = 0;
    for (let k = 0; k < starts.length; k++) {
      const a = clip(Math.round((starts[k] * scale + off) / FRAME));
      const b = clip(Math.round((ends[k] * scale + off) / FRAME));
      if (b > a) s += P[b] - P[a];
    }
    return s;
  };
  const voiceIn = (scale, off) => {
    let v = 0; let len = 0;
    for (let k = 0; k < starts.length; k++) {
      const a = clip(Math.round((starts[k] * scale + off) / FRAME));
      const b = clip(Math.round((ends[k] * scale + off) / FRAME));
      if (b > a) { v += V[b] - V[a]; len += b - a; }
    }
    return len ? v / len : 0;
  };
  const identity = score(1, 0);
  let cueFrames = 0;
  for (let k = 0; k < starts.length; k++) cueFrames += Math.max(0, (ends[k] - starts[k]) / FRAME);
  // Primero a grandes pasos (0,1 s), luego fino (20 ms) alrededor del mejor. Si empatan, gana el corrimiento más chico.
  const bestFor = (scale) => {
    let b = { scale, offset: 0, s: score(scale, 0) };
    for (let off = -maxShift; off <= maxShift + 1e-9; off += 0.1) {
      const s = score(scale, off);
      if (s > b.s || (s === b.s && Math.abs(off) < Math.abs(b.offset))) b = { scale, offset: off, s };
    }
    for (let off = b.offset - 0.2; off <= b.offset + 0.2; off += FRAME) {
      const s = score(scale, off);
      if (s > b.s) b = { ...b, offset: off, s };
    }
    return b;
  };
  let best = bestFor(1);
  // Otra velocidad solo si mejora claramente (si no, cualquier ruido parece «otra velocidad»).
  for (const scale of scales) {
    if (scale === 1) continue;
    const b = bestFor(scale);
    if (b.s > best.s + 0.03 * cueFrames) best = b;
  }
  const before = voiceIn(1, 0);
  const after = voiceIn(best.scale, best.offset);
  // Si casi no mejora, mejor no tocarlo.
  const changed = !(after - before < 0.03 || (best.scale === 1 && Math.abs(best.offset) < 0.1)) && best.s > identity;
  return {
    offset: changed ? Math.round(best.offset * 100) / 100 : 0,
    scale: changed ? Math.round(best.scale * 1e6) / 1e6 : 1,
    changed, before: Math.round(before * 100), after: Math.round((changed ? after : before) * 100),
  };
}

class Sincronizar {
  constructor({ dataDir }) {
    this.dir = path.join(dataDir, 'voz');
    this.store = new JsonStore(path.join(dataDir, 'subs-ajustes.json'));
    this.jobs = new Map(); // `${id}:${n}` -> { state, ... }
    this.chain = Promise.resolve();
    this.current = null;
  }

  key(item, n) { return `${item.id}:${n}`; }

  fileSig(file) { try { const st = fs.statSync(file); return `${st.size}:${Math.round(st.mtimeMs)}`; } catch { return null; } }

  // Ajuste guardado para esa pista (o null).
  get(item, n) {
    const a = this.store.get(this.key(item, n));
    const file = (item.subFiles || [])[n];
    if (!a || !file || a.sig !== this.fileSig(file)) return null;
    return a.changed ? { offset: a.offset, scale: a.scale } : null;
  }

  info(item, n) {
    const job = this.jobs.get(this.key(item, n));
    if (job && job.state !== 'listo') return job;
    const a = this.store.get(this.key(item, n));
    const file = (item.subFiles || [])[n];
    if (a && file && a.sig === this.fileSig(file)) return { state: 'listo', offset: a.offset, scale: a.scale, changed: a.changed, before: a.before, after: a.after, at: a.at };
    return job || { state: 'nada' };
  }

  reset(item, n) {
    this.store.delete(this.key(item, n));
    this.jobs.delete(this.key(item, n));
    this.store.saveNow();
  }

  // Pide ajustar una pista (n) o todas las de personas ('all'). Devuelve enseguida; el trabajo sigue aparte.
  request(item, n) {
    if (!item || item.kind !== 'video') throw Object.assign(new Error('Solo se ajustan subtítulos de videos'), { status: 400 });
    const list = n === 'all'
      ? (item.subtitles || []).map((s, i) => i).filter((i) => !(item.subtitles[i] || {}).generated && (item.subFiles || [])[i])
      : [Number(n)];
    if (!list.length || list.some((i) => !(item.subFiles || [])[i])) throw Object.assign(new Error('Ese video no tiene esos subtítulos'), { status: 404 });
    const todo = list.filter((i) => { const j = this.jobs.get(this.key(item, i)); return !j || (j.state !== 'esperando' && j.state !== 'trabajando'); });
    for (const i of todo) this.jobs.set(this.key(item, i), { state: 'esperando', at: Date.now() });
    if (todo.length) {
      this.chain = this.chain.then(() => this.work(item, todo)).catch((err) => console.error('[ajustar subtítulos]', err.message));
    }
    return list.map((i) => ({ n: i, ...this.info(item, i) }));
  }

  async speechOf(item) {
    const sig = `${item.size}:${item.mtime}`;
    const meta = this.store.get(`voz:${item.id}`);
    const file = path.join(this.dir, `${item.id}.bin`);
    if (meta && meta.sig === sig) { try { return new Uint8Array(fs.readFileSync(file)); } catch { /* se vuelve a sacar */ } }
    const flags = speechFrames(await voiceEnergy(item.file));
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(file, flags);
    this.store.set(`voz:${item.id}`, { sig, frames: flags.length });
    return flags;
  }

  async work(item, tracks) {
    this.current = item.id;
    for (const n of tracks) this.jobs.set(this.key(item, n), { state: 'trabajando', at: Date.now() });
    let speech;
    try { speech = await this.speechOf(item); } catch (err) {
      for (const n of tracks) this.jobs.set(this.key(item, n), { state: 'error', error: err.message, at: Date.now() });
      this.current = null;
      return;
    }
    for (const n of tracks) {
      const k = this.key(item, n);
      try {
        const file = item.subFiles[n];
        const cues = parseCues(readSubText(file));
        if (!cues.length) throw new Error('El subtítulo está vacío o no se pudo leer');
        if (!speech.some((x) => x)) throw new Error('No se distingue la voz en el audio de este video');
        const r = align(cues, speech);
        if (r.few) throw new Error('El subtítulo tiene muy pocas líneas para ajustarlo solo');
        this.store.set(k, { ...r, sig: this.fileSig(file), at: Date.now() });
        this.jobs.delete(k);
        console.log(`[ajustar subtítulos] ${item.title} (${n}): ${r.changed ? `${r.offset > 0 ? '+' : ''}${r.offset} s, escala ${r.scale}` : 'ya estaba bien'} (${r.before}% -> ${r.after}%)`);
      } catch (err) {
        this.jobs.set(k, { state: 'error', error: err.message, at: Date.now() });
      }
    }
    this.store.saveNow();
    this.current = null;
    if (this.onDone) this.onDone(item);
  }
}

module.exports = { Sincronizar, align, speechFrames, voiceEnergy, FRAME };
