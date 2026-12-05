// Todo lo que usa ffmpeg: conversión al vuelo, lectura de etiquetas y miniaturas.
'use strict';

const { spawn, execFile } = require('child_process');

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe';

function hasFfmpeg() {
  return new Promise((resolve) => {
    execFile(FFMPEG, ['-version'], (err) => resolve(!err));
  });
}

// Limita cuántos ffmpeg/ffprobe corren a la vez, para no saturar la máquina.
function limiter(max) {
  let active = 0;
  const queue = [];
  const next = () => {
    if (active >= max || !queue.length) return;
    active++;
    const { fn, resolve, reject } = queue.shift();
    fn().then(resolve, reject).finally(() => { active--; next(); });
  };
  return (fn) => new Promise((resolve, reject) => { queue.push({ fn, resolve, reject }); next(); });
}
const limit = limiter(3);

const probeCache = new Map();

function firstNumber(v) {
  const n = parseInt(String(v || ''), 10); // "3/12" -> 3
  return Number.isFinite(n) ? n : null;
}

// Duración, códecs y etiquetas (artista, álbum, pista...). En caché por archivo.
function probe(file) {
  if (probeCache.has(file)) return Promise.resolve(probeCache.get(file));
  return limit(() => new Promise((resolve) => {
    execFile(FFPROBE, [
      '-v', 'error',
      '-show_entries', 'format=duration:format_tags:stream=codec_type,codec_name:stream_tags',
      '-of', 'json', file,
    ], { maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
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
          audio: audio ? audio.codec_name : null,
          hasEmbeddedArt: streams.some((s) => s.codec_type === 'video' && ['mjpeg', 'png'].includes(s.codec_name)),
          tags: {
            title: tags.title || null,
            artist: tags.artist || tags.album_artist || null,
            albumArtist: tags.album_artist || null,
            album: tags.album || null,
            track: firstNumber(tags.track),
            disc: firstNumber(tags.disc),
            year: firstNumber(tags.date || tags.year),
          },
        };
        probeCache.set(file, info);
        resolve(info);
      } catch {
        resolve(null);
      }
    });
  }));
}

// Guarda una imagen JPG: la carátula incrustada (audio) o un fotograma (video).
function extractImage(file, outFile, { seekSeconds = null, width = 480 } = {}) {
  const args = ['-hide_banner', '-loglevel', 'error', '-y'];
  if (seekSeconds != null) args.push('-ss', String(seekSeconds));
  args.push('-i', file, '-map', '0:v:0', '-frames:v', '1', '-vf', `scale=${width}:-2`, '-q:v', '4', outFile);
  return limit(() => new Promise((resolve) => {
    execFile(FFMPEG, args, (err) => resolve(!err));
  }));
}

// Envía el video como MP4 fragmentado. Si el video ya es H.264 solo se reempaqueta
// (rápido, casi sin CPU); si no, se convierte. startSeconds permite "saltar".
async function streamTranscoded(item, startSeconds, req, res) {
  const info = (await probe(item.file)) || {};
  const copyVideo = info.video === 'h264';
  const copyAudio = info.audio === 'aac' || info.audio === 'mp3';

  const args = ['-hide_banner', '-loglevel', 'error'];
  if (startSeconds > 0) args.push('-ss', String(startSeconds));
  args.push('-i', item.file, '-map', '0:v:0', '-map', '0:a:0?');
  args.push(...(copyVideo
    ? ['-c:v', 'copy']
    : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p']));
  args.push(...(copyAudio ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k', '-ac', '2']));
  args.push('-sn', '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4', 'pipe:1');

  const ff = spawn(FFMPEG, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  res.writeHead(200, { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store' });
  ff.stdout.pipe(res);
  ff.stderr.on('data', (d) => console.warn(`[ffmpeg] ${String(d).trim()}`));
  const stop = () => ff.kill('SIGKILL');
  req.on('close', stop);
  ff.on('close', () => res.end());
}

module.exports = { hasFfmpeg, probe, extractImage, streamTranscoded };
