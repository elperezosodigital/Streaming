// Escanea las carpetas de películas, series y música y arma la biblioteca en memoria.
// Entiende la forma en que Jellyfin/Kodi ordenan los archivos:
//   Películas/Matrix (1999)/Matrix (1999).mkv  (+ poster.jpg, movie.nfo, Matrix (1999).es.srt)
//   Series/Lost (2004)/Season 01/Lost S01E01 Piloto.mkv  (+ poster.jpg, tvshow.nfo)
//   Música/Artista/Álbum/01 Canción.mp3  (+ cover.jpg)
'use strict';

const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { certAge } = require('./ninos');

// Formatos que el navegador reproduce directo, sin convertir.
const VIDEO_NATIVE = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
};
// Formatos de video que normalmente necesitan ffmpeg para verse en el navegador.
const VIDEO_TRANSCODE = {
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.wmv': 'video/x-ms-wmv',
  '.flv': 'video/x-flv',
  '.mpg': 'video/mpeg',
  '.mpeg': 'video/mpeg',
  '.ts': 'video/mp2t',
  '.m2ts': 'video/mp2t',
};
const AUDIO = {
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.flac': 'audio/flac',
  '.wav': 'audio/wav',
  // Música en Dolby Atmos: E-AC-3 suelto o TrueHD en Matroska (se envían tal cual, sin convertir).
  '.ec3': 'audio/eac3',
  '.eac3': 'audio/eac3',
  '.mka': 'audio/x-matroska',
  '.mkv': 'audio/x-matroska',
  '.mp4': 'audio/mp4',
};
const IMAGE_EXT = ['.jpg', '.jpeg', '.png', '.webp'];
const COVER_NAMES = ['poster', 'folder', 'cover', 'front', 'album', 'albumart', 'default', 'show', 'movie'];
const SUB_EXT = ['.srt', '.vtt'];

// Carpetas y sufijos de extras de Jellyfin: no son la película en sí.
const EXTRA_DIRS = new Set(['extras', 'extra', 'featurettes', 'behind the scenes', 'deleted scenes', 'interviews',
  'scenes', 'shorts', 'trailers', 'samples', 'sample', 'other', 'clips', 'specials-extras', 'theme-music', 'backdrops']);
const EXTRA_SUFFIX = /[-_. ](trailer|sample|featurette|behindthescenes|deleted|deletedscene|interview|scene|short|other|extra|clip)$/i;

const LANG_LABELS = {
  es: 'Español', spa: 'Español', esp: 'Español', spanish: 'Español', 'es-419': 'Español (Latinoamérica)',
  lat: 'Español (Latinoamérica)', en: 'Inglés', eng: 'Inglés', english: 'Inglés', pt: 'Portugués',
  por: 'Portugués', fr: 'Francés', fre: 'Francés', fra: 'Francés', it: 'Italiano', ita: 'Italiano',
  de: 'Alemán', ger: 'Alemán', deu: 'Alemán', ja: 'Japonés', jpn: 'Japonés',
};
const LANG_CODES = { spa: 'es', esp: 'es', spanish: 'es', 'es-419': 'es', lat: 'es', eng: 'en', english: 'en',
  por: 'pt', fre: 'fr', fra: 'fr', ita: 'it', ger: 'de', deu: 'de', jpn: 'ja' };

function idFor(text) {
  return crypto.createHash('sha1').update(text).digest('hex').slice(0, 16);
}

const lower = (s) => s.toLowerCase();
const stem = (name) => path.basename(name, path.extname(name));
const isImage = (name) => IMAGE_EXT.includes(lower(path.extname(name)));

