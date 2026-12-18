// Servicios de inteligencia artificial de TicoVibes (ideas 9 a 16): el «proveedor de IA» que configura el
// administrador en la web, la voz (para el locutor), y el turno de los trabajos de noche.
//
// El server es un mini PC sin tarjeta gráfica, así que:
//   - Todo lo que usa IA habla con un servicio aparte con API compatible con OpenAI (/v1/chat/completions):
//     Ollama en la misma PC (http://localhost:11434/v1), LM Studio, OpenRouter, OpenAI… El admin pone la
//     dirección, la clave (si hace falta) y el modelo en ⚙ Bibliotecas → Inteligencia artificial.
//   - La voz: una API compatible con OpenAI (/v1/audio/speech) o Piper por línea de comandos en esta PC.
//   - Lo pesado (traducir subtítulos, capítulos, caras, fotos, mejorar imagen) corre DE NOCHE, uno a la vez,
//     con el turno de src/fondo.js (espera si alguien ve video, si se convierte algo o si el admin lo pausó).
//   - Sin servicio configurado, cada función queda apagada y la web dice cómo activarla.
// Para probar con servidores falsos: IA_URL, IA_KEY, IA_MODEL, TTS_URL, CARAS_URL y FOTOS_ML_URL dan los valores
// por defecto (lo que se guarda en la web manda).
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');
const { JsonStore } = require('./store');

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Funciones que el admin puede apagar una por una (todas encendidas; igual necesitan su servicio).
const FUNCIONES = {
  traducir: 'Traducir subtítulos al español',
  resumen: 'Resumen «hasta donde voy»',
  capitulos: 'Capítulos automáticos',
  locutor: 'Locutor que presenta las canciones',
  asistente: 'Asistente para conversar',
  caras: 'Quién aparece en pantalla',
  fotos: 'Fotos: búsqueda por texto y caras',
  mejorar: 'Mejorar la imagen de videos viejos',
  imagenes: 'Crear pósters y portadas que faltan',
};

const DEFAULTS = () => ({
  proveedor: { url: process.env.IA_URL || '', clave: process.env.IA_KEY || '', modelo: process.env.IA_MODEL || '' },
  // tipo: '' (sin voz), 'api' (compatible con OpenAI /audio/speech) o 'piper' (programa en esta PC).
  voz: { tipo: process.env.TTS_URL ? 'api' : '', url: process.env.TTS_URL || '', clave: process.env.TTS_KEY || '', modelo: 'tts-1', voz: 'alloy' },
  // Reconocimiento de caras compatible con CompreFace (servicio de reconocimiento, con su clave de API).
  caras: { url: process.env.CARAS_URL || '', clave: process.env.CARAS_KEY || '', cadaSegundos: 10, parecido: 0.85 },
  // Fotos: servidor de aprendizaje automático de Immich (immich-machine-learning, /predict) u otro compatible.
  fotosMl: { url: process.env.FOTOS_ML_URL || '', clave: '', clip: 'ViT-B-32__openai', rostros: 'buffalo_l' },
  // Mejorar imagen: 'auto' (Real-ESRGAN si está, si no ffmpeg), 'realesrgan' o 'ffmpeg'.
  escalador: { modo: 'auto', modelo: 'realesr-animevideov3', alto: 1080 },
  // Crear imágenes: servicio compatible con OpenAI (/v1/images/generations), por ejemplo gpt-image-1.
  imagenes: { url: process.env.IMAGENES_URL || '', clave: process.env.IMAGENES_KEY || '', modelo: process.env.IMAGENES_MODEL || '', tamano: '1024x1536' },
  // Horario de los trabajos pesados (horas, 0-23). Si «desde» y «hasta» son iguales: a cualquier hora.
  noche: { desde: 23, hasta: 6 },
  // Cómo se traducen los subtítulos: 'auto' (el proveedor de IA y, si no hay, DeepL), 'ia' o 'deepl'.
  traductor: 'auto',
  funciones: Object.fromEntries(Object.keys(FUNCIONES).map((k) => [k, true])),
});

