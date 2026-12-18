// Idea 9: traducir subtítulos al español. Idea 10: resumen «hasta donde voy» sin adelantar la trama.
//
// Traducir: de noche, a las películas y episodios que traen subtítulos solo en otro idioma (sueltos o internos,
// ya sacados por src/subtitulos.js) se les traduce una pista por bloques con el proveedor de IA (o con DeepL si
// ya está puesta su clave en Datos de internet). Se conservan los tiempos de cada línea. Queda como la pista
// «Español (traducido)» en data/subs-traducidos/<id>.srt y sale en todas las apps como cualquier otra.
//
// Resumen: la persona pausa (o vuelve a una serie) y pide «¿Qué ha pasado?». Se le manda al proveedor de IA
// SOLO lo dicho en los subtítulos hasta el minuto donde va (y las sinopsis de los episodios que ya vio), con
// la orden de no adelantar nada. Se hace en el momento (la persona espera), uno a la vez.
'use strict';

const fs = require('fs');
const path = require('path');
const { JsonStore } = require('./store');
const { TrabajoNocturno, parseCues, toSrt, plain, pickTrack } = require('./ia-servicios');

const VERSION = 1;
const LABEL = 'Español (traducido)';
const BLOCK = 30; // líneas por pedido a la IA
const DEEPL_BLOCK = 50; // DeepL acepta hasta 50 textos por pedido

const isSpanish = (s) => String(s.lang || '').toLowerCase().startsWith('es') || /espa/i.test(String(s.label || ''));

class Traductor extends TrabajoNocturno {
  constructor({ dataDir, ia, fondo, meta, online }) {
    super({ nombre: 'traducir', titulo: 'Traducir subtítulos al español', ia, fondo });
    this.dir = path.join(dataDir, 'subs-traducidos');
    this.store = new JsonStore(path.join(dataDir, 'subs-traducidos.json'));
    this.meta = meta;
    this.online = online;
    this.fetch = (...a) => globalThis.fetch(...a);
  }

  motor() {
    const c = this.ia.cfg();
    const deepl = !!(this.online && this.online.deeplKey);
    if (c.traductor === 'deepl') return deepl ? 'deepl' : null;
    if (c.traductor === 'ia') return this.ia.iaLista ? 'ia' : null;
    return this.ia.iaLista ? 'ia' : deepl ? 'deepl' : null;
  }

  puede() { return this.ia.on('traducir') && !!this.motor(); }

  valid(item) {
    const s = this.store.get(item.id);
    return s && s.v === VERSION && s.size === item.size && s.mtime === item.mtime ? s : null;
  }

  // ¿Le falta español y tiene otra pista completa para traducir?
  necesita(item) {
    if (!item || item.kind !== 'video' || !item.subtitles || !item.subtitles.length) return false;
    const own = item.subtitles.filter((s) => !s.translated);
    if (own.some((s) => isSpanish(s) && !s.forced)) return false;
    return item.subtitles.some((s, n) => !s.translated && !s.forced && item.subFiles && item.subFiles[n]);
  }

  pendientes() {
    return [...this.lib.items.values()].filter((it) => this.necesita(it) && !this.valid(it)).map((it) => it.id);
  }

  file(item) { return path.join(this.dir, `${item.id}.srt`); }

  // Agrega «Español (traducido)» a los videos que ya lo tienen hecho.
  apply(lib) { for (const it of lib.items.values()) if (it.kind === 'video') this.applyOne(it); }
  applyOne(item) {
    const s = this.valid(item);
    const file = this.file(item);
    if (!s || !s.ok || !fs.existsSync(file)) return;
    item.subtitles = item.subtitles || [];
    item.subFiles = item.subFiles || [];
    if (item.subFiles.includes(file)) return;
    item.subFiles.push(file);
    item.subtitles.push({ lang: 'es', label: LABEL, translated: true });
  }

