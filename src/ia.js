// Proveedor de inteligencia artificial que configura el administrador (⚙ Inteligencia artificial).
// Es opcional: sin nada puesto, TicoVibes funciona igual con sus propios métodos sin IA.
//
// Dos servicios, cada uno con su dirección, clave y modelo:
//   - embeddings (convertir un texto en números para buscar «por significado»),
//   - modelo de lenguaje (chat, para armar playlists por descripción).
// Sirven los dos tipos más comunes: la API compatible con OpenAI (/v1/embeddings, /v1/chat/completions: OpenAI,
// LM Studio, llama.cpp server, LocalAI, vLLM…) y Ollama (/api/embed, /api/chat). Lo normal en el mini PC es
// Ollama en la misma PC (http://127.0.0.1:11434) con un modelo pequeño de embeddings (nomic-embed-text).
// También guarda la dirección de AudioMuse-AI (canciones parecidas por sonido), si el admin lo instaló al lado.
//
// Las claves se guardan en data\ia.json y nunca se mandan al navegador. Para pruebas, las variables de entorno
// IA_EMBED_URL, IA_EMBED_MODEL, IA_EMBED_KEY, IA_CHAT_URL, IA_CHAT_MODEL, IA_CHAT_KEY y AUDIOMUSE_URL ponen
// valores por defecto.
'use strict';

const path = require('path');
const { JsonStore } = require('./store');

const FIELDS = ['embedUrl', 'embedModel', 'embedKey', 'embedType', 'chatUrl', 'chatModel', 'chatKey', 'chatType', 'audiomuseUrl'];
const ENV = {
  embedUrl: 'IA_EMBED_URL', embedModel: 'IA_EMBED_MODEL', embedKey: 'IA_EMBED_KEY', embedType: 'IA_EMBED_TYPE',
  chatUrl: 'IA_CHAT_URL', chatModel: 'IA_CHAT_MODEL', chatKey: 'IA_CHAT_KEY', chatType: 'IA_CHAT_TYPE', audiomuseUrl: 'AUDIOMUSE_URL',
};
const clean = (u) => String(u || '').trim().replace(/\/+$/, '');

// ¿Ollama u OpenAI? Si el admin no lo dice: el puerto 11434 o una ruta /api es Ollama; lo demás, OpenAI.
function typeOf(url, type) {
  if (type === 'ollama' || type === 'openai') return type;
  return /:11434\b|\/api$/.test(url) ? 'ollama' : 'openai';
}
function openaiBase(url) { return /\/v\d+$/.test(url) ? url : `${url}/v1`; }
function ollamaBase(url) { return url.replace(/\/api$/, ''); }

class Ia {
  constructor({ dataDir }) {
    this.store = new JsonStore(path.join(dataDir, 'ia.json'));
    this.lastError = { embed: null, chat: null };
  }

  get(k) {
    const v = this.store.get(k);
    return v != null && v !== '' ? v : process.env[ENV[k]] || '';
  }

  get embedReady() { return !!(clean(this.get('embedUrl')) && this.get('embedModel')); }
  get chatReady() { return !!(clean(this.get('chatUrl')) && this.get('chatModel')); }
  get audiomuseUrl() { return clean(this.get('audiomuseUrl')); }

  // Lo que ve el administrador (sin claves).
  publicSettings() {
    return {
      embedUrl: clean(this.get('embedUrl')), embedModel: this.get('embedModel'), embedType: this.get('embedType') || 'auto', embedKey: !!this.get('embedKey'),
      chatUrl: clean(this.get('chatUrl')), chatModel: this.get('chatModel'), chatType: this.get('chatType') || 'auto', chatKey: !!this.get('chatKey'),
      audiomuseUrl: this.audiomuseUrl, embedReady: this.embedReady, chatReady: this.chatReady, lastError: this.lastError,
    };
  }

