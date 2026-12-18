// Análisis del audio de la biblioteca de música, en segundo plano:
//   FLAC falsos, archivos dañados, volumen (para igualarlo), BPM y tono, y la huella de AcoustID.
// Va de una canción a la vez, en un hilo aparte (audio-worker.js) y con ffmpeg en prioridad baja.
// Se detiene solo mientras TicoVibes convierte una película o prepara una descarga, para no competir con eso.
// Los resultados se guardan en data/audio-analysis.json (por canción, con tamaño y fecha del archivo:
// si el archivo cambia, se vuelve a analizar).
'use strict';

const path = require('path');
const { Worker } = require('worker_threads');
const { JsonStore } = require('./store');

const VERSION = 1;
// Volumen de referencia para igualar: -14 LUFS (lo mismo que usan Spotify y YouTube).
const TARGET_LUFS = -14;

// Ganancia para igualar: solo baja el volumen de las canciones fuertes, nunca sube (sube = distorsión).
function gainFor(r) {
  if (!r || r.lufs == null) return null;
  const g = TARGET_LUFS - r.lufs;
  return Math.round(Math.min(0, g) * 10) / 10;
}

// El álbum de una canción (mismo criterio que las mezclas y las apps).
const albumKeyOf = (it) => `${String(it.albumArtist || it.artist || String(it.folder || '').split(' / ')[0] || '').trim().toLowerCase()}|${String(it.album || String(it.folder || '').split(' / ')[1] || '').trim().toLowerCase()}`;

// Ganancia de un álbum: volumen promedio por energía (pesado por la duración de cada canción) y, como en
// la de canción, solo baja. tracks: [{ lufs, seconds }] (null = canción sin analizar todavía: se espera a que
// esté todo el álbum). Las que no se pudieron medir (archivo dañado) no cuentan.
function albumGainFor(tracks) {
  if (!tracks.length || tracks.some((t) => !t)) return null;
  const ok = tracks.filter((t) => t.lufs != null);
  if (!ok.length) return null;
  let e = 0, w = 0;
  for (const t of ok) { const s = t.seconds > 0 ? t.seconds : 180; e += s * Math.pow(10, t.lufs / 10); w += s; }
  const lufs = 10 * Math.log10(e / w);
  return Math.round(Math.min(0, TARGET_LUFS - lufs) * 10) / 10;
}

class AudioAnalysis {
  constructor({ dataDir, acoustid = null }) {
    this.store = new JsonStore(path.join(dataDir, 'audio-analysis.json'));
    this.settings = new JsonStore(path.join(dataDir, 'audio-settings.json'));
    this.acoustid = acoustid;
    this.library = null;
    this.blocked = () => false; // lo pone el servidor: convirtiendo video, preparando descargas…
    this.fondo = null; // turno de los trabajos de fondo (src/fondo.js), lo pone el server
    this.enabled = true;
    this.queue = [];
    this.status = { running: false, done: 0, total: 0, current: null, startedAt: null, msPerSong: null, waiting: false, acoustidError: null };
    this.worker = null;
    this.jobs = new Map();
    this.jobId = 0;
    this.loop = null;
  }

  get paused() { return this.settings.get('paused') === true; }
  setPaused(paused) {
    this.settings.set('paused', !!paused);
    this.settings.saveNow();
    if (!paused) this.start();
  }

  fresh(item, r) {
    return r && r.v === VERSION && r.size === item.size && r.mtime === item.mtime;
  }

  // Pone en cada canción lo que sirve en las apps: BPM, tono y la ganancia para igualar el volumen.
  apply(item) {
    const r = this.store.get(item.id);
    if (!this.fresh(item, r)) return;
    if (r.bpm) item.bpm = r.bpm; else delete item.bpm;
    if (r.key) { item.key = r.key; item.camelot = r.camelot; } else { delete item.key; delete item.camelot; }
    const g = gainFor(r);
    if (g != null) item.gainDb = g; else delete item.gainDb;
    // Mezcla tipo DJ: segundo donde el final empieza a bajar de volumen (ahí empieza el cruce).
    if (r.fadeAt != null && (!item.duration || r.fadeAt < item.duration)) item.fadeAt = r.fadeAt; else delete item.fadeAt;
  }

