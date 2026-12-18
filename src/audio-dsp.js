// Análisis del sonido de una canción, en JavaScript puro (sin paquetes): recibe las muestras ya decodificadas
// por ffmpeg (mono, float) y calcula:
//   - hasta qué frecuencia llega el sonido (los "FLAC" que en realidad son MP3 se cortan en 16-20 kHz),
//   - silencios a mitad de la canción,
//   - BPM (tempo) y tono (tonalidad, con su código Camelot para mezclar).
// Todo es aproximado y se dice así en la pantalla. Corre en un hilo aparte (audio-worker.js) para no frenar el servidor.
'use strict';

// ---------- FFT (radix 2, en su lugar) ----------
function makeFft(n) {
  const levels = Math.log2(n);
  if (!Number.isInteger(levels)) throw new Error('El tamaño de la FFT debe ser potencia de 2');
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < levels; b++) r |= ((i >>> b) & 1) << (levels - 1 - b);
    rev[i] = r;
  }
  const cos = new Float64Array(n / 2);
  const sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / n); sin[i] = Math.sin((2 * Math.PI * i) / n); }
  const window = new Float64Array(n);
  for (let i = 0; i < n; i++) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)); // Hann
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  // Devuelve la potencia |X|² de los bins 0..n/2 (en out).
  return function power(input, offset, out) {
    for (let i = 0; i < n; i++) { re[rev[i]] = input[offset + i] * window[i]; im[rev[i]] = 0; }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >>> 1;
      const step = n / size;
      for (let start = 0; start < n; start += size) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const a = start + j;
          const b = a + half;
          const tr = re[b] * cos[k] + im[b] * sin[k];
          const ti = im[b] * cos[k] - re[b] * sin[k];
          re[b] = re[a] - tr; im[b] = im[a] - ti;
          re[a] += tr; im[a] += ti;
        }
      }
    }
    for (let k = 0; k <= n / 2; k++) out[k] = re[k] * re[k] + im[k] * im[k];
    return out;
  };
}

// ---------- Tono: perfiles de Krumhansl-Kessler ----------
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
const NOTES = ['Do', 'Do♯', 'Re', 'Mi♭', 'Mi', 'Fa', 'Fa♯', 'Sol', 'La♭', 'La', 'Si♭', 'Si'];
const NOTES_EN = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
// Rueda Camelot: tonos vecinos (mismo número, o ±1) mezclan bien.
const CAMELOT_MAJOR = ['8B', '3B', '10B', '5B', '12B', '7B', '2B', '9B', '4B', '11B', '6B', '1B'];
const CAMELOT_MINOR = ['5A', '12A', '7A', '2A', '9A', '4A', '11A', '6A', '1A', '8A', '3A', '10A'];

function pearson(a, b) {
  const n = a.length;
  let ma = 0; let mb = 0;
  for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
  ma /= n; mb /= n;
  let num = 0; let da = 0; let db = 0;
  for (let i = 0; i < n; i++) { const x = a[i] - ma; const y = b[i] - mb; num += x * y; da += x * x; db += y * y; }
  return da && db ? num / Math.sqrt(da * db) : 0;
}

function keyFromChroma(chroma) {
  let best = null;
  for (let tonic = 0; tonic < 12; tonic++) {
    for (const [mode, profile] of [['mayor', MAJOR], ['menor', MINOR]]) {
      const rotated = profile.map((_, i) => profile[(i - tonic + 12) % 12]);
      const score = pearson(chroma, rotated);
      if (!best || score > best.score) best = { tonic, mode, score };
    }
  }
  if (!best || !Number.isFinite(best.score)) return null;
  const minor = best.mode === 'menor';
  return {
    key: `${NOTES[best.tonic]} ${best.mode}`,
    keyShort: `${NOTES_EN[best.tonic]}${minor ? 'm' : ''}`,
    camelot: (minor ? CAMELOT_MINOR : CAMELOT_MAJOR)[best.tonic],
    keyConfidence: Math.round(best.score * 100) / 100,
  };
}

