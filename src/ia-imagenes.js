// Idea 16 (segunda parte): crear imágenes con IA. Sirve para las películas, series y álbumes que no tienen
// póster ni carátula (ni en la carpeta ni en internet): el administrador toca «Crear con IA» y queda una imagen
// propia. Habla con cualquier servicio compatible con OpenAI (/v1/images/generations): OpenAI, un servidor
// local tipo LocalAI o ComfyUI con adaptador, etc. Esta PC no tiene tarjeta gráfica, así que lo normal es un
// servicio de internet con su clave. Video con IA no se genera: no hay una API estándar y sería muy caro.
//
// Las imágenes van a data/ia-imagenes/<id>.png y se recuerdan en data/ia-imagenes.json. Nunca reemplazan una
// imagen que ya existe (poster.jpg, la de TMDB o MusicBrainz): solo llenan el hueco.
'use strict';

const fs = require('fs');
const path = require('path');
const { JsonStore } = require('./store');
const { baseUrl } = require('./ia-servicios');

const ID = /^[a-f0-9]{12,16}$/;

class ImagenesIa {
  constructor({ dataDir, ia, fetchImpl = null }) {
    this.ia = ia; // IaServicios: ahí se guardan la dirección, la clave y el modelo (grupo «imagenes»)
    this.dir = path.join(dataDir, 'ia-imagenes');
    this.store = new JsonStore(path.join(dataDir, 'ia-imagenes.json'));
    this.fetch = fetchImpl || ((...a) => globalThis.fetch(...a));
    this.busy = new Set();
  }

  get lista() { const c = this.ia.cfg().imagenes || {}; return !!(baseUrl(c.url) && c.modelo); }

  file(id) {
    const rec = this.store.get(id);
    if (!rec) return null;
    const f = path.join(this.dir, `${id}.png`);
    return fs.existsSync(f) ? f : null;
  }

  // Qué título le falta imagen: películas, series y álbumes (por la primera canción) sin nada propio.
  faltan(lib) {
    const out = [];
    for (const s of lib.shows.values()) if (!s.imageFile && !s.onlineImage) out.push({ id: s.id, tipo: 'serie', titulo: s.name, year: s.year || null, hecha: !!this.file(s.id) });
    const albums = new Set();
    for (const it of lib.items.values()) {
      if (it.kind === 'video' && it.category === 'movie' && !it.versionOf && !it.imageFile && !it.onlineImage) {
        out.push({ id: it.id, tipo: 'pelicula', titulo: it.title, year: it.year || null, hecha: !!this.file(it.id) });
      } else if (it.kind === 'audio' && !it.imageFile && !it.onlineImage && !it.hasEmbeddedArt) {
        const key = `${it.albumArtist || it.artist || ''}|${it.album || ''}`;
        if (!it.album || albums.has(key)) continue;
        albums.add(key);
        out.push({ id: it.id, tipo: 'album', titulo: it.album, artista: it.albumArtist || it.artist || null, year: it.year || null, hecha: !!this.file(it.id) });
      }
    }
    return out.sort((a, b) => Number(a.hecha) - Number(b.hecha) || String(a.titulo).localeCompare(String(b.titulo), 'es'));
  }

  // Lo que se le pide al servicio: sin letras (los modelos escriben mal) y sin caras de actores reales.
  prompt(t, extra = '') {
    const base = t.tipo === 'album'
      ? `Portada cuadrada de álbum musical «${t.titulo}»${t.artista ? ` de ${t.artista}` : ''}${t.year ? ` (${t.year})` : ''}.`
      : `Póster vertical de ${t.tipo === 'serie' ? 'una serie' : 'una película'} llamada «${t.titulo}»${t.year ? ` (${t.year})` : ''}.${t.plot ? ` De qué trata: ${String(t.plot).slice(0, 400)}` : ''}`;
    return `${base} Ilustración artística, colores ricos, composición limpia. Sin texto, sin letras, sin logotipos y sin caras de personas reales.${extra ? ` ${String(extra).slice(0, 300)}` : ''}`;
  }