  applyAll(library) {
    for (const it of library.items.values()) if (it.kind === 'audio') this.apply(it);
    this.applyAlbums(library);
  }

  // Volumen parejo «por álbum» (como ReplayGain de álbum): todo el álbum baja lo mismo, así se respeta que una
  // canción suave del disco siga sonando más suave que las otras. Sale de la energía promedio de sus canciones.
  applyAlbums(library) {
    const groups = new Map();
    for (const it of library.items.values()) {
      if (it.kind !== 'audio') continue;
      const k = albumKeyOf(it);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(it);
    }
    for (const songs of groups.values()) {
      const g = albumGainFor(songs.map((it) => { const r = this.store.get(it.id); return this.fresh(it, r) ? { lufs: r.lufs, seconds: r.decodedSeconds || it.duration } : null; }));
      for (const it of songs) { if (g != null) it.albumGainDb = g; else delete it.albumGainDb; }
    }
  }

  // Arma la cola con lo que falta (nuevo o cambiado) y empieza, si no está en pausa.
  start(library = this.library) {
    if (!library) return;
    this.library = library;
    if (!this.enabled || this.paused) return;
    const pending = [];
    for (const it of library.items.values()) {
      if (it.kind !== 'audio') continue;
      const r = this.store.get(it.id);
      if (!this.fresh(it, r)) pending.push(it.id);
      else if (this.needsAcoustid(r) || this.needsFade(r) || this.needsSound(r)) pending.push(it.id);
    }
    this.queue = pending;
    this.status.total = pending.length;
    this.status.done = 0;
    if (pending.length && !this.loop) this.loop = this.run().finally(() => { this.loop = null; });
  }

  // Las analizadas antes de la «huella» de sonido (canciones parecidas, src/sonido.js) se vuelven a analizar una vez.
  needsSound(r) { return !!(r && !r.error && !r.sound && !r.silent && !r.noSound); }

  needsAcoustid(r) {
    return !!(this.acoustid && this.acoustid.enabled && this.acoustid.tool && r && !r.error && !r.acoustid && !this.status.acoustidError);
  }

  // Analizadas antes de la mezcla tipo DJ: falta saber dónde baja el final (se mide solo el final, rápido).
  needsFade(r) {
    return !!(r && !r.error && !('fadeAt' in r));
  }

  // Olvida resultados para volver a analizar (todo, o solo unas canciones).
  forget(ids = null) {
    if (!ids) { for (const k of Object.keys(this.store.all())) this.store.delete(k); }
    else for (const id of ids) this.store.delete(id);
    this.store.saveNow();
  }

  analyzeFile(file, extra = {}) {
    if (!this.worker) {
      this.worker = new Worker(path.join(__dirname, 'audio-worker.js'));
      this.worker.unref();
      this.worker.on('message', ({ job, result }) => {
        const done = this.jobs.get(job);
        this.jobs.delete(job);
        if (done) done(result);
      });
      this.worker.on('error', (err) => {
        console.error('[análisis] El hilo de análisis falló:', err.message);
        for (const done of this.jobs.values()) done({ error: 'El análisis falló' });
        this.jobs.clear();
        this.worker = null;
      });
    }
    const job = ++this.jobId;
    return new Promise((resolve) => { this.jobs.set(job, resolve); this.worker.postMessage({ job, file, ...extra }); });
  }

