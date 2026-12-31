// Descargas para ver sin conexión (apps de iPhone/iPad/Mac y Android): un MP4 normal, completo y
// que se puede adelantar, por calidad. Se preparan de a uno, con prioridad baja, y nunca al mismo
// tiempo que una versión liviana. Se guardan en data/downloads/<id>-<calidad>.mp4.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { JsonStore } = require('./store');
const { probe, buildArgs, QUALITIES } = require('./transcode');

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const DOWNLOAD_QUALITIES = ['original', ...Object.keys(QUALITIES)];
const NATIVE_MP4 = ['mp4', 'm4v', 'mov'];
const KEEP_DAYS = 30; // las que nadie pide en 30 días se borran solas

// Argumentos de ffmpeg para el archivo descargable.
function downloadArgs(file, info, quality) {
  let args;
  if (quality === 'original' && info.video === 'hevc') {
    // HEVC (lo normal en 4K): se copia tal cual; "hvc1" es lo que pide el reproductor de Apple.
    args = ['-hide_banner', '-loglevel', 'error', '-i', file, '-map', '0:v:0', '-map', '0:a:0?',
      '-c:v', 'copy', '-tag:v', 'hvc1', '-c:a', 'aac', '-sn', '-f', 'mp4', 'pipe:1'];
  } else {
    // Mismo camino que la conversión al vuelo: copia H.264, o convierte (y pasa HDR a SDR si baja calidad).
    args = buildArgs(file, info, 0, quality);
  }
  // Audio: en el original se conserva AAC/AC-3/E-AC-3 (incluido Dolby Atmos); en calidades bajas, AAC estéreo.
  const keep = quality === 'original' ? ['aac', 'ac3', 'eac3', 'mp3'] : ['aac'];
  const audio = keep.includes(info.audio) ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k', '-ac', '2'];
  const a = args.indexOf('-c:a');
  args.splice(a, args.indexOf('-sn') - a, ...audio);
  // Archivo normal (no fragmentado) con el índice al principio.
  args = args.filter((x) => x !== 'pipe:1');
  const mov = args.indexOf('-movflags');
  if (mov >= 0) args.splice(mov, 2);
  args.splice(args.indexOf('-f'), 2, '-movflags', '+faststart', '-f', 'mp4');
  return args;
}

class Downloads {
  constructor({ dataDir, optimizer }) {
    this.dir = path.join(dataDir, 'downloads');
    fs.mkdirSync(this.dir, { recursive: true });
    // { "<id>-<q>": { status: 'queued'|'running'|'done'|'error', progress, size, error, addedAt, lastUsed } }
    this.jobs = new JsonStore(path.join(dataDir, 'downloads.json'));
    this.optimizer = optimizer;
    this.library = null;
    this.enabled = false;
    this.current = null;
    const old = Date.now() - KEEP_DAYS * 864e5;
    for (const [key, job] of Object.entries(this.jobs.all())) {
      const file = this.fileFor(key);
      if (job.status === 'running') this.jobs.set(key, { ...job, status: 'queued', progress: 0 });
      if (job.status === 'done' && (!fs.existsSync(file) || (job.lastUsed || job.doneAt || 0) < old)) {
        fs.rmSync(file, { force: true });
        this.jobs.delete(key);
      }
    }
    // Una conversión a la vez en toda la PC: la versión liviana espera mientras se prepara una descarga.
    if (optimizer) {
      const blocked = optimizer.blocked;
      optimizer.blocked = () => !!this.current || this.hasQueued() || (blocked ? blocked() : false);
    }
  }

  fileFor(key) { return path.join(this.dir, `${key}.mp4`); }
  hasQueued() { return Object.values(this.jobs.all()).some((j) => j.status === 'queued'); }

  // Si ya hay un archivo que sirve tal cual, lo devuelve sin convertir nada.
  readyFile(item, quality) {
    if (quality === 'original' && NATIVE_MP4.includes(item.ext)) return { file: item.file, size: item.size };
    if (quality === '1080' && this.optimizer) {
      const f = this.optimizer.ready(item.id);
      if (f && fs.existsSync(f)) return { file: f, size: fs.statSync(f).size };
    }
    const key = `${item.id}-${quality}`;
    const job = this.jobs.get(key);
    const file = this.fileFor(key);
    if (job && job.status === 'done' && fs.existsSync(file)) return { file, size: fs.statSync(file).size };
    return null;
  }

  status(item, quality) {
    const ready = this.readyFile(item, quality);
    if (ready) return { ready: true, status: 'done', progress: 1, size: ready.size, error: null };
    const job = this.jobs.get(`${item.id}-${quality}`);
    if (!job) return { ready: false, status: 'none', progress: 0, size: null, error: null };
    return { ready: false, status: job.status, progress: job.progress || 0, size: null, error: job.error || null };
  }

