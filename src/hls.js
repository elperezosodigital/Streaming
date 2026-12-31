// HLS para la app de iPhone (y cualquier reproductor de Apple).
//
// El reproductor de iOS (AVPlayer) no lee MKV ni un MP4 "en tubo" sin saber su tamaño, así que para
// lo que hay que convertir le damos HLS: una lista .m3u8 con trozos de 6 segundos.
//
// La lista se arma de una vez con la duración del archivo (tipo VOD), así el iPhone muestra la barra
// completa y puede saltar a cualquier punto. Los trozos se convierten a pedido: si piden uno que no
// existe y queda lejos de lo que ffmpeg está haciendo, se reinicia ffmpeg justo en ese trozo.
//
// Cada video y calidad puede tener dos ffmpeg a la vez (cada uno en su carpeta), para dos personas en partes
// distintas (Ver juntos): antes había uno solo y se reiniciaban uno al otro.
'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { probe, caps, QUALITIES, audioIndex, canQsv, qsvInputArgs, voiceFilter, voiceChannels } = require('./transcode');

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const SEG = 6; // segundos por trozo
const AHEAD = 5; // si el trozo pedido está a menos de esto de lo que ffmpeg hace, se espera
const IDLE_MS = 90 * 1000; // sin pedidos en este tiempo, se apaga y se borra
const LANES = 2; // ffmpeg por video y calidad, para dos personas en partes distintas
const LANE_IDLE_MS = 20 * 1000; // un carril que nadie usa mientras el otro sí se apaga antes (la PC es débil)
const { boundedNumber } = require('./work-limit');
const MAX_JOBS = boundedNumber(process.env.TICOVIBES_MAX_HLS_JOBS, 3);

function encoderArgs(kbps) {
  const rate = ['-b:v', `${kbps}k`, '-maxrate', `${Math.round(kbps * 1.5)}k`, '-bufsize', `${kbps * 2}k`];
  switch (caps.encoder) {
    case 'h264_nvenc': return ['-c:v', 'h264_nvenc', '-preset', 'p4', ...rate];
    case 'h264_qsv': return ['-c:v', 'h264_qsv', '-preset', 'veryfast', ...rate];
    case 'h264_amf': return ['-c:v', 'h264_amf', '-quality', 'speed', ...rate];
    case 'h264_videotoolbox': return ['-c:v', 'h264_videotoolbox', '-realtime', '1', ...rate];
    default: return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22',
      '-maxrate', `${Math.round(kbps * 1.5)}k`, '-bufsize', `${kbps * 2}k`];
  }
}

// Argumentos de ffmpeg para producir trozos desde el número `start`.
// ¿Este video puede ir entero por Quick Sync (decodificar, achicar, HDR->SDR y codificar en la GPU)?
function useQsv(item, info, soft) {
  if (soft || item.kind === 'audio') return false;
  return canQsv(info);
}

function buildHlsArgs(item, info, quality, start, dir, soft = false, audioTrack = 0, voz = false) {
  const audioOnly = item.kind === 'audio';
  const am = `0:a:${audioIndex(info, audioTrack)}?`; // pista de audio elegida (idioma)
  const qsv = useQsv(item, info, soft);
  const args = ['-hide_banner', '-loglevel', 'error'];
  if (qsv) args.push(...qsvInputArgs());
  else if (!audioOnly && caps.decoder) args.push('-hwaccel', caps.decoder);
  if (start > 0) args.push('-ss', String(start * SEG));
  args.push('-i', item.file);
  if (qsv) {
    const q = QUALITIES[quality] || QUALITIES['1080'];
    const w = info.width && info.width < q.width ? info.width : q.width;
    args.push('-map', '0:v:0', '-map', am, '-vf', `vpp_qsv=w=${w}:format=nv12${info.hdr ? ':tonemap=1' : ''}`,
      ...encoderArgs(q.bitrate), '-force_key_frames', `expr:gte(t,n_forced*${SEG})`,
      '-c:a', 'aac', '-b:a', '192k', '-ac', '2');
  } else if (audioOnly) {
    args.push('-map', '0:a:0', '-vn', '-c:a', 'aac', '-b:a', '256k', '-ac', '2');
  } else {
    const q = QUALITIES[quality] || QUALITIES['1080'];
    const filters = [];
    // Primero se achica y después se pasan los colores HDR a normales: el tonemap trabaja con
    // números decimales por píxel, y en 1080p son 4 veces menos píxeles que en 4K.
    if (info.width && info.width > q.width) filters.push(`scale=${q.width}:-2`);
    if (info.hdr && caps.tonemap) {
      filters.push('zscale=t=linear:npl=100', 'format=gbrpf32le', 'zscale=p=bt709',
        'tonemap=tonemap=hable:desat=0', 'zscale=t=bt709:m=bt709:r=tv');
    }
    filters.push(caps.encoder === 'libx264' ? 'format=yuv420p' : 'format=nv12');
    args.push('-map', '0:v:0', '-map', am, '-vf', filters.join(','), ...encoderArgs(q.bitrate),
      // Un cuadro clave exacto cada 6 s: así cada trozo dura lo que dice la lista.
      '-force_key_frames', `expr:gte(t,n_forced*${SEG})`, '-sc_threshold', '0',
      '-c:a', 'aac', '-b:a', '192k', '-ac', '2');
  }
  // Realce de diálogos y volumen parejo (?voz=1): mismo filtro que /stream.
  if (voz && !audioOnly) args.splice(args.indexOf('-c:a'), 0, '-af', voiceFilter(voiceChannels(info, audioTrack)));
  args.push('-sn', '-f', 'hls', '-hls_time', String(SEG), '-hls_list_size', '0',
    '-hls_flags', 'temp_file+independent_segments', '-hls_segment_type', 'mpegts',
    '-start_number', String(start), '-output_ts_offset', String(start * SEG),
    '-hls_segment_filename', path.join(dir, 'seg-%d.ts'), path.join(dir, 'ffmpeg.m3u8'));
  return args;
}