  async crear(t, { extra = '' } = {}) {
    if (!ID.test(t.id)) throw Object.assign(new Error('No existe'), { status: 404 });
    const c = this.ia.cfg().imagenes || {};
    const base = baseUrl(c.url);
    if (!base || !c.modelo) throw Object.assign(new Error('Falta configurar el servicio de imágenes (⚙ Bibliotecas → Extras con IA)'), { status: 409 });
    if (this.busy.has(t.id)) throw Object.assign(new Error('Ya se está creando esa imagen'), { status: 409 });
    this.busy.add(t.id);
    try {
      const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
      if (c.clave) headers.Authorization = `Bearer ${c.clave}`;
      const body = { model: c.modelo, prompt: this.prompt(t, extra), n: 1, size: t.tipo === 'album' ? '1024x1024' : (c.tamano || '1024x1536') };
      let res;
      try {
        res = await this.fetch(`${base}/images/generations`, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(180000) });
      } catch (err) {
        throw Object.assign(new Error(`No se pudo hablar con el servicio de imágenes (${err.name === 'TimeoutError' ? 'tardó demasiado' : err.message})`), { status: 502 });
      }
      if (res.status === 401 || res.status === 403) throw Object.assign(new Error('El servicio de imágenes dice que la clave no es válida'), { status: 502 });
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        throw Object.assign(new Error(`El servicio de imágenes respondió ${res.status}${txt ? `: ${txt.slice(0, 160)}` : ''}`), { status: 502 });
      }
      const data = await res.json().catch(() => null);
      const first = data && Array.isArray(data.data) && data.data[0];
      let buf = null;
      if (first && first.b64_json) buf = Buffer.from(first.b64_json, 'base64');
      else if (first && first.url && /^https?:\/\//.test(first.url)) {
        const r = await this.fetch(first.url, { signal: AbortSignal.timeout(60000) }).catch(() => null);
        if (r && r.ok) buf = Buffer.from(await r.arrayBuffer());
      }
      if (!buf || buf.length < 100) throw Object.assign(new Error('El servicio de imágenes no devolvió una imagen'), { status: 502 });
      fs.mkdirSync(this.dir, { recursive: true });
      const tmp = path.join(this.dir, `${t.id}.tmp`);
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, path.join(this.dir, `${t.id}.png`));
      this.store.set(t.id, { tipo: t.tipo, titulo: t.titulo, at: Date.now() });
      this.store.saveNow();
      return { id: t.id, ok: true };
    } finally {
      this.busy.delete(t.id);
    }
  }

  borrar(id) {
    if (!ID.test(id)) return false;
    fs.rmSync(path.join(this.dir, `${id}.png`), { force: true });
    this.store.delete(id);
    this.store.saveNow();
    return true;
  }

  // Después de cada escaneo y de bajar datos de internet: los títulos sin imagen toman la creada con IA.
  apply(lib) {
    const albumKey = (it) => `${it.albumArtist || it.artist || ''}|${it.album || ''}`;
    const albums = new Map(); // álbum -> imagen creada (con la primera canción)
    for (const t of lib.shows.values()) delete t.iaImage;
    for (const t of lib.items.values()) if (t.kind !== 'audio') delete t.iaImage;
    for (const id of Object.keys(this.store.all())) {
      const f = this.file(id);
      const t = lib.shows.get(id) || lib.items.get(id);
      if (!t) continue;
      if (t.kind === 'audio') { if (f) albums.set(albumKey(t), f); continue; }
      if (f && !t.imageFile && !t.onlineImage) t.iaImage = f;
    }
    for (const it of lib.items.values()) {
      if (it.kind !== 'audio') continue;
      const f = albums.get(albumKey(it));
      if (f && !it.imageFile && !it.onlineImage && !it.hasEmbeddedArt) it.iaImage = f; else delete it.iaImage;
    }
  }
}

module.exports = { ImagenesIa };