// «http://localhost:11434» -> «http://localhost:11434/v1». Si ya trae una ruta (…/v1, …/api/v1) se respeta.
function baseUrl(u) {
  const s = String(u || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  try {
    const x = new URL(s);
    if (x.pathname === '' || x.pathname === '/') return `${s}/v1`;
  } catch { return ''; }
  return s;
}

function run(cmd, args, { timeout = 60000, input = null } = {}) {
  return new Promise((resolve) => {
    const child = execFile(cmd, args, { timeout, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) =>
      resolve({ ok: !err, out: String(stdout || ''), err: String(stderr || (err && err.message) || '') }));
    if (input != null) { child.stdin.on('error', () => {}); child.stdin.end(input); }
  });
}

// Prioridad baja para los programas de fondo: quien está viendo algo siempre gana.
function lowPriority(child) {
  try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* sigue normal */ }
}

// ---------- Subtítulos (lo usan la traducción, el resumen y los capítulos) ----------
function vttTime(s) {
  const m = /(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/.exec(s);
  if (!m) return null;
  return Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, '0')) / 1000;
}
// Texto SRT o WebVTT -> [{ start, end, text }].
function parseCues(text) {
  const out = [];
  const blocks = String(text || '').replace(/\r/g, '').split(/\n{2,}/);
  for (const b of blocks) {
    const lines = b.split('\n');
    const i = lines.findIndex((l) => l.includes('-->'));
    if (i < 0) continue;
    const [a, z] = lines[i].split('-->');
    const start = vttTime(a); const end = vttTime(z);
    if (start == null || end == null) continue;
    const t = lines.slice(i + 1).join('\n').trim();
    if (t) out.push({ start, end, text: t });
  }
  return out;
}
function srtTime(sec) {
  sec = Math.max(0, sec);
  const ms = Math.round(sec * 1000);
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
}
function toSrt(cues) {
  return cues.map((c, i) => `${i + 1}\n${srtTime(c.start)} --> ${srtTime(c.end)}\n${c.text}\n`).join('\n');
}
// Sin etiquetas de estilo (<i>, {\an8}) para mandárselo a la IA.
function plain(t) { return String(t || '').replace(/<[^>]+>|\{\\[^}]*\}/g, '').replace(/\s+/g, ' ').trim(); }

// Pista de subtítulos para leer: [índice, lang]. Prefiere `want` (p. ej. 'es'), si no inglés, si no la primera
// completa (las «forzadas» traen solo carteles).
function pickTrack(item, want) {
  const subs = item.subtitles || [];
  const full = subs.map((s, n) => ({ s, n })).filter(({ s, n }) => !s.forced && item.subFiles && item.subFiles[n]);
  const by = (fn) => full.find(({ s }) => fn(String(s.lang || '').toLowerCase(), String(s.label || '').toLowerCase()));
  const hit = (want && by((l, lab) => l.startsWith(want) || (want === 'es' && lab.includes('espa')))) || by((l) => l.startsWith('en')) || full[0];
  return hit ? hit.n : -1;
}