function cleanName(name) {
  return name
    .replace(/\[(imdbid|tmdbid|tvdbid|imdb|tmdb|tvdb)[-=][^\]]*\]/gi, '') // etiquetas de Jellyfin
    .replace(/\{(imdb|tmdb|tvdb)[-=][^}]*\}/gi, '')
    .replace(/[._]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// "Matrix (1999)" -> { name: "Matrix", year: 1999 }; "Matrix.1999.1080p.BluRay" -> igual.
function parseNameYear(raw) {
  const text = cleanName(raw);
  // 1) Año entre paréntesis o corchetes: "Blade Runner 2049 (2017)".
  const paren = [...text.matchAll(/[(\[]((?:19|20)\d{2})[)\]]/g)].pop();
  if (paren && text.slice(0, paren.index).trim()) {
    return { name: text.slice(0, paren.index).replace(/[\s\-–]+$/, '').trim(), year: Number(paren[1]) };
  }
  // 2) Nombres con puntos: "The.Matrix.1999.1080p" -> el último año que no esté al inicio.
  const years = [...text.matchAll(/\s((?:19|20)\d{2})(?=\s|$)/g)];
  const y = years.pop();
  if (y && text.slice(0, y.index).trim()) return { name: text.slice(0, y.index).trim(), year: Number(y[1]) };
  return { name: text, year: null };
}

// "Lost S01E02 Piloto", "Lost - 1x02 - Piloto", "S01E01-E02" -> temporada, episodio y título.
function parseEpisode(fileStem) {
  const text = cleanName(fileStem);
  let m = /\bS(\d{1,2})\s*E(\d{1,3})(?:\s*-?\s*E?(\d{1,3}))?\b/i.exec(text);
  if (!m) m = /\b(\d{1,2})x(\d{2,3})(?:-(\d{2,3}))?\b/i.exec(text);
  if (!m) {
    const e = /\b(?:E|Ep|Episode|Episodio|Cap[ií]tulo)\s*(\d{1,3})\b/i.exec(text);
    if (!e) return null;
    return { season: null, episode: Number(e[1]), episodeEnd: null, title: cleanTail(text.slice(e.index + e[0].length)) };
  }
  return {
    season: Number(m[1]),
    episode: Number(m[2]),
    episodeEnd: m[3] ? Number(m[3]) : null,
    title: cleanTail(text.slice(m.index + m[0].length)),
  };
}

function cleanTail(s) {
  return s
    .replace(/\b(480p|576p|720p|1080p|2160p|4k|hdr|x264|x265|h264|h265|hevc|web-?dl|webrip|bluray|brrip|dvdrip|aac|ac3|dts).*$/i, '')
    .replace(/^[\s\-–:.]+|[\s\-–:.]+$/g, '')
    .trim() || null;
}

// "Season 01", "Temporada 2", "S03", "Specials" -> número de temporada.
function parseSeasonFolder(name) {
  if (/^(specials|especiales)$/i.test(name.trim())) return 0;
  const m = /^(?:season|temporada|series|staffel|saison|s)\s*(\d{1,3})$/i.exec(name.trim());
  return m ? Number(m[1]) : null;
}

function findCover(files, extraNames = []) {
  const wanted = [...extraNames, ...COVER_NAMES];
  for (const w of wanted) {
    const hit = files.find((f) => isImage(f) && lower(stem(f)) === w);
    if (hit) return hit;
  }
  return null;
}

// "Pelicula.srt", "Pelicula.es.srt", "Pelicula.spa.forced.srt" -> subtítulos de "Pelicula.mkv"
function findSubtitles(mediaName, files) {
  const base = lower(stem(mediaName));
  const subs = [];
  for (const name of files) {
    if (!SUB_EXT.includes(lower(path.extname(name)))) continue;
    const s = stem(name);
    if (lower(s) !== base && !lower(s).startsWith(base + '.')) continue;
    const tag = s.slice(base.length + 1); // "es", "spa.forced" o ""
    const lang = lower(tag.split('.')[0]);
    const label = (LANG_LABELS[lang] || tag || 'Subtítulos') + (/forced/i.test(tag) ? ' (forzados)' : '');
    const code = LANG_CODES[lang] || (/^[a-z]{2}$/.test(lang) ? lang : '');
    subs.push({ file: name, lang: code, label });
  }
  return subs;
}

// Lectura muy simple de .nfo (XML de Kodi/Jellyfin): solo los campos que usamos.
function decodeXml(s) {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&amp;/g, '&').trim();
}
async function readNfo(file) {
  let xml;
  try { xml = await fs.readFile(file, 'utf8'); } catch { return null; }
  const tag = (t) => { const m = new RegExp(`<${t}>([\\s\\S]*?)</${t}>`, 'i').exec(xml); return m ? decodeXml(m[1]) : null; };
  const info = { title: tag('title'), year: Number(tag('year')) || null, plot: tag('plot') || tag('outline') };
  // Edad (perfil infantil) y géneros, si el .nfo los trae.
  info.age = certAge(tag('mpaa'));
  info.genres = [...xml.matchAll(/<genre>([\s\S]*?)<\/genre>/gi)].map((m) => decodeXml(m[1]).trim()).filter(Boolean);
  return info.title || info.plot ? info : null;
}

