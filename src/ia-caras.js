// Idea 14: quién aparece en pantalla, por su cara (versión realista).
//
// Solo si el admin conecta un servicio de reconocimiento de caras compatible con CompreFace (se instala aparte,
// por ejemplo con Docker; esta PC no tiene tarjeta gráfica para hacerlo sola). Sin servicio queda apagada.
// De noche, por cada película o episodio con datos de TMDB:
//   1. Se bajan las fotos del reparto de TMDB y se le «enseña» cada cara al servicio una sola vez
//      (sujeto «tmdb-<id de la persona>»).
//   2. ffmpeg saca una foto cada N segundos (10 por defecto) y se le pregunta al servicio quién sale.
//   3. Solo cuenta quien está en el reparto de ese título y se parece lo suficiente. Se guardan los tramos
//      donde aparece cada persona. Al pausar, las apps muestran quién está en pantalla en ese momento.
// Tarda (cientos de fotos por película) y puede equivocarse: por eso va de noche y es solo una ayuda.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { JsonStore } = require('./store');
const { TrabajoNocturno, baseUrl, lowPriority } = require('./ia-servicios');

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const TMDB_IMG = process.env.TMDB_IMAGE_URL || 'https://image.tmdb.org/t/p';
const VERSION = 1;
const REPARTO = 15; // cuántas personas del reparto se buscan

// Segundos donde aparece cada persona -> tramos [inicio, fin] (se unen si el hueco es corto).
function tramos(times, n) {
  const out = [];
  for (const t of [...times].sort((a, b) => a - b)) {
    const last = out[out.length - 1];
    if (last && t - last[1] <= n * 2.01) last[1] = t + n;
    else out.push([t, t + n]);
  }
  return out;
}

class Caras extends TrabajoNocturno {
  constructor({ dataDir, ia, fondo, online, library }) {
    super({ nombre: 'caras', titulo: 'Quién aparece en pantalla', ia, fondo });
    this.store = new JsonStore(path.join(dataDir, 'caras.json'));
    this.online = online;
    this.library = library;
    this.ffmpeg = true;
    this.fetch = (...a) => globalThis.fetch(...a);
    this.tmp = os.tmpdir();
  }

  get servicio() { const c = this.ia.cfg().caras; return { url: baseUrl(c.url) && String(c.url).replace(/\/+$/, ''), clave: c.clave, n: c.cadaSegundos || 10, parecido: c.parecido || 0.85 }; }
  puede() { return this.ia.on('caras') && this.ffmpeg && !!this.servicio.url && !!(this.online && this.online.tmdbKey); }

  items() { return this.store.get('items') || {}; }
  personas() { return this.store.get('personas') || {}; }
  valid(item) {
    const s = this.items()[item.id];
    return s && s.v === VERSION && s.size === item.size && s.mtime === item.mtime ? s : null;
  }

  tmdbDe(item) {
    if (item.category === 'movie') return item.tmdbId ? { tipo: 'movie', id: item.tmdbId } : null;
    const show = item.showId && this.library && this.library.shows.get(item.showId);
    return show && show.tmdbId ? { tipo: 'tv', id: show.tmdbId } : null;
  }

  pendientes() {
    return [...this.lib.items.values()].filter((it) => it.kind === 'video' && this.tmdbDe(it) && !this.valid(it))
      .sort((a, b) => (a.category === 'movie' ? 0 : 1) - (b.category === 'movie' ? 0 : 1)).map((it) => it.id);
  }

