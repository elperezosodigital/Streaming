// «Mi biblioteca» y las playlists guardan cada canción por su id, y el id sale de la ruta completa del
// archivo. Si un archivo cambia de nombre o de carpeta (al ordenar la música, al corregir etiquetas y
// nombres, al cambiar de disco), su id cambia y la canción desaparecía de Artistas, Álbumes, Canciones y
// de las playlists aunque siguiera en el disco (Hernan, 2026-12-18: «solo se ven las descargadas»).
//
// Aquí, después de cada escaneo, cada id guardado que ya no existe se busca por sus datos (artista,
// álbum, título, disco y pista) y se cambia por el id de hoy. Los datos de cada canción guardada se
// anotan en data/huellas.json para poder encontrarla la próxima vez; para lo que se perdió antes de
// esto se usan las etiquetas que quedaron en el caché de meta.
'use strict';

const path = require('path');
const { JsonStore } = require('./store');

const fold = (t) => String(t == null ? '' : t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, ' ').trim();

// [artista, álbum, título, disco, pista] de una canción de la biblioteca o de unas etiquetas.
function infoOf(x) {
  if (!x) return null;
  const artist = x.albumArtist || x.artist || '';
  const title = x.title || '';
  if (!title) return null;
  return [fold(artist), fold(x.album), fold(title), Number(x.disc) || 1, Number(x.track) || 0];
}

// Llaves de la más exacta a la menos exacta.
function keysOf(info) {
  const [artist, album, title, disc, track] = info;
  const out = [];
  if (artist && album && track) out.push(`a|${artist}|${album}|${title}|${disc}|${track}`);
  if (artist && album) out.push(`b|${artist}|${album}|${title}`);
  if (artist) out.push(`c|${artist}|${title}`);
  return out;
}

class SanarBiblioteca {
  constructor({ dataDir, personal, meta }) {
    this.personal = personal;
    this.meta = meta;
    this.store = new JsonStore(path.join(dataDir, 'huellas.json'));
  }

  // Todos los ids de canciones que alguien guardó (biblioteca, playlists, escuchas).
  savedIds() {
    const ids = new Set();
    for (const u of this.personal.everyone()) {
      for (const id of u.songs || []) ids.add(id);
      for (const pl of u.playlists || []) for (const id of pl.songs || []) ids.add(id);
      for (const id of Object.keys(u.plays || {})) ids.add(id);
    }
    return ids;
  }

  // Datos guardados de un id que ya no existe: la huella anotada antes o las etiquetas del caché.
  oldInfo(id) {
    const h = this.store.get(id);
    if (Array.isArray(h)) return h;
    const t = this.meta && this.meta.tags && this.meta.tags.get(id);
    return t && t.tags ? infoOf(t.tags) : null;
  }

  // Corre después de cada escaneo (con las etiquetas ya leídas). Devuelve cuántos ids viejos se cambiaron por el de hoy.
  run(library) {
    const audio = [...library.items.values()].filter((it) => it.kind === 'audio');
    const exists = new Set(audio.map((it) => it.id));
    // Llave -> id de hoy; una llave que comparten dos canciones distintas no sirve (null).
    const byKey = new Map();
    for (const it of audio) {
      const info = infoOf(it);
      if (!info) continue;
      for (const k of keysOf(info)) byKey.set(k, byKey.has(k) && byKey.get(k) !== it.id ? null : it.id);
    }

    const saved = this.savedIds();
    const map = new Map();
    for (const id of saved) {
      if (exists.has(id)) continue;
      const info = this.oldInfo(id);
      if (!info) continue;
      for (const k of keysOf(info)) {
        const found = byKey.get(k);
        if (found) { map.set(id, found); break; }
      }
    }
    if (map.size) this.apply(map);
    const fixed = map.size;

    // Anotar los datos de hoy de cada canción guardada (y olvidar las que ya nadie tiene).
    const keep = this.savedIds();
    const byId = new Map(audio.map((it) => [it.id, it]));
    let changed = false;
    for (const id of keep) {
      const it = byId.get(id);
      const info = it && infoOf(it);
      if (!info) continue;
      const cur = this.store.get(id);
      if (!cur || cur.join('|') !== info.join('|')) { this.store.data[id] = info; changed = true; }
    }
    for (const id of Object.keys(this.store.all())) {
      if (!keep.has(id)) { delete this.store.data[id]; changed = true; }
    }
    if (changed) this.store.saveSoon();
    if (fixed) console.log(`[mi biblioteca] ${fixed} canciones que cambiaron de nombre o de carpeta se recuperaron`);
    return fixed;
  }

  // Cambia los ids viejos por los nuevos en lo de cada persona.
  apply(map) {
    const swap = (list) => {
      const out = [];
      const seen = new Set();
      for (const id of list || []) {
        const n = map.get(id) || id;
        if (!seen.has(n)) { seen.add(n); out.push(n); }
      }
      return out;
    };
    for (const u of this.personal.everyone()) {
      const d = this.personal.of(u.userId);
      let changed = false;
      const touches = (list) => (list || []).some((id) => map.has(id));
      if (touches(d.songs)) {
        d.songs = swap(d.songs);
        changed = true;
      }
      d.playlists = d.playlists.map((pl) => {
        const byOld = pl.addedBy && Object.keys(pl.addedBy).some((id) => map.has(id));
        if (!touches(pl.songs) && !byOld) return pl;
        changed = true;
        const next = { ...pl, songs: swap(pl.songs) };
        if (pl.addedBy) next.addedBy = Object.fromEntries(Object.entries(pl.addedBy).map(([id, who]) => [map.get(id) || id, who]));
        return next;
      });
      if (Object.keys(d.plays).some((id) => map.has(id))) {
        const plays = {};
        for (const [id, p] of Object.entries(d.plays)) {
          const n = map.get(id) || id;
          const cur = plays[n];
          plays[n] = cur ? { n: (cur.n || 0) + (p.n || 0), at: Math.max(cur.at || 0, p.at || 0) } : p;
        }
        d.plays = plays;
        changed = true;
      }
      if (changed) this.personal.put(u.userId, d);
    }
  }
}

module.exports = { SanarBiblioteca, infoOf, keysOf };