// Recorre una carpeta y llama a onDir(dir, archivos, rutaRelativa) por cada carpeta.
async function walk(root, onDir, dir = root, seen = new Set()) {
  // Evita vueltas infinitas si un enlace apunta a una carpeta de más arriba.
  try { const real = await fs.realpath(dir); if (seen.has(real)) return; seen.add(real); } catch {}
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (err) {
    console.warn(`[biblioteca] No se pudo leer ${dir}: ${err.message}`);
    return;
  }
  const files = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name.startsWith('@') || entry.name === '$RECYCLE.BIN' ||
        entry.name === 'System Volume Information') continue;
    const full = path.join(dir, entry.name);
    let kind = entry.isDirectory() ? 'dir' : entry.isFile() ? 'file' : null;
    if (!kind && entry.isSymbolicLink()) {
      // Enlace simbólico o junction (p. ej. un SSD montado como carpeta): seguimos a donde apunta.
      try { const st = await fs.stat(full); kind = st.isDirectory() ? 'dir' : st.isFile() ? 'file' : null; } catch {}
    }
    if (kind === 'dir') await walk(root, onDir, full, seen);
    else if (kind === 'file') files.push(entry.name);
  }
  const rel = path.relative(root, dir);
  await onDir(dir, files, rel ? rel.split(path.sep) : []);
}

function mediaType(category, name) {
  const ext = lower(path.extname(name));
  if (category === 'music') return AUDIO[ext] ? { mime: AUDIO[ext], needsTranscode: false } : null;
  if (VIDEO_NATIVE[ext]) return { mime: VIDEO_NATIVE[ext], needsTranscode: false };
  if (VIDEO_TRANSCODE[ext]) return { mime: VIDEO_TRANSCODE[ext], needsTranscode: true };
  return null;
}

function baseItem(file, name, type, stat, files) {
  const subs = findSubtitles(name, files);
  return {
    id: idFor(file),
    ext: lower(path.extname(name)).slice(1),
    mime: type.mime,
    needsTranscode: type.needsTranscode,
    size: stat.size,
    mtime: stat.mtimeMs,
    subtitles: subs.map(({ lang, label }) => ({ lang, label })),
    // Solo en el servidor; nunca se envían al navegador:
    file,
    subFiles: subs.map((s) => path.join(path.dirname(file), s.file)),
  };
}

// Imagen propia del archivo: "Pelicula.jpg", "Pelicula-poster.jpg", "Episodio-thumb.jpg".
function ownImage(name, files) {
  const s = lower(stem(name));
  for (const suffix of ['', '-poster', '-thumb', '-cover']) {
    const hit = files.find((f) => isImage(f) && lower(stem(f)) === s + suffix);
    if (hit) return hit;
  }
  return null;
}

