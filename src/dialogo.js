// Identificar una película o serie por lo que se dice: el teléfono graba unos segundos del diálogo,
// whisper.cpp lo pasa a texto aquí en el server (sin mandar el audio a ningún lado) y la frase se busca
// en Wikiquote (español e inglés), que guarda frases famosas de películas y series. Los títulos que salen
// se buscan en TMDB. Es una AYUDA: solo acierta con frases conocidas y dichas con claridad.
//
// Necesita (se ve en Bibliotecas → Identificar por audio):
//   - whisper-cli de whisper.cpp: WHISPER_PATH, data/bin/whisper/whisper-cli(.exe) o el PATH;
//   - un modelo ggml: WHISPER_MODEL o data/models/ggml-{small,base,tiny}.bin (small acierta más, base es más rápido).
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const WIKIQUOTE = (process.env.WIKIQUOTE_URLS || 'https://es.wikiquote.org,https://en.wikiquote.org').split(',').map((s) => s.trim()).filter(Boolean);
const USER_AGENT = 'TicoVibes/0.4 (servidor personal de streaming)';

function run(cmd, args, timeout) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) =>
      resolve({ ok: !err, out: String(stdout || ''), err: String(stderr || (err && err.message) || '') }));
  });
}

// Texto que devuelve whisper: sin marcas de tiempo, sin "[Música]" ni "(aplausos)".
function cleanTranscript(s) {
  return String(s || '').replace(/\[[^\]]*\]|\([^)]*\)|♪/g, ' ').replace(/\s+/g, ' ').trim();
}