// ---------- BPM: autocorrelación de los "golpes" (flujo espectral) ----------
function tempoFromOnsets(onsets, frameRate) {
  const n = onsets.length;
  if (n < frameRate * 10) return null; // menos de 10 s: no alcanza
  let mean = 0;
  for (let i = 0; i < n; i++) mean += onsets[i];
  mean /= n;
  const o = new Float64Array(n);
  for (let i = 0; i < n; i++) o[i] = onsets[i] - mean;
  let energy = 0;
  for (let i = 0; i < n; i++) energy += o[i] * o[i];
  if (!energy) return null;
  const minLag = Math.max(1, Math.floor((60 * frameRate) / 200));
  const maxLag = Math.ceil((60 * frameRate) / 60);
  const acf = new Float64Array(maxLag + 2);
  for (let lag = minLag - 1; lag <= maxLag + 1; lag++) {
    let s = 0;
    for (let i = 0; i + lag < n; i++) s += o[i] * o[i + lag];
    acf[lag] = s / energy;
  }
  // Preferencia suave por tempos cerca de 120 BPM (como hace la mayoría de detectores).
  let bestLag = 0; let bestScore = -Infinity;
  for (let lag = minLag; lag <= maxLag; lag++) {
    const bpm = (60 * frameRate) / lag;
    const w = Math.exp(-0.5 * (Math.log2(bpm / 120) / 0.9) ** 2);
    // También cuenta el doble del período (compás): ayuda a no confundir el pulso con un adorno.
    const two = 2 * lag <= maxLag + 1 ? acf[2 * lag] : 0;
    const score = (acf[lag] + 0.5 * Math.max(0, two)) * w;
    if (score > bestScore) { bestScore = score; bestLag = lag; }
  }
  if (!bestLag || acf[bestLag] <= 0.02) return null;
  // Interpolación parabólica para afinar el período.
  const a = acf[bestLag - 1]; const b = acf[bestLag]; const c = acf[bestLag + 1];
  const den = a - 2 * b + c;
  const shift = den ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / den)) : 0;
  const bpm = (60 * frameRate) / (bestLag + shift);
  return { bpm: Math.round(bpm), bpmConfidence: Math.round(Math.min(1, acf[bestLag] * 2) * 100) / 100 };
}

// ---------- Corte de frecuencias: detecta lo que viene de un MP3/AAC ----------
// bandDb: energía promedio (dB) en bandas de bandHz. Devuelve la frecuencia donde termina el sonido
// y si la caída es brusca ("pared", típica de la compresión) o gradual (natural).
function findCutoff(rawDb, bandHz) {
  const first = Math.ceil(1000 / bandHz);
  const last = rawDb.length - 2; // la última banda roza el límite (Nyquist)
  if (last <= first + 20) return null;
  // Mediana de 7 bandas: quita los picos sueltos que deja el MP3 arriba del corte.
  const bandDb = rawDb.map((_, i) => {
    const w = rawDb.slice(Math.max(0, i - 3), Math.min(rawDb.length, i + 4)).sort((a, b) => a - b);
    return w[w.length >> 1];
  });
  let floor = Infinity;
  for (let b = first; b <= last; b++) floor = Math.min(floor, bandDb[b]);
  // Nivel de referencia: los agudos "normales" (5 a 12 kHz).
  const ref = median(bandDb.slice(Math.round(5000 / bandHz), Math.min(last, Math.round(12000 / bandHz))));
  if (!Number.isFinite(floor) || ref - floor < 25) return { cutoffHz: Math.round((last + 2) * bandHz), steep: false, range: Math.round(ref - floor) };
  const threshold = floor + Math.max(15, (ref - floor) * 0.3);
  // De abajo hacia arriba: la primera banda desde donde ya no vuelve a subir del umbral (al menos 800 Hz seguidos).
  const run = Math.max(3, Math.round(800 / bandHz));
  let cut = last + 1;
  for (let b = Math.round(5000 / bandHz); b <= last; b++) {
    let below = true;
    for (let j = b; j <= Math.min(last, b + run); j++) if (bandDb[j] >= threshold) { below = false; break; }
    if (below) { cut = b; break; }
  }
  if (cut > last) return { cutoffHz: Math.round((last + 2) * bandHz), steep: false, range: Math.round(ref - floor) };
  // Qué tan brusca es la caída en ±400 Hz alrededor del corte.
  const span = Math.max(2, Math.round(400 / bandHz));
  const drop = bandDb[Math.max(first, cut - span)] - bandDb[Math.min(last, cut + span)];
  return { cutoffHz: Math.round(cut * bandHz), steep: drop >= 30, drop: Math.round(drop), range: Math.round(ref - floor) };
}
function median(arr) {
  const a = arr.filter(Number.isFinite).sort((x, y) => x - y);
  return a.length ? a[a.length >> 1] : -Infinity;
}
function avg(arr, from, to) {
  let s = 0; let n = 0;
  for (let i = from; i <= to; i++) { s += arr[i]; n++; }
  return n ? s / n : 0;
}