async function scanMovies(root, out) {
  await walk(root, async (dir, files, parts) => {
    if (parts.some((p) => EXTRA_DIRS.has(lower(p)))) return;
    const videos = files.filter((f) => mediaType('movie', f) && !EXTRA_SUFFIX.test(stem(f)));
    // ¿La película tiene su propia carpeta? Entonces el nombre y el póster salen de ahí.
    const ownFolder = parts.length > 0 && videos.length <= 2;
    const folderNfo = files.find((f) => lower(f) === 'movie.nfo');
    for (const name of videos) {
      const file = path.join(dir, name);
      let stat;
      try { stat = await fs.stat(file); } catch { continue; }
      const parsed = parseNameYear(ownFolder ? parts[parts.length - 1] : stem(name));
      const nfoName = files.find((f) => lower(f) === lower(stem(name)) + '.nfo') || (ownFolder ? folderNfo : null);
      const nfo = nfoName ? await readNfo(path.join(dir, nfoName)) : null;
      const img = ownImage(name, files) || (ownFolder ? findCover(files) : null);
      // Tráiler propio: «Película-trailer.mp4» junto a ella, o en una carpeta «trailers» (como en Jellyfin).
      let trailer = files.find((f) => mediaType('movie', f) && lower(stem(f)) === lower(stem(name)) + '-trailer')
        || (ownFolder ? files.find((f) => mediaType('movie', f) && /^(.*[-_. ])?trailer$/i.test(stem(f))) : null);
      let trailerFile = trailer ? path.join(dir, trailer) : null;
      if (!trailerFile && ownFolder) {
        const tdir = files.find((f) => lower(f) === 'trailers');
        if (tdir) {
          try {
            const t = (await fs.readdir(path.join(dir, tdir))).find((f) => mediaType('movie', f));
            if (t) trailerFile = path.join(dir, tdir, t);
          } catch { /* no es carpeta */ }
        }
      }
      out.items.push({
        trailerFile,
        trailerExt: trailerFile ? path.extname(trailerFile).slice(1).toLowerCase() : undefined,
        ...baseItem(file, name, mediaType('movie', name), stat, files),
        kind: 'video',
        category: 'movie',
        title: (nfo && nfo.title) || parsed.name,
        parsedTitle: parsed.name,
        fromNfo: !!(nfo && nfo.title),
        age: nfo && nfo.age != null ? nfo.age : undefined,
        genres: nfo && nfo.genres && nfo.genres.length ? nfo.genres : undefined,
        year: (nfo && nfo.year) || parsed.year,
        plot: nfo ? nfo.plot : null,
        folder: parts.length > (ownFolder ? 1 : 0) ? parts.slice(0, ownFolder ? -1 : undefined).join(' / ') : 'Películas',
        imageFile: img ? path.join(dir, img) : null,
      });
    }
  });
}

