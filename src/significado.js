// Búsqueda por significado («la del robot que se enamora») y la fila «Más como esto» de películas y series.
//
// Dos maneras, la mejor que haya:
//   1) Con IA (opcional): un servidor de embeddings (Ollama u otro compatible con OpenAI, ⚙ Inteligencia
//      artificial) convierte la ficha de cada título (sinopsis, géneros, reparto, palabras clave) en un vector.
//      Se calcula de noche, como trabajo de fondo (src/fondo.js), y queda guardado en data\significado.json.
//      Al buscar solo se pide el vector de la frase (un instante) y se compara con coseno aquí mismo.
//   2) Sin IA (siempre funciona): TF-IDF propio con raíces de palabras y sinónimos en español e inglés.
//
// Las palabras clave de TMDB (keywords) se piden una vez por título si hay clave de TMDB.
'use strict';

const crypto = require('crypto');
const path = require('path');
const { JsonStore } = require('./store');
const { cosine } = require('./ia');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- Texto: raíces y sinónimos ----------
const STOP = new Set(('a al algo alguien ante con contra cual cuando de del desde donde dos el ella ellos en entre era es esa ese eso esta este esto ' +
  'fue ha hay la las le les lo los mas me mi mucho muy no nos o otra otro para pelicula peliculas pero por porque que quien se ser serie series ' +
  'si sin sobre son su sus tambien te tiene todo tu un una uno unos y ya the of and a an to in on is it its with for his her their from by as at ' +
  'that this who he she they are be has have into about after film movie show').split(' '));

// Grupos de palabras que significan lo mismo (o casi) para buscar. Español e inglés (las palabras clave de TMDB
// vienen en inglés).
const SYNONYMS = [
  'robot androide android cyborg maquina maquinas inteligencia_artificial ia ai artificial',
  'amor enamora enamorado enamorarse romance romantica romantico love pareja novios novia novio boda wedding',
  'espacio espacial space astronauta astronaut galaxia galaxy planeta planet nave spaceship universo cosmos',
  'extraterrestre alien aliens marciano ovni ufo invasion',
  'guerra war batalla battle soldado soldier militar military ejercito army',
  'perro dog perrito cachorro puppy mascota pet',
  'gato cat gatito kitten',
  'navidad christmas navideno santa reyes',
  'zombi zombie zombies muertos_vivientes undead',
  'vampiro vampire vampiros dracula',
  'fantasma ghost espiritu spirit embrujada haunted casa_embrujada paranormal',
  'dinosaurio dinosaur dinosaurios jurasico jurassic',
  'tiburon shark',
  'superheroe superhero superheroes poderes superpoderes superpower marvel dc comic',
  'magia magic mago wizard bruja witch hechizo spell hechicero',
  'crimen crime asesinato murder asesino killer detective policia police investigacion',
  'robo heist ladron thief atraco banco',
  'futbol soccer football mundial',
  'deporte sport deportes boxeo boxing basketball baloncesto beisbol baseball',
  'viaje_en_el_tiempo time_travel tiempo time pasado futuro future',
  'familia family padre father madre mother hijo son hija daughter hermanos brothers sisters',
  'nino ninos kids infantil child children animada animacion animation dibujos cartoon',
  'miedo terror horror susto scary asustar',
  'comedia comedy chistosa chistoso divertida divertido graciosa gracioso risa humor funny',
  'triste tragedia tragic drama llorar',
  'carro carros auto autos coche car cars carrera carreras racing',
  'escuela colegio school estudiante estudiantes student universidad college',
  'mar oceano ocean sea barco ship pirata pirate piratas isla island',
  'apocalipsis apocalypse fin_del_mundo postapocaliptico post_apocalyptic distopia dystopia',
  'princesa princess reina queen rey king castillo castle reino kingdom',
  'musica music musical cantante singer banda band canciones songs',
  'dragon dragones dragons',
  'espia spy agente agent secreto secret',
  'venganza revenge',
  'prision prison carcel jail escape fuga',
  'mafia gangster narco drogas drugs cartel',
  'pandemia virus epidemia epidemic plaga',
  'zona_desierta desierto desert',
  'selva jungle bosque forest',
  'invierno nieve snow frio cold',
  'computadora computer hacker hackers internet virtual realidad_virtual',
  'medico doctor hospital enfermera nurse',
  'abogado lawyer juicio trial tribunal court',
  'rey_leon leon lion animales animals',
  'caballo horse vaquero cowboy western oeste',
  'samurai ninja japon japan',
  'boda casamiento wedding matrimonio',
  'cocina cocinar chef comida food restaurante',
  'baile bailar dance bailarina dancer',
  'historia_real hechos_reales true_story biografia biography',
];

