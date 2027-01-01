// Todo lo que usa ffmpeg: conversión al vuelo, lectura de etiquetas y miniaturas.
'use strict';

const { spawn, execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe';

function hasFfmpeg() {
  return new Promise((resolve) => {
    execFile(FFMPEG, ['-version'], (err) => resolve(!err));
  });
}

// Los ffprobe y las conversiones en vivo tienen límites independientes.
const { limiter } = require('./work-limit');
const { profile, budget } = require('./resource-profile');
const limit = limiter(profile.probes);
const workStatus = () => ({ profile, probes: limit.status(), ...budget.status() });
const probeCache = new Map();
const pendingProbes = new Map();
const MAX_PROBE_CACHE = 4096;

function firstNumber(v) {
  const n = parseInt(String(v || ''), 10); // "3/12" -> 3
  return Number.isFinite(n) ? n : null;
}

// Duración, códecs y etiquetas (artista, álbum, pista...). En caché por archivo.
function isAtmos(stream) {
  return !!(stream && /atmos/i.test(stream.profile || '') && ['eac3', 'truehd'].includes(stream.codec_name));
}

// «2003-05-12», «2003-05-12T00:00:00Z» o «2003/05/12» -> «2003-05-12». Solo el año -> null.
function fullDate(v) {
  const m = /^(\d{4})[-/.](\d{2})[-/.](\d{2})/.exec(String(v || '').trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return y > 1800 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31 ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

// Lo que importa de una pista de audio o subtítulos para elegir idioma.
function trackInfo(s, n) {
  const t = s.tags || {};
  const tag = (k) => t[k] || t[k.toUpperCase()] || null;
  const d = s.disposition || {};
  return { n, lang: tag('language') && tag('language') !== 'und' ? tag('language') : null, title: tag('title'),
    codec: s.codec_name || null, channels: s.channels || null, default: !!d.default, forced: !!d.forced,
    atmos: s.codec_type === 'audio' ? isAtmos(s) : undefined };
}

const PROBE_BASIC = 'format=duration:format_tags:stream=codec_type,codec_name,profile,channels,width,height,color_transfer,pix_fmt:stream_tags:stream_disposition=default,forced';
// Además los capítulos (nombres al adelantar) y si es Dolby Vision. Si el ffprobe del server es muy viejo y no
// entiende esto, se vuelve a preguntar solo lo básico.
const PROBE_FULL = `${PROBE_BASIC}:stream_side_data=side_data_type:chapter=start_time,end_time:chapter_tags=title`;
let probeFullOk = true;

// Capítulos con nombre de verdad. Los que solo dicen «Chapter 3», «Capítulo 03» o una hora no sirven.
function chaptersOf(data) {
  const list = (data.chapters || []).map((c) => ({ start: Math.max(0, Number(c.start_time) || 0),
    title: String(((c.tags || {}).title || (c.tags || {}).TITLE || '')).trim().slice(0, 80) }));
  const named = list.filter((c) => c.title && !/^(chapter|cap[ií]tulo|chapitre|kapitel|cap\.?|ch\.?)?\s*\d+$/i.test(c.title)
    && !/^\d{1,2}:\d{2}(:\d{2})?([.,]\d+)?$/.test(c.title));
  return named.length >= 2 ? list.filter((c) => c.title).map((c) => ({ start: Math.round(c.start * 10) / 10, title: c.title })) : [];
}

// background: el análisis de la biblioteca. Hace fila y usa prioridad baja; lo que alguien espera (reproducir,
// ver una ficha) pasa primero aunque ese mismo archivo ya esté en la fila del análisis.
async function probe(file, { background = false } = {}) {
  let st;
  try { st = await fs.promises.stat(file); } catch { return null; }
  const key = JSON.stringify([file, st.size, st.mtimeMs, st.ctimeMs]);
  const cached = probeCache.get(key);
  if (cached) { probeCache.delete(key); probeCache.set(key, cached); return cached; }
  const waiting = pendingProbes.get(key);
  if (waiting && (background || !waiting.background)) return waiting.job;
  const job = limit(() => probeCache.get(key) || probeRun(file, probeFullOk ? PROBE_FULL : PROBE_BASIC, background), !background)
    .then(info => {
      if (info) {
        probeCache.set(key, info);
        while (probeCache.size > MAX_PROBE_CACHE) probeCache.delete(probeCache.keys().next().value);
      }
      return info;
    }).finally(() => { if (pendingProbes.get(key)?.job === job) pendingProbes.delete(key); });
  pendingProbes.set(key, { job, background });
  return job;
}

function probeRun(file, entries, background = false) {
  return new Promise((resolve) => {
    const child = execFile(FFPROBE, [
      '-v', 'error',
      '-show_entries', entries,
      '-of', 'json', file,
    ], { maxBuffer: 4 * 1024 * 1024, timeout: 45000 }, (err, stdout, stderr) => {
      if (err && entries === PROBE_FULL && /show_entries|section|No match|Invalid/i.test(String(stderr || ''))) {
        probeFullOk = false;
        return resolve(probeRun(file, PROBE_BASIC, background));
      }
      if (err) return resolve(null);
      try {
        const data = JSON.parse(stdout);
        const streams = data.streams || [];
        // Las etiquetas pueden venir en el formato o en el stream (ogg/opus), con mayúsculas o no.
        const tags = {};
        for (const src of [...streams.map((s) => s.tags || {}), (data.format && data.format.tags) || {}]) {
          for (const [k, v] of Object.entries(src)) tags[k.toLowerCase()] = v;
        }
        const audio = streams.find((s) => s.codec_type === 'audio');
        // En mp3/flac la carátula incrustada aparece como un stream de "video".
        const video = streams.find((s) => s.codec_type === 'video' && !['mjpeg', 'png'].includes(s.codec_name));
        const info = {
          duration: Number(data.format && data.format.duration) || null,
          video: video ? video.codec_name : null,
          pixFmt: video ? video.pix_fmt || null : null,
          width: video ? video.width || null : null,
          height: video ? video.height || null : null,
          // HDR10 / HLG: al convertir hay que pasarlo a colores normales (SDR) o se ve lavado.
          hdr: video ? ['smpte2084', 'arib-std-b67'].includes(video.color_transfer) : false,
          audio: audio ? audio.codec_name : null,
          audioProfile: audio && audio.profile && audio.profile !== 'unknown' ? audio.profile : null,
          channels: audio ? audio.channels || null : null,
          // Dolby Atmos: ffprobe (6.1 o más nuevo) lo dice en el perfil del audio:
          // "Dolby Digital Plus + Dolby Atmos" (E-AC-3 JOC, m4a/mp4) o "Dolby TrueHD + Dolby Atmos" (mkv).
          atmos: isAtmos(audio),
          hasEmbeddedArt: streams.some((s) => s.codec_type === 'video' && ['mjpeg', 'png'].includes(s.codec_name)),
          // Dolby Vision: el video trae su «DOVI configuration record».
          dovi: !!(video && (video.side_data_list || []).some((d) => /dovi|dolby vision/i.test(d.side_data_type || ''))),
          chapters: video ? chaptersOf(data) : [],
          // Pistas de audio y de subtítulos de los videos (idiomas): «0:a:N» y «0:s:N» en ffmpeg.
          audioTracks: video ? streams.filter((s) => s.codec_type === 'audio').map((s, n) => trackInfo(s, n)) : [],
          subStreams: video ? streams.filter((s) => s.codec_type === 'subtitle').map((s, n) => trackInfo(s, n)) : [],
          tags: {
            title: tags.title || null,
            artist: tags.artist || tags.album_artist || null,
            albumArtist: tags.album_artist || null,
            album: tags.album || null,
            track: firstNumber(tags.track),
            disc: firstNumber(tags.disc),
            year: firstNumber(tags.date || tags.year),
            // Fecha completa de salida (2003-05-12), si la etiqueta la trae: para «Un día como hoy».
            released: fullDate(tags.originaldate || tags.original_date || tags.releasedate || tags.date || tags.tdor || tags.tdrl),
            genre: tags.genre || null,
          },
        };
        resolve(info);
      } catch {
        resolve(null);
      }
    });
    if (background && child.pid) try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* sigue normal */ }
  });
}

// Guarda una imagen JPG: la carátula incrustada (audio) o un fotograma (video).
function extractImage(file, outFile, { seekSeconds = null, width = 480 } = {}) {
  const args = ['-hide_banner', '-loglevel', 'error', '-y'];
  if (seekSeconds != null) args.push('-ss', String(seekSeconds));
  args.push('-i', file, '-map', '0:v:0', '-frames:v', '1', '-vf', `scale=${width}:-2`, '-q:v', '4', outFile);
  return limit(() => new Promise((resolve) => {
    execFile(FFMPEG, args, (err) => resolve(!err));
  }), true); // una app está esperando la carátula: no hace fila detrás del análisis de miles de archivos
}

// ---------- Calidades ----------
// Ancho máximo y tasa de bits de cada calidad. "original" no reduce nada.
const QUALITIES = {
  '2160': { width: 3840, bitrate: 20000 },
  '1080': { width: 1920, bitrate: 8000 },
  '720': { width: 1280, bitrate: 4000 },
  '480': { width: 854, bitrate: 1500 },
};

// ---------- Tarjeta gráfica ----------
// Probamos cada codificador por hardware con un video diminuto; el primero que funcione se usa.
const HW_ENCODERS = [
  { name: 'h264_nvenc', label: 'NVIDIA (NVENC)' },
  { name: 'h264_qsv', label: 'Intel (Quick Sync)' },
  { name: 'h264_amf', label: 'AMD (AMF)' },
  { name: 'h264_videotoolbox', label: 'Apple (VideoToolbox)' },
];
// decoder: con qué se decodifica en la GPU ('d3d11va', 'dxva2', 'cuda'…) o null = con el procesador.
const caps = { encoder: 'libx264', encoderLabel: 'Procesador (libx264)', hwaccel: false, decoder: null, tonemap: false, qsvFull: false,
  qsvTonemap: false, qsvInit: null, qsvErrors: [] };

// Formas de decodificar en la GPU, de la mejor a la peor, según el sistema. En Windows va primero
// D3D11: TicoVibes corre como SYSTEM, sin escritorio, y ahí DXVA2 (Direct3D 9) suele fallar con
// "Failed to create Direct3D device" (pasa sobre todo en PCs sin monitor), mientras D3D11 sí funciona.
function decoderCandidates(encoder, platform = process.platform) {
  if (platform === 'win32') return encoder === 'h264_nvenc' ? ['cuda', 'd3d11va', 'dxva2'] : ['d3d11va', 'dxva2'];
  if (platform === 'darwin') return ['videotoolbox'];
  return encoder === 'h264_nvenc' ? ['cuda', 'vaapi'] : ['vaapi', 'cuda'];
}

function run(args) {
  return new Promise((resolve) => execFile(FFMPEG, args, { timeout: 15000 }, (err, stdout) => resolve(err ? null : stdout)));
}

// Como run, pero devuelve también el error de ffmpeg (la última línea), para anotarlo.
function runErr(args) {
  return new Promise((resolve) => execFile(FFMPEG, args, { timeout: 15000, windowsHide: true }, (err, stdout, stderr) => {
    const lines = String(stderr || (err && err.message) || '').trim().split(/\r?\n/).filter(Boolean);
    resolve({ ok: !err, err: err ? (lines.slice(-2).join(' | ') || 'falló').slice(0, 300) : null });
  }));
}

// Formas de abrir la GPU de Intel para Quick Sync, de la que más suele servir a la que menos (como SYSTEM en
// Windows, D3D11 primero). Cada una deja un dispositivo Quick Sync llamado "hw".
function qsvInitCandidates(decoder, platform = process.platform) {
  if (platform !== 'win32') return [['-init_hw_device', 'qsv=hw']];
  const list = [
    ['-init_hw_device', 'd3d11va=dx', '-init_hw_device', 'qsv=hw@dx'],
    ['-init_hw_device', 'qsv=hw,child_device_type=d3d11va'],
    ['-init_hw_device', 'qsv=hw'],
  ];
  if (decoder !== 'd3d11va') list.push(['-init_hw_device', 'qsv=hw,child_device_type=dxva2']);
  return list;
}

// pref: "auto" (por defecto), "none" o un codificador concreto como "h264_nvenc".
async function detectCapabilities(pref = 'auto') {
  Object.assign(caps, { encoder: 'libx264', encoderLabel: 'Procesador (libx264)', hwaccel: false, decoder: null, tonemap: false, qsvFull: false, qsvTonemap: false, qsvInit: null, qsvErrors: [] });
  const filters = (await run(['-hide_banner', '-filters'])) || '';
  caps.tonemap = /\bzscale\b/.test(filters) && /\btonemap\b/.test(filters);
  if (pref === 'none') return caps;
  const candidates = pref === 'auto' ? (profile.preferQsv ? [...HW_ENCODERS].sort((a, b) => Number(b.name === 'h264_qsv') - Number(a.name === 'h264_qsv')) : HW_ENCODERS) : HW_ENCODERS.filter((e) => e.name === pref);
  for (const enc of candidates) {
    const ok = await run(['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=black:s=1280x720:d=0.5',
      '-frames:v', '5', '-vf', 'format=nv12', '-c:v', enc.name, ...(enc.name === 'h264_videotoolbox' ? ['-allow_sw', '0'] : []), '-f', 'null', '-']);
    if (ok !== null) {
      caps.encoder = enc.name;
      caps.encoderLabel = enc.label;
      caps.hwaccel = true;
      break;
    }
  }
  // Decodificar en la GPU: se prueba de verdad cada forma (crear el dispositivo) en vez de "-hwaccel auto",
  // que en Windows prueba DXVA2 primero y llena el registro de errores cuando no se puede.
  if (caps.hwaccel) {
    for (const dev of decoderCandidates(caps.encoder)) {
      const ok = await run(['-hide_banner', '-loglevel', 'error', '-init_hw_device', `${dev}=gpu`, '-f', 'lavfi',
        '-i', 'color=black:s=64x64:d=0.1', '-frames:v', '1', '-f', 'null', '-']);
      if (ok !== null) { caps.decoder = dev; break; }
    }
  }
  caps.qsvErrors = [];
  if (caps.encoder === 'h264_qsv') {
    // Quick Sync de punta a punta: decodificar, achicar y pasar HDR a SDR en la GPU de Intel, sin que los
    // cuadros 4K pasen por el procesador. Se prueba con un video sintético; si falla, se sigue como antes.
    // Hay varias formas de abrir la GPU para Quick Sync: TicoVibes corre como SYSTEM (sin escritorio) y ahí
    // la que usa Direct3D 9 suele fallar, así que se prueba primero con Direct3D 11. Se usa la primera que sirva
    // y, si ninguna sirve, se anota en el registro por qué (para poder arreglarlo).
    for (const init of qsvInitCandidates(caps.decoder)) {
      const qsvTest = (vpp) => runErr(['-hide_banner', '-loglevel', 'error', ...init, '-filter_hw_device', 'hw',
        '-f', 'lavfi', '-i', 'testsrc2=s=1920x1080:d=0.5', '-frames:v', '5', '-vf',
        `format=p010le,setparams=color_primaries=bt2020:color_trc=smpte2084:colorspace=bt2020nc,hwupload=extra_hw_frames=16,${vpp}`,
        '-c:v', 'h264_qsv', '-f', 'null', '-']);
      const full = await qsvTest('vpp_qsv=w=1280:format=nv12');
      if (!full.ok) { caps.qsvErrors.push(`${init.join(' ')}: ${full.err}`); continue; }
      caps.qsvFull = true;
      caps.qsvInit = init;
      const tm = await qsvTest('vpp_qsv=w=1280:format=nv12:tonemap=1');
      caps.qsvTonemap = tm.ok;
      if (!tm.ok) caps.qsvErrors.push(`HDR en la GPU (${init.join(' ')}): ${tm.err}`);
      break;
    }
  }
  return caps;
}

function encoderArgs(kbps, encoder = caps.encoder, crf = '21', lowLatency = true) {
  const rate = ['-b:v', `${kbps}k`, '-maxrate', `${Math.round(kbps * 1.5)}k`, '-bufsize', `${kbps * 2}k`];
  switch (encoder) {
    case 'h264_nvenc': return ['-c:v', 'h264_nvenc', '-preset', 'p4', ...(lowLatency ? ['-tune', 'll'] : []), ...rate];
    case 'h264_qsv': return ['-c:v', 'h264_qsv', '-preset', 'veryfast', ...rate];
    case 'h264_amf': return ['-c:v', 'h264_amf', '-quality', 'speed', ...rate];
    case 'h264_videotoolbox': return ['-c:v', 'h264_videotoolbox', '-realtime', '1', ...rate];
    default: return ['-c:v', 'libx264', ...(profile.softwareThreads ? ['-threads:v', String(profile.softwareThreads)] : []), '-preset', 'veryfast', '-crf', crf,
      '-maxrate', `${Math.round(kbps * 1.5)}k`, '-bufsize', `${kbps * 2}k`];
  }
}

// Códecs que Quick Sync decodifica en la GPU.
const QSV_DECODE = new Set(['h264', 'hevc', 'av1', 'vp9', 'mpeg2video', 'vc1']);

// ¿Este video puede ir entero por Quick Sync (decodificar, achicar, HDR->SDR y codificar en la GPU)?
// En UHD 630 no forzamos el decodificador para formatos que esa generación no maneja.
// Se conserva la posibilidad de codificar H.264 con Quick Sync tras decodificar por CPU.
function gpuDecodeAllowed(info, compact = profile.preferQsv) {
  if (!compact) return true;
  if (info.video === 'av1') return false;
  if (info.video === 'hevc' && info.pixFmt && /(?:422|444|12|14|16)/.test(info.pixFmt)) return false;
  return true;
}
function canQsv(info) {
  if (!caps.qsvFull || !gpuDecodeAllowed(info)) return false;
  if (info.video && !QSV_DECODE.has(info.video)) return false;
  return !info.hdr || caps.qsvTonemap;
}

// Cómo abrir la GPU y decodificar en ella con Quick Sync (con la forma que sirvió al arrancar).
function qsvInputArgs() {
  return caps.qsvInit ? [...caps.qsvInit, '-hwaccel', 'qsv', '-hwaccel_device', 'hw', '-hwaccel_output_format', 'qsv']
    : ['-hwaccel', 'qsv', '-hwaccel_output_format', 'qsv'];
}

// Arma los argumentos de ffmpeg. quality: "original" o una clave de QUALITIES.
// audioTrack: qué pista de audio (0 = la primera); sirve para elegir el idioma.
// Realce de diálogos y volumen parejo (opción del reproductor, ?voz=1): sube la voz y empareja el volumen
// para que no haya que subirle en las conversaciones y bajarle en las explosiones.
//  - 5.1 o más: la voz va casi siempre sola en el canal del centro (c2): se baja a estéreo dándole más peso.
//  - estéreo: dialoguenhance saca el centro de la mezcla y lo realza.
//  - después dynaudnorm empareja el volumen poco a poco (sirve en vivo, sin leer el archivo entero como loudnorm)
//    y alimiter evita que algo reviente.
function voiceFilter(channels) {
  const ch = Number(channels) || 2;
  const first = ch >= 6 ? 'pan=stereo|c0=0.6*c0+1.5*c2+0.45*c4|c1=0.6*c1+1.5*c2+0.45*c5'
    : ch === 2 ? 'dialoguenhance=original=0.8:enhance=2:voice=14,aformat=channel_layouts=stereo'
      : 'aformat=channel_layouts=stereo';
  return `${first},dynaudnorm=f=300:g=15:p=0.9:m=8,alimiter=limit=0.95`;
}
function voiceChannels(info, audioTrack = 0) {
  const a = audioIndex(info, audioTrack);
  const t = info && Array.isArray(info.audioTracks) ? info.audioTracks[a] : null;
  return (t && t.channels) || (info && info.channels) || 2;
}

function buildArgs(file, info, startSeconds, quality, audioTrack = 0, voz = false, software = false) {
  const encoder = software ? 'libx264' : caps.encoder;
  const q = QUALITIES[quality] || null;
  const needsScale = q && info.width && info.width > q.width;
  const copyVideo = info.video === 'h264' && !needsScale && !(q && info.hdr);
  const a = audioIndex(info, audioTrack);
  const codec = a ? info.audioTracks[a].codec : info.audio;
  const copyAudio = !voz && (codec === 'aac' || codec === 'mp3');

  const qsv = !software && !copyVideo && canQsv(info);
  const args = ['-hide_banner', '-loglevel', 'error'];
  // Decodificar en la GPU alivia mucho el 4K HEVC; si falla, ffmpeg sigue con el procesador.
  // Con Quick Sync de punta a punta, además se achica y se pasa HDR a SDR en la GPU.
  if (qsv) args.push(...qsvInputArgs());
  else if (!software && !copyVideo && caps.decoder && gpuDecodeAllowed(info)) args.push('-hwaccel', caps.decoder);
  if (startSeconds > 0) args.push('-ss', String(startSeconds));
  args.push('-i', file, '-map', '0:v:0', '-map', `0:a:${a}?`);

  if (copyVideo) {
    args.push('-c:v', 'copy');
  } else if (qsv) {
    const w = needsScale ? q.width : info.width;
    const kbps = q ? q.bitrate : (info.width >= 3000 ? 20000 : info.width >= 1600 ? 8000 : 4000);
    args.push('-vf', `vpp_qsv=${w ? `w=${w}:` : ''}format=nv12${info.hdr ? ':tonemap=1' : ''}`, ...encoderArgs(kbps, encoder), '-g', '48');
  } else {
    const filters = [];
    // Primero se achica y después se pasan los colores HDR a normales: el tonemap trabaja con
    // números decimales por píxel, y en 1080p son 4 veces menos píxeles que en 4K.
    if (needsScale) filters.push(`scale=${q.width}:-2`);
    if (info.hdr && caps.tonemap) {
      filters.push('zscale=t=linear:npl=100', 'format=gbrpf32le', 'zscale=p=bt709',
        'tonemap=tonemap=hable:desat=0', 'zscale=t=bt709:m=bt709:r=tv');
    }
    filters.push(encoder === 'libx264' ? 'format=yuv420p' : 'format=nv12');
    // Sin calidad elegida (archivo mkv/avi en "original"): una tasa acorde al tamaño.
    const kbps = q ? q.bitrate : (info.width >= 3000 ? 20000 : info.width >= 1600 ? 8000 : 4000);
    args.push('-vf', filters.join(','), ...encoderArgs(kbps, encoder), '-g', '48');
  }
  if (voz) args.push('-af', voiceFilter(voiceChannels(info, audioTrack)));
  args.push(...(copyAudio ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k', '-ac', '2']));
  args.push('-sn', '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4', 'pipe:1');
  return args;
}

// Envía el video como MP4 fragmentado. Si el video ya es H.264 y no hay que reducirlo,
// solo se reempaqueta (rápido, casi sin CPU). startSeconds permite "saltar".
// Número de pista de audio válido para este archivo (si no existe, la primera).
function audioIndex(info, n) {
  const i = Math.floor(Number(n) || 0);
  return info && Array.isArray(info.audioTracks) && i > 0 && i < info.audioTracks.length ? i : 0;
}

function busyResponse(res) {
  if (res.destroyed) return;
  res.writeHead(503, { 'Retry-After': '2', 'Cache-Control': 'no-store', 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'El servidor está convirtiendo otros archivos; intenta de nuevo en unos segundos.' }));
}
// No se confirma HTTP 200 hasta que FFmpeg realmente haya producido datos. Si la GPU falla
// antes de emitir bytes, se prueba CPU una sola vez sin mezclar dos flujos.
function pipeConversion(ff, res, release, fallback = null) {
  const stop = () => { try { ff.kill('SIGKILL'); } catch {} };
  res.once('close', stop);
  const startup = setTimeout(() => { if (!res.headersSent) stop(); }, 30000);
  ff.stdout.once('data', () => clearTimeout(startup));
  ff.on('error', () => { /* close también se emite cuando spawn falla */ });
  ff.on('close', (code) => {
    clearTimeout(startup);
    res.removeListener('close', stop);
    ff.stdout.unpipe(res);
    if (res.destroyed) { release(); return; }
    if (code !== 0 || !res.headersSent) {
      if (!res.headersSent && fallback) {
        try { pipeConversion(fallback(), res, release); return; } catch {}
      }
      release();
      if (res.headersSent) return res.destroy();
      res.writeHead(422, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify({ error: 'No se pudo convertir el archivo multimedia' }));
    }
    release();
    res.end();
  });
  ff.stdout.pipe(res, { end: false });
}
async function streamTranscoded(item, startSeconds, req, res, quality = 'original', audioTrack = 0, voz = false) {
  if (req.method === 'HEAD') { res.writeHead(200, { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store' }); return res.end(); }
  const release = budget.enter('live');
  if (!release) return busyResponse(res);
  try {
    const info = (await probe(item.file)) || {};
    if (res.destroyed) { release(); return; }
    const args = buildArgs(item.file, info, startSeconds, quality, audioTrack, voz);
    const launch = (a) => {
      const ff = spawn(FFMPEG, a, { stdio: ['ignore', 'pipe', 'pipe'] });
      ff.stderr.on('data', (d) => console.warn(`[ffmpeg] ${String(d).trim()}`));
      return ff;
    };
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Cache-Control', 'no-store');
    const hardware = args.includes('-hwaccel') || (caps.encoder !== 'libx264' && args.includes(caps.encoder));
    pipeConversion(launch(args), res, release, hardware ?
      () => launch(buildArgs(item.file, info, startSeconds, quality, audioTrack, voz, true)) : null);
  } catch (err) {
    release();
    throw err;
  }
}

// Copia en estéreo (AAC) de una canción en Dolby Atmos / E-AC-3 / TrueHD, para navegadores que no
// decodifican ese audio (Chrome, Firefox). Se hace una vez y se guarda; así se puede adelantar normal.
const stereoJobs = new Map();
function makeStereo(file, out) {
  if (stereoJobs.has(out)) return stereoJobs.get(out);
  const tmp = `${out}.${process.pid}.tmp.m4a`;
  const job = new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const ff = spawn(FFMPEG, ['-v', 'error', '-y', '-i', file, '-map', '0:a:0', '-vn', '-c:a', 'aac', '-b:a', '256k', '-ac', '2',
      '-movflags', '+faststart', tmp], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    ff.stderr.on('data', (d) => { err += d; });
    ff.on('error', reject);
    ff.on('close', (code) => {
      try {
        if (code === 0) { fs.renameSync(tmp, out); resolve(out); }
        else { fs.rmSync(tmp, { force: true }); reject(new Error(err.trim() || `ffmpeg ${code}`)); }
      } catch (e) { reject(e); }
    });
  }).finally(() => stereoJobs.delete(out));
  stereoJobs.set(out, job);
  return job;
}

// MP3 en vivo para Alexa: empieza a sonar enseguida mientras la copia AAC se hace aparte.
// (Alexa espera pocos segundos; convertir la canción entera antes de mandar nada no le da tiempo.)
function streamLiveMp3(file, req, res, startSeconds = 0) {
  if (req.method === 'HEAD') { res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-store' }); return res.end(); }
  const release = budget.enter('live');
  if (!release) return busyResponse(res);
  try {
    const ff = spawn(FFMPEG, ['-v', 'error', ...(startSeconds > 0 ? ['-ss', String(startSeconds)] : []), '-i', file, '-map', '0:a:0', '-vn', '-c:a', 'libmp3lame', '-b:a', '256k', '-ac', '2',
      '-ar', '44100', '-f', 'mp3', 'pipe:1'], { stdio: ['ignore', 'pipe', 'ignore'] });
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Cache-Control', 'no-store');
    pipeConversion(ff, res, release);
  } catch (err) { release(); throw err; }
}

module.exports = { gpuDecodeAllowed, encoderArgs, workStatus, audioIndex, hasFfmpeg, probe, isAtmos, makeStereo, streamLiveMp3, extractImage, streamTranscoded, detectCapabilities, decoderCandidates, qsvInitCandidates, canQsv, qsvInputArgs, buildArgs, voiceFilter, voiceChannels, caps, QUALITIES };
