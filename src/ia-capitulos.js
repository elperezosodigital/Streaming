// Idea 11: capítulos para los videos que no los traen.
//
// De noche, video por video:
//   1. Si el archivo ya trae capítulos (muchos MKV), se usan esos (con su nombre, o «Capítulo N»).
//   2. Si no, ffmpeg busca los cambios de escena (select='gt(scene,0.4)') y los silencios (silencedetect) en una
//      sola pasada a baja resolución, y se agrupan en 8 a 15 capítulos parejos: se prefiere cortar donde hay un
//      cambio de escena junto a un silencio (ahí suele terminar una escena de verdad).
//   3. Nombres: con proveedor de IA y subtítulos, la IA le pone un título corto a cada tramo según lo que se dice
//      en él. Si no, «Capítulo 1», «Capítulo 2»…
// Las apps los muestran como marcas en la barra del reproductor y en la lista «Capítulos».
'use strict';

const path = require('path');
const readline = require('readline');
const { spawn, execFile } = require('child_process');
const { JsonStore } = require('./store');
const { TrabajoNocturno, parseCues, plain, pickTrack, lowPriority } = require('./ia-servicios');

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe';
const VERSION = 1;
const MIN_DURACION = 15 * 60; // a un video de menos de 15 min no le hacen falta capítulos