// Lista completa de trozos para una duración en segundos.
function playlist(duration, query = '') {
  const count = Math.max(1, Math.ceil(duration / SEG));
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3', `#EXT-X-TARGETDURATION:${SEG}`, '#EXT-X-MEDIA-SEQUENCE:0',
    '#EXT-X-PLAYLIST-TYPE:VOD', '#EXT-X-INDEPENDENT-SEGMENTS'];
  for (let i = 0; i < count; i++) {
    const len = i === count - 1 ? duration - i * SEG : SEG;
    lines.push(`#EXTINF:${Math.max(0.1, len).toFixed(3)},`, `seg-${i}.ts${query}`);
  }
  lines.push('#EXT-X-ENDLIST', '');
  return lines.join('\n');
}

class Hls {
  constructor(config) {
    this.root = path.join(config.dataDir, 'hls');
    // Cada «corrida» de ffmpeg: clave "id-calidad#n" -> { proc, key, start, dir, lastUse, alive }.
    // Cada corrida escribe en SU PROPIA carpeta: dos ffmpeg nunca comparten carpeta. Antes, si dos pedidos
    // llegaban juntos (p. ej. los dos aparatos de Ver juntos al volver de una actualización del servidor), se
    // arrancaban dos ffmpeg en minutos distintos sobre la misma carpeta y los trozos se mezclaban: el contador
    // iba bien pero se veía una toma de otra parte de la película. Lo mismo con un ffmpeg que quedó vivo de la
    // corrida anterior del servidor (en Windows no se cierra cuando se cierra el servidor).
    this.jobs = new Map();
    this.seq = 0;
    this.softItems = new Set(); // videos con los que Quick Sync falló: van por el camino normal
    fs.rmSync(this.root, { recursive: true, force: true }); // restos de una corrida anterior
    this.timer = setInterval(() => this.sweep(), 15000);
    this.timer.unref();
  }

  key(item, quality, audioTrack = 0, voz = false) {
    const a = Math.floor(Number(audioTrack) || 0);
    return `${item.id}-${item.kind === 'audio' ? 'audio' : quality}${a > 0 && item.kind !== 'audio' ? `-a${a}` : ''}${voz && item.kind !== 'audio' ? '-voz' : ''}`;
  }

  async duration(item) {
    if (item.duration) return item.duration;
    const info = await probe(item.file);
    return (info && info.duration) || 0;
  }

  runsOf(key) { return [...this.jobs.values()].filter((j) => j.key === key); }

  // Devuelve la ruta del trozo cuando esté listo, o null si no se pudo.
  async segment(item, quality, n, audioTrack = 0, voz = false) {
    const key = this.key(item, quality, audioTrack, voz);
    const runs = this.runsOf(key);
    // Ya hecho en alguna corrida.
    for (const r of runs) {
      const f = path.join(r.dir, `seg-${n}.ts`);
      if (fs.existsSync(f)) { r.lastUse = Date.now(); return f; }
    }
    // Una corrida que ya va por ahí (o está por llegar). Todo esto es sin esperas: dos pedidos que llegan
    // juntos ven la misma corrida y no arrancan dos.
    let job = runs.find((r) => r.alive && n >= r.start && n <= this.produced(r) + AHEAD);
    if (!job) {
      // Hasta LANES ffmpeg por video y calidad (dos personas en partes distintas); si no, se apaga el más olvidado.
      const alive = runs.filter((r) => r.alive).sort((a, b) => a.lastUse - b.lastUse);
      while (alive.length >= LANES) this.stop(alive.shift().id);
      job = this.start(item, quality, n, key, audioTrack, voz);
    }
    job.lastUse = Date.now();
    return this.waitFor(path.join(job.dir, `seg-${n}.ts`), job);
  }

