// Revisión nocturna de archivos dañados (como la revisión de salud de Tdarr): de madrugada, con el turno de los
// trabajos de fondo (src/fondo.js), ffmpeg lee tres pedazos de cada película y episodio nuevo o sin revisar
// (al inicio, a la mitad y al final) sin guardar nada (-v error -f null). Si ffmpeg se queja, el archivo queda
// en la lista de dañados del Panel de control y al administrador le llega un correo con los nuevos.
// Leer solo una muestra hace que una película tome segundos y no media hora; lo que esté roto en otra parte
// del archivo se puede escapar, pero lo típico (descarga cortada, disco con sectores malos al final) sale.
// Si un archivo cambia (otro tamaño o fecha), se vuelve a revisar. No toca ni borra ningún archivo.
'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { JsonStore } = require('./store');

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const SAMPLE_SECONDS = 20;
const TICK_MS = 10 * 60 * 1000;

// Corre ffmpeg sobre un pedazo y devuelve las líneas de error (vacío = bien).
function checkSample(file, start, seconds = SAMPLE_SECONDS, ffmpeg = FFMPEG) {
  return new Promise((resolve) => {
    const args = ['-hide_banner', '-nostdin', '-v', 'error', '-ss', String(Math.max(0, Math.floor(start))), '-t', String(seconds), '-i', file, '-f', 'null', '-'];
    let err = '';
    let done = false;
    const finish = (lines) => { if (!done) { done = true; resolve(lines); } };
    let p;
    try { p = spawn(ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] }); } catch (e) { return finish([`No se pudo abrir ffmpeg: ${e.message}`]); }
    const timer = setTimeout(() => { try { p.kill(); } catch { /* ya terminó */ } finish(['ffmpeg tardó demasiado leyendo este pedazo']); }, 180000);
    p.stderr.on('data', (d) => { if (err.length < 20000) err += d; });
    p.on('error', (e) => { clearTimeout(timer); finish([e.code === 'ENOENT' ? 'No se encontró ffmpeg' : e.message]); });
    p.on('close', (code) => {
      clearTimeout(timer);
      const lines = [...new Set(err.split(/\r?\n/).map((l) => l.trim()).filter(Boolean))];
      if (code !== 0 && !lines.length) lines.push(`ffmpeg terminó con error (${code})`);
      finish(lines);
    });
  });
}

class Revision {
  constructor({ dataDir, mail = null, users = null, publicUrl = '', now = () => Date.now(), ffmpeg = FFMPEG, log = console }) {
    this.store = new JsonStore(path.join(dataDir, 'revision.json'));
    this.mail = mail;
    this.users = users;
    this.publicUrl = publicUrl;
    this.now = now;
    this.ffmpeg = ffmpeg;
    this.log = log;
    this.fondo = null; // turno de los trabajos de fondo, lo pone el server
    this.hasFfmpeg = () => true; // lo pone el server
    this.getLibrary = null;
    this.timer = null;
    this.status = { running: false, current: null, done: 0, total: 0, startedAt: null, waiting: null };
  }

  get settings() { return { enabled: true, from: 2, to: 6, ...(this.store.get('settings') || {}) }; }
  results() { return this.store.get('results') || {}; }

  saveSettings(body = {}) {
    const s = this.settings;
    if (typeof body.enabled === 'boolean') s.enabled = body.enabled;
    for (const k of ['from', 'to']) {
      if (body[k] === undefined) continue;
      const h = Math.floor(Number(body[k]));
      if (!(h >= 0 && h <= 23)) throw Object.assign(new Error('La hora va de 0 a 23'), { status: 400 });
      s[k] = h;
    }
    if (s.from === s.to) throw Object.assign(new Error('La hora de empezar y la de parar no pueden ser iguales'), { status: 400 });
    this.store.set('settings', s);
    this.store.saveNow();
    return s;
  }

  // ¿Es de madrugada (dentro de la ventana que eligió el administrador)?
  inWindow() {
    const { from, to } = this.settings;
    const h = new Date(this.now()).getHours();
    return from < to ? h >= from && h < to : h >= from || h < to;
  }

  fresh(it, r) { return r && r.size === it.size && r.mtime === it.mtime; }

  pending(library) {
    const res = this.results();
    return [...library.items.values()].filter((it) => it.kind === 'video' && !this.fresh(it, res[it.id]))
      // Lo más nuevo primero: es lo que más probablemente llegó cortado.
      .sort((a, b) => (b.mtime || 0) - (a.mtime || 0));
  }

  // Revisa un archivo: tres pedazos (inicio, mitad y final).
  async check(it) {
    const dur = Number(it.duration) || 0;
    const starts = dur > SAMPLE_SECONDS * 4 ? [0, dur / 2 - SAMPLE_SECONDS / 2, dur - SAMPLE_SECONDS - 5] : [0];
    const errors = [];
    for (const s of starts) {
      const lines = await checkSample(it.file, s, dur > SAMPLE_SECONDS * 4 ? SAMPLE_SECONDS : Math.max(SAMPLE_SECONDS, dur + 5), this.ffmpeg);
      for (const l of lines) if (errors.length < 6 && !errors.includes(l)) errors.push(l);
    }
    return errors;
  }

