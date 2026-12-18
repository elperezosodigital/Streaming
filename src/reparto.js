// Reparto al pausar (versión barata de X-Ray de Prime Video): al pausar una película o un episodio, las apps
// muestran quién actúa, con foto y personaje. Los créditos se piden a TMDB la primera vez (los del episodio
// incluyen a los invitados) y quedan guardados en data\reparto.json; las fotos en data\online\. Sin clave de TMDB
// (o sin internet) salen los nombres que ya se conocen, sin foto.
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { JsonStore } = require('./store');

const TMDB_IMG = process.env.TMDB_IMAGE_URL || 'https://image.tmdb.org/t/p';
const MAX = 12;
const FRESH_MS = 30 * 86400000;

class Reparto {
  constructor({ dataDir, online }) {
    this.store = new JsonStore(path.join(dataDir, 'reparto.json'));
    this.online = online;
    this.jobs = new Map();
  }

  keyFor(item, show) {
    if (item.category === 'movie' && item.tmdbId) return `movie:${item.tmdbId}`;
    if (item.showId && show && show.tmdbId && item.season != null && item.episode != null) return `ep:${show.tmdbId}:${item.season}:${item.episode}`;
    return null;
  }

  async fetch(key) {
    const [kind, id, s, e] = key.split(':');
    const data = kind === 'movie'
      ? await this.online.tmdb(`/movie/${id}/credits`)
      : await this.online.tmdb(`/tv/${id}/season/${s}/episode/${e}/credits`);
    const people = [...(data.cast || []), ...(data.guest_stars || [])]
      .filter((c) => c && c.name)
      .sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
    const seen = new Set();
    const cast = [];
    for (const c of people) {
      if (seen.has(c.name) || cast.length >= MAX) continue;
      seen.add(c.name);
      let photo = null;
      if (c.profile_path) {
        const name = `p${crypto.createHash('sha1').update(c.profile_path).digest('hex').slice(0, 16)}`;
        const file = await this.online.download(`${TMDB_IMG}/w185${c.profile_path}`, name).catch(() => null);
        if (file) photo = path.basename(file, '.jpg');
      }
      cast.push({ name: c.name, character: c.character || null, photo, guest: (data.guest_stars || []).includes(c) || undefined });
    }
    return cast;
  }

  // Reparto de un video. showOf(id): la serie (para los episodios).
  async of(item, show) {
    const fallback = ((item.cast && item.cast.length ? item.cast : show && show.cast) || []).map((name) => ({ name, character: null, photo: null }));
    const key = this.keyFor(item, show);
    if (!key || !this.online || !this.online.tmdbKey) return { cast: fallback, source: 'local' };
    const saved = this.store.get(key);
    if (saved && Date.now() - saved.at < FRESH_MS) return { cast: saved.cast.length ? saved.cast : fallback, source: 'tmdb' };
    if (!this.jobs.has(key)) {
      this.jobs.set(key, this.fetch(key).then((cast) => { this.store.set(key, { cast, at: Date.now() }); return cast; })
        .finally(() => this.jobs.delete(key)));
    }
    try {
      const cast = await this.jobs.get(key);
      return { cast: cast.length ? cast : fallback, source: 'tmdb' };
    } catch {
      return { cast: saved ? saved.cast : fallback, source: saved ? 'tmdb' : 'local' };
    }
  }

  // Ruta de una foto ya bajada (o null). Solo nombres que hizo esta misma clase.
  photoFile(name) {
    if (!/^p[a-f0-9]{16}$/.test(name)) return null;
    const file = path.join(this.online.dir, `${name}.jpg`);
    return fs.existsSync(file) ? file : null;
  }
}

module.exports = { Reparto };
