// Traducción y pronunciación de letras (como Apple Music).
//   - Traducción: la letra pasa al español; si ya está en español, al inglés. Con el traductor que se elija en
//     ⚙ Datos de internet (DeepL o LibreTranslate, ver online.js). Se traduce UNA vez por canción y se guarda en
//     data/traducciones/<canción>.json, así no se gastan letras del plan gratis cada vez.
//   - Pronunciación: japonés (kana) y coreano (hangul) con letras latinas, con la tabla de romanizar.js. No usa
//     internet y no se guarda (es instantáneo).
'use strict';

const fs = require('fs');
const path = require('path');
const { romanize } = require('./romanizar');

// ¿Parece español? Palabras muy comunes y letras propias. Solo sirve para no gastar un pedido de más.
const ES_WORDS = new Set(['que', 'de', 'la', 'el', 'y', 'en', 'los', 'las', 'mi', 'tu', 'te', 'me', 'por', 'con', 'para', 'una', 'yo', 'no',
  'es', 'se', 'lo', 'como', 'pero', 'amor', 'corazón', 'quiero', 'cuando', 'porque', 'eres', 'estoy', 'vida', 'sin', 'más', 'todo']);
const EN_WORDS = new Set(['the', 'and', 'you', 'i', 'to', 'my', 'me', 'of', 'in', 'it', 'is', 'love', 'your', 'on', "i'm", 'be', 'we', 'all', 'with', 'baby', 'oh', 'know', 'can', "don't"]);
function looksSpanish(lines) {
  const words = lines.join(' ').toLowerCase().split(/[^a-záéíóúñü']+/).filter(Boolean);
  if (!words.length) return false;
  let es = 0, en = 0;
  for (const w of words) { if (ES_WORDS.has(w)) es++; if (EN_WORDS.has(w)) en++; }
  if (/[ñ¿¡]/.test(lines.join(' '))) es += 3;
  return es > en * 1.5 && es >= 3;
}

// Las líneas de la letra: las sincronizadas si hay; si no, la letra simple por renglones.
function linesOf(lyrics) {
  if (!lyrics) return [];
  if (lyrics.synced && lyrics.synced.length) return lyrics.synced.map((l) => String(l.text || ''));
  return String(lyrics.plain || '').split(/\r?\n/);
}

class Traducciones {
  constructor({ dataDir, online }) {
    this.dir = path.join(dataDir, 'traducciones');
    fs.mkdirSync(this.dir, { recursive: true });
    this.online = online;
    this.pending = new Map();
  }

  file(id) { return path.join(this.dir, `${id}.json`); }
  cached(id) { try { return JSON.parse(fs.readFileSync(this.file(id), 'utf8')); } catch { return {}; } }

  // { lines: [traducción por línea, en el mismo orden], from, to, source }. force: volver a traducir.
  async translate(item, lyrics, { force = false } = {}) {
    const lines = linesOf(lyrics);
    if (!lines.some((l) => l.trim())) throw Object.assign(new Error('Esta canción no tiene letra'), { status: 404 });
    const sig = lines.join('\n').length; // si la letra cambia (otro .lrc), se traduce de nuevo
    const c = this.cached(item.id);
    if (!force && c.lines && c.sig === sig) return { lines: c.lines, from: c.from, to: c.to, source: c.source, cached: true };
    if (this.pending.has(item.id)) return this.pending.get(item.id);
    const job = (async () => {
      // Solo las líneas con texto se mandan (las vacías quedan vacías).
      const idx = lines.map((l, i) => (l.trim() ? i : -1)).filter((i) => i >= 0);
      const texts = idx.map((i) => lines[i]);
      let to = looksSpanish(texts) ? 'en' : 'es';
      let r = await this.online.translateLines(texts, to);
      // Ya estaba en español (lo dice el traductor): mejor al inglés.
      if (r.ok && to === 'es' && r.from === 'es') { to = 'en'; r = await this.online.translateLines(texts, to); }
      if (!r.ok) throw Object.assign(new Error(r.error), { status: 502 });
      const out = lines.map(() => '');
      idx.forEach((i, k) => { out[i] = r.texts[k]; });
      const saved = { sig, lines: out, from: r.from || null, to, source: this.online.lyricsTranslator, at: Date.now() };
      fs.writeFileSync(this.file(item.id), JSON.stringify(saved));
      return { lines: out, from: saved.from, to, source: saved.source, cached: false };
    })().finally(() => this.pending.delete(item.id));
    this.pending.set(item.id, job);
    return job;
  }

  // Pronunciación (japonés/coreano). null si la letra no tiene esas letras.
  pronounce(lyrics) {
    const lines = linesOf(lyrics);
    return romanize(lines);
  }
}

module.exports = { Traducciones, looksSpanish, linesOf };