const LOSSLESS = new Set(['flac', 'alac', 'wavpack', 'ape', 'tta', 'mlp', 'truehd', 'wmalossless']);
function isLossless(codec) { return !!codec && (LOSSLESS.has(codec) || codec.startsWith('pcm_')); }

// Veredicto de "FLAC falso". Solo se juzga lo que dice ser sin pérdida.
function fakeVerdict({ codec, sampleRate, cutoffHz, steep }) {
  if (!isLossless(codec) || !cutoffHz) return null;
  if (sampleRate >= 88200) {
    // Hi-Res que no tiene nada arriba de 22-24 kHz: sacado de un CD (o de algo peor) y "estirado".
    if (cutoffHz < 17500 && steep) return { verdict: 'falso', why: `Dice ser Hi-Res pero se corta en ${khz(cutoffHz)} (viene de un MP3)` };
    if (cutoffHz <= 26000) return { verdict: 'sospechoso', why: `Dice ser Hi-Res pero no tiene nada arriba de ${khz(cutoffHz)} (parece sacado de un CD y convertido)` };
    return { verdict: 'ok', why: `Llega hasta ${khz(cutoffHz)}` };
  }
  if (cutoffHz < 17500 && steep) return { verdict: 'falso', why: `Se corta de golpe en ${khz(cutoffHz)}: es un MP3 o AAC (128-160 kbps) convertido a FLAC` };
  if (cutoffHz < 16500) return { verdict: 'sospechoso', why: `Casi no tiene sonido arriba de ${khz(cutoffHz)} (puede ser una grabación vieja o un MP3)` };
  if (cutoffHz < 19500 && steep) return { verdict: 'falso', why: `Se corta de golpe en ${khz(cutoffHz)}: es un MP3 (192-256 kbps) convertido a FLAC` };
  if (cutoffHz < 20500 && steep) return { verdict: 'sospechoso', why: `Se corta de golpe en ${khz(cutoffHz)}: puede ser un MP3 de 320 kbps convertido. Escúchala o compárala con otra copia` };
  return { verdict: 'ok', why: `Llega hasta ${khz(cutoffHz)}` };
}
function khz(hz) { return `${(hz / 1000).toFixed(1)} kHz`; }