  request(item, quality, userId) {
    if (!this.readyFile(item, quality)) {
      const key = `${item.id}-${quality}`;
      let job = this.jobs.get(key);
      if (!job || job.status === 'error' || job.status === 'done') {
        job = { status: 'queued', progress: 0, addedAt: Date.now() };
      }
      // Quién la está esperando: si todos cancelan, la PC deja de convertir.
      const by = new Set(job.by || []);
      if (userId) by.add(userId);
      this.jobs.set(key, { ...job, by: [...by] });
      this.next();
    }
    return this.status(item, quality);
  }

  // El usuario ya no la quiere: si nadie más la espera, se saca de la cola o se detiene la conversión.
  cancel(item, quality, userId) {
    const key = `${item.id}-${quality}`;
    const job = this.jobs.get(key);
    if (!job || (job.status !== 'queued' && job.status !== 'running')) return { cancelled: false, status: job ? job.status : 'none' };
    const by = (job.by || []).filter((u) => u !== userId);
    if (userId && by.length) {
      this.jobs.set(key, { ...job, by });
      return { cancelled: false, status: job.status, others: by.length };
    }
    this.jobs.delete(key);
    if (this.current && this.current.key === key) {
      this.current.cancelled = true;
      this.current.proc?.kill('SIGKILL');
    }
    this.jobs.saveNow();
    return { cancelled: true, status: 'none' };
  }

  touch(item, quality) {
    const key = `${item.id}-${quality}`;
    const job = this.jobs.get(key);
    if (job) this.jobs.set(key, { ...job, lastUsed: Date.now() });
  }

  next() {
    if (!this.enabled || this.current || !this.library) return;
    // No interrumpe una versión liviana que ya va a medias: espera a que termine.
    if (this.optimizer && this.optimizer.current) return;
    const queued = Object.entries(this.jobs.all()).filter(([, j]) => j.status === 'queued')
      .sort((a, b) => a[1].addedAt - b[1].addedAt);
    for (const [key] of queued) {
      const id = key.slice(0, 16);
      const quality = key.slice(17);
      const item = this.library.items.get(id);
      if (!item) continue;
      this.run(key, item, quality).catch((err) => console.error('[descarga]', err));
      return;
    }
  }

  async run(key, item, quality) {
    // Reserva antes del primer await: cancelaciones y otras peticiones ya ven este trabajo.
    const current = { key, proc: null, cancelled: false };
    this.current = current;
    this.jobs.set(key, { ...this.jobs.get(key), status: 'running', progress: 0, startedAt: Date.now() });
    const out = this.fileFor(key);
    const part = `${out}.part`;
    try {
      const info = (await probe(item.file)) || {};
      if (current.cancelled || !this.enabled || !this.jobs.get(key)) return;
      const args = [...downloadArgs(item.file, info, quality), '-progress', 'pipe:1', '-nostats', '-y', part];
      const proc = spawn(FFMPEG, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      current.proc = proc;
      try { os.setPriority(proc.pid, os.constants.priority.PRIORITY_LOW); } catch { /* sigue normal */ }
      let errText = '';
      proc.on('error', err => { errText = err.message; });
      proc.stderr.on('data', (d) => { errText = (errText + d).slice(-2000); });
      proc.stdout.on('data', (d) => {
        const m = /out_time_us=(\d+)/.exec(String(d));
        const total = info.duration || item.duration;
        if (m && total) {
          const progress = Math.min(0.99, Number(m[1]) / 1e6 / total);
          const cur = this.jobs.get(key);
          if (!current.cancelled && cur && progress - (cur.progress || 0) >= 0.01) this.jobs.set(key, { ...cur, progress });
        }
      });
      const code = await new Promise((resolve) => proc.on('close', resolve));
      if (current.cancelled) {
        fs.rmSync(part, { force: true });
        console.log(`[descarga] Cancelada: ${item.title} (${quality})`);
      } else if (code === 0) {
        fs.renameSync(part, out);
        this.jobs.set(key, { ...this.jobs.get(key), status: 'done', progress: 1, size: fs.statSync(out).size, doneAt: Date.now(), lastUsed: Date.now() });
        console.log(`[descarga] Lista: ${item.title} (${quality})`);
      } else {
        fs.rmSync(part, { force: true });
        this.jobs.set(key, { ...this.jobs.get(key), status: 'error', error: errText.trim().split('\n').pop() || `ffmpeg terminó con código ${code}` });
        console.warn(`[descarga] Falló ${item.title}: ${errText}`);
      }
    } catch (err) {
      if (!current.cancelled && this.jobs.get(key)) this.jobs.set(key, { ...this.jobs.get(key), status: 'error', error: err.message });
    } finally {
      try { fs.rmSync(part, { force: true }); } catch {}
      if (this.current === current) this.current = null;
      this.jobs.saveNow();
      this.next();
      if (!this.current && this.optimizer) this.optimizer.next();
    }
  }

  stop() { this.enabled = false; if (this.current) this.current.proc?.kill('SIGKILL'); }
}

module.exports = { Downloads, DOWNLOAD_QUALITIES, downloadArgs };