  async hacer(id) {
    const item = this.lib.items.get(id);
    if (!item || !this.necesita(item) || this.valid(item)) return;
    const own = item.subtitles.map((s, n) => ({ s, n })).filter(({ s }) => !s.translated);
    const pick = own.find(({ s, n }) => !s.forced && item.subFiles[n] && String(s.lang || '').startsWith('en')) || own.find(({ s, n }) => !s.forced && item.subFiles[n]);
    const vtt = this.meta.subtitle(item, pick.n, 0);
    const cues = parseCues(vtt);
    if (!cues.length) { this.store.set(id, { v: VERSION, size: item.size, mtime: item.mtime, ok: false }); return; }
    const motor = this.motor();
    const texts = cues.map((c) => plain(c.text));
    const out = motor === 'deepl' ? await this.deepl(texts) : await this.conIa(texts, item);
    const translated = cues.map((c, i) => ({ start: c.start, end: c.end, text: (out[i] || '').trim() || c.text }));
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(this.file(item), toSrt(translated));
    this.store.set(id, { v: VERSION, size: item.size, mtime: item.mtime, ok: true, from: pick.s.lang || null, motor, lineas: cues.length, at: Date.now() });
    this.store.saveNow();
    this.applyOne(item);
    console.log(`[traducir] ${item.title}: ${cues.length} líneas al español (${motor})`);
  }

  // Traduce por bloques con el proveedor de IA. Si un bloque vuelve con otra cantidad de líneas, se parte en dos.
  async conIa(texts, item) {
    const out = new Array(texts.length);
    const titulo = item.showId ? `${item.showName || ''} (serie)` : `${item.title || ''}${item.year ? ` (${item.year})` : ''}`;
    const block = async (from, to) => {
      const lines = texts.slice(from, to);
      const sys = 'Eres traductor de subtítulos de cine al español latinoamericano neutro (como se habla en Costa Rica, sin voseo ni «vosotros»). ' +
        'Traduce cada texto con naturalidad y corto, como un subtítulo. No expliques nada. ' +
        `Responde SOLO con un JSON así: {"t": ["…", "…"]} con exactamente ${lines.length} textos, en el mismo orden.`;
      try {
        const r = await this.ia.chatJson([{ role: 'system', content: sys },
          { role: 'user', content: `Subtítulos de ${titulo}:\n${JSON.stringify({ t: lines })}` }], { temperature: 0.2, maxTokens: 120 + lines.join(' ').length });
        const arr = Array.isArray(r) ? r : r && (r.t || r.textos || r.traducciones);
        if (Array.isArray(arr) && arr.length === lines.length) { arr.forEach((x, i) => { out[from + i] = String(x || ''); }); return; }
      } catch (err) {
        if (err.status === 409 || /clave|dirección|modelo/.test(err.message)) throw err; // mal configurado: no sigue
        if (to - from <= 1) throw err;
      }
      if (to - from <= 1) { out[from] = lines[0]; return; } // se deja como estaba
      const mid = from + Math.ceil((to - from) / 2);
      await block(from, mid);
      await block(mid, to);
    };
    for (let i = 0; i < texts.length; i += BLOCK) await block(i, Math.min(texts.length, i + BLOCK));
    return out;
  }

