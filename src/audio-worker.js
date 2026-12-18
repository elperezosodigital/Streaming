// Hilo aparte que analiza canciones una por una (ver audio.js). Así las cuentas pesadas no frenan el servidor.
// Por cada canción: ffprobe (formato, bits, kHz, etiquetas de pista) y un ffmpeg que decodifica todo el archivo
// para medir el volumen (EBU R128) y pasar las muestras al analizador (audio-dsp.js).
'use strict';

const { parentPort } = require('worker_threads');
const { spawn, execFile } = require('child_process');
const os = require('os');
const { Analyzer, fakeVerdict, fadeFrom, powerDb } = require('./audio-dsp');

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe';

function lowPriority(child) {
  try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch {}
}

function num(v) { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; }
function total(v) { const m = /\/\s*(\d+)/.exec(String(v || '')); return m ? Number(m[1]) : null; }

function probeAudio(file) {
  return new Promise((resolve) => {
    const child = execFile(FFPROBE, ['-v', 'error', '-select_streams', 'a:0',
      '-show_entries', 'stream=codec_name,sample_rate,channels,bits_per_raw_sample,bits_per_sample,sample_fmt,bit_rate,duration:format=duration,bit_rate:format_tags:stream_tags',
      '-of', 'json', file], { maxBuffer: 4 * 1024 * 1024, timeout: 60000 }, (err, stdout) => {
      if (err) return resolve({ error: 'ffprobe no pudo leer el archivo' });
      try {
        const data = JSON.parse(stdout);
        const s = (data.streams || [])[0];
        if (!s) return resolve({ error: 'El archivo no tiene audio' });
        const tags = {};
        for (const src of [s.tags || {}, (data.format && data.format.tags) || {}]) for (const [k, v] of Object.entries(src)) tags[k.toLowerCase()] = v;
        const fmt = s.sample_fmt || '';
        const bits = num(s.bits_per_raw_sample) || num(s.bits_per_sample) || (/^s16/.test(fmt) ? 16 : /^s32/.test(fmt) ? 24 : null);
        resolve({
          codec: s.codec_name || null,
          sampleRate: num(s.sample_rate),
          channels: num(s.channels),
          bits: ['mp3', 'aac', 'vorbis', 'opus', 'eac3', 'ac3', 'wmav2'].includes(s.codec_name) ? null : bits,
          bitrate: num(s.bit_rate) || num(data.format && data.format.bit_rate),
          headerSeconds: num(s.duration) || num(data.format && data.format.duration),
          trackTotal: num(tags.tracktotal) || num(tags.totaltracks) || total(tags.track),
          discTotal: num(tags.disctotal) || num(tags.totaldiscs) || total(tags.disc),
        });
      } catch { resolve({ error: 'ffprobe dio una respuesta rara' }); }
    });
    lowPriority(child);
  });
}

// Resumen del volumen al final del registro de ebur128.
function parseLoudness(text) {
  const i = text.lastIndexOf('Summary:');
  if (i < 0) return {};
  const s = text.slice(i);
  const get = (re) => { const m = re.exec(s); return m ? Number(m[1]) : null; };
  const lufs = get(/I:\s*(-?[\d.]+|-inf)\s*LUFS/);
  return { lufs: Number.isFinite(lufs) ? lufs : null, lra: get(/LRA:\s*(-?[\d.]+)\s*LU\b/), samplePeakDb: get(/Peak:\s*(-?[\d.]+)\s*dBFS/) };
}