// ---------- Dónde empieza a bajar el final (para la mezcla tipo DJ) ----------
function powerDb(p) { return p > 0 ? 10 * Math.log10(p) : -200; }
// levels: volumen de cada segundo (dB). offset: en qué segundo de la canción empieza levels (si es solo el final).
// Devuelve el segundo desde donde la canción ya no vuelve a sonar fuerte (el final que baja o se apaga),
// o null si termina de golpe (ahí el cruce se hace con los últimos segundos, como siempre).
function fadeFrom(levels, { offset = 0 } = {}) {
  const n = levels.length;
  if (n < 8) return null;
  // Promedio de 3 s: un silencio cortito a mitad de canción no cuenta como final.
  const smooth = levels.map((_, i) => {
    let s = 0; let k = 0;
    for (let j = Math.max(0, i - 1); j <= Math.min(n - 1, i + 1); j++) { s += Math.pow(10, levels[j] / 10); k++; }
    return powerDb(s / k);
  });
  const loud = smooth.filter((x) => x > -60).sort((a, b) => a - b);
  if (loud.length < 5) return null;
  const ref = loud[Math.floor(loud.length * 0.9)]; // lo fuerte de la canción (coros)
  let last = -1;
  for (let i = n - 1; i >= 0; i--) if (smooth[i] >= ref - 8) { last = i; break; }
  if (last < 0) return null;
  while (last > 0 && levels[last] < ref - 8) last--; // el promedio corre el borde un segundo: se ajusta con el real
  const tail = n - (last + 1);
  if (tail < 2) return null; // termina de golpe
  return Math.round((offset + last + 1) * 10) / 10;
}

// ---------- El analizador: se le van dando muestras y al final da el resultado ----------
class Analyzer {
  constructor(sampleRate) {
    this.sr = sampleRate;
    const hi = sampleRate > 50000;
    // FFT chica para los golpes (BPM) y grande para frecuencias finas (corte y tono).
    this.n1 = hi ? 2048 : 1024; this.hop1 = this.n1 / 2;
    this.n2 = hi ? 16384 : 8192;
    this.fft1 = makeFft(this.n1); this.fft2 = makeFft(this.n2);
    this.p1 = new Float64Array(this.n1 / 2 + 1); this.prev1 = new Float64Array(this.n1 / 2 + 1);
    this.p2 = new Float64Array(this.n2 / 2 + 1);
    // Bordes (en bins) de las bandas para el flujo: espaciadas en escala logarítmica, al menos un bin cada una.
    const edges = [];
    for (let i = 0; i <= 24; i++) {
      const f = 30 * Math.pow(16000 / 30, i / 24);
      const k = Math.max(1, Math.round((f * this.n1) / this.sr));
      edges.push(Math.min(this.n1 / 2, Math.max(k, edges.length ? edges[edges.length - 1] + 1 : 1)));
    }
    this.bandEdges = edges;
    this.avgPow = new Float64Array(this.n2 / 2 + 1); this.specFrames = 0;
    this.chroma = new Float64Array(12);
    this.onsets = [];
    // Para la FFT grande: a qué nota corresponde cada bin (100 Hz a 4 kHz).
    this.pc = new Int8Array(this.n2 / 2 + 1).fill(-1);
    for (let k = 1; k <= this.n2 / 2; k++) {
      const f = (k * this.sr) / this.n2;
      if (f >= 100 && f <= 4000) this.pc[k] = ((Math.round(12 * Math.log2(f / 440)) + 9) % 12 + 12) % 12;
    }
    this.buf = new Float32Array(this.n2 * 2); this.bufLen = 0; this.pos1 = 0; this.pos2 = 0;
    this.total = 0; this.peak = 0;
    // Silencios: ventanas de 100 ms.
    this.win = Math.round(sampleRate / 10); this.winSum = 0; this.winN = 0; this.winIndex = 0;
    this.silenceStart = -1; this.silences = []; this.loudWindows = 0;
    // Volumen de cada segundo (dB), para saber dónde empieza a bajar el final (mezcla tipo DJ).
    this.levels = []; this.secSum = 0; this.secN = 0;
    this.winDbs = []; // volumen de cada ventana con sonido (para la «huella» de sonido)
  }

