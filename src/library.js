// Escanea las carpetas de videos y música y arma la biblioteca en memoria.
'use strict';

const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');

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
};
const AUDIO = {
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.flac': 'audio/flac',
  '.wav': 'audio/wav',
};

function idFor(filePath) {
  return crypto.createHash('sha1').update(filePath).digest('hex').slice(0, 16);
}

function prettyTitle(name) {
  return name
    .replace(/\.[^.]+$/, '')
    .replace(/[._]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function walk(dir, onFile) {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (err) {
    console.warn(`[biblioteca] No se pudo leer ${dir}: ${err.message}`);
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue; // ocultos, ._ de macOS, etc.
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await walk(full, onFile);
    else if (entry.isFile()) await onFile(full);
  }
}

async function scanRoot(root, kind, items) {
  await walk(root, async (file) => {
    const ext = path.extname(file).toLowerCase();
    let mime;
    let needsTranscode = false;
    if (kind === 'video') {
      if (VIDEO_NATIVE[ext]) mime = VIDEO_NATIVE[ext];
      else if (VIDEO_TRANSCODE[ext]) { mime = VIDEO_TRANSCODE[ext]; needsTranscode = true; }
    } else if (AUDIO[ext]) {
      mime = AUDIO[ext];
    }
    if (!mime) return;

    const stat = await fs.stat(file);
    const rel = path.relative(root, file);
    const parts = rel.split(path.sep);
    // Música: Artista/Álbum/canción.mp3 ; Videos: Carpeta/película.mp4
    const folder = parts.length > 1 ? parts.slice(0, -1).join(' / ') : path.basename(root);

    items.push({
      id: idFor(file),
      kind,
      title: prettyTitle(path.basename(file)),
      folder,
      ext: ext.slice(1),
      mime,
      size: stat.size,
      mtime: stat.mtimeMs,
      needsTranscode,
      file, // solo en el servidor; nunca se envía al navegador
    });
  });
}

class Library {
  constructor({ videoDirs, musicDirs }) {
    this.videoDirs = videoDirs;
    this.musicDirs = musicDirs;
    this.items = new Map();
    this.scannedAt = null;
    this.scanning = null;
  }

  async scan() {
    if (this.scanning) return this.scanning;
    this.scanning = (async () => {
      const started = Date.now();
      const items = [];
      for (const dir of this.videoDirs) await scanRoot(dir, 'video', items);
      for (const dir of this.musicDirs) await scanRoot(dir, 'audio', items);
      items.sort((a, b) =>
        a.folder.localeCompare(b.folder, 'es', { numeric: true }) ||
        a.title.localeCompare(b.title, 'es', { numeric: true }));
      this.items = new Map(items.map((it) => [it.id, it]));
      this.scannedAt = new Date().toISOString();
      const v = items.filter((i) => i.kind === 'video').length;
      console.log(`[biblioteca] ${v} videos y ${items.length - v} canciones en ${Date.now() - started} ms`);
    })().finally(() => { this.scanning = null; });
    return this.scanning;
  }

  get(id) {
    return this.items.get(id);
  }

  // Lo que ve el navegador: sin rutas del disco.
  toJSON() {
    const items = [];
    for (const { file, ...pub } of this.items.values()) items.push(pub);
    return { scannedAt: this.scannedAt, items };
  }
}

module.exports = { Library };
