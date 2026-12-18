// Subtítulos generados por IA cuando un video no trae ninguno en el idioma preferido (como último recurso, igual
// que Bazarr con Whisper). Usa whisper.cpp, el mismo que ya detecta src/dialogo.js (docs/subtitulos-ia.md).
//
// - Solo de noche (horas que elige el administrador, de 1 a 6 a. m. por defecto) y con el turno de fondo
//   (src/fondo.js): uno a la vez y nunca mientras alguien ve video o se convierte algo.
// - Va en pedazos de 10 minutos: si alguien empieza a ver algo, para al terminar el pedazo y sigue después
//   desde ahí (lo avanzado queda guardado).
// - Whisper escribe en el idioma que se habla (no traduce al español). Por eso solo se generan para videos que no
//   tienen subtítulos ni en el idioma preferido ni en el idioma del audio.
// - El resultado queda en data\subs-ia\<id>.srt y aparece como pista «Generados (IA)» en todas las apps.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { JsonStore } = require('./store');
const { parseCues } = require('./frases');
const { langName } = require('./idiomas');

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const CHUNK = 600; // segundos por pedazo
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function runProc(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    let child;
    try { child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }); } catch (err) { return resolve({ ok: false, err: err.message }); }
    try { os.setPriority(child.pid, os.constants.priority.PRIORITY_LOW); } catch { /* sigue normal */ }
    let out = ''; let err = '';
    child.stdout.on('data', (d) => { out = (out + d).slice(-20000); });
    child.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, err: e.message }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ ok: code === 0, out, err }); });
  });
}

function fmt(sec) {
  sec = Math.max(0, sec);
  const ms = Math.round(sec * 1000);
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
}
function toSrt(cues) {
  return cues.map((c, i) => `${i + 1}\n${fmt(c.start)} --> ${fmt(c.end)}\n${c.text}\n`).join('\n');
}


class SubGen {
  constructor({ dataDir, dialogo }) {
    this.root = path.join(dataDir, 'subs-ia');
    this.store = new JsonStore(path.join(dataDir, 'subs-ia.json'));
    this.dialogo = dialogo;
    this.fondo = null;
    this.lib = null;
    this.urgent = [];
    this.current = null; // { id, title, done, total }
    this.now = () => new Date();
    this.checkMs = 5 * 60 * 1000;
  }

  // ---------- Ajustes ----------
  settings() {
    const s = this.store.get('ajustes') || {};
    return { on: s.on !== false, lang: s.lang || 'es', from: Number.isInteger(s.from) ? s.from : 1, to: Number.isInteger(s.to) ? s.to : 6, model: s.model || '' };
  }
  saveSettings(body = {}) {
    const s = this.settings();
    if (typeof body.on === 'boolean') s.on = body.on;
    if (typeof body.lang === 'string' && /^[a-z]{2}$/.test(body.lang)) s.lang = body.lang;
    for (const k of ['from', 'to']) if (body[k] !== undefined) { const h = Number(body[k]); if (Number.isInteger(h) && h >= 0 && h <= 23) s[k] = h; }
    this.store.set('ajustes', s);
    this.store.saveNow();
    if (this.lib) this.start(this.lib);
    return s;
  }
  isNight() {
    const { from, to } = this.settings();
    const h = this.now().getHours();
    return from === to ? true : from < to ? h >= from && h < to : h >= from || h < to;
  }

  done(id) { return (this.store.get('hechos') || {})[id] || null; }
  setDone(id, v) { const d = { ...(this.store.get('hechos') || {}) }; if (v) d[id] = v; else delete d[id]; this.store.set('hechos', d); }
  file(id) { return path.join(this.root, `${id}.srt`); }
  valid(item) {
    const d = this.done(item.id);
    return d && d.size === item.size && d.mtime === item.mtime && !d.error && fs.existsSync(this.file(item.id)) ? d : null;
  }

