// Cambiar la ruta de un disco sin perder nada. Ejemplo: el SSD Mac pasa de C:\SSD-Mac a T:\ (Hashido).
// Cada archivo se reconoce por un id que sale de su ruta completa, así que al cambiar la ruta todo
// cambia de id. Aquí se calcula, para cada archivo, su id viejo y el nuevo, y se pasa al id nuevo:
// el progreso de cada usuario, las etiquetas leídas, los datos de internet, las carátulas, las
// versiones livianas, las descargas preparadas y las copias estéreo guardadas en data\.
'use strict';

const fs = require('fs');
const path = require('path');

const WIN = process.platform === 'win32';
const norm = (p) => path.resolve(String(p || '').trim());
const key = (p) => (WIN ? norm(p).toLowerCase() : norm(p));

// ¿p es root o está dentro de root?
function isUnder(p, root) {
  const a = key(p);
  const b = key(root);
  if (a === b) return true;
  return a.startsWith(b.endsWith(path.sep) ? b : b + path.sep);
}

// La misma ruta, pero colgando de otra carpeta: rebase('C:\\SSD-Mac\\Pelis', 'C:\\SSD-Mac', 'T:\\') = 'T:\\Pelis'
function rebase(p, fromRoot, toRoot) {
  const rel = path.relative(norm(fromRoot), norm(p));
  return rel ? path.join(toRoot, rel) : path.normalize(toRoot);
}

// Cambia en todas las bibliotecas las carpetas que estén dentro de "from" para que cuelguen de "to".
// pairs: por cada carpeta cambiada, su ruta vieja (tal como estaba guardada) y la nueva.
// Si ninguna carpeta está dentro de "from" pero sí dentro de "to" (la ruta ya se había cambiado a mano
// con "Editar"), igual se arma la lista para poder recuperar el progreso.
function planRelocation(libraries, from, to) {
  from = String(from || '').trim();
  to = String(to || '').trim();
  if (!from || !to) return { error: 'Escribe la ruta vieja y la nueva' };
  if (key(from) === key(to)) return { error: 'La ruta nueva es igual a la vieja' };
  const pairs = [];
  const list = libraries.map((lib) => {
    const paths = lib.paths.map((p) => {
      if (!isUnder(p, from)) return p;
      const np = rebase(p, from, to);
      pairs.push({ libraryId: lib.id, oldPath: p, newPath: np });
      return np;
    });
    return { ...lib, paths };
  });
  if (!pairs.length) {
    for (const lib of libraries) {
      for (const p of lib.paths) {
        if (isUnder(p, to)) pairs.push({ libraryId: lib.id, oldPath: rebase(p, to, from), newPath: p });
      }
    }
    if (!pairs.length) return { error: `Ninguna biblioteca tiene carpetas dentro de ${from}` };
    return { libraries, pairs, alreadyChanged: true };
  }
  return { libraries: list, pairs, alreadyChanged: false };
}

// Después de escanear con las rutas nuevas: id viejo -> id nuevo de cada archivo y cada serie.
function buildIdMap(library, pairs, idFor) {
  const items = [];
  const shows = [];
  const pairFor = (libraryId, file) => pairs.find((pr) => pr.libraryId === libraryId && isUnder(file, pr.newPath));
  for (const it of library.items.values()) {
    const pr = pairFor(it.libraryId, it.file);
    if (!pr) continue;
    const oldFile = rebase(it.file, pr.newPath, pr.oldPath);
    const oldId = idFor(oldFile);
    if (oldId !== it.id) items.push({ oldId, newId: it.id, oldFile, newFile: it.file, kind: it.kind, album: it.album });
  }
  for (const sh of library.shows.values()) {
    if (!sh.dir) continue;
    const pr = pairFor(sh.libraryId, sh.dir);
    if (!pr) continue;
    const oldId = idFor(rebase(sh.dir, pr.newPath, pr.oldPath));
    if (oldId !== sh.id) shows.push({ oldId, newId: sh.id });
  }
  return { items, shows };
}

function moveFile(from, to) {
  try {
    if (!fs.existsSync(from)) return false;
    if (fs.existsSync(to)) { fs.rmSync(from, { force: true }); return false; }
    fs.renameSync(from, to);
    return true;
  } catch (err) {
    console.warn(`[cambiar ruta] No se pudo mover ${from}: ${err.message}`);
    return false;
  }
}