  // Guarda lo que mande el administrador. Una clave vacía no borra la guardada; para borrarla se manda null.
  saveSettings(body = {}) {
    for (const k of FIELDS) {
      if (!(k in body)) continue;
      const v = body[k];
      if (k.endsWith('Key')) {
        if (v === null) this.store.delete(k);
        else if (typeof v === 'string' && v.trim()) this.store.set(k, v.trim());
        continue;
      }
      if (k.endsWith('Url')) {
        const u = clean(v);
        if (u && !/^https?:\/\//i.test(u)) throw Object.assign(new Error('La dirección debe empezar con http:// o https://'), { status: 400 });
        this.store.set(k, u);
      } else this.store.set(k, String(v == null ? '' : v).trim().slice(0, 200));
    }
    this.store.saveNow();
    return this.publicSettings();
  }

  async post(url, body, key, timeoutMs) {
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
    if (key) headers.Authorization = `Bearer ${key}`;
    const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    if (res.status === 401 || res.status === 403) throw new Error('El servicio de IA dice que la clave no es válida');
    if (res.status === 404) throw new Error('El servicio de IA no tiene ese modelo o esa dirección no es la correcta');
    if (!res.ok) throw new Error(`El servicio de IA respondió ${res.status}`);
    return res.json();
  }

  // Textos -> vectores (uno por texto). Lanza un error si no está configurado o si falla.
  async embed(texts) {
    if (!this.embedReady) throw Object.assign(new Error('No hay servicio de embeddings configurado'), { status: 409 });
    const url = clean(this.get('embedUrl'));
    const model = this.get('embedModel');
    try {
      let out;
      if (typeOf(url, this.get('embedType')) === 'ollama') {
        const r = await this.post(`${ollamaBase(url)}/api/embed`, { model, input: texts }, this.get('embedKey'), 120000);
        out = r.embeddings;
      } else {
        const r = await this.post(`${openaiBase(url)}/embeddings`, { model, input: texts }, this.get('embedKey'), 120000);
        out = (r.data || []).sort((a, b) => (a.index || 0) - (b.index || 0)).map((d) => d.embedding);
      }
      if (!Array.isArray(out) || out.length !== texts.length || !out.every((v) => Array.isArray(v) && v.length)) {
        throw new Error('El servicio de IA no devolvió los vectores');
      }
      this.lastError.embed = null;
      return out;
    } catch (err) {
      this.lastError.embed = /fetch failed|ECONNREFUSED|ENOTFOUND|aborted|timeout/i.test(`${err.message} ${err.cause || ''}`)
        ? 'No se pudo conectar con el servicio de embeddings (¿está encendido?)' : err.message;
      throw new Error(this.lastError.embed);
    }
  }

  // Conversación -> texto de respuesta. json: pide que conteste solo JSON.
  async chat(messages, { json = false, temperature = 0.4 } = {}) {
    if (!this.chatReady) throw Object.assign(new Error('No hay modelo de lenguaje configurado'), { status: 409 });
    const url = clean(this.get('chatUrl'));
    const model = this.get('chatModel');
    try {
      let text;
      if (typeOf(url, this.get('chatType')) === 'ollama') {
        const r = await this.post(`${ollamaBase(url)}/api/chat`, { model, messages, stream: false, format: json ? 'json' : undefined, options: { temperature } },
          this.get('chatKey'), 300000);
        text = r.message && r.message.content;
      } else {
        const body = { model, messages, temperature };
        if (json) body.response_format = { type: 'json_object' };
        const r = await this.post(`${openaiBase(url)}/chat/completions`, body, this.get('chatKey'), 300000);
        text = r.choices && r.choices[0] && r.choices[0].message && r.choices[0].message.content;
      }
      if (typeof text !== 'string') throw new Error('El modelo de lenguaje no contestó');
      this.lastError.chat = null;
      return text;
    } catch (err) {
      this.lastError.chat = /fetch failed|ECONNREFUSED|ENOTFOUND|aborted|timeout/i.test(`${err.message} ${err.cause || ''}`)
        ? 'No se pudo conectar con el modelo de lenguaje (¿está encendido?)' : err.message;
      throw new Error(this.lastError.chat);
    }
  }

  // Botón «Probar» de la pantalla del administrador.
  async test(which) {
    try {
      if (which === 'chat') {
        const t = await this.chat([{ role: 'user', content: 'Contesta solo con la palabra: listo' }], { temperature: 0 });
        return { ok: true, text: t.trim().slice(0, 80) };
      }
      const [v] = await this.embed(['prueba de TicoVibes']);
      return { ok: true, dims: v.length };
    } catch (err) { return { ok: false, error: err.message }; }
  }
}

// Saca el primer objeto JSON de lo que contestó un modelo (a veces lo envuelven en ```json … ```).
function parseJsonReply(text) {
  const s = String(text || '');
  try { return JSON.parse(s); } catch { /* sigue */ }
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(s.slice(a, b + 1)); } catch { /* nada */ } }
  return null;
}

// Coseno entre dos vectores (arrays o Float32Array).
function cosine(a, b) {
  let dot = 0; let na = 0; let nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

module.exports = { Ia, cosine, parseJsonReply, typeOf };