  // ---------- Servicio compatible con CompreFace ----------
  async api(pathname, { method = 'GET', body = null, query = {} } = {}) {
    const s = this.servicio;
    const url = new URL(s.url + pathname);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, String(v));
    const headers = { Accept: 'application/json' };
    if (s.clave) headers['x-api-key'] = s.clave;
    if (body) headers['Content-Type'] = 'application/json';
    const res = await this.fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(60000) });
    const data = await res.json().catch(() => ({}));
    // CompreFace contesta 400 cuando en la foto no hay ninguna cara: eso no es un error.
    if (res.status === 400 && /no face/i.test(JSON.stringify(data))) return { result: [], sinCara: true };
    if (res.status === 401 || res.status === 403) throw new Error('El servicio de caras dice que la clave no es válida');
    if (!res.ok) throw new Error(`El servicio de caras respondió ${res.status}`);
    return data;
  }

  async probar() {
    if (!this.servicio.url) return { ok: false, error: 'Falta la dirección del servicio de caras' };
    try { const d = await this.api('/api/v1/recognition/subjects'); return { ok: true, sujetos: (d.subjects || []).length }; } catch (err) { return { ok: false, error: err.message }; }
  }

  // Reparto del título (de TMDB) con foto, y cada cara enseñada al servicio una vez.
  async reparto(ref) {
    const key = `${ref.tipo}:${ref.id}`;
    const cache = this.store.get('repartos') || {};
    let cast = cache[key];
    if (!cast) {
      const data = await this.online.tmdb(ref.tipo === 'movie' ? `/movie/${ref.id}/credits` : `/tv/${ref.id}/aggregate_credits`);
      cast = ((data && data.cast) || []).filter((c) => c.profile_path).slice(0, REPARTO).map((c) => ({
        id: c.id, nombre: c.name, personaje: c.character || (c.roles && c.roles[0] && c.roles[0].character) || '', perfil: c.profile_path }));
      cache[key] = cast;
      this.store.set('repartos', cache);
    }
    const personas = this.personas();
    for (const c of cast) {
      const p = personas[c.id] || { nombre: c.nombre };
      if (!p.foto || !fs.existsSync(p.foto)) p.foto = await this.online.download(`${TMDB_IMG}/w185${c.perfil}`, `persona-${c.id}`);
      if (p.foto && !p.registrado) {
        const r = await this.api('/api/v1/recognition/faces', { method: 'POST', query: { subject: `tmdb-${c.id}`, det_prob_threshold: 0.8 },
          body: { file: fs.readFileSync(p.foto).toString('base64') } });
        p.registrado = !r.sinCara;
        p.sinCara = !!r.sinCara;
      }
      personas[c.id] = p;
    }
    this.store.set('personas', personas);
    this.store.saveNow();
    return cast;
  }

  // Fotos del video, una cada n segundos, en una carpeta temporal.
  fotos(item, n, dir) {
    return new Promise((resolve) => {
      const ff = spawn(FFMPEG, ['-v', 'error', '-nostdin', '-i', item.file, '-map', '0:v:0', '-vf', `fps=1/${n},scale=640:-2`, '-q:v', '5', path.join(dir, '%05d.jpg')],
        { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true });
      lowPriority(ff);
      ff.on('error', () => resolve(false));
      ff.on('close', (code) => resolve(code === 0));
    });
  }

  async hacer(id) {
    const item = this.lib.items.get(id);
    if (!item || this.valid(item)) return;
    const ref = this.tmdbDe(item);
    const { n, parecido } = this.servicio;
    const cast = await this.reparto(ref);
    const personas = this.personas();
    const buscados = new Map(cast.filter((c) => personas[c.id] && personas[c.id].registrado).map((c) => [`tmdb-${c.id}`, c]));
    const guardar = (data) => {
      const all = this.items();
      all[id] = { v: VERSION, size: item.size, mtime: item.mtime, at: Date.now(), n, ...data };
      this.store.set('items', all);
      this.store.saveNow();
    };
    if (!buscados.size) { guardar({ tramos: {}, reparto: [] }); return; }
    const dir = fs.mkdtempSync(path.join(this.tmp, 'tv-caras-'));
    try {
      if (!(await this.fotos(item, n, dir))) throw new Error('ffmpeg no pudo sacar las fotos del video');
      const files = fs.readdirSync(dir).filter((f) => f.endsWith('.jpg')).sort();
      const vistos = new Map();
      for (let k = 0; k < files.length; k++) {
        if (k % 20 === 0) await this.pausaSiOcupado();
        const t = k * n;
        const r = await this.api('/api/v1/recognition/recognize', { method: 'POST', query: { limit: 0, prediction_count: 1, det_prob_threshold: 0.8 },
          body: { file: fs.readFileSync(path.join(dir, files[k])).toString('base64') } });
        for (const face of r.result || []) {
          const best = (face.subjects || [])[0];
          if (!best || !(best.similarity >= parecido) || !buscados.has(best.subject)) continue;
          const pid = buscados.get(best.subject).id;
          if (!vistos.has(pid)) vistos.set(pid, []);
          vistos.get(pid).push(t);
        }
      }
      const out = {};
      for (const [pid, times] of vistos) out[pid] = tramos(times, n);
      guardar({ tramos: out, reparto: cast.map((c) => ({ id: c.id, nombre: c.nombre, personaje: c.personaje })) });
      console.log(`[caras] ${item.title}: ${vistos.size} personas del reparto reconocidas en ${files.length} fotos`);
    } finally {
      fs.rm(dir, { recursive: true, force: true }, () => {});
    }
  }

  // ¿Quién sale en el segundo t? [{ id, nombre, personaje, foto }]. null = ese video no está revisado.
  quien(item, t) {
    const s = this.valid(item);
    if (!s) return null;
    const tol = (s.n || 10) / 2;
    const personas = this.personas();
    const out = [];
    for (const c of s.reparto || []) {
      const tr = (s.tramos || {})[c.id];
      if (tr && tr.some(([a, b]) => t >= a - tol && t <= b + tol)) {
        out.push({ id: String(c.id), nombre: c.nombre, personaje: c.personaje, foto: personas[c.id] && personas[c.id].foto ? `/api/servicios-ia/caras/foto/${c.id}` : null });
      }
    }
    return out;
  }

  fotoDe(personId) { const p = this.personas()[personId]; return p && p.foto && fs.existsSync(p.foto) ? p.foto : null; }
  hecho(item) { return !!this.valid(item); }
}

module.exports = { Caras, tramos };