  // ¿Le hacen falta? Sin subtítulos (de personas) en el idioma preferido ni en el idioma del audio.
  needs(item) {
    if (!item || item.kind !== 'video' || this.valid(item)) return false;
    const d = this.done(item.id);
    if (d && d.error && d.size === item.size && Date.now() - (d.at || 0) < 7 * 86400000) return false; // falló hace poco
    const pref = this.settings().lang;
    const subs = (item.subtitles || []).filter((s) => !s.generated && !s.forced);
    const has = (l) => subs.some((s) => (s.lang || '').startsWith(l));
    if (has(pref)) return false;
    if (item.audioLang && has(item.audioLang)) return false;
    return true;
  }

  // Agrega los ya generados a la lista de subtítulos del video (al final).
  apply(lib) { for (const it of lib.items.values()) if (it.kind === 'video') this.applyOne(it); }
  applyOne(item) {
    const d = this.valid(item);
    if (!d) return;
    const file = this.file(item.id);
    item.subtitles = item.subtitles || [];
    item.subFiles = item.subFiles || [];
    if (item.subFiles.includes(file)) return;
    item.subFiles.push(file);
    item.subtitles.push({ lang: d.lang || null, label: d.lang && d.lang !== this.settings().lang ? `Generados (IA) · ${langName(d.lang) || d.lang.toUpperCase()}` : 'Generados (IA)', generated: true });
  }

  pendingList() {
    if (!this.lib) return [];
    return [...this.lib.items.values()].filter((i) => this.needs(i));
  }

  status() {
    const w = this.dialogo ? this.dialogo.status() : { ready: false };
    const hechos = Object.values(this.store.get('hechos') || {}).filter((d) => !d.error).length;
    return { ...this.settings(), whisper: w, night: this.isNight(), pending: this.lib ? this.pendingList().length : 0, done: hechos,
      current: this.current, urgent: this.urgent.length, waiting: this.waiting || null };
  }

  // El administrador lo pide para un video: va primero y sin esperar la noche (pero sí el turno de fondo).
  request(item) {
    if (!item || item.kind !== 'video') throw Object.assign(new Error('Solo se generan subtítulos de videos'), { status: 400 });
    const d = this.done(item.id);
    if (d && d.error) this.setDone(item.id, null);
    if (!this.urgent.includes(item.id) && !(this.current && this.current.id === item.id)) this.urgent.push(item.id);
    this.start(this.lib);
    return this.status();
  }

  remove(item) {
    this.setDone(item.id, null);
    fs.rm(this.file(item.id), { force: true }, () => {});
    item.subtitles = (item.subtitles || []).filter((s, i) => !(s.generated && (item.subFiles || [])[i] === this.file(item.id)));
    item.subFiles = (item.subFiles || []).filter((f) => f !== this.file(item.id));
    this.store.saveNow();
  }

  start(lib) {
    this.lib = lib || this.lib;
    if (this.loop || !this.lib) return;
    this.loop = this.run().catch((err) => console.error('[subtítulos IA]', err.message)).finally(() => { this.loop = null; });
  }

  async run() {
    for (;;) {
      const s = this.settings();
      let id = this.urgent[0];
      if (!id) {
        if (!s.on || !this.isNight()) { this.waiting = s.on ? 'esperando la noche' : null; return; }
        const next = this.pendingList()[0];
        if (!next) { this.waiting = null; return; }
        id = next.id;
      }
      const st = await this.dialogo.ensure();
      if (!st.ready) { this.waiting = 'falta instalar Whisper'; return; }
      const item = this.lib.items.get(id);
      if (!item) { this.urgent.shift(); continue; }
      if (this.fondo && !this.fondo.take('subtitulos-ia')) {
        this.waiting = this.fondo.reason('subtitulos-ia');
        await sleep(this.fondo.waitMs);
        continue;
      }
      this.waiting = null;
      let finished = false;
      try { finished = await this.generate(item); } catch (err) {
        console.error(`[subtítulos IA] ${item.title}: ${err.message}`);
        this.setDone(item.id, { size: item.size, mtime: item.mtime, error: err.message, at: Date.now() });
        finished = true;
      } finally { if (this.fondo) this.fondo.free('subtitulos-ia'); }
      if (finished) { this.urgent = this.urgent.filter((x) => x !== id); this.current = null; }
      else await sleep(this.fondo ? this.fondo.waitMs : 1000);
    }
  }

