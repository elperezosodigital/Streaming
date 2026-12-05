// Versiones livianas preparadas por adelantado (1080p). Se convierten de a una, con prioridad
// baja, y se guardan en data/optimized/, nunca junto a los originales.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { JsonStore } = require('./store');
const { probe, buildArgs } = require('./transcode');

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const QUALITY = '1080';

class Optimizer {
  constructor({ dataDir }) {
    this.dir = path.join(dataDir, 'optimized');
    fs.mkdirSync(this.dir, { recursive: true });
    // { [id]: { status: 'queued'|'running'|'done'|'error', quality, progress, error, size, addedAt } }
    this.jobs = new JsonStore(path.join(dataDir, 'optimized.json'));
    this.library = null;
    this.current = null; // { id, proc }
    this.enabled = false;
    // Si el programa se cerró a mitad de una conversión, vuelve a la cola.
    for (const [id, job] of Object.entries(this.jobs.all())) {
      if (job.status === 'running') this.jobs.set(id, { ...job, status: 'queued', progress: 0 });
      if (job.status === 'done' && !fs.existsSync(this.fileFor(id))) this.jobs.delete(id);
    }
  }

  fileFor(id) { return path.join(this.dir, `${id}-${QUALITY}.mp4`); }

  // Ruta de la versión liviana lista, o null.
  ready(id) {
    const job = this.jobs.get(id);
    return job && job.status === 'done' ? this.fileFor(id) : null;
  }

  status(id) { return this.jobs.get(id) || null; }
  all() { return this.jobs.all(); }

  add(ids) {
    let added = 0;
    for (const id of ids) {
      const job = this.jobs.get(id);
      if (job && job.status !== 'error') continue;
      this.jobs.set(id, { status: 'queued', quality: QUALITY, progress: 0, addedAt: Date.now() });
      added++;
    }
    this.next();
    return added;
  }

  // Cancela si está en cola o convirtiéndose, o borra la versión ya hecha.
  remove(id) {
    if (this.current && this.current.id === id) {
      this.current.cancelled = true;
      this.current.proc.kill('SIGKILL');
    }
    fs.rmSync(this.fileFor(id), { force: true });
    fs.rmSync(`${this.fileFor(id)}.part`, { force: true });
    this.jobs.delete(id);
  }

  next() {
    if (!this.enabled || this.current || !this.library) return;
    if (this.blocked && this.blocked()) return; // hay una descarga preparándose: una conversión a la vez
    const queued = Object.entries(this.jobs.all())
      .filter(([, j]) => j.status === 'queued')
      .sort((a, b) => a[1].addedAt - b[1].addedAt);
    for (const [id] of queued) {
      const item = this.library.items.get(id);
      if (!item) continue; // archivo que ya no está (p. ej. disco desconectado): queda en cola
      this.run(id, item).catch((err) => console.error('[liviana]', err));
      return;
    }
  }

  async run(id, item) {
    const info = (await probe(item.file)) || {};
    const out = this.fileFor(id);
    const part = `${out}.part`;
    // Mismos ajustes que la conversión al vuelo, pero a un archivo MP4 normal (se puede adelantar).
    const args = buildArgs(item.file, info, 0, QUALITY)
      .filter((a) => a !== 'pipe:1');
    const mov = args.indexOf('-movflags');
    args.splice(mov, 2, '-movflags', '+faststart');
    args.splice(args.indexOf('-f'), 2, '-f', 'mp4');
    args.push('-progress', 'pipe:1', '-nostats', '-y', part);

    const job = { ...this.jobs.get(id), status: 'running', progress: 0, startedAt: Date.now() };
    this.jobs.set(id, job);
    const proc = spawn(FFMPEG, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    this.current = { id, proc, cancelled: false };
    try { os.setPriority(proc.pid, os.constants.priority.PRIORITY_LOW); } catch { /* sin permiso: sigue normal */ }

    let errText = '';
    proc.stderr.on('data', (d) => { errText = (errText + d).slice(-2000); });
    proc.stdout.on('data', (d) => {
      const m = /out_time_us=(\d+)/.exec(String(d));
      const total = info.duration || item.duration;
      if (m && total) {
        const progress = Math.min(0.99, Number(m[1]) / 1e6 / total);
        const cur = this.jobs.get(id);
        if (cur && progress - (cur.progress || 0) >= 0.01) this.jobs.set(id, { ...cur, progress });
      }
    });

    const code = await new Promise((resolve) => proc.on('close', resolve));
    const cancelled = this.current.cancelled;
    this.current = null;
    if (cancelled) {
      fs.rmSync(part, { force: true });
    } else if (code === 0) {
      fs.renameSync(part, out);
      this.jobs.set(id, { ...this.jobs.get(id), status: 'done', progress: 1, size: fs.statSync(out).size, doneAt: Date.now() });
      console.log(`[liviana] Lista: ${item.title}`);
    } else {
      fs.rmSync(part, { force: true });
      this.jobs.set(id, { ...this.jobs.get(id), status: 'error', error: errText.trim().split('\n').pop() || `ffmpeg terminó con código ${code}` });
      console.warn(`[liviana] Falló ${item.title}: ${errText}`);
    }
    this.jobs.saveNow();
    this.next();
    if (!this.current && this.onIdle) this.onIdle();
  }

  stop() {
    if (this.current) { this.current.cancelled = true; this.current.proc.kill('SIGKILL'); }
  }
}

module.exports = { Optimizer, OPTIMIZED_QUALITY: QUALITY };
