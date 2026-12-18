// Etiquetas, carátulas, subtítulos y progreso de reproducción.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { JsonStore } = require('./store');
const { probe, extractImage } = require('./transcode');
const { lang2, trackLabel } = require('./idiomas');

class Meta {
  constructor({ dataDir }) {
    this.dataDir = dataDir;
    this.artDir = path.join(dataDir, 'art');
    fs.mkdirSync(this.artDir, { recursive: true });
    this.tags = new JsonStore(path.join(dataDir, 'metadata.json'));
    this.progress = new JsonStore(path.join(dataDir, 'progress.json'));
    this.ffmpeg = false;
    this.noArt = new Set();
    this.artJobs = new Map();
    this.status = { running: false, done: 0, total: 0 };
  }

  // ---------- Etiquetas ----------
  apply(item, info) {
    if (info.duration) item.duration = Math.round(info.duration);
    if (info.width) { item.width = info.width; item.height = info.height; item.hdr = !!info.hdr; item.videoCodec = info.video; }
    item.hasEmbeddedArt = !!info.hasEmbeddedArt;
    item.audioCodec = info.audio || null;
    item.channels = info.channels || null;
    item.atmos = !!info.atmos;
    if (item.kind === 'video') {
      // Idiomas del audio para elegir mientras se ve (solo si hay más de uno).
      const tracks = info.audioTracks || [];
      // Idioma del audio principal (para decidir si hacen falta subtítulos).
      item.audioLang = tracks[0] ? lang2(tracks[0].lang) || undefined : undefined;
      item.audioTracks = tracks.length > 1
        ? tracks.map((t) => ({ n: t.n, lang: lang2(t.lang) || t.lang || null, label: trackLabel({ ...t, kind: 'audio' }),
          default: !!t.default }))
        : undefined;
    }
    if (item.kind !== 'audio' || !info.tags) return;
    const t = info.tags;
    if (t.title) item.title = t.title;
    item.artist = t.artist || null;
    item.albumArtist = t.albumArtist || null;
    item.album = t.album || null;
    item.track = t.track;
    item.disc = t.disc;
    item.year = t.year;
    // Géneros de la etiqueta ("Pop; Rock" o "Pop/Rock"): Explorar los usa para sugerir lo que no escucha.
    if (t.genre) item.genres = String(t.genre).split(/\s*[;,/]\s*/).map((g) => g.trim()).filter(Boolean).slice(0, 4);
  }

  // Lee etiquetas en segundo plano. Lo que ya se leyó antes sale del caché al instante.
  async enrich(library) {
    return this.enrichItems(library.items.values());
  }

  async enrichItems(items) {
    const pending = [];
    for (const item of items) {
      const cached = this.tags.get(item.id);
      // v5: también guarda el género de la música; lo leído con versiones anteriores se vuelve a leer.
      // v6 (solo videos): además las pistas de audio y subtítulos con su idioma.
      const want = item.kind === 'video' ? 6 : 5;
      if (cached && cached.v >= want && cached.size === item.size && cached.mtime === item.mtime) this.apply(item, cached);
      else pending.push(item);
    }
    if (!this.ffmpeg || !pending.length) return;
    this.status = { running: true, done: 0, total: pending.length };
    const started = Date.now();
    await Promise.all(pending.map(async (item) => {
      const info = await probe(item.file);
      this.status.done++;
      if (!info) return;
      const { duration, hasEmbeddedArt, tags, width, height, hdr, video, audio, audioProfile, channels, atmos, audioTracks, subStreams } = info;
      this.tags.set(item.id, { v: 6, size: item.size, mtime: item.mtime, duration, hasEmbeddedArt, tags, width, height, hdr, video,
        audio, audioProfile, channels, atmos, audioTracks, subStreams });
      this.apply(item, info);
    }));
    this.status.running = false;
    this.tags.saveNow();
    console.log(`[etiquetas] ${pending.length} archivos leídos en ${Math.round((Date.now() - started) / 1000)} s`);
  }

  // "Actualizar álbum": olvida etiquetas y carátulas guardadas para volver a leerlas del archivo.
  forget(items, { tags = true } = {}) {
    for (const item of items) {
      if (tags) this.tags.delete(item.id);
      const key = this.artKey(item);
      this.noArt.delete(key);
      try { fs.unlinkSync(path.join(this.artDir, `${key}.jpg`)); } catch {}
    }
  }

  // ---------- Carátulas y miniaturas ----------
  // Las canciones de un mismo álbum comparten carátula.
  artKey(item) {
    if (item.kind !== 'audio') return item.id;
    const key = `${path.dirname(item.file)}|${item.album || ''}`;
    return crypto.createHash('sha1').update(key).digest('hex').slice(0, 16);
  }