async function scanShows(root, out) {
  // Primero los datos de cada serie (póster, nfo); después los episodios.
  await walk(root, async (dir, files, parts) => {
    if (!parts.length) {
      // Archivos sueltos en la raíz: cada uno sería su propia "serie"; los agrupamos en "Otros".
      parts = ['Otros'];
    }
    if (parts.slice(1).some((p) => EXTRA_DIRS.has(lower(p)) && parseSeasonFolder(p) == null)) return;
    const showFolder = parts[0];
    const showDir = path.join(root, showFolder);
    const showId = idFor(showDir);
    if (!out.shows.has(showId)) {
      const parsed = parseNameYear(showFolder);
      let showFiles = [];
      try { showFiles = (await fs.readdir(showDir)).filter((f) => !f.startsWith('.')); } catch { /* raíz */ }
      const nfoFile = showFiles.find((f) => lower(f) === 'tvshow.nfo');
      const nfo = nfoFile ? await readNfo(path.join(showDir, nfoFile)) : null;
      const cover = findCover(showFiles);
      const seasonPosters = {};
      for (const f of showFiles) {
        const m = /^season(\d+|-specials)-poster$/i.exec(stem(f));
        if (m && isImage(f)) seasonPosters[m[1].includes('specials') ? 0 : Number(m[1])] = path.join(showDir, f);
      }
      out.shows.set(showId, {
        id: showId,
        dir: showDir, // solo en el servidor (para cambiar la ruta de un disco)
        name: (nfo && nfo.title) || parsed.name,
        parsedName: parsed.name,
        fromNfo: !!(nfo && nfo.title),
        age: nfo && nfo.age != null ? nfo.age : undefined,
        genres: nfo && nfo.genres && nfo.genres.length ? nfo.genres : undefined,
        year: (nfo && nfo.year) || parsed.year,
        plot: nfo ? nfo.plot : null,
        imageFile: cover ? path.join(showDir, cover) : null,
        seasonImages: seasonPosters,
      });
    }
    const show = out.shows.get(showId);

    const seasonFromFolder = parts.length > 1 ? parseSeasonFolder(parts[parts.length - 1]) : null;
    if (seasonFromFolder != null && show.seasonImages[seasonFromFolder] == null) {
      const c = findCover(files);
      if (c) show.seasonImages[seasonFromFolder] = path.join(dir, c);
    }

    const videos = files.filter((f) => mediaType('show', f) && !EXTRA_SUFFIX.test(stem(f)));
    for (const name of videos) {
      const file = path.join(dir, name);
      let stat;
      try { stat = await fs.stat(file); } catch { continue; }
      const ep = parseEpisode(stem(name)) || { season: null, episode: null, episodeEnd: null, title: null };
      const season = ep.season != null ? ep.season : (seasonFromFolder != null ? seasonFromFolder : 1);
      const nfoName = files.find((f) => lower(f) === lower(stem(name)) + '.nfo');
      const nfo = nfoName ? await readNfo(path.join(dir, nfoName)) : null;
      const img = ownImage(name, files);
      const epLabel = ep.episode != null ? `Episodio ${ep.episode}${ep.episodeEnd ? `-${ep.episodeEnd}` : ''}` : cleanName(stem(name));
      out.items.push({
        ...baseItem(file, name, mediaType('show', name), stat, files),
        kind: 'video',
        category: 'show',
        showId,
        showName: show.name,
        season,
        episode: ep.episode,
        episodeEnd: ep.episodeEnd,
        title: (nfo && nfo.title) || ep.title || epLabel,
        fromNfo: !!(nfo && nfo.title),
        titleFromFile: !!ep.title,
        plot: nfo ? nfo.plot : null,
        folder: show.name,
        imageFile: img ? path.join(dir, img) : null,
      });
    }
  });
}

// start: empezar en una subcarpeta (p. ej. la de un álbum); folder sigue siendo relativo a root.
// onlyThisDir: leer solo esa carpeta, sin entrar a sus subcarpetas.
async function scanMusic(root, out, { start = root, onlyThisDir = false } = {}) {
  const onDir = async (dir, files, parts) => {
    const cover = findCover(files);
    for (const name of files) {
      const type = mediaType('music', name);
      if (!type) continue;
      const file = path.join(dir, name);
      let stat;
      try { stat = await fs.stat(file); } catch { continue; }
      const img = ownImage(name, files) || cover;
      out.items.push({
        ...baseItem(file, name, type, stat, []),
        kind: 'audio',
        category: 'music',
        title: cleanName(stem(name)).replace(/^\d{1,3}\s*[-.]?\s+/, '') || cleanName(stem(name)),
        // Música: Artista/Álbum/canción.mp3
        folder: parts.length ? parts.join(' / ') : path.basename(root),
        imageFile: img ? path.join(dir, img) : null,
      });
    }
  };
  if (!onlyThisDir) return walk(root, onDir, start);
  const files = await listFiles(start);
  if (!files) return;
  const rel = path.relative(root, start);
  await onDir(start, files, rel ? rel.split(path.sep) : []);
}

// Archivos (no carpetas) de una sola carpeta, con las mismas reglas que walk. null si no se puede leer.
async function listFiles(dir) {
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return null; }
  const files = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name.startsWith('@')) continue;
    let isFile = entry.isFile();
    if (!isFile && entry.isSymbolicLink()) {
      try { isFile = (await fs.stat(path.join(dir, entry.name))).isFile(); } catch {}
    }
    if (isFile) files.push(entry.name);
  }
  return files;
}

