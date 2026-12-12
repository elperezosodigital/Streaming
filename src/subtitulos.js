// Subtítulos que vienen DENTRO del video (muy común en los MKV): se sacan una vez a archivos .srt en data/subs
// y desde ahí se ofrecen igual que los .srt sueltos (mismo /api/subs/:id/:n, en todas las apps).
//
// Sacarlos obliga a leer el archivo entero, así que se hace en segundo plano, uno a la vez, cuando la PC no
// está convirtiendo video. Si alguien empieza a ver un video, ese va primero.
// Solo los de texto (SRT, ASS, mov_text, WebVTT); los de imagen (PGS de Blu-ray, VobSub) no se pueden pasar a texto.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { JsonStore } = require('./store');
const { lang2, trackLabel } = require('./idiomas');

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const TEXT = new Set(['subrip', 'srt', 'ass', 'ssa', 'mov_text', 'webvtt', 'text']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class EmbeddedSubs {
  constructor({ dataDir, meta }) {
    this.root = path.join(dataDir, 'subs');
    this.store = new JsonStore(path.join(dataDir, 'subs-internos.json'));
    this.meta = meta;
    this.enabled = false;
    this.blocked = () => false;
    this.fondo = null; // turno de los trabajos de fondo (src/fondo.js), lo pone el server
    this.urgent = [];
    this.queue = [];
    this.lib = null;
  }

  textStreams(item) {
    const t = this.meta.tags.get(item.id);
    return ((t && t.subStreams) || []).filter((s) => TEXT.has(s.codec));
  }

  valid(item) {
    const s = this.store.get(item.id);
    return s && s.size === item.size && s.mtime === item.mtime ? s : null;
  }

  // Agrega los ya sacados a la lista de subtítulos del video (después de los .srt sueltos).
  apply(lib) {
    for (const item of lib.items.values()) if (item.kind === 'video') this.applyOne(item);
  }

  applyOne(item) {
    const s = this.valid(item);
    if (!s || !s.tracks) return;
    item.subtitles = item.subtitles || [];
    item.subFiles = item.subFiles || [];
    for (const t of s.tracks) {
      const file = path.join(this.root, item.id, `${t.n}.srt`);
      if (item.subFiles.includes(file) || !fs.existsSync(file)) continue;
      item.subFiles.push(file);
      item.subtitles.push({ lang: t.lang, label: t.label, embedded: true, forced: t.forced || undefined });
    }
  }

  start(lib) {
    this.lib = lib;
    if (!this.enabled) return;
    this.queue = [...lib.items.values()].filter((i) => i.kind === 'video' && !this.valid(i) && this.textStreams(i).length).map((i) => i.id);
    this.loop();
  }

  request(item) {
    if (!this.enabled || !item || item.kind !== 'video' || this.valid(item) || !this.textStreams(item).length) return;
    if (this.busy !== item.id && !this.urgent.includes(item.id)) this.urgent.push(item.id);
    this.loop();
  }

  loop() {
    if (this.running) return;
    this.running = true;
    (async () => {
      for (;;) {
        let id = this.urgent.shift();
        let bulk = false;
        if (!id) {
          if (!this.queue.length) break;
          if (this.fondo ? !this.fondo.take('subtitulos') : this.blocked()) { await sleep(30000); continue; }
          id = this.queue.shift();
          bulk = true;
        }
        const item = this.lib && this.lib.items.get(id);
        if (item && !this.valid(item)) {
          this.busy = id;
          try { await this.extract(item); } catch (err) { console.error('[subtítulos]', err.message); }
          this.busy = null;
        }
        if (bulk && this.fondo) this.fondo.free('subtitulos');
      }
    })().finally(() => { this.running = false; if (this.fondo) this.fondo.free('subtitulos'); });
  }

  status() {
    const cur = this.busy && this.lib && this.lib.items.get(this.busy);
    return { pending: this.queue.length + this.urgent.length, current: cur ? cur.title : null };
  }

  async extract(item) {
    const streams = this.textStreams(item);
    const dir = path.join(this.root, item.id);
    fs.mkdirSync(dir, { recursive: true });
    const args = ['-v', 'error', '-nostdin', '-y', '-i', item.file];
    for (const s of streams) args.push('-map', `0:s:${s.n}`, '-c:s', 'srt', path.join(dir, `${s.n}.srt`));
    const ok = await new Promise((resolve) => {
      const ff = spawn(FFMPEG, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
      try { os.setPriority(ff.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* sigue normal */ }
      let err = '';
      ff.stderr.on('data', (d) => { err += d; });
      ff.on('error', () => resolve(false));
      ff.on('close', (code) => { if (code) console.warn(`[subtítulos] ${item.title}: ${err.trim().slice(0, 300)}`); resolve(code === 0); });
    });
    const tracks = streams.filter((s) => { try { return fs.statSync(path.join(dir, `${s.n}.srt`)).size > 20; } catch { return false; } })
      .map((s) => ({ n: s.n, lang: lang2(s.lang) || s.lang || null, label: trackLabel({ ...s, kind: 'sub' }), forced: s.forced }));
    this.store.set(item.id, { size: item.size, mtime: item.mtime, tracks, ok });
    this.store.saveNow();
    this.applyOne(item);
    if (tracks.length) console.log(`[subtítulos] ${item.title}: ${tracks.map((t) => t.label).join(', ')}`);
  }
}

module.exports = { EmbeddedSubs };
