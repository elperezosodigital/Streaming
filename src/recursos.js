// Pantalla «Recursos» (solo admin): cuánto procesador, memoria y disco usa la PC, y qué está haciendo TicoVibes
// de fondo. El procesador se mide comparando os.cpus() cada 5 segundos, solo mientras alguien mira la pantalla.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

class CpuSampler {
  constructor() {
    this.prev = null;
    this.history = []; // [{ at, pct }] últimos 10 minutos
    this.timer = null;
    this.lastAsked = 0;
  }

  static snap() {
    let idle = 0; let total = 0;
    for (const c of os.cpus()) {
      const t = c.times;
      idle += t.idle; total += t.user + t.nice + t.sys + t.idle + t.irq;
    }
    return { idle, total };
  }

  tick() {
    const now = CpuSampler.snap();
    if (this.prev && now.total > this.prev.total) {
      const pct = Math.round((1 - (now.idle - this.prev.idle) / (now.total - this.prev.total)) * 100);
      this.history.push({ at: Date.now(), pct: Math.max(0, Math.min(100, pct)) });
      const cut = Date.now() - 10 * 60000;
      while (this.history.length && this.history[0].at < cut) this.history.shift();
    }
    this.prev = now;
    // Nadie mira la pantalla hace 2 minutos: deja de medir.
    if (Date.now() - this.lastAsked > 120000) { clearInterval(this.timer); this.timer = null; this.prev = null; }
  }

  read() {
    this.lastAsked = Date.now();
    if (!this.timer) {
      this.prev = CpuSampler.snap();
      this.timer = setInterval(() => this.tick(), 5000);
      this.timer.unref();
    }
    const last = this.history[this.history.length - 1];
    return { now: last ? last.pct : null, history: this.history.map((h) => h.pct) };
  }
}

// Espacio libre del disco donde está una carpeta.
function volume(dir) {
  try {
    const s = fs.statfsSync(dir);
    return { total: s.blocks * s.bsize, free: s.bavail * s.bsize };
  } catch { return null; }
}

function driveLabel(dir) {
  if (process.platform === 'win32') return path.parse(path.resolve(dir)).root.replace(/\\$/, '');
  return dir;
}

// Discos de las bibliotecas y el de data\, sin repetir.
function disks(library, dataDir) {
  const seen = new Map();
  const add = (dir, use) => {
    const v = volume(dir);
    if (!v) return;
    const key = process.platform === 'win32' ? driveLabel(dir).toUpperCase() : `${v.total}-${v.free}`;
    if (!seen.has(key)) seen.set(key, { label: driveLabel(dir), ...v, uses: [] });
    const d = seen.get(key);
    if (!d.uses.includes(use)) d.uses.push(use);
  };
  add(dataDir, 'TicoVibes');
  for (const lib of library.libraries) for (const p of lib.paths) add(p, lib.name);
  return [...seen.values()].map((d) => ({ ...d, lowSpace: d.total > 0 && (d.free < 10 * 2 ** 30 || d.free / d.total < 0.05) }));
}

function memory() {
  const m = process.memoryUsage();
  return { total: os.totalmem(), free: os.freemem(), ticovibes: m.rss };
}

module.exports = { CpuSampler, disks, memory, volume };