const PRIVATE = new Set(['tmdbRecs', 'trailerFile', 'file', 'dir', 'imageFile', 'subFiles', 'seasonImages', 'onlineImage', 'backdropFile', 'onlineSeasonImages', 'parsedTitle', 'parsedName', 'titleFromFile']);
function publicCopy(obj) {
  const pub = {};
  for (const [k, v] of Object.entries(obj)) if (!PRIVATE.has(k)) pub[k] = v;
  if (obj.backdropFile) pub.backdrop = `/art/${obj.id}?type=backdrop`;
  // Nombres alternativos que usa la app de Android/Fire TV.
  if (obj.file) {
    pub.poster = `/art/${obj.id}`;
    if (obj.plot) pub.overview = obj.plot;
    if (obj.showName) { pub.series = obj.showName; pub.seriesPoster = `/art/${obj.showId}`; }
  }
  return pub;
}

const SCANNERS = { movies: scanMovies, shows: scanShows, music: scanMusic };
const TYPE_LABELS = { movies: 'Películas', shows: 'Series', music: 'Música', audiobooks: 'Audiolibros', photos: 'Fotos' };

// Una "biblioteca" es como en Jellyfin: un nombre, un tipo y una o más carpetas.
//   { id, name, type: 'movies' | 'shows' | 'music', paths: ['D:/Peliculas', 'E:/Peliculas'] }
class Library {
  constructor({ libraries = [] } = {}) {
    this.libraries = libraries;
    this.items = new Map();
    this.shows = new Map();
    this.scannedAt = null;
    this.scanning = null;
    this.status = { scanning: false, library: null };
    this.onScanned = null; // gancho para leer etiquetas después de escanear
    this.onScanStart = null; // gancho con los ids que se van a escanear (lo usa src/vigilar.js)
  }

  setLibraries(libraries) {
    this.libraries = libraries;
    const ids = new Set(libraries.map((l) => l.id));
    // Quitar de inmediato lo que pertenecía a bibliotecas borradas.
    for (const [id, it] of this.items) if (!ids.has(it.libraryId)) this.items.delete(id);
    for (const [id, sh] of this.shows) if (!ids.has(sh.libraryId)) this.shows.delete(id);
  }

  // Escanea todas las bibliotecas, o solo una si se pasa su id.
  // beforeDone: se llama con lo recién escaneado y antes de onScanned (lo usa "Cambiar ruta").
  async scan(onlyId = null, { beforeDone = null } = {}) {
    // "while": si varios escaneos esperan (p. ej. el administrador tocó dos bibliotecas seguidas),
    // corren uno detrás del otro y nunca dos a la vez.
    while (this.scanning) await this.scanning;
    this.scanning = (async () => {
      const started = Date.now();
      const out = { items: [], shows: new Map() };
      const targets = this.libraries.filter((l) => !onlyId || l.id === onlyId);
      if (this.onScanStart) {
        // Se espera: así la firma de las carpetas queda tomada antes de leerlas, y lo que llegue durante
        // el escaneo se nota en la próxima revisión.
        try { await this.onScanStart(targets.map((l) => l.id)); } catch (err) { console.error('[biblioteca]', err); }
      }
      this.status.scanning = true;
      for (const lib of targets) {
        this.status.library = lib.name;
        const scanner = SCANNERS[lib.type];
        if (!scanner) continue;
        const before = out.items.length;
        const showsBefore = new Set(out.shows.keys());
        for (const dir of lib.paths) await scanner(dir, out);
        for (const it of out.items.slice(before)) { it.libraryId = lib.id; it.libraryName = lib.name; }
        for (const [id, sh] of out.shows) if (!showsBefore.has(id)) sh.libraryId = lib.id;
      }
      // Quitar series sin episodios (p. ej. carpetas vacías).
      const withEpisodes = new Set(out.items.filter((i) => i.showId).map((i) => i.showId));
      for (const id of out.shows.keys()) if (!withEpisodes.has(id)) out.shows.delete(id);

      if (onlyId) {
        // Conservar lo de las otras bibliotecas.
        const items = [...this.items.values()].filter((i) => i.libraryId !== onlyId).concat(out.items);
        const shows = new Map([...this.shows].filter(([, sh]) => sh.libraryId !== onlyId));
        for (const [id, sh] of out.shows) shows.set(id, sh);
        this.items = new Map(items.map((it) => [it.id, it]));
        this.shows = shows;
      } else {
        this.items = new Map(out.items.map((it) => [it.id, it]));
        this.shows = out.shows;
      }
      this.scannedAt = new Date().toISOString();
      const count = (c) => out.items.filter((i) => i.category === c).length;
      console.log(`[biblioteca] ${count('movie')} películas, ${out.shows.size} series (${count('show')} episodios), ` +
        `${count('music')} canciones en ${Date.now() - started} ms`);
      if (beforeDone) {
        try { beforeDone(this); } catch (err) { console.error('[biblioteca]', err); }
      }
      if (this.onScanned) this.onScanned(this);
    })().finally(() => {
      this.scanning = null;
      this.status = { scanning: false, library: null };
    });
    return this.scanning;
  }