  // Genera (o sigue generando) un video. Devuelve true si terminó, false si paró para dejar pasar a alguien.
  async generate(item) {
    fs.mkdirSync(this.root, { recursive: true });
    const duration = item.duration || 0;
    if (!(duration > 0)) throw new Error('No se sabe cuánto dura el video');
    const key = `parcial:${item.id}`;
    let part = this.store.get(key);
    if (!part || part.size !== item.size || part.mtime !== item.mtime) part = { size: item.size, mtime: item.mtime, next: 0, cues: [], lang: null };
    const total = Math.ceil(duration / CHUNK);
    this.current = { id: item.id, title: item.title, done: Math.floor(part.next / CHUNK), total };
    const threads = String(Math.max(1, Math.min(8, os.cpus().length - 1)));
    const lang = item.audioLang || 'auto';
    while (part.next < duration) {
      const tag = crypto.randomBytes(5).toString('hex');
      const wav = path.join(os.tmpdir(), `tv-subia-${tag}.wav`);
      const base = path.join(os.tmpdir(), `tv-subia-${tag}`);
      try {
        const conv = await runProc(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-ss', String(part.next), '-t', String(CHUNK), '-i', item.file,
          '-map', '0:a:0', '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav], 20 * 60 * 1000);
        if (!conv.ok) throw new Error('ffmpeg no pudo sacar el audio');
        const r = await runProc(this.dialogo.tool, ['-m', this.dialogo.model, '-f', wav, '-l', lang, '-osrt', '-of', base, '-t', threads, '-np'], 4 * 3600 * 1000);
        if (!r.ok) throw new Error(`Whisper falló${r.err ? `: ${r.err.trim().split('\n').pop().slice(0, 160)}` : ''}`);
        let text = '';
        try { text = fs.readFileSync(`${base}.srt`, 'utf8'); } catch { /* sin voz en este pedazo */ }
        const detected = /auto-detected language:\s*([a-z]{2})/i.exec(r.err + r.out);
        if (detected && !part.lang) part.lang = detected[1].toLowerCase();
        for (const c of parseCues(text)) {
          if (/^\s*[[(].*[\])]\s*$/.test(c.text)) continue; // [Música], (aplausos)
          part.cues.push({ start: c.start + part.next, end: Math.min(c.end, CHUNK) + part.next, text: c.text });
        }
      } finally {
        for (const f of [wav, `${base}.srt`]) fs.rm(f, { force: true }, () => {});
      }
      part.next += CHUNK;
      this.current.done = Math.min(total, Math.ceil(part.next / CHUNK));
      this.store.set(key, part);
      this.store.saveNow();
      if (part.next < duration && this.fondo && this.fondo.busy()) return false; // alguien empezó a ver algo
    }
    const out = this.file(item.id);
    fs.writeFileSync(out, toSrt(part.cues));
    const finalLang = item.audioLang || part.lang || null;
    this.setDone(item.id, { size: item.size, mtime: item.mtime, lang: finalLang, lines: part.cues.length, at: Date.now(), model: path.basename(this.dialogo.model || '') });
    this.store.delete(key);
    this.store.saveNow();
    this.applyOne(item);
    if (this.onDone) this.onDone(item);
    console.log(`[subtítulos IA] ${item.title}: ${part.cues.length} líneas`);
    return true;
  }
}

module.exports = { SubGen, toSrt, CHUNK };