  async deepl(texts) {
    const key = this.online.deeplKey;
    const host = process.env.DEEPL_API_URL || (key.endsWith(':fx') ? 'https://api-free.deepl.com' : 'https://api.deepl.com');
    const out = [];
    for (let i = 0; i < texts.length; i += DEEPL_BLOCK) {
      const part = texts.slice(i, i + DEEPL_BLOCK);
      const res = await this.fetch(`${host}/v2/translate`, { method: 'POST', signal: AbortSignal.timeout(60000),
        headers: { Authorization: `DeepL-Auth-Key ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: part, target_lang: 'ES' }) });
      if (res.status === 456) throw new Error('Se acabaron las letras gratis de este mes en DeepL');
      if (!res.ok) throw new Error(`DeepL respondió ${res.status}`);
      const data = await res.json();
      const tr = (data.translations || []).map((t) => t.text);
      if (tr.length !== part.length) throw new Error('DeepL devolvió otra cantidad de líneas');
      out.push(...tr);
    }
    return out;
  }
}

// ---------- Resumen «hasta donde voy» ----------
const LIMITE = 6500; // letras de diálogo que se mandan (los modelos chicos en la PC no aguantan más)

class Resumen {
  constructor({ ia, meta, library }) {
    this.ia = ia;
    this.meta = meta;
    this.library = library;
    this.cache = new Map();
    this.cola = Promise.resolve();
  }

  // Episodios de la serie en orden.
  episodios(showId) {
    return [...this.library.items.values()].filter((i) => i.showId === showId)
      .sort((a, b) => (a.season - b.season) || ((a.episode ?? 0) - (b.episode ?? 0)));
  }

  // Desde la ficha de una serie: dónde va la persona (el episodio a medias más reciente, o el último que terminó).
  puntoDeSerie(showId, progress) {
    const eps = this.episodios(showId);
    let best = null;
    for (const ep of eps) {
      const p = progress[ep.id];
      if (!p) continue;
      const t = p.finished ? (ep.duration || p.duration || 0) : p.t;
      if (!(t > 30)) continue;
      if (!best || (p.updatedAt || 0) > best.at) best = { item: ep, t, at: p.updatedAt || 0 };
    }
    return best;
  }

  // Lo que se le manda a la IA: diálogos hasta `t` y sinopsis de los episodios ya vistos antes de este.
  material(item, t, progress) {
    const n = pickTrack(item, 'es');
    let dialogo = '';
    if (n >= 0) {
      try {
        const cues = parseCues(this.meta.subtitle(item, n, 0)).filter((c) => c.end <= t + 1);
        const text = cues.map((c) => plain(c.text)).join(' ');
        dialogo = text.length > LIMITE ? `${text.slice(0, 1000)} […] ${text.slice(-(LIMITE - 1000))}` : text;
      } catch { dialogo = ''; }
    }
    const sinopsis = [];
    if (item.showId) {
      const eps = this.episodios(item.showId);
      const i = eps.findIndex((e) => e.id === item.id);
      for (const ep of eps.slice(0, Math.max(0, i))) {
        const p = progress[ep.id];
        const visto = p && (p.finished || (p.duration && p.t > p.duration * 0.6));
        if (visto && ep.plot) sinopsis.push(`T${ep.season}E${ep.episode ?? '?'} «${ep.title}»: ${ep.plot}`);
      }
    }
    return { dialogo, sinopsis: sinopsis.slice(-8) };
  }

  etiqueta(item) {
    if (item.showId) return `${item.showName || 'la serie'}, temporada ${item.season}, episodio ${item.episode ?? '?'} («${item.title}»)`;
    return `«${item.title}»${item.year ? ` (${item.year})` : ''}`;
  }

  async hastaAqui({ item, t, progress = {} }) {
    t = Math.max(0, Math.floor(Number(t) || 0));
    const key = `${item.id}|${Math.floor(t / 120)}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < 6 * 3600 * 1000) return hit.r;
    const { dialogo, sinopsis } = this.material(item, t, progress);
    if (!dialogo && !sinopsis.length) {
      throw Object.assign(new Error('Este video no tiene subtítulos ni sinopsis de lo que ya viste, así que no hay de dónde sacar el resumen.'), { status: 422 });
    }
    const min = Math.floor(t / 60);
    const sys = 'Eres el asistente de TicoVibes. Escribes en español sencillo de Costa Rica. ' +
      'Resumes lo que la persona YA VIO, sin adelantar nada: no menciones nada de lo que pasa después del punto indicado, ' +
      'no adivines el final ni des pistas aunque conozcas la historia. Usa solo la información que te doy.';
    const partes = [`Estoy viendo ${this.etiqueta(item)} y voy en el minuto ${min}.`];
    if (sinopsis.length) partes.push(`Sinopsis de los episodios que ya vi:\n${sinopsis.join('\n')}`);
    if (dialogo) partes.push(`Diálogos de este video hasta el minuto ${min}:\n${dialogo}`);
    partes.push('Hazme un resumen de 4 a 7 frases de lo que ha pasado hasta aquí: quiénes son los personajes principales y en qué quedó la historia. Nada de lo que viene después.');
    const job = this.cola.then(() => this.ia.chat([{ role: 'system', content: sys }, { role: 'user', content: partes.join('\n\n') }],
      { temperature: 0.3, maxTokens: 450, timeoutMs: 300000 }));
    this.cola = job.catch(() => {});
    const r = await job;
    const out = { texto: r.content, hasta: { id: item.id, t, etiqueta: item.showId ? `T${item.season}E${item.episode ?? '?'} · minuto ${min}` : `minuto ${min}` },
      fuentes: { subtitulos: !!dialogo, sinopsis: sinopsis.length } };
    this.cache.set(key, { at: Date.now(), r: out });
    if (this.cache.size > 200) this.cache.delete(this.cache.keys().next().value);
    return out;
  }
}

module.exports = { Traductor, Resumen, LABEL };