  push(samples) {
    for (let i = 0; i < samples.length; i++) {
      const x = samples[i];
      const ax = x < 0 ? -x : x;
      if (ax > this.peak) this.peak = ax;
      this.winSum += x * x;
      if (++this.winN === this.win) this.endWindow();
    }
    this.total += samples.length;
    // Agregar al búfer y procesar los cuadros completos.
    let off = 0;
    while (off < samples.length) {
      const space = this.buf.length - this.bufLen;
      const take = Math.min(space, samples.length - off);
      this.buf.set(samples.subarray(off, off + take), this.bufLen);
      this.bufLen += take; off += take;
      this.process();
    }
  }

  endWindow() {
    const rms = Math.sqrt(this.winSum / this.winN);
    const db = rms > 0 ? 20 * Math.log10(rms) : -200;
    const t = this.winIndex / 10;
    this.secSum += rms * rms; this.secN++;
    if (this.secN === 10) { this.levels.push(powerDb(this.secSum / 10)); this.secSum = 0; this.secN = 0; }
    if (db < -60) { if (this.silenceStart < 0) this.silenceStart = t; }
    else {
      this.loudWindows++;
      this.winDbs.push(db);
      if (this.silenceStart >= 0) this.silences.push([this.silenceStart, t]);
      this.silenceStart = -1;
    }
    this.winIndex++; this.winSum = 0; this.winN = 0;
  }

  process() {
    while (this.pos1 + this.n1 <= this.bufLen) {
      const p = this.fft1(this.buf, this.pos1, this.p1);
      // Flujo espectral por bandas (24, de 30 Hz a 16 kHz, en escala logarítmica): suma de lo que subió desde
      // el cuadro anterior. Por bandas, el ruido se promedia y los golpes (bombo, caja) resaltan.
      let flux = 0;
      for (let b = 0; b < this.bandEdges.length - 1; b++) {
        let e = 0;
        for (let k = this.bandEdges[b]; k < this.bandEdges[b + 1]; k++) e += p[k];
        const v = Math.log10(e / (this.bandEdges[b + 1] - this.bandEdges[b]) + 1e-10);
        const d = v - this.prev1[b];
        if (d > 0) flux += d;
        this.prev1[b] = v;
      }
      this.onsets.push(flux);
      this.pos1 += this.hop1;
    }
    while (this.pos2 + this.n2 <= this.bufLen) {
      const frame = this.buf.subarray(this.pos2, this.pos2 + this.n2);
      let e = 0;
      for (let i = 0; i < frame.length; i++) e += frame[i] * frame[i];
      const rmsDb = 10 * Math.log10(e / frame.length + 1e-30);
      if (rmsDb > -50) { // los pedazos en silencio no cuentan
        const p = this.fft2(this.buf, this.pos2, this.p2);
        for (let k = 0; k < p.length; k++) this.avgPow[k] += p[k];
        this.specFrames++;
        const c = new Float64Array(12);
        let sum = 0;
        for (let k = 1; k < p.length; k++) { const pc = this.pc[k]; if (pc >= 0) { const m = Math.sqrt(p[k]); c[pc] += m; sum += m; } }
        if (sum > 0) for (let i = 0; i < 12; i++) this.chroma[i] += c[i] / sum;
      }
      this.pos2 += this.n2;
    }
    // Descartar lo ya usado por ambas FFT.
    const used = Math.min(this.pos1, this.pos2);
    if (used > this.n2) {
      this.buf.copyWithin(0, used, this.bufLen);
      this.bufLen -= used; this.pos1 -= used; this.pos2 -= used;
    }
  }