function leerCapitulos(file) {
  return new Promise((resolve) => {
    execFile(FFPROBE, ['-v', 'error', '-show_chapters', '-of', 'json', file], { maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (err, out) => {
      if (err) return resolve([]);
      try { resolve(JSON.parse(out).chapters || []); } catch { resolve([]); }
    });
  });
}

// Capítulos del archivo -> [{ t, titulo }]. Los nombres genéricos («Chapter 01», «00:12:30.000») pasan a «Capítulo N».
function deArchivo(chapters) {
  const list = chapters.map((c) => ({ t: Math.max(0, Number(c.start_time) || 0), titulo: String((c.tags && (c.tags.title || c.tags.TITLE)) || '').trim() }))
    .filter((c) => Number.isFinite(c.t)).sort((a, b) => a.t - b.t);
  return list.map((c, i) => ({ t: Math.round(c.t * 10) / 10,
    titulo: !c.titulo || /^(chapter|cap[ií]tulo|cap|chapitre|kapitel)?\s*\d+$/i.test(c.titulo) || /^\d{1,2}:\d{2}/.test(c.titulo) ? `Capítulo ${i + 1}` : c.titulo }));
}

// Una sola pasada de ffmpeg: cambios de escena (video chiquito, más rápido) y silencios.
function detectar(file, { onChild } = {}) {
  return new Promise((resolve) => {
    const args = ['-hide_banner', '-nostdin', '-v', 'info', '-i', file,
      '-map', '0:v:0', '-vf', "scale=160:-2,select='gt(scene,0.4)',showinfo",
      '-map', '0:a:0?', '-af', 'silencedetect=noise=-35dB:d=1.2', '-f', 'null', '-'];
    const ff = spawn(FFMPEG, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    lowPriority(ff);
    if (onChild) onChild(ff);
    const cortes = []; const silencios = []; let abierto = null; let duracion = 0;
    const rl = readline.createInterface({ input: ff.stderr });
    rl.on('line', (l) => {
      let m = /showinfo.*pts_time:\s*([\d.]+)/.exec(l);
      if (m) { cortes.push(Number(m[1])); return; }
      m = /silence_start:\s*(-?[\d.]+)/.exec(l);
      if (m) { abierto = Math.max(0, Number(m[1])); return; }
      m = /silence_end:\s*([\d.]+)/.exec(l);
      if (m && abierto != null) { silencios.push({ start: abierto, end: Number(m[1]) }); abierto = null; return; }
      m = /Duration:\s*(\d+):(\d+):([\d.]+)/.exec(l);
      if (m && !duracion) duracion = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
    });
    ff.on('error', () => resolve(null));
    ff.on('close', (code) => resolve(code === 0 ? { cortes, silencios, duracion } : null));
  });
}

// Agrupa los cortes en 8 a 15 capítulos parejos. Devuelve los segundos donde empieza cada uno (el primero es 0).
function agrupar({ cortes = [], silencios = [], duracion }) {
  const D = Number(duracion) || 0;
  if (D <= 0) return [0];
  const K = Math.max(8, Math.min(15, Math.round(D / 600)));
  const step = D / K;
  const cand = [];
  for (const c of cortes) {
    const junto = silencios.some((s) => c >= s.start - 2 && c <= s.end + 2);
    cand.push({ t: c, score: junto ? 2 : 1 });
  }
  for (const s of silencios) if (s.end - s.start >= 2) cand.push({ t: s.end, score: 1.5 });
  const starts = [0];
  for (let i = 1; i < K; i++) {
    const ideal = i * step;
    const prev = starts[starts.length - 1];
    let best = null;
    for (const c of cand) {
      const dist = Math.abs(c.t - ideal);
      if (dist > step * 0.4 || c.t - prev < step * 0.5 || c.t > D - 60) continue;
      const v = c.score - dist / (step * 0.4);
      if (!best || v > best.v) best = { t: c.t, v };
    }
    const t = best ? best.t : ideal;
    if (t - prev >= step * 0.5 && t < D - 60) starts.push(Math.round(t * 10) / 10);
  }
  return starts;
}

class Capitulos extends TrabajoNocturno {
  constructor({ dataDir, ia, fondo, meta }) {
    super({ nombre: 'capitulos', titulo: 'Capítulos automáticos', ia, fondo });
    this.store = new JsonStore(path.join(dataDir, 'capitulos.json'));
    this.meta = meta;
    this.ffmpeg = true;
    this.child = null;
    this.minDuracion = MIN_DURACION;
  }

  puede() { return this.ia.on('capitulos') && this.ffmpeg; }

  valid(item) {
    const s = this.store.get(item.id);
    return s && s.v === VERSION && s.size === item.size && s.mtime === item.mtime ? s : null;
  }

  // Capítulos para las apps: [{ t, titulo }] o [].
  de(item) { const s = item && this.valid(item); return s && s.lista ? s.lista : []; }

  pendientes() {
    return [...this.lib.items.values()].filter((it) => it.kind === 'video' && !(it.duration > 0 && it.duration < this.minDuracion) && !this.valid(it))
      .sort((a, b) => (a.category === 'movie' ? 0 : 1) - (b.category === 'movie' ? 0 : 1)).map((it) => it.id);
  }

  guardar(item, data) {
    this.store.set(item.id, { v: VERSION, size: item.size, mtime: item.mtime, at: Date.now(), ...data });
    this.store.saveNow();
  }

  async hacer(id) {
    const item = this.lib.items.get(id);
    if (!item || this.valid(item)) return;
    const propios = deArchivo(await leerCapitulos(item.file));
    if (propios.length >= 2) { this.guardar(item, { src: 'archivo', lista: propios }); return; }
    const d = await detectar(item.file, { onChild: (c) => { this.child = c; } });
    this.child = null;
    if (!d) { this.guardar(item, { src: 'error', lista: [] }); return; }
    const duracion = item.duration || d.duracion;
    if (duracion && duracion < this.minDuracion) { this.guardar(item, { src: 'corto', lista: [] }); return; }
    const starts = agrupar({ ...d, duracion });
    const titulos = await this.nombres(item, starts, duracion).catch((err) => { console.warn(`[capitulos] nombres: ${err.message}`); return null; });
    const lista = starts.map((t, i) => ({ t, titulo: (titulos && titulos[i]) || `Capítulo ${i + 1}` }));
    this.guardar(item, { src: 'auto', ia: !!titulos, lista, cortes: d.cortes.length, silencios: d.silencios.length });
    console.log(`[capitulos] ${item.title}: ${lista.length} capítulos${titulos ? ' con nombre' : ''}`);
  }

  // Un título corto por tramo, desde lo que se dice en sus subtítulos. null si no se puede.
  async nombres(item, starts, duracion) {
    if (!this.ia.iaLista) return null;
    const n = pickTrack(item, 'es');
    if (n < 0) return null;
    const cues = parseCues(this.meta.subtitle(item, n, 0));
    if (cues.length < 20) return null;
    const tramos = starts.map((s, i) => {
      const end = starts[i + 1] ?? duracion;
      const text = cues.filter((c) => c.start >= s && c.start < end).map((c) => plain(c.text)).join(' ');
      return text.length > 600 ? text.slice(Math.floor(text.length / 2) - 300, Math.floor(text.length / 2) + 300) : text;
    });
    const sys = 'Pones títulos cortos (de 2 a 5 palabras, en español) a los capítulos de una película, según lo que se dice en cada parte. ' +
      'Que no revelen giros ni el final. Responde SOLO un JSON: {"titulos": ["…"]} con exactamente un título por parte, en orden.';
    const user = tramos.map((t, i) => `Parte ${i + 1}: ${t || '(sin diálogos)'}`).join('\n');
    const r = await this.ia.chatJson([{ role: 'system', content: sys }, { role: 'user', content: user }], { temperature: 0.3, maxTokens: 400 });
    const arr = Array.isArray(r) ? r : r && r.titulos;
    if (!Array.isArray(arr) || arr.length !== starts.length) return null;
    return arr.map((x) => String(x || '').replace(/^["«]|["»]$/g, '').trim().slice(0, 60));
  }

  stop() { if (this.child) try { this.child.kill(); } catch { /* ya terminó */ } }
}

module.exports = { Capitulos, agrupar, deArchivo, detectar };