  start(getLibrary) {
    this.getLibrary = getLibrary;
    clearInterval(this.timer);
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.timer.unref?.();
  }

  stop() { clearInterval(this.timer); this.timer = null; }

  tick() {
    if (!this.getLibrary || this.status.running || !this.settings.enabled || !this.inWindow()) return;
    this.run(this.getLibrary()).catch((err) => this.log.error('[revisión]', err.message));
  }

  // force: «Revisar ahora» del panel (no espera la madrugada, pero sí el turno de los trabajos de fondo).
  async run(library, { force = false } = {}) {
    if (this.status.running) return { already: true };
    if (!this.hasFfmpeg()) return { error: 'Esto necesita ffmpeg instalado en el servidor' };
    const queue = this.pending(library);
    this.status = { running: true, current: null, done: 0, total: queue.length, startedAt: this.now(), waiting: null };
    const found = [];
    try {
      for (const it of queue) {
        if (!force && (!this.settings.enabled || !this.inWindow())) break;
        // Si hay alguien viendo o convirtiendo video, se deja para el próximo turno (cada 10 minutos).
        if (this.fondo && !this.fondo.take('revision')) { this.status.waiting = this.fondo.reason('revision'); break; }
        this.status.waiting = null;
        if (!library.items.has(it.id)) continue;
        try { if (!fs.statSync(it.file).isFile()) continue; } catch { continue; } // el disco no está: no es daño
        this.status.current = it.title || it.id;
        const errors = await this.check(it);
        const res = this.results();
        res[it.id] = { size: it.size, mtime: it.mtime, at: this.now(), ok: !errors.length, errors: errors.length ? errors : undefined };
        this.store.set('results', res);
        if (errors.length) found.push(it);
        this.status.done++;
      }
    } finally {
      if (this.fondo) this.fondo.free('revision');
      this.status.running = false;
      this.status.current = null;
      this.store.set('lastRun', this.now());
      this.store.saveNow();
    }
    if (found.length) this.log.log(`[revisión] ${found.length} archivo(s) con errores`);
    await this.notify(library).catch((err) => this.log.error('[revisión] correo:', err.message));
    return { checked: this.status.done, damaged: found.length };
  }

  // Correo a los administradores con los dañados que todavía no se avisaron.
  async notify(library) {
    const res = this.results();
    const told = new Set(this.store.get('notified') || []);
    const fresh = this.damaged(library).filter((d) => !told.has(d.id));
    if (!fresh.length || !this.mail || !this.mail.configured || !this.users) return 0;
    const to = this.users.list().filter((u) => u.admin && u.email).map((u) => u.email);
    if (!to.length) return 0;
    const lines = fresh.map((d) => `- ${d.title}\n  ${d.file}\n  ${d.errors[0] || ''}`);
    const text = `Hola:\n\nLa revisión de esta madrugada encontró ${fresh.length === 1 ? 'un archivo' : `${fresh.length} archivos`} con errores:\n\n${lines.join('\n')}\n\n` +
      'Pueden verse cortados, trabados o no abrir. Revísalos en el Panel de control de TicoVibes' +
      `${this.publicUrl ? ` (${String(this.publicUrl).replace(/\/+$/, '')}/#/control)` : ''}. TicoVibes no borró nada.\n\nTicoVibes`;
    for (const addr of to) await this.mail.send({ to: addr, subject: `TicoVibes: ${fresh.length} archivo(s) dañado(s)`, text });
    for (const d of fresh) told.add(d.id);
    // Se olvidan los avisos de lo que ya se arregló, para avisar otra vez si vuelve a fallar.
    this.store.set('notified', [...told].filter((id) => res[id] && !res[id].ok));
    this.store.saveNow();
    return fresh.length;
  }

  damaged(library) {
    const res = this.results();
    const out = [];
    for (const it of library.items.values()) {
      const r = res[it.id];
      if (it.kind !== 'video' || !r || r.ok || !this.fresh(it, r)) continue;
      const title = it.showId ? `${it.showName || 'Serie'} ${it.season ?? '?'}x${String(it.episode ?? '?').padStart(2, '0')}` : `${it.title || it.id}${it.year ? ` (${it.year})` : ''}`;
      out.push({ id: it.id, title, file: it.file, size: it.size, at: r.at, errors: r.errors || [] });
    }
    return out.sort((a, b) => b.at - a.at);
  }

  report(library) {
    const res = this.results();
    const videos = [...library.items.values()].filter((it) => it.kind === 'video');
    const checked = videos.filter((it) => this.fresh(it, res[it.id])).length;
    return { settings: this.settings, status: { ...this.status }, ffmpeg: this.hasFfmpeg(), lastRun: this.store.get('lastRun') || 0,
      videos: videos.length, checked, pending: videos.length - checked, damaged: this.damaged(library) };
  }

  // «Volver a revisar»: se olvida el resultado y entra en la próxima revisión.
  forget(id) {
    const res = this.results();
    const had = !!res[id];
    delete res[id];
    this.store.set('results', res);
    return had;
  }
}

module.exports = { Revision, checkSample };