  finish() {
    if (this.winN) this.endWindow();
    const duration = this.total / this.sr;
    if (this.silenceStart >= 0) this.silences.push([this.silenceStart, duration]);
    const out = { decodedSeconds: Math.round(duration * 10) / 10, peakDb: this.peak > 0 ? Math.round(200 * Math.log10(this.peak)) / 10 : null };
    out.silent = this.loudWindows === 0;
    // Silencios largos a mitad de la canción (los del principio y del final son normales).
    out.gaps = this.silences
      .filter(([a, b]) => b - a >= 3 && a > 1 && b < duration - 1)
      .map(([a, b]) => ({ at: Math.round(a), seconds: Math.round((b - a) * 10) / 10 }))
      .slice(0, 10);
    if (this.specFrames) {
      const bandHz = 100;
      const binHz = this.sr / this.n2;
      const bands = Math.floor(this.sr / 2 / bandHz);
      const bandDb = new Array(bands).fill(-200);
      for (let b = 0; b < bands; b++) {
        const k0 = Math.ceil((b * bandHz) / binHz);
        const k1 = Math.min(this.avgPow.length - 1, Math.floor(((b + 1) * bandHz) / binHz));
        let s = 0; let n = 0;
        for (let k = k0; k <= k1; k++) { s += this.avgPow[k]; n++; }
        if (n) bandDb[b] = 10 * Math.log10(s / n / this.specFrames + 1e-30);
      }
      Object.assign(out, findCutoff(bandDb, bandHz));
      Object.assign(out, keyFromChroma(Array.from(this.chroma)) || {});
    }
    Object.assign(out, tempoFromOnsets(this.onsets, this.sr / this.hop1) || {});
    out.fadeAt = fadeFrom(this.levels);
    const sound = this.soundPrint();
    if (sound) out.sound = sound;
    return out;
  }

  // «Huella» del sonido para buscar canciones parecidas (src/sonido.js): cómo se reparte la energía en 8 bandas
  // (timbre), brillo, golpes (qué tan percusiva), volumen y qué tanto cambia, y las notas más usadas.
  soundPrint() {
    if (!this.specFrames || this.winDbs.length < 20) return null;
    const binHz = this.sr / this.n2;
    const edges = [40, 120, 250, 500, 1000, 2000, 4000, 8000, 16000];
    const bands = [];
    let cNum = 0; let cDen = 0;
    for (let k = 1; k < this.avgPow.length; k++) { const f = k * binHz; if (f > 16000) break; cNum += f * this.avgPow[k]; cDen += this.avgPow[k]; }
    for (let b = 0; b < edges.length - 1; b++) {
      const k0 = Math.max(1, Math.ceil(edges[b] / binHz));
      const k1 = Math.min(this.avgPow.length - 1, Math.floor(edges[b + 1] / binHz));
      let e = 0; let n = 0;
      for (let k = k0; k <= k1; k++) { e += this.avgPow[k]; n++; }
      bands.push(n ? 10 * Math.log10(e / n / this.specFrames + 1e-30) : -200);
    }
    const mean = bands.reduce((a, b) => a + b, 0) / bands.length;
    const r1 = (x) => Math.round(x * 10) / 10;
    const r3 = (x) => Math.round(x * 1000) / 1000;
    let fm = 0;
    for (const x of this.onsets) fm += x;
    fm /= this.onsets.length || 1;
    let fv = 0;
    for (const x of this.onsets) fv += (x - fm) ** 2;
    fv = Math.sqrt(fv / (this.onsets.length || 1));
    const dbs = this.winDbs;
    const loud = dbs.reduce((a, b) => a + b, 0) / dbs.length;
    const dyn = Math.sqrt(dbs.reduce((a, b) => a + (b - loud) ** 2, 0) / dbs.length);
    const cs = Array.from(this.chroma);
    const ct = cs.reduce((a, b) => a + b, 0) || 1;
    return {
      bands: bands.map((x) => r1(Math.max(-60, x - mean))),
      centroid: cDen ? Math.round(cNum / cDen) : null,
      flux: r3(fm), fluxVar: r3(fv), loud: r1(loud), dyn: r1(dyn),
      chroma: cs.map((x) => r3(x / ct)),
    };
  }
}

module.exports = { Analyzer, fadeFrom, powerDb, makeFft, findCutoff, fakeVerdict, keyFromChroma, tempoFromOnsets, isLossless, khz };
