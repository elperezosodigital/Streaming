// Idea 12: locutor que presenta las canciones (como un DJ de radio).
//
// Cada persona lo enciende en su perfil. Mientras suena una canción, la app pide aquí la presentación de las
// siguientes (las del autoplay o la fila): el proveedor de IA escribe una frase corta (quién canta, un dato del
// artista, la hora) y el motor de voz la convierte en audio (API compatible con OpenAI /audio/speech, o Piper en
// esta PC). Cuando termina una canción, la app pausa, suena la presentación y sigue con la que toca.
// Se prepara de antemano (una a la vez) para que nunca haya que esperar. Cada clip dura unas horas y se borra.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { JsonStore } = require('./store');

const VIVE_MS = 3 * 3600 * 1000; // los clips dicen la hora: después de un rato ya no sirven
const MAX_POR_PEDIDO = 3;

function horaTexto(d) {
  const h = d.getHours(); const m = d.getMinutes();
  const h12 = h % 12 || 12;
  const parte = h < 5 ? 'de la madrugada' : h < 12 ? 'de la mañana' : h < 19 ? 'de la tarde' : 'de la noche';
  return `${h12}:${String(m).padStart(2, '0')} ${parte}`;
}

class Locutor {
  constructor({ dataDir, ia, now = () => new Date() }) {
    this.dir = path.join(dataDir, 'locutor');
    this.store = new JsonStore(path.join(dataDir, 'locutor.json'));
    this.ia = ia;
    this.now = now;
    this.clips = new Map(); // `${userId}|${songId}` -> { estado, file, texto, at, error }
    this.cola = Promise.resolve();
  }

  get listo() { return this.ia.on('locutor') && this.ia.iaLista && this.ia.vozLista; }
  activo(userId) { return !!(this.store.get('usuarios') || {})[userId]; }
  setActivo(userId, on) {
    const u = { ...(this.store.get('usuarios') || {}) };
    if (on) u[userId] = true; else delete u[userId];
    this.store.set('usuarios', u);
    this.store.saveNow();
    return this.activo(userId);
  }

  texto(song, { prev = null, nombre = '', d = this.now() } = {}) {
    const datos = [`Canción: «${song.title}»`, song.artist ? `Artista: ${song.artist}` : '', song.album ? `Álbum: ${song.album}` : '',
      song.year ? `Año: ${song.year}` : '', (song.genres || song.genre) ? `Género: ${[].concat(song.genres || song.genre).join(', ')}` : ''].filter(Boolean);
    if (prev) datos.push(`Lo que acaba de sonar: «${prev.title}»${prev.artist ? ` de ${prev.artist}` : ''}`);
    datos.push(`Hora: ${horaTexto(d)}`);
    if (nombre) datos.push(`Quien escucha se llama ${nombre}`);
    return [
      { role: 'system', content: 'Eres el locutor de radio de TicoVibes, en Costa Rica: cálido, alegre y breve. Escribes SOLO lo que vas a decir en voz alta, ' +
        'en español de Costa Rica, sin emojis, sin comillas y sin acotaciones. Máximo 2 frases y 40 palabras. ' +
        'Presenta la canción que viene, di la hora y, si lo sabes con seguridad, un dato corto y real del artista. Nunca inventes datos.' },
      { role: 'user', content: datos.join('\n') },
    ];
  }

  key(userId, songId) { return `${userId}|${songId}`; }

  estado(userId, songId) {
    const c = this.clips.get(this.key(userId, songId));
    if (!c || Date.now() - c.at > VIVE_MS) return { listo: false, estado: c ? 'viejo' : 'nada' };
    if (c.estado !== 'listo') return { listo: false, estado: c.estado, error: c.error || undefined };
    return { listo: true, estado: 'listo', url: `/locutor/${path.basename(c.file)}`, texto: c.texto };
  }

  // Prepara las presentaciones de las próximas canciones (en orden, una a la vez).
  preparar({ user, songs, prev = null }) {
    const out = {};
    for (const song of songs.slice(0, MAX_POR_PEDIDO)) {
      const k = this.key(user.id, song.id);
      const c = this.clips.get(k);
      if (!c || (c.estado !== 'haciendo' && Date.now() - c.at > (c.estado === 'error' ? 10 * 60000 : VIVE_MS))) {
        this.clips.set(k, { estado: 'haciendo', at: Date.now() });
        const job = this.cola.then(() => this.hacer(k, song, { prev, nombre: user.name }));
        this.cola = job.catch(() => {});
      }
      out[song.id] = this.estado(user.id, song.id);
      prev = song;
    }
    this.limpiar();
    return out;
  }

  async hacer(k, song, opts) {
    try {
      const r = await this.ia.chat(this.texto(song, opts), { temperature: 0.8, maxTokens: 120, timeoutMs: 120000 });
      const texto = r.content.replace(/[*_#"“”«»]/g, '').replace(/\s+/g, ' ').trim().slice(0, 400);
      if (!texto) throw new Error('La IA no escribió nada');
      const file = await this.ia.voz(texto, path.join(this.dir, crypto.randomBytes(12).toString('hex')));
      this.clips.set(k, { estado: 'listo', file, texto, at: Date.now() });
    } catch (err) {
      this.clips.set(k, { estado: 'error', error: err.message, at: Date.now() });
      console.warn(`[locutor] ${err.message}`);
    }
  }

  // Ruta del clip pedido por /locutor/<nombre> (solo nombres hechos aquí).
  archivo(name) {
    if (!/^[a-f0-9]{24}\.(mp3|m4a|wav)$/.test(name)) return null;
    const f = path.join(this.dir, name);
    return fs.existsSync(f) ? f : null;
  }

  limpiar() {
    const now = Date.now();
    for (const [k, c] of this.clips) {
      if (now - c.at > VIVE_MS) {
        if (c.file) fs.rm(c.file, { force: true }, () => {});
        this.clips.delete(k);
      }
    }
    if (now - (this.limpiado || 0) < 3600000) return;
    this.limpiado = now;
    try {
      for (const f of fs.readdirSync(this.dir)) {
        const full = path.join(this.dir, f);
        if (now - fs.statSync(full).mtimeMs > VIVE_MS) fs.rm(full, { force: true }, () => {});
      }
    } catch { /* todavía no hay carpeta */ }
  }

  // Para las pruebas.
  async idle() { await this.cola; }
}

module.exports = { Locutor, horaTexto };