// Para buscar: las palabras más largas y raras primero dicen más que "que", "the", "de".
const STOP = new Set('a al and are as at be but by de del el en es esa ese eso esta este esto for from ha he i in is it la las lo los me mi my no not of on or por que se si su the this to tu un una was we y yo you'.split(' '));
function queryFrom(text, max = 12) {
  const words = text.normalize('NFC').replace(/[^\p{L}\p{N}' ]+/gu, ' ').split(/\s+/).filter(Boolean);
  return words.slice(0, 40).filter((w) => !STOP.has(w.toLowerCase())).slice(0, max).join(' ');
}

// En Wikiquote también hay páginas de personas y de temas: solo sirven las que parecen obra.
const NOT_WORK = /^(categor[ií]a|category|usuario|user|wikiquote|anexo|portal|ayuda|help|template|plantilla)\s*:/i;

class Dialogo {
  constructor({ dataDir, identify, online }) {
    this.dataDir = dataDir;
    this.identify = identify;
    this.online = online;
    this.tool = undefined;
    this.model = undefined;
    this.busy = Promise.resolve();
  }

  // Si todavía no está listo, vuelve a buscar (como mucho una vez por minuto): así, al instalar Whisper,
  // las apps ven el botón sin reiniciar el server.
  async ensure() {
    if (this.tool === undefined || (!this.status().ready && Date.now() - (this.checkedAt || 0) > 60000)) await this.detect();
    return this.status();
  }

  async detect() {
    this.checkedAt = Date.now();
    const exe = process.platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli';
    const bins = [process.env.WHISPER_PATH, path.join(this.dataDir, 'bin', 'whisper', exe), path.join(this.dataDir, 'bin', exe), exe].filter(Boolean);
    this.tool = null;
    for (const b of bins) {
      if (b !== exe && !fs.existsSync(b)) continue;
      const r = await run(b, ['--help'], 10000);
      if (r.ok || /usage/i.test(r.out + r.err)) { this.tool = b; break; }
    }
    const models = [process.env.WHISPER_MODEL, ...['small', 'base', 'tiny', 'medium'].flatMap((m) =>
      [path.join(this.dataDir, 'models', `ggml-${m}.bin`), path.join(this.dataDir, 'models', `ggml-${m}-q5_1.bin`)])].filter(Boolean);
    this.model = models.find((m) => fs.existsSync(m)) || null;
    return this.status();
  }

  status() {
    return { ready: !!(this.tool && this.model), tool: !!this.tool, model: this.model ? path.basename(this.model) : null };
  }

  async transcribe(file) {
    await this.ensure();
    if (!this.tool || !this.model) throw Object.assign(new Error('Falta instalar Whisper en el server (ver docs/identificar-audio.md)'), { status: 409 });
    const wav = path.join(os.tmpdir(), `tv-dialogo-${crypto.randomBytes(6).toString('hex')}.wav`);
    try {
      // whisper.cpp quiere WAV 16 kHz mono.
      const conv = await run(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-i', file, '-t', '30', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav], 60000);
      if (!conv.ok) throw new Error('No se pudo leer la grabación');
      const threads = String(Math.max(1, Math.min(8, os.cpus().length - 1)));
      const r = await run(this.tool, ['-m', this.model, '-f', wav, '-l', 'auto', '-nt', '-np', '-t', threads], 180000);
      if (!r.ok) throw new Error('Whisper no pudo pasar el audio a texto');
      return cleanTranscript(r.out);
    } finally { fs.rm(wav, { force: true }, () => {}); }
  }

  // Busca la frase en Wikiquote y devuelve títulos de obras (los primeros son los mejores).
  async quoteTitles(text) {
    // Primero con muchas palabras (más exacto); si no sale nada, con menos (por si Whisper se equivocó en alguna).
    for (const max of [10, 6]) {
      const q = queryFrom(text, max);
      if (q.split(' ').length < 3) return [];
      const titles = await this.searchQuotes(q);
      if (titles.length) return titles;
    }
    return [];
  }

  async searchQuotes(q) {
    const titles = [];
    for (const base of WIKIQUOTE) {
      const url = new URL(base.replace(/\/+$/, '') + '/w/api.php');
      for (const [k, v] of Object.entries({ action: 'query', list: 'search', srsearch: q, srlimit: '8', format: 'json', srwhat: 'text' })) url.searchParams.set(k, v);
      try {
        const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(10000) });
        if (!res.ok) continue;
        const data = await res.json();
        for (const h of (data.query && data.query.search) || []) {
          if (!NOT_WORK.test(h.title)) titles.push(h.title.replace(/\s*\((pel[ií]cula|film|serie|series|tv series|serie de televisi[oó]n|\d{4}[^)]*)\)\s*$/i, '').trim());
        }
      } catch { /* sin Wikiquote: se sigue con el otro idioma */ }
    }
    return [...new Set(titles)].slice(0, 6);
  }

  // Todo junto: audio → texto → frases → TMDB. type: 'pelicula' | 'serie' | 'video' (las dos).
  identifyFile(file, type = 'video', { withLibrary = true } = {}) {
    const job = this.busy.then(async () => {
      const text = await this.transcribe(file);
      if (!text) return { text: '', results: [], note: 'No se entendió nada. Acerca el teléfono a la tele y prueba con una parte donde hablen claro.' };
      const titles = await this.quoteTitles(text);
      const types = type === 'pelicula' || type === 'serie' ? [type] : ['pelicula', 'serie'];
      const results = [];
      for (const t of titles) {
        for (const ty of types) {
          const found = await this.identify.video(ty, t).catch(() => []);
          const best = found[0];
          if (best && !results.some((r) => r.extId === best.extId)) {
            best.fromQuote = t;
            best.have = withLibrary ? require('./identify').inLibrary(this.identify.library, ty, best) : false;
            results.push(best);
          }
        }
        if (results.length >= 6) break;
      }
      return { text, results, note: results.length ? null : 'Entendí la frase, pero no la encontré entre las frases famosas. Prueba con otra parte o búscala escribiendo el nombre.' };
    });
    this.busy = job.catch(() => {}); // una a la vez: whisper usa todo el procesador
    return job;
  }
}

module.exports = { Dialogo, cleanTranscript, queryFrom };