// ---------- Cosas de vectores (fotos) ----------
function cosine(a, b) {
  let s = 0; let na = 0; let nb = 0;
  for (let i = 0; i < a.length; i++) { s += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? s / Math.sqrt(na * nb) : 0;
}

class IaServicios {
  constructor({ dataDir, online = null, fetchImpl = null, now = () => new Date() }) {
    this.dataDir = dataDir;
    this.online = online;
    this.fetch = fetchImpl || ((...a) => globalThis.fetch(...a));
    this.now = now;
    this.store = new JsonStore(path.join(dataDir, 'ia-servicios.json'));
    this.tools = { piper: undefined, piperModel: undefined, realesrgan: undefined };
    this.checkedAt = 0;
    this.ffmpeg = true; // lo pone el server
  }

  // ---------- Ajustes ----------
  cfg() {
    const d = DEFAULTS();
    const s = this.store.all();
    const out = {};
    for (const k of Object.keys(d)) {
      out[k] = d[k] && typeof d[k] === 'object' ? { ...d[k], ...(s[k] || {}) } : (s[k] ?? d[k]);
    }
    // Si aquí no se puso proveedor pero sí el modelo de lenguaje de ⚙ Inteligencia artificial (data/ia.json,
    // búsquedas y playlists), se usa ese mismo: así el admin no tiene que ponerlo dos veces.
    if (!out.proveedor.url) {
      const otro = this.otroProveedor();
      if (otro) out.proveedor = { ...out.proveedor, ...otro, heredado: true };
    }
    return out;
  }

  otroProveedor() {
    try {
      const o = JSON.parse(fs.readFileSync(path.join(this.dataDir, 'ia.json'), 'utf8'));
      return o.chatUrl && o.chatModel ? { url: String(o.chatUrl), modelo: String(o.chatModel), clave: String(o.chatKey || '') } : null;
    } catch { return null; }
  }

  // Lo que ve la web: nunca las claves (solo si hay una guardada).
  publicSettings() {
    const c = this.cfg();
    const hide = (o) => { const { clave, ...rest } = o; return { ...rest, tieneClave: !!clave }; };
    return { ...c, proveedor: hide(c.proveedor), voz: hide(c.voz), caras: hide(c.caras), fotosMl: hide(c.fotosMl), imagenes: hide(c.imagenes), nombres: FUNCIONES };
  }

  // Guarda lo que venga. Las claves: texto nuevo la cambia, null la borra, vacío o ausente la deja.
  save(body = {}) {
    const c = this.cfg();
    const str = (v, max = 300) => String(v == null ? '' : v).trim().slice(0, max);
    const num = (v, lo, hi, def) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def; };
    const group = (name, fields) => {
      const b = body[name];
      if (!b || typeof b !== 'object') return;
      const cur = { ...c[name] };
      if (cur.heredado) { delete cur.heredado; cur.url = ''; cur.modelo = ''; cur.clave = ''; }
      for (const [f, kind] of Object.entries(fields)) {
        if (!(f in b)) continue;
        if (f === 'clave') { if (b.clave === null) cur.clave = ''; else if (str(b.clave)) cur.clave = str(b.clave, 500); continue; }
        if (kind === 'url') {
          const u = str(b[f], 500);
          if (u && !/^https?:\/\//i.test(u)) throw Object.assign(new Error('La dirección debe empezar con http:// o https://'), { status: 400 });
          cur[f] = u;
        } else if (Array.isArray(kind)) cur[f] = kind.includes(b[f]) ? b[f] : cur[f];
        else if (typeof kind === 'number') cur[f] = num(b[f], 0, kind, cur[f]);
        else cur[f] = str(b[f]);
      }
      this.store.set(name, cur);
    };
    group('proveedor', { url: 'url', clave: 1, modelo: '' });
    group('voz', { tipo: ['', 'api', 'piper'], url: 'url', clave: 1, modelo: '', voz: '' });
    group('caras', { url: 'url', clave: 1, cadaSegundos: 120, parecido: 1 });
    group('fotosMl', { url: 'url', clave: 1, clip: '', rostros: '' });
    group('escalador', { modo: ['auto', 'realesrgan', 'ffmpeg'], modelo: '', alto: 2160 });
    group('imagenes', { url: 'url', clave: 1, modelo: '', tamano: ['1024x1536', '1024x1024', '1536x1024'] });
    group('noche', { desde: 23, hasta: 23 });
    if (['auto', 'ia', 'deepl'].includes(body.traductor)) this.store.set('traductor', body.traductor);
    if (body.funciones && typeof body.funciones === 'object') {
      const f = { ...c.funciones };
      for (const k of Object.keys(FUNCIONES)) if (typeof body.funciones[k] === 'boolean') f[k] = body.funciones[k];
      this.store.set('funciones', f);
    }
    const cf = this.cfg();
    if (cf.caras.cadaSegundos < 2) { cf.caras.cadaSegundos = 2; this.store.set('caras', cf.caras); }
    this.store.saveNow();
    this.checkedAt = 0; // volver a buscar programas (Piper, Real-ESRGAN) por si cambió algo
    return this.publicSettings();
  }

  on(fn) { return this.cfg().funciones[fn] !== false; }
  get iaLista() { const p = this.cfg().proveedor; return !!(baseUrl(p.url) && p.modelo); }

  // ¿Es hora de los trabajos pesados? desde == hasta: a cualquier hora.
  esDeNoche(d = this.now()) {
    const { desde, hasta } = this.cfg().noche;
    const h = d.getHours();
    if (desde === hasta) return true;
    return desde < hasta ? h >= desde && h < hasta : h >= desde || h < hasta;
  }

  // ---------- Proveedor de IA (chat compatible con OpenAI) ----------
  // messages: [{ role, content }]. tools: herramientas (formato OpenAI). Devuelve { content, toolCalls, message }.
  async chat(messages, { tools = null, temperature = 0.4, maxTokens = 700, timeoutMs = 240000, json = false } = {}) {
    const p = this.cfg().proveedor;
    const base = baseUrl(p.url);
    if (!base || !p.modelo) throw Object.assign(new Error('Falta configurar el proveedor de IA (⚙ Bibliotecas → Inteligencia artificial)'), { status: 409 });
    const body = { model: p.modelo, messages, temperature, max_tokens: maxTokens, stream: false };
    if (tools && tools.length) { body.tools = tools; body.tool_choice = 'auto'; }
    if (json) body.response_format = { type: 'json_object' };
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
    if (p.clave) headers.Authorization = `Bearer ${p.clave}`;
    let res;
    try {
      res = await this.fetch(`${base}/chat/completions`, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      throw Object.assign(new Error(`No se pudo hablar con el proveedor de IA (${err.name === 'TimeoutError' ? 'tardó demasiado' : err.message})`), { status: 502 });
    }
    if (res.status === 401 || res.status === 403) throw Object.assign(new Error('El proveedor de IA dice que la clave no es válida'), { status: 502 });
    if (res.status === 404) throw Object.assign(new Error(`El proveedor de IA no encuentra el modelo «${p.modelo}» o la dirección no es la correcta`), { status: 502 });
    if (!res.ok) {
      const t = await res.text().catch(() => '');
      throw Object.assign(new Error(`El proveedor de IA respondió ${res.status}${t ? `: ${t.slice(0, 160)}` : ''}`), { status: 502 });
    }
    const data = await res.json().catch(() => null);
    const msg = data && data.choices && data.choices[0] && data.choices[0].message;
    if (!msg) throw Object.assign(new Error('El proveedor de IA no devolvió respuesta'), { status: 502 });
    // Algunos modelos «piensan» en voz alta dentro de <think>…</think>: eso no se muestra.
    const content = String(msg.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
    const toolCalls = (msg.tool_calls || []).map((tc) => {
      let args = {};
      try { args = typeof tc.function.arguments === 'string' ? JSON.parse(tc.function.arguments || '{}') : (tc.function.arguments || {}); } catch { args = {}; }
      return { id: tc.id || crypto.randomBytes(4).toString('hex'), name: tc.function && tc.function.name, args };
    }).filter((t) => t.name);
    return { content, toolCalls, message: { role: 'assistant', content: msg.content || '', tool_calls: msg.tool_calls } };
  }

  // Pide JSON y lo lee aunque el modelo lo envuelva en ```json … ```.
  async chatJson(messages, opts = {}) {
    const r = await this.chat(messages, { ...opts, json: opts.json !== false });
    const m = /\{[\s\S]*\}|\[[\s\S]*\]/.exec(r.content.replace(/```(?:json)?/g, ''));
    if (!m) throw Object.assign(new Error('El proveedor de IA no devolvió datos que se puedan leer'), { status: 502 });
    try { return JSON.parse(m[0]); } catch { throw Object.assign(new Error('El proveedor de IA devolvió datos con errores'), { status: 502 }); }
  }

  async probar() {
    try {
      const t0 = Date.now();
      const r = await this.chat([{ role: 'user', content: 'Responde solamente con la palabra: listo' }], { maxTokens: 20, timeoutMs: 120000 });
      return { ok: true, respuesta: r.content.slice(0, 80), ms: Date.now() - t0 };
    } catch (err) { return { ok: false, error: err.message }; }
  }

  // ---------- Programas en esta PC (Piper y Real-ESRGAN) ----------
  async detect(force = false) {
    if (!force && this.tools.piper !== undefined && Date.now() - this.checkedAt < 60000) return this.tools;
    this.checkedAt = Date.now();
    const win = process.platform === 'win32';
    const find = async (env, sub, exe, probeArgs) => {
      const name = win ? `${exe}.exe` : exe;
      const list = [env, path.join(this.dataDir, 'bin', sub, name), path.join(this.dataDir, 'bin', name)].filter(Boolean);
      for (const b of list) {
        if (!fs.existsSync(b)) continue;
        const r = await run(b, probeArgs, { timeout: 15000 });
        if (r.ok || /usage/i.test(r.out + r.err)) return b;
      }
      // En el PATH: se prueba directo.
      const r = await run(name, probeArgs, { timeout: 15000 });
      return r.ok || /usage/i.test(r.out + r.err) ? name : null;
    };
    this.tools.piper = await find(process.env.PIPER_PATH, 'piper', 'piper', ['--help']);
    const voices = path.join(this.dataDir, 'models', 'piper');
    let model = process.env.PIPER_MODEL || null;
    if (!model) {
      try { const f = fs.readdirSync(voices).filter((x) => x.endsWith('.onnx')).sort(); model = f.length ? path.join(voices, f.find((x) => /^es_/.test(x)) || f[0]) : null; } catch { model = null; }
    }
    this.tools.piperModel = model && fs.existsSync(model) ? model : null;
    this.tools.realesrgan = await find(process.env.REALESRGAN_PATH, 'realesrgan', 'realesrgan-ncnn-vulkan', ['-h']);
    return this.tools;
  }

  get vozLista() {
    const v = this.cfg().voz;
    if (v.tipo === 'api') return !!baseUrl(v.url);
    if (v.tipo === 'piper') return !!(this.tools.piper && this.tools.piperModel);
    return false;
  }

  // Convierte texto en voz y lo guarda en `out` (sin extensión). Devuelve la ruta con su extensión.
  async voz(text, out) {
    await this.detect();
    const v = this.cfg().voz;
    fs.mkdirSync(path.dirname(out), { recursive: true });
    if (v.tipo === 'api') {
      const base = baseUrl(v.url);
      if (!base) throw Object.assign(new Error('Falta la dirección del servicio de voz'), { status: 409 });
      const headers = { 'Content-Type': 'application/json' };
      if (v.clave) headers.Authorization = `Bearer ${v.clave}`;
      let res;
      try {
        res = await this.fetch(`${base}/audio/speech`, { method: 'POST', headers, signal: AbortSignal.timeout(120000),
          body: JSON.stringify({ model: v.modelo || 'tts-1', voice: v.voz || 'alloy', input: text, response_format: 'mp3' }) });
      } catch (err) { throw Object.assign(new Error(`No se pudo hablar con el servicio de voz (${err.message})`), { status: 502 }); }
      if (!res.ok) throw Object.assign(new Error(`El servicio de voz respondió ${res.status}`), { status: 502 });
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 100) throw Object.assign(new Error('El servicio de voz no devolvió audio'), { status: 502 });
      fs.writeFileSync(`${out}.mp3`, buf);
      return `${out}.mp3`;
    }
    if (v.tipo === 'piper') {
      if (!this.tools.piper || !this.tools.piperModel) throw Object.assign(new Error('Piper no está instalado (scripts\\windows\\instalar-ia.ps1)'), { status: 409 });
      const wav = `${out}.wav`;
      const r = await run(this.tools.piper, ['--model', this.tools.piperModel, '--output_file', wav], { timeout: 120000, input: text });
      if (!r.ok || !fs.existsSync(wav)) throw Object.assign(new Error('Piper no pudo hacer la voz'), { status: 502 });
      // Más liviano para mandarlo al celular: AAC. Si ffmpeg falla, va el WAV.
      if (this.ffmpeg) {
        const c = await run(FFMPEG, ['-v', 'error', '-y', '-i', wav, '-c:a', 'aac', '-b:a', '64k', `${out}.m4a`], { timeout: 60000 });
        if (c.ok && fs.existsSync(`${out}.m4a`)) { fs.rm(wav, { force: true }, () => {}); return `${out}.m4a`; }
      }
      return wav;
    }
    throw Object.assign(new Error('Falta configurar la voz (⚙ Bibliotecas → Inteligencia artificial)'), { status: 409 });
  }

  // ---------- Estado de cada función, para la web ----------
  // listo: puede funcionar ya. falta: qué hace falta para activarla (en palabras sencillas).
  estado(extra = {}) {
    const c = this.cfg();
    const ia = this.iaLista;
    const deepl = !!(this.online && this.online.deeplKey);
    const sinIa = 'Configura arriba el proveedor de IA (por ejemplo Ollama en esta PC: instálalo con scripts\\windows\\instalar-ia.ps1 y pon http://localhost:11434 y un modelo como llama3.2:3b).';
    const f = (k, listo, falta) => ({ nombre: FUNCIONES[k], activa: c.funciones[k] !== false, listo: c.funciones[k] !== false && listo, falta: listo ? null : falta });
    const ff = extra.ffmpeg !== false;
    const caras = !!baseUrl(c.caras.url);
    return {
      traducir: f('traducir', ff && (c.traductor === 'deepl' ? deepl : c.traductor === 'ia' ? ia : ia || deepl),
        !ff ? 'Necesita ffmpeg.' : 'Configura el proveedor de IA o pon una clave de DeepL en Datos de internet.'),
      resumen: f('resumen', ia, sinIa),
      capitulos: f('capitulos', ff, 'Necesita ffmpeg en el server. Sin proveedor de IA los capítulos se llaman «Capítulo 1, 2…».'),
      locutor: f('locutor', ia && this.vozLista, !ia ? sinIa : 'Falta la voz: pon una API de voz compatible con OpenAI o instala Piper con scripts\\windows\\instalar-ia.ps1.'),
      asistente: f('asistente', ia, sinIa),
      caras: f('caras', ff && caras && !!(this.online && this.online.tmdbKey),
        !caras ? 'Instala un servicio de reconocimiento de caras compatible con CompreFace (por ejemplo en Docker) y pon su dirección y clave.' : 'Necesita ffmpeg y la clave de TMDB (para las fotos del reparto).'),
      fotos: f('fotos', !!baseUrl(c.fotosMl.url), 'Sin servicio se busca por fecha y carpeta. Para buscar por texto y caras, conecta el servidor de aprendizaje de Immich (immich-machine-learning).'),
      mejorar: f('mejorar', ff, 'Necesita ffmpeg en el server.'),
      imagenes: f('imagenes', !!(baseUrl(c.imagenes.url) && c.imagenes.modelo), 'Pon abajo un servicio de imágenes compatible con OpenAI (dirección, clave y modelo, por ejemplo https://api.openai.com y gpt-image-1). Esta PC no tiene tarjeta gráfica para hacerlas aquí.'),
    };
  }
}

// ---------- Turno de los trabajos de noche ----------
// Cada trabajo (traducir, capítulos, caras, fotos, mejorar) dice qué le falta hacer y cómo hacer uno.
// Corre de noche (o ya, si el admin tocó «Hacer ahora»), uno a la vez con el turno de src/fondo.js.
class TrabajoNocturno {
  constructor({ nombre, titulo, ia, fondo = null }) {
    this.nombre = nombre;
    this.titulo = titulo;
    this.ia = ia;
    this.fondo = fondo;
    this.enabled = true;
    this.queue = [];
    this.running = false;
    this.actual = null;
    this.hechos = 0;
    this.error = null;
    this.ahora = false; // el admin pidió no esperar la noche
    this.esperaMs = 30000;
    this.lib = null;
  }

  // Lo que cada trabajo implementa:
  puede() { return true; } // ¿está lista la función (encendida y con lo que necesita)?
  pendientes() { return []; } // ids por hacer
  async hacer() {} // hace uno (id)
  fallo() {} // qué hacer si uno falla (por defecto nada: se reintenta en la próxima revisión)
  nombreDe(id) { const it = this.lib && this.lib.items && this.lib.items.get(id); return it ? it.title : id; }

  start(lib) {
    if (lib) this.lib = lib;
    if (!this.enabled || !this.lib) return;
    try { this.queue = this.puede() ? this.pendientes() : []; } catch (err) { console.error(`[${this.nombre}]`, err); this.queue = []; }
    if (!this.timer) {
      // Cada 3 horas se vuelve a revisar: llegan subtítulos internos, datos de TMDB, fotos nuevas…
      this.timer = setInterval(() => { if (!this.running) this.start(); }, 3 * 3600 * 1000);
      if (this.timer.unref) this.timer.unref();
    }
    this.loop();
  }

  hacerAhora() { this.ahora = true; this.start(); }

  async turno() {
    for (;;) {
      if (!this.enabled || !this.puede()) return false;
      if ((this.ahora || this.ia.esDeNoche()) && (!this.fondo || this.fondo.take(this.nombre))) return true;
      await sleep(this.esperaMs);
    }
  }

  // Para trabajos largos (caras, mejorar): entre pedazo y pedazo, espera si alguien se puso a ver video,
  // si el admin pausó los trabajos de fondo o si ya amaneció. Si la función se apagó, corta.
  async pausaSiOcupado() {
    for (;;) {
      if (!this.enabled || !this.puede()) throw new Error('Se apagó la función');
      const ocupado = this.fondo && (this.fondo.paused || (this.fondo.busy && this.fondo.busy()));
      if (!ocupado && (this.ahora || this.ia.esDeNoche())) return;
      await sleep(this.esperaMs);
    }
  }

  loop() {
    if (this.running) return;
    this.running = true;
    (async () => {
      while (this.queue.length) {
        if (!(await this.turno())) break;
        const id = this.queue.shift();
        this.actual = id;
        const t0 = Date.now();
        try { await this.hacer(id); this.hechos++; this.error = null; } catch (err) {
          this.error = `${this.nombreDe(id)}: ${err.message}`;
          console.error(`[${this.nombre}] ${this.error}`);
          try { this.fallo(id, err); } catch { /* nada */ }
        } finally {
          this.actual = null;
          if (this.fondo) this.fondo.free(this.nombre);
        }
        if (Date.now() - t0 < 50) await sleep(0);
      }
    })().catch((err) => console.error(`[${this.nombre}]`, err)).finally(() => {
      this.running = false;
      if (!this.queue.length) this.ahora = false;
      if (this.fondo) this.fondo.free(this.nombre);
    });
  }

  // Para las pruebas: espera a que termine la fila.
  async idle(maxMs = 20000) {
    const t0 = Date.now();
    while ((this.running || this.queue.length) && Date.now() - t0 < maxMs) await sleep(20);
  }

  status() {
    return { key: this.nombre, name: this.titulo, pending: this.queue.length + (this.actual ? 1 : 0),
      current: this.actual ? this.nombreDe(this.actual) : null, done: this.hechos, error: this.error, ahora: this.ahora,
      listo: this.puede(), deNoche: this.ia.esDeNoche() };
  }
}

module.exports = { IaServicios, TrabajoNocturno, FUNCIONES, baseUrl, parseCues, toSrt, plain, pickTrack, cosine, run, lowPriority, sleep };