async function analyze(file) {
  const info = await probeAudio(file);
  if (info.error) return { error: info.error, damaged: true, problems: [info.error] };
  const rate = info.sampleRate > 96000 ? 96000 : info.sampleRate || 44100;
  const analyzer = new Analyzer(rate);
  const graph = `[0:a:0]asplit=2[a][b];[a]ebur128=peak=sample:framelog=verbose,anullsink;` +
    `[b]aresample=${rate},aformat=sample_fmts=flt:channel_layouts=mono[o]`;
  const args = ['-hide_banner', '-nostats', '-loglevel', 'level+info', '-i', file, '-filter_complex', graph, '-map', '[o]', '-f', 'f32le', 'pipe:1'];
  const result = await new Promise((resolve) => {
    const child = spawn(FFMPEG, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    lowPriority(child);
    let rest = Buffer.alloc(0);
    child.stdout.on('data', (chunk) => {
      let data = rest.length ? Buffer.concat([rest, chunk]) : chunk;
      const usable = data.length - (data.length % 4);
      rest = Buffer.from(data.subarray(usable));
      if (!usable) return;
      // Copia alineada para poder verla como Float32Array.
      const copy = new Float32Array(usable / 4);
      Buffer.from(copy.buffer).set(data.subarray(0, usable));
      analyzer.push(copy);
    });
    let tail = '';
    let pending = '';
    const errors = [];
    child.stderr.on('data', (chunk) => {
      const text = pending + chunk.toString('utf8');
      const lines = text.split(/\r?\n/);
      pending = lines.pop();
      for (const line of lines) {
        // Errores al decodificar (no los del medidor de volumen).
        if (/\[error\]/.test(line) && !/ebur128|Parsed_/.test(line)) {
          if (errors.length < 200) errors.push(line.replace(/^\[[^\]]*@\s*[^\]]*\]\s*/, '').replace(/\[error\]\s*/, '').trim());
        }
      }
      tail = (tail + chunk.toString('utf8')).slice(-8000);
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), 15 * 60 * 1000);
    child.on('error', () => { clearTimeout(timer); resolve({ error: 'No se pudo abrir ffmpeg' }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, errors, loud: parseLoudness(tail + pending) });
    });
  });
  if (result.error) return { error: result.error };

  const dsp = analyzer.finish();
  const out = { ...info, ...dsp, ...result.loud, decodeErrors: result.errors.length, errorSamples: [...new Set(result.errors)].slice(0, 3) };
  const fake = fakeVerdict({ codec: info.codec, sampleRate: info.sampleRate, cutoffHz: dsp.cutoffHz, steep: dsp.steep });
  if (fake) { out.fake = fake.verdict; out.fakeWhy = fake.why; }

  // ¿Dañado? Errores al decodificar, cortado antes de lo que dice el archivo, silencios o todo en silencio.
  const problems = [];
  if (result.code !== 0 && !dsp.decodedSeconds) problems.push('No se pudo decodificar');
  if (out.decodeErrors) problems.push(`${out.decodeErrors} error${out.decodeErrors === 1 ? '' : 'es'} al decodificar${out.errorSamples[0] ? ` (${out.errorSamples[0]})` : ''}`);
  if (info.headerSeconds && dsp.decodedSeconds != null) {
    const missing = info.headerSeconds - dsp.decodedSeconds;
    if (missing > 2 && missing / info.headerSeconds > 0.02) {
      problems.push(`Cortada: el archivo dice ${fmt(info.headerSeconds)} pero solo suena ${fmt(dsp.decodedSeconds)}`);
    }
  }
  if (dsp.silent && dsp.decodedSeconds > 0) problems.push('Todo es silencio');
  for (const g of dsp.gaps || []) problems.push(`Silencio de ${g.seconds} s en ${fmt(g.at)}`);
  out.problems = problems;
  out.damaged = problems.some((p) => !p.startsWith('Silencio de'));
  return out;
}

function fmt(s) {
  s = Math.round(s);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// Solo el final de la canción (últimos 45 s, mono a 8 kHz): para las ya analizadas antes de que existiera
// la mezcla tipo DJ. Es rápido: no decodifica la canción entera.
const TAIL = 45;
function fadeOnly(file, seconds) {
  return new Promise((resolve) => {
    const from = seconds && seconds > TAIL ? seconds - TAIL : 0;
    const args = ['-hide_banner', '-nostats', '-loglevel', 'error', ...(from ? ['-ss', String(from)] : []), '-i', file,
      '-vn', '-ac', '1', '-ar', '8000', '-f', 'f32le', 'pipe:1'];
    const child = spawn(FFMPEG, args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    lowPriority(child);
    const levels = [];
    let sum = 0; let n = 0;
    let rest = Buffer.alloc(0);
    child.stdout.on('data', (chunk) => {
      const data = rest.length ? Buffer.concat([rest, chunk]) : chunk;
      const usable = data.length - (data.length % 4);
      for (let i = 0; i < usable; i += 4) {
        const x = data.readFloatLE(i);
        sum += x * x;
        if (++n === 8000) { levels.push(powerDb(sum / n)); sum = 0; n = 0; }
      }
      rest = Buffer.from(data.subarray(usable));
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), 120000);
    child.on('error', () => { clearTimeout(timer); resolve({ fadeAt: null }); });
    child.on('close', () => { clearTimeout(timer); resolve({ fadeAt: fadeFrom(levels, { offset: from }) }); });
  });
}

parentPort.on('message', async ({ job, file, mode, seconds }) => {
  let result;
  try { result = mode === 'fade' ? await fadeOnly(file, seconds) : await analyze(file); } catch (err) { result = { error: err.message }; }
  parentPort.postMessage({ job, result });
});