// Raíz sencilla: quita plurales y terminaciones comunes («enamorado», «enamora» -> «enamor»).
function stem(w) {
  if (w.length <= 4) return w;
  let s = w.replace(/(amente|mente|aciones|acion|adoras|adores|adora|ador|antes|ante|ando|iendo|ados|adas|ado|ada|idos|idas|ido|ida|arse|erse|irse|ces|es|s)$/, '');
  if (s.length < 4) s = w;
  if (s.length > 5 && /[aeo]$/.test(s)) s = s.slice(0, -1);
  return s;
}
function fold(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}
function tokens(s) {
  return fold(s).split(' ').filter((w) => w.length > 1 && !STOP.has(w)).map(stem);
}

// raíz -> todas las raíces de su grupo
const SYN = new Map();
for (const line of SYNONYMS) {
  const group = [...new Set(line.split(' ').flatMap((w) => tokens(w.replace(/_/g, ' '))))];
  for (const s of group) SYN.set(s, [...new Set([...(SYN.get(s) || []), ...group])]);
}

// ---------- Ficha de cada título ----------
function titlesOf(lib) {
  const out = [];
  for (const it of lib.items.values()) {
    if (it.kind === 'video' && it.category === 'movie') out.push({ type: 'movie', id: it.id, ref: it, name: it.title, year: it.year, genres: it.genres || [], cast: it.cast || [], director: it.director, plot: it.plot || '', tagline: it.tagline || '', tmdbId: it.tmdbId, tmdbRecs: it.tmdbRecs || [] });
  }
  for (const sh of lib.shows.values()) {
    out.push({ type: 'show', id: sh.id, ref: sh, name: sh.name, year: sh.year, genres: sh.genres || [], cast: sh.cast || [], director: null, plot: sh.plot || '', tagline: sh.tagline || '', tmdbId: sh.tmdbId, tmdbRecs: sh.tmdbRecs || [] });
  }
  return out;
}

function docText(t, keywords) {
  return [`${t.name}${t.year ? ` (${t.year})` : ''}`, t.type === 'show' ? 'Serie' : 'Película',
    t.genres.length ? `Géneros: ${t.genres.join(', ')}` : '', t.cast.length ? `Reparto: ${t.cast.join(', ')}` : '',
    t.director ? `Dirección: ${t.director}` : '', keywords && keywords.length ? `Palabras clave: ${keywords.join(', ')}` : '',
    t.tagline, t.plot].filter(Boolean).join('. ');
}

// Vector guardado en base64 (Float32, ya normalizado) para que el archivo no pese tanto.
function pack(v) {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  return Buffer.from(Float32Array.from(v, (x) => x / n).buffer).toString('base64');
}
function unpack(s) {
  const b = Buffer.from(s, 'base64');
  return new Float32Array(b.buffer, b.byteOffset, b.length / 4);
}

class Significado {
  constructor({ dataDir, ia, online }) {
    this.store = new JsonStore(path.join(dataDir, 'significado.json'));
    this.ia = ia;
    this.online = online;
    this.fondo = null;
    this.lib = null;
    this.titles = [];
    this.byId = new Map();
    this.tf = new Map();   // id -> Map(raíz -> peso)
    this.idf = new Map();
    this.vecs = new Map(); // id -> Float32Array (solo los que están al día)
    this.status_ = { running: false, done: 0, total: 0, error: null, waiting: null };
  }

  keywords(t) { const k = this.store.get(`kw:${t.type}:${t.tmdbId}`); return (k && k.list) || []; }
  hashOf(t) { return crypto.createHash('sha1').update(`${this.ia.get('embedModel')}|${docText(t, this.keywords(t))}`).digest('hex').slice(0, 16); }

  // Después de cada escaneo y de bajar los datos de internet: rehace el TF-IDF (rápido) y, si hay IA,
  // empieza a calcular lo que falte.
  build(lib) {
    this.lib = lib;
    this.titles = titlesOf(lib);
    this.byId = new Map(this.titles.map((t) => [t.id, t]));
    const df = new Map();
    this.tf = new Map();
    for (const t of this.titles) {
      const w = new Map();
      const add = (text, boost) => { for (const s of tokens(text)) w.set(s, (w.get(s) || 0) + boost); };
      add(t.name, 3); add(t.genres.join(' '), 2); add(this.keywords(t).join(' '), 2);
      add(t.cast.join(' '), 1.5); add(t.director || '', 1.5); add(t.tagline, 1); add(t.plot, 1);
      this.tf.set(t.id, w);
      for (const s of w.keys()) df.set(s, (df.get(s) || 0) + 1);
    }
    const N = this.titles.length || 1;
    this.idf = new Map([...df].map(([s, n]) => [s, Math.log(1 + N / n)]));
    this.docVec = new Map();
    for (const [id, w] of this.tf) this.docVec.set(id, this.weigh(w));
    this.loadVecs();
  }