  // Devuelve la ruta de una imagen para el elemento, o null si no hay.
  async art(item) {
    if (item.imageFile) return item.imageFile;
    if (!this.ffmpeg) return null;
    const key = this.artKey(item);
    const out = path.join(this.artDir, `${key}.jpg`);
    if (fs.existsSync(out)) return out;
    if (this.noArt.has(key)) return null;
    if (item.kind === 'audio' && item.hasEmbeddedArt === false) return null;

    if (!this.artJobs.has(key)) {
      const job = (async () => {
        const opts = item.kind === 'video'
          ? { seekSeconds: item.duration ? Math.min(Math.round(item.duration * 0.15), 300) : 10, width: 480 }
          : { width: 400 };
        let ok = await extractImage(item.file, out, opts);
        // Videos muy cortos: el segundo elegido puede no existir; probamos con el primero.
        if ((!ok || !fs.existsSync(out)) && item.kind === 'video') ok = await extractImage(item.file, out, { seekSeconds: 0 });
        if (!ok || !fs.existsSync(out)) { this.noArt.add(key); return null; }
        return out;
      })().finally(() => this.artJobs.delete(key));
      this.artJobs.set(key, job);
    }
    return this.artJobs.get(key);
  }

  // ---------- Subtítulos ----------
  // Convierte .srt a WebVTT (lo que entiende el navegador). offset: segundos a restar,
  // para videos convertidos que empezaron a mitad.
  subtitle(item, index, offset = 0) {
    const file = item.subFiles[index];
    if (!file) return null;
    const buf = fs.readFileSync(file);
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
    } catch {
      text = new TextDecoder('windows-1252').decode(buf); // típico en .srt en español
    }
    // Ajuste automático (src/sincronizar.js): corrimiento y escala guardados para esta pista.
    return toVtt(text, offset, this.subShift ? this.subShift(item, index) : null);
  }

  // ---------- Progreso ----------
  // Cada usuario tiene su propio progreso: { [userId]: { [itemId]: { t, duration, finished, updatedAt } } }
  progressFor(userId) {
    return this.progress.get(`u:${userId}`) || {};
  }

  // updatedAt (opcional): cuándo se vio de verdad. Las apps lo mandan al recuperar la conexión con lo
  // que se vio sin internet; si en el servidor ya hay algo más nuevo, ese avance viejo se ignora.
  saveProgress(userId, id, t, duration, updatedAt = null) {
    if (!(t > 0)) return false;
    const mine = { ...this.progressFor(userId) };
    const when = updatedAt > 0 ? Math.min(updatedAt, Date.now()) : Date.now();
    if (updatedAt > 0 && mine[id] && mine[id].updatedAt > when) return false;
    const finished = duration > 0 && t > duration - Math.max(30, duration * 0.05);
    mine[id] = finished
      ? { t: 0, duration, finished: true, updatedAt: when }
      : { t: Math.round(t), duration: duration || null, updatedAt: when };
    this.progress.set(`u:${userId}`, mine);
    return true;
  }

  resetProgress(userId, id) {
    const mine = { ...this.progressFor(userId) };
    delete mine[id];
    this.progress.set(`u:${userId}`, mine);
  }

  // Versiones anteriores guardaban un solo progreso para todos: se le asigna al primer administrador.
  migrateProgress(userId) {
    const old = Object.entries(this.progress.all()).filter(([k]) => !k.startsWith('u:'));
    if (!old.length) return;
    const mine = { ...this.progressFor(userId) };
    for (const [k, v] of old) { mine[k] = v; this.progress.delete(k); }
    this.progress.set(`u:${userId}`, mine);
    this.progress.saveNow();
  }
}

function parseTime(s) {
  const m = /(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/.exec(s);
  if (!m) return null;
  return (Number(m[1] || 0) * 3600) + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, '0')) / 1000;
}

function fmtTime(sec) {
  sec = Math.max(0, sec);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  const ms = Math.round((sec - Math.floor(sec)) * 1000);
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(h)}:${p(m)}:${p(s)}.${p(Math.min(ms, 999), 3)}`;
}

function toVtt(text, offset = 0, adj = null) {
  const map = (t) => (adj ? t * (adj.scale || 1) + (adj.offset || 0) : t);
  const lines = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n');
  const out = ['WEBVTT', ''];
  let skipCue = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (i === 0 && line.startsWith('WEBVTT')) continue;
    const m = /^\s*(\S+)\s+-->\s+(\S+)(.*)$/.exec(line);
    if (m) {
      let a = parseTime(m[1]);
      let b = parseTime(m[2]);
      if (a == null || b == null) { out.push(line); continue; }
      a = map(a); b = map(b);
      skipCue = b - offset <= 0;
      if (skipCue) {
        if (/^\d+$/.test(out[out.length - 1] || '')) out.pop(); // número de la línea saltada
        continue;
      }
      out.push(`${fmtTime(a - offset)} --> ${fmtTime(b - offset)}${m[3].replace(/X1:.*$/, '')}`);
      continue;
    }
    if (skipCue) { if (line.trim() === '') skipCue = false; continue; }
    out.push(line);
  }
  return out.join('\n');
}

module.exports = { Meta, toVtt };