  // Vuelve a leer solo las carpetas de unas canciones (un álbum), sin escanear toda la biblioteca:
  // agrega canciones nuevas, quita las que ya no están y crea de nuevo las que siguen (para releer etiquetas).
  async refreshMusicFolders(songIds) {
    while (this.scanning) await this.scanning;
    const songs = songIds.map((id) => this.items.get(id)).filter((it) => it && it.kind === 'audio');
    if (!songs.length) return null;
    const job = (async () => {
      const before = new Map(songs.map((s) => [s.id, s]));
      const folders = new Map(); // carpeta -> { lib, root }
      for (const s of songs) {
        const dir = path.dirname(s.file);
        if (folders.has(dir)) continue;
        const lib = this.libraries.find((l) => l.id === s.libraryId);
        if (!lib || lib.type !== 'music') continue;
        // La carpeta de la biblioteca que contiene este álbum (para que "folder" quede igual que al escanear).
        const root = lib.paths.map((r) => path.resolve(r)).filter((r) => path.resolve(dir) === r || path.resolve(dir).startsWith(r + path.sep))
          .sort((a, b) => b.length - a.length)[0];
        if (root) folders.set(dir, { lib, root });
      }
      const out = { items: [], shows: new Map() };
      for (const [dir, { lib, root }] of folders) {
        const n = out.items.length;
        await scanMusic(root, out, { start: dir, onlyThisDir: true });
        for (const it of out.items.slice(n)) { it.libraryId = lib.id; it.libraryName = lib.name; }
      }
      const removed = [];
      for (const [id, it] of this.items) {
        if (it.kind === 'audio' && folders.has(path.dirname(it.file))) { this.items.delete(id); removed.push(it); }
      }
      for (const it of out.items) this.items.set(it.id, it);
      const now = new Set(out.items.map((i) => i.id));
      return {
        items: out.items,
        removed,
        added: out.items.filter((i) => !before.has(i.id)).length,
        gone: removed.filter((i) => !now.has(i.id)).length,
      };
    })();
    this.scanning = job.catch(() => {}).finally(() => { this.scanning = null; });
    return job;
  }

  get(id) {
    return this.items.get(id) || this.shows.get(id);
  }

  // Resumen por biblioteca para la pantalla de ajustes.
  summary() {
    return this.libraries.map((lib) => {
      const items = [...this.items.values()].filter((i) => i.libraryId === lib.id);
      const shows = [...this.shows.values()].filter((s) => s.libraryId === lib.id).length;
      return { ...lib, typeLabel: TYPE_LABELS[lib.type] || lib.type, count: items.length, shows };
    });
  }

  // Lo que ve el navegador: sin rutas del disco.
  toJSON() {
    const shows = [...this.shows.values()].map((s) => ({
      ...publicCopy(s),
      seasonsWithImage: [...new Set([...Object.keys(s.seasonImages), ...Object.keys(s.onlineSeasonImages || {})])].map(Number),
    }));
    return { scannedAt: this.scannedAt, items: [...this.items.values()].map(publicCopy), shows };
  }
}

module.exports = { Library, TYPE_LABELS, idFor, parseNameYear, parseEpisode, parseSeasonFolder, findSubtitles };