  // Último trozo que ffmpeg ya terminó en este trabajo.
  produced(job) {
    let n = job.producedThrough ?? job.start - 1;
    while (fs.existsSync(path.join(job.dir, `seg-${n + 1}.ts`))) n++;
    job.producedThrough = n;
    return n;
  }

  // Aparta la corrida al instante (carpeta propia) y arranca ffmpeg cuando termina de leer el archivo.
  start(item, quality, n, key, audioTrack = 0, voz = false) {
    // Corridas viejas de este video ya apagadas: se guardan unas pocas (sus trozos sirven al retroceder).
    const dead = this.runsOf(key).filter((r) => !r.alive).sort((a, b) => a.lastUse - b.lastUse);
    while (dead.length > 2) this.stop(dead.shift().id, true);
    while ([...this.jobs.values()].filter((r) => r.alive).length >= MAX_JOBS) {
      const oldest = [...this.jobs.values()].filter((r) => r.alive).sort((a, b) => a.lastUse - b.lastUse)[0];
      this.stop(oldest.id, true);
    }
    const id = `${key}#${++this.seq}`;
    const dir = path.join(this.root, key, `r${this.seq}`);
    fs.mkdirSync(dir, { recursive: true });
    const job = { id, key, proc: null, start: n, dir, lastUse: Date.now(), alive: true, killed: false };
    this.jobs.set(id, job);
    probe(item.file).catch(() => null).then((info) => {
      if (job.killed) return;
      this.launch(job, item, info || {}, quality, this.softItems.has(item.id), audioTrack, voz);
    });
    return job;
  }

  launch(job, item, info, quality, soft, audioTrack = 0, voz = false) {
    let proc;
    try {
      proc = spawn(FFMPEG, buildHlsArgs(item, info, quality, job.start, job.dir, soft, audioTrack, voz), { stdio: ['ignore', 'ignore', 'pipe'] });
    } catch { job.alive = false; return; }
    job.proc = proc;
    job.alive = true;
    proc.stderr.on('data', (d) => console.warn(`[hls] ${String(d).trim()}`));
    proc.on('close', (code) => {
      if (job.proc !== proc) return;
      job.alive = false;
      // Si Quick Sync no pudo con este archivo y no salió ni un trozo, se repite por el camino normal.
      if (code && !job.killed && !soft && useQsv(item, info, false) && this.produced(job) < job.start) {
        console.warn(`[hls] Quick Sync no pudo con "${item.title}"; sigo con el método normal`);
        this.softItems.add(item.id);
        this.launch(job, item, info, quality, true, audioTrack, voz);
      }
    });
    proc.on('error', () => { if (job.proc === proc) job.alive = false; });
  }

  waitFor(file, job, timeoutMs = 60000) {
    return new Promise((resolve) => {
      const t0 = Date.now();
      const tick = () => {
        if (fs.existsSync(file)) return resolve(file);
        if (Date.now() - t0 > timeoutMs || !job.alive) return resolve(fs.existsSync(file) ? file : null);
        job.lastUse = Date.now();
        setTimeout(tick, 150);
      };
      tick();
    });
  }

  // Apaga una corrida; con `remove` también la saca de la lista y borra sus trozos.
  stop(id, remove = false) {
    const job = this.jobs.get(id);
    if (!job) return;
    job.killed = true;
    if (job.alive && job.proc) try { job.proc.kill('SIGKILL'); } catch { /* ya terminó */ }
    job.alive = false;
    if (remove) {
      this.jobs.delete(id);
      setTimeout(() => fs.rmSync(job.dir, { recursive: true, force: true }), 500);
    }
  }

  sweep() {
    const now = Date.now();
    for (const job of [...this.jobs.values()]) {
      if (now - job.lastUse > IDLE_MS) { this.stop(job.id, true); continue; }
      // Corrida abandonada (la persona brincó y sigue en otra del mismo video): se apaga ya para no gastar la PC.
      if (job.alive && now - job.lastUse > LANE_IDLE_MS &&
          this.runsOf(job.key).some((r) => r !== job && r.alive && now - r.lastUse < LANE_IDLE_MS)) this.stop(job.id);
    }
  }

  stopAll() { for (const id of [...this.jobs.keys()]) this.stop(id, true); }
}

module.exports = { Hls, playlist, buildHlsArgs, SEG };
