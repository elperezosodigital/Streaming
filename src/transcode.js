// Conversión al vuelo con ffmpeg para videos que el navegador no reproduce (mkv, avi...).
'use strict';

const { spawn, execFile } = require('child_process');

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe';

function hasFfmpeg() {
  return new Promise((resolve) => {
    execFile(FFMPEG, ['-version'], (err) => resolve(!err));
  });
}

const probeCache = new Map();

// Devuelve duración y códecs; se guarda en caché por archivo.
function probe(file) {
  if (probeCache.has(file)) return Promise.resolve(probeCache.get(file));
  return new Promise((resolve) => {
    execFile(FFPROBE, [
      '-v', 'error',
      '-show_entries', 'format=duration:stream=codec_type,codec_name',
      '-of', 'json', file,
    ], (err, stdout) => {
      if (err) return resolve(null);
      try {
        const data = JSON.parse(stdout);
        const streams = data.streams || [];
        const info = {
          duration: Number(data.format && data.format.duration) || null,
          video: (streams.find((s) => s.codec_type === 'video') || {}).codec_name || null,
          audio: (streams.find((s) => s.codec_type === 'audio') || {}).codec_name || null,
        };
        probeCache.set(file, info);
        resolve(info);
      } catch {
        resolve(null);
      }
    });
  });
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

module.exports = { hasFfmpeg, probe, streamTranscoded };