// Pasa todo lo guardado en data\ de los ids viejos a los nuevos.
function migrateData(map, { meta, online, optimizer, downloads, dataDir, idFor, audio = null }) {
  const counts = { files: map.items.length, shows: map.shows.length, matched: 0, progress: 0, tags: 0, online: 0, art: 0,
    optimized: 0, downloads: 0 };
  const all = [...map.items, ...map.shows];

  // Canciones: la carátula sacada del archivo se guarda por carpeta + álbum.
  for (const m of map.items) {
    if (m.kind !== 'audio') continue;
    const t = meta.tags.get(m.oldId);
    const album = (t && t.tags && t.tags.album) || m.album || '';
    const oldKey = idFor(`${path.dirname(m.oldFile)}|${album}`);
    const newKey = idFor(`${path.dirname(m.newFile)}|${album}`);
    if (oldKey !== newKey && moveFile(path.join(meta.artDir, `${oldKey}.jpg`), path.join(meta.artDir, `${newKey}.jpg`))) counts.art++;
  }

  const matched = new Set();
  // Etiquetas leídas con ffprobe (duración, 4K/HDR, Dolby Atmos…).
  for (const m of map.items) {
    const t = meta.tags.get(m.oldId);
    if (!t) continue;
    if (!meta.tags.get(m.newId)) meta.tags.set(m.newId, t);
    meta.tags.delete(m.oldId);
    counts.tags++;
    matched.add(m.oldId);
  }

  // Progreso de cada usuario: si ya hay algo con el id nuevo, gana lo más reciente.
  for (const [userKey, mine] of Object.entries(meta.progress.all())) {
    if (!userKey.startsWith('u:') || !mine) continue;
    let changed = false;
    const next = { ...mine };
    for (const m of map.items) {
      const old = next[m.oldId];
      if (!old) continue;
      const cur = next[m.newId];
      if (!cur || (old.updatedAt || 0) > (cur.updatedAt || 0)) next[m.newId] = old;
      delete next[m.oldId];
      changed = true;
      counts.progress++;
      matched.add(m.oldId);
    }
    if (changed) meta.progress.set(userKey, next);
  }

  // Datos de internet (TMDB): películas, episodios y series.
  for (const m of all) {
    for (const prefix of ['movie:', 'ep:', 'show:']) {
      const v = online.store.get(prefix + m.oldId);
      if (!v) continue;
      if (!online.store.get(prefix + m.newId)) online.store.set(prefix + m.newId, v);
      online.store.delete(prefix + m.oldId);
      counts.online++;
      matched.add(m.oldId);
    }
    // Miniaturas sacadas del video.
    if (moveFile(path.join(meta.artDir, `${m.oldId}.jpg`), path.join(meta.artDir, `${m.newId}.jpg`))) counts.art++;
  }

  // Versiones livianas (1080p) ya preparadas o en cola.
  if (optimizer) {
    for (const m of map.items) {
      const job = optimizer.jobs.get(m.oldId);
      if (!job) continue;
      moveFile(optimizer.fileFor(m.oldId), optimizer.fileFor(m.newId));
      if (!optimizer.jobs.get(m.newId)) optimizer.jobs.set(m.newId, job.status === 'running' ? { ...job, status: 'queued', progress: 0 } : job);
      optimizer.jobs.delete(m.oldId);
      counts.optimized++;
      matched.add(m.oldId);
    }
  }

  // Descargas para ver sin conexión ("<id>-<calidad>").
  if (downloads) {
    const byOld = new Map(map.items.map((m) => [m.oldId, m.newId]));
    for (const [k, job] of Object.entries(downloads.jobs.all())) {
      const newId = byOld.get(k.slice(0, 16));
      if (!newId || k[16] !== '-') continue;
      const nk = newId + k.slice(16);
      moveFile(downloads.fileFor(k), downloads.fileFor(nk));
      if (!downloads.jobs.get(nk)) downloads.jobs.set(nk, job.status === 'running' ? { ...job, status: 'queued', progress: 0 } : job);
      downloads.jobs.delete(k);
      counts.downloads++;
    }
  }

  // Copias estéreo de música Dolby Atmos.
  for (const m of map.items) {
    moveFile(path.join(dataDir, 'stereo', `${m.oldId}.m4a`), path.join(dataDir, 'stereo', `${m.newId}.m4a`));
  }

  // Análisis del audio (FLAC falsos, volumen, BPM…): así no se vuelve a analizar todo.
  if (audio) {
    for (const m of map.items) {
      const r = audio.store.get(m.oldId);
      if (!r) continue;
      if (!audio.store.get(m.newId)) audio.store.set(m.newId, r);
      audio.store.delete(m.oldId);
    }
    audio.store.saveNow();
  }

  counts.matched = map.items.filter((m) => matched.has(m.oldId)).length;
  meta.tags.saveNow();
  meta.progress.saveNow();
  online.store.saveNow();
  if (optimizer) optimizer.jobs.saveNow();
  if (downloads) downloads.jobs.saveNow();
  return counts;
}

module.exports = { planRelocation, buildIdMap, migrateData, isUnder, rebase };
