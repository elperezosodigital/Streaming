// Modelo de Alexa con los nombres de TU biblioteca.
//
// Alexa entiende mucho mejor un nombre cuando se lo enseñamos de antemano: con la lista de
// artistas, álbumes y canciones, "Malpaís" o "Tití Me Preguntó" dejan de llegar mal escritos.
// El administrador lo baja desde Perfil → Alexa y lo pega en la consola de Alexa (JSON Editor).
'use strict';

const { artistOf, albumOf } = require('./voz-buscar');

const LIMITS = { ARTISTA: 3000, ALBUM: 3000, CANCION: 8000 };

// "Yellow (Remastered 2011) [Explicit]" -> "Yellow"
function clean(name) {
  return String(name || '')
    .replace(/\s*[[(][^\])]*(?:remaster|explicit|version|versión|live|en vivo|feat|ft\.|edit|mix|deluxe|bonus|mono|stereo|atmos)[^\])]*[\])]/gi, '')
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
}

function valuesFrom(names, limit) {
  const seen = new Map();
  for (const raw of names) {
    const v = clean(raw);
    if (!v || !/[\p{L}\p{N}]/u.test(v)) continue;
    const key = v.toLowerCase();
    seen.set(key, { v, n: (seen.get(key)?.n || 0) + 1 });
  }
  return [...seen.values()]
    .sort((a, b) => b.n - a.n || a.v.localeCompare(b.v, 'es'))
    .slice(0, limit)
    .map(({ v }) => ({ name: { value: v } }));
}

function alexaModel(model, items) {
  const artists = [];
  const albums = [];
  const songs = [];
  for (const it of items) {
    if (it.kind !== 'audio') continue;
    artists.push(artistOf(it));
    if (it.artist && artistOf(it) !== it.artist) artists.push(...String(it.artist).split(/\s*(?:;|\/|,| feat\.? | ft\.? | & )\s*/i));
    albums.push(albumOf(it));
    songs.push(it.title);
  }
  const fill = { ARTISTA: valuesFrom(artists, LIMITS.ARTISTA), ALBUM: valuesFrom(albums, LIMITS.ALBUM), CANCION: valuesFrom(songs, LIMITS.CANCION) };
  const out = JSON.parse(JSON.stringify(model));
  const lm = out.interactionModel.languageModel;
  lm.types = (lm.types || []).map((t) => (fill[t.name] && fill[t.name].length ? { ...t, values: fill[t.name] } : t));
  return out;
}

module.exports = { alexaModel, clean };