  weigh(w) {
    const v = new Map();
    let n = 0;
    for (const [s, c] of w) { const x = (1 + Math.log(c)) * (this.idf.get(s) || Math.log(2)); v.set(s, x); n += x * x; }
    n = Math.sqrt(n) || 1;
    for (const [s, x] of v) v.set(s, x / n);
    return v;
  }

  loadVecs() {
    this.vecs = new Map();
    if (!this.ia.embedReady) return;
    for (const t of this.titles) {
      const e = this.store.get(`v:${t.id}`);
      if (e && e.h === this.hashOf(t)) this.vecs.set(t.id, unpack(e.v));
    }
  }

  // ---------- Trabajo de fondo: palabras clave de TMDB y vectores ----------
  start(lib = this.lib) {
    if (!lib) return;
    if (this.loop) { this.again = true; return; }
    this.loop = this.work().catch((err) => { this.status_.error = err.message; console.error('[significado]', err.message); })
      .finally(() => { this.loop = null; this.status_.running = false; if (this.again) { this.again = false; this.start(); } });
  }

  async work() {
    // 1) Palabras clave (internet, liviano).
    if (this.online && this.online.tmdbKey) {
      let changed = false;
      for (const t of this.titles) {
        if (!t.tmdbId || this.store.get(`kw:${t.type}:${t.tmdbId}`)) continue;
        try {
          const r = await this.online.tmdb(`/${t.type === 'show' ? 'tv' : 'movie'}/${t.tmdbId}/keywords`, { language: undefined });
          const list = (r.keywords || r.results || []).map((k) => k.name).filter(Boolean).slice(0, 25);
          this.store.set(`kw:${t.type}:${t.tmdbId}`, { list, at: Date.now() });
          changed = true;
        } catch (err) {
          if (err.fatal || /fetch failed|ENOTFOUND|ECONNREFUSED/.test(String(err.cause || err.message))) break;
        }
      }
      if (changed) { this.store.saveNow(); this.build(this.lib); }
    }
    // 2) Vectores (IA, pesado si el servidor de IA corre en esta misma PC: va con el turno de fondo).
    if (!this.ia.embedReady) return;
    const todo = this.titles.filter((t) => { const e = this.store.get(`v:${t.id}`); return !e || e.h !== this.hashOf(t); });
    this.status_ = { running: true, done: 0, total: todo.length, error: null, waiting: null };
    for (let i = 0; i < todo.length; i += 16) {
      if (this.fondo) {
        while (!this.fondo.take('significado')) {
          this.status_.waiting = this.fondo.reason('significado');
          await sleep(this.fondo.waitMs);
          if (!this.ia.embedReady) return;
        }
        this.status_.waiting = null;
      }
      const batch = todo.slice(i, i + 16);
      try {
        const vs = await this.ia.embed(batch.map((t) => docText(t, this.keywords(t)).slice(0, 2000)));
        batch.forEach((t, j) => { this.store.set(`v:${t.id}`, { h: this.hashOf(t), v: pack(vs[j]) }); this.vecs.set(t.id, unpack(this.store.get(`v:${t.id}`).v)); });
        this.status_.done += batch.length;
      } catch (err) {
        this.status_.error = err.message;
        if (this.fondo) this.fondo.free('significado');
        break;
      }
      if (this.fondo) this.fondo.free('significado');
    }
    for (const k of Object.keys(this.store.all())) if (k.startsWith('v:') && !this.byId.has(k.slice(2))) this.store.delete(k);
    this.store.saveNow();
  }

  status() {
    return { ...this.status_, titles: this.titles.length, withVector: this.vecs.size, keywords: this.titles.filter((t) => this.keywords(t).length).length,
      ia: this.ia.embedReady };
  }

  // ¿Hay suficientes vectores para usar la IA? (si apenas va empezando, mejor el método sin IA)
  get useIa() { return this.ia.embedReady && this.titles.length > 0 && this.vecs.size >= this.titles.length * 0.6; }