  async run() {
    this.status.running = true;
    this.status.startedAt = Date.now();
    let spent = 0; let count = 0;
    try {
      while (this.queue.length) {
        if (this.paused || !this.enabled) break;
        if (this.fondo ? !this.fondo.take('audio') : this.blocked()) {
          this.status.waiting = true;
          await new Promise((r) => setTimeout(r, 20000));
          continue;
        }
        this.status.waiting = false;
        const id = this.queue.shift();
        const item = this.library && this.library.items.get(id);
        if (!item) { this.status.done++; continue; }
        this.status.current = item.title;
        const t0 = Date.now();
        let r = this.store.get(id);
        if (!this.fresh(item, r) || this.needsSound(r)) {
          const result = await this.analyzeFile(item.file);
          r = { v: VERSION, size: item.size, mtime: item.mtime, at: Date.now(), ...(r && r.acoustid && this.fresh(item, r) ? { acoustid: r.acoustid } : {}), ...result };
          if (!r.error && !r.sound) r.noSound = true; // muy corta: no se vuelve a intentar
          spent += Date.now() - t0; count++;
          this.status.msPerSong = Math.round(spent / count);
        }
        if (this.needsFade(r)) {
          const f = await this.analyzeFile(item.file, { mode: 'fade', seconds: r.headerSeconds || r.decodedSeconds || item.duration });
          r = { ...r, fadeAt: f && f.fadeAt != null ? f.fadeAt : null };
        }
        if (this.needsAcoustid(r)) {
          try { r = { ...r, acoustid: await this.acoustid.check(item, r.headerSeconds || r.decodedSeconds) }; } catch (err) {
            if (err.fatal) this.status.acoustidError = err.message;
            else r = { ...r, acoustid: { status: 'error', note: err.message, checkedAt: Date.now() } };
          }
        }
        this.store.set(id, r);
        this.apply(item);
        this.status.done++;
        if (this.status.done % 25 === 0 && this.library) this.applyAlbums(this.library);
        if (this.fondo) this.fondo.free('audio');
      }
    } finally {
      if (this.fondo) this.fondo.free('audio');
      this.status.running = false;
      this.status.current = null;
      this.status.waiting = false;
      this.store.saveNow();
      if (count && this.library) this.applyAlbums(this.library);
      if (count) console.log(`[análisis] ${count} canciones analizadas`);
    }
  }

  publicStatus() {
    const left = Math.max(0, this.status.total - this.status.done);
    return { ...this.status, paused: this.paused, left, etaSeconds: this.status.msPerSong ? Math.round((left * this.status.msPerSong) / 1000) : null };
  }

  // Lo que muestra la pantalla de estadísticas: listas de problemas.
  report(library) {
    const songs = [...library.items.values()].filter((i) => i.kind === 'audio');
    const row = (it, r, extra = {}) => ({ id: it.id, title: it.title, artist: it.albumArtist || it.artist || '', album: it.album || '', ...extra });
    const fakes = []; const suspects = []; const damaged = []; const gaps = []; const acoustid = [];
    let analyzed = 0; let lossless = 0;
    for (const it of songs) {
      const r = this.store.get(it.id);
      if (!this.fresh(it, r)) continue;
      analyzed++;
      if (r.fake) lossless++;
      if (r.fake === 'falso') fakes.push(row(it, r, { why: r.fakeWhy, cutoffHz: r.cutoffHz }));
      else if (r.fake === 'sospechoso') suspects.push(row(it, r, { why: r.fakeWhy, cutoffHz: r.cutoffHz }));
      if (r.damaged || r.error) damaged.push(row(it, r, { why: (r.problems || [r.error]).filter(Boolean).join(' · ') }));
      else if (r.problems && r.problems.length) gaps.push(row(it, r, { why: r.problems.join(' · ') }));
      if (r.acoustid && ['otra', 'envivo'].includes(r.acoustid.status)) acoustid.push(row(it, r, { why: r.acoustid.note, status: r.acoustid.status }));
    }
    const sort = (a, b) => a.artist.localeCompare(b.artist, 'es') || a.album.localeCompare(b.album, 'es') || a.title.localeCompare(b.title, 'es');
    const acoustidChecked = songs.filter((it) => { const r = this.store.get(it.id); return this.fresh(it, r) && r.acoustid && r.acoustid.status !== 'error'; }).length;
    return {
      songs: songs.length, analyzed, lossless, acoustidChecked, targetLufs: TARGET_LUFS,
      fakes: fakes.sort(sort), suspects: suspects.sort(sort), damaged: damaged.sort(sort), gaps: gaps.sort(sort), acoustid: acoustid.sort(sort),
    };
  }

  result(item) {
    const r = this.store.get(item.id);
    return this.fresh(item, r) ? r : null;
  }
}

module.exports = { AudioAnalysis, gainFor, albumGainFor, TARGET_LUFS, VERSION };