  out(t, score, why) {
    return { type: t.type, id: t.id, title: t.name, year: t.year || null, score: Math.round(score * 1000) / 1000, why: why || null };
  }

  // TF-IDF de la consulta, con sinónimos (pesan un poco menos que la palabra misma).
  queryVec(q) {
    const w = new Map();
    for (const s of tokens(q)) {
      w.set(s, Math.max(w.get(s) || 0, 1));
      for (const o of SYN.get(s) || []) if (o !== s) w.set(o, Math.max(w.get(o) || 0, 0.7));
      // Palabras de la biblioteca que empiezan igual (raíz corta: «robo» y «robot» no; «dinosauri» sí).
      if (s.length >= 5) for (const k of this.idf.keys()) if (k !== s && k.startsWith(s)) w.set(k, Math.max(w.get(k) || 0, 0.6));
    }
    const v = new Map();
    let n = 0;
    for (const [s, x] of w) { const y = x * (this.idf.get(s) || 0); if (y > 0) { v.set(s, y); n += y * y; } }
    n = Math.sqrt(n) || 1;
    for (const [s, y] of v) v.set(s, y / n);
    return v;
  }

  sparseCos(a, b) {
    let s = 0;
    const [small, big] = a.size < b.size ? [a, b] : [b, a];
    for (const [k, x] of small) { const y = big.get(k); if (y) s += x * y; }
    return s;
  }

  searchWords(q, allowed) {
    const qv = this.queryVec(q);
    if (!qv.size) return [];
    const out = [];
    for (const t of this.titles) {
      if (!allowed(t)) continue;
      const s = this.sparseCos(qv, this.docVec.get(t.id) || new Map());
      if (s > 0.05) out.push([t, s]);
    }
    return out.sort((a, b) => b[1] - a[1]);
  }

  // Búsqueda por significado. allowed(t): si la persona puede ver ese título.
  async search(q, { allowed = () => true, limit = 20 } = {}) {
    q = String(q || '').trim().slice(0, 300);
    if (q.length < 3) return { mode: 'palabras', results: [] };
    const words = this.searchWords(q, allowed);
    if (this.useIa) {
      try {
        const [qv] = await this.ia.embed([q]);
        const kw = new Map(words.map(([t, s]) => [t.id, s]));
        const scored = [];
        for (const t of this.titles) {
          const v = this.vecs.get(t.id);
          if (!v || !allowed(t)) continue;
          // Mezcla: casi todo lo dice la IA; las palabras exactas ayudan a desempatar.
          scored.push([t, 0.85 * cosine(qv, v) + 0.15 * (kw.get(t.id) || 0)]);
        }
        scored.sort((a, b) => b[1] - a[1]);
        const top = scored.length ? scored[0][1] : 0;
        const results = scored.filter(([, s], i) => i < 3 || s >= top - 0.12).slice(0, limit).map(([t, s]) => this.out(t, s));
        return { mode: 'ia', results };
      } catch { /* sin IA en este momento: sigue con palabras */ }
    }
    return { mode: 'palabras', results: words.slice(0, limit).map(([t, s]) => this.out(t, s)) };
  }

  // «Más como esto» para una película o una serie.
  similar(id, { allowed = () => true, limit = 12 } = {}) {
    const me = this.byId.get(id);
    if (!me) return null;
    const mine = this.vecs.get(id);
    const useIa = !!mine && this.useIa;
    const myVec = this.docVec.get(id) || new Map();
    const scored = [];
    for (const t of this.titles) {
      if (t.id === id || !allowed(t)) continue;
      let s;
      if (useIa) { const v = this.vecs.get(t.id); if (!v) continue; s = cosine(mine, v); }
      else s = this.sparseCos(myVec, this.docVec.get(t.id) || new Map());
      // Lo que TMDB recomienda y los géneros en común suman un poco en los dos casos.
      if (me.tmdbRecs.includes(t.tmdbId) || t.tmdbRecs.includes(me.tmdbId)) s += 0.15;
      s += 0.03 * me.genres.filter((g) => t.genres.includes(g)).length;
      if (s > (useIa ? 0 : 0.04)) scored.push([t, s]);
    }
    scored.sort((a, b) => b[1] - a[1]);
    return { mode: useIa ? 'ia' : 'palabras', results: scored.slice(0, limit).map(([t, s]) => this.out(t, s)) };
  }
}

module.exports = { Significado, tokens, stem, fold, docText, SYN, pack, unpack };
