// Confirmar que una canción es la correcta: se saca la "huella" del sonido (Chromaprint) y se busca en AcoustID.
// AcoustID dice qué grabación de MusicBrainz suena así; si el título o el artista no coinciden con las etiquetas,
// o si esa grabación solo sale en discos en vivo, se avisa. Necesita:
//   - fpcalc (Chromaprint): FPCALC_PATH, data/bin/fpcalc(.exe), el PATH, o un ffmpeg con chromaprint;
//   - una clave de aplicación de AcoustID (gratis), que se pega en la pantalla de estadísticas.
'use strict';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { JsonStore } = require('./store');

const API = process.env.ACOUSTID_API_URL || 'https://api.acoustid.org/v2';
const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';

function run(cmd, args, timeout = 120000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, stdout) => resolve(err ? null : String(stdout)));
  });
}

// Comparar nombres sin tildes, mayúsculas, "feat." ni lo que va entre paréntesis.
function norm(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/\s*[([].*?[)\]]/g, ' ').replace(/\b(feat|ft|featuring|con|with)\b.*$/, ' ')
    .replace(/&/g, ' y ').replace(/[^a-z0-9]+/g, ' ').trim();
}
function similar(a, b) {
  const x = norm(a); const y = norm(b);
  if (!x || !y) return false;
  if (x === y || x.includes(y) || y.includes(x)) return true;
  const wa = new Set(x.split(' ')); const wb = y.split(' ');
  const common = wb.filter((w) => wa.has(w)).length;
  return common / Math.max(wa.size, wb.length) >= 0.6;
}
const LIVE = /\b(live|en vivo|ao vivo|en directo|unplugged|acoustic live|concierto)\b/i;

// Decide qué dicen los resultados de AcoustID frente a las etiquetas de la canción.
function judge(results, { title, artist, album }) {
  const recs = [];
  for (const r of results || []) {
    if (!(r.score >= 0.5)) continue;
    for (const rec of r.recordings || []) {
      if (!rec.title) continue;
      recs.push({
        score: r.score,
        id: rec.id,
        title: rec.title,
        artist: (rec.artists || []).map((a) => a.name).join(', '),
        groups: rec.releasegroups || [],
      });
    }
  }
  if (!recs.length) return { status: 'desconocida', note: 'AcoustID no conoce esta grabación' };
  const same = recs.filter((r) => similar(r.title, title) && (!artist || !r.artist || similar(r.artist, artist)));
  if (same.length) {
    const best = same[0];
    // ¿Todas las ediciones de esa grabación son en vivo, y la etiqueta no lo dice?
    const groups = same.flatMap((r) => r.groups);
    const liveOnly = groups.length && groups.every((g) => (g.secondarytypes || []).includes('Live'));
    if (liveOnly && !LIVE.test(`${title} ${album || ''}`)) {
      return { status: 'envivo', note: 'Coincide, pero esa grabación solo sale en discos en vivo', recordingId: best.id, score: best.score };
    }
    return { status: 'ok', recordingId: best.id, score: best.score };
  }
  const best = recs.sort((a, b) => b.score - a.score)[0];
  return { status: 'otra', note: `Suena como «${best.title}»${best.artist ? ` de ${best.artist}` : ''}`, recordingId: best.id, score: best.score,
    found: { title: best.title, artist: best.artist } };
}

class AcoustId {
  constructor({ dataDir }) {
    this.dataDir = dataDir;
    this.settings = new JsonStore(path.join(dataDir, 'acoustid.json'));
    this.tool = undefined; // { kind: 'fpcalc'|'ffmpeg', path } o null
    this.last = 0;
  }

  get key() { return this.settings.get('key') || process.env.ACOUSTID_KEY || ''; }
  get enabled() { return !!this.key && this.settings.get('enabled') !== false; }

  saveSettings({ key, enabled }) {
    if (typeof key === 'string') this.settings.set('key', key.trim());
    if (typeof enabled === 'boolean') this.settings.set('enabled', enabled);
    this.settings.saveNow();
    return this.publicSettings();
  }

  publicSettings() {
    return { keySaved: !!this.key, enabled: this.enabled, tool: this.tool ? this.tool.kind : null };
  }

  // Busca con qué sacar huellas. Se revisa una vez al arrancar.
  async detect() {
    const exe = process.platform === 'win32' ? 'fpcalc.exe' : 'fpcalc';
    const candidates = [process.env.FPCALC_PATH, path.join(this.dataDir, 'bin', exe), exe].filter(Boolean);
    for (const c of candidates) {
      if (c !== exe && !fs.existsSync(c)) continue;
      if (await run(c, ['-version'], 10000)) { this.tool = { kind: 'fpcalc', path: c }; return this.tool; }
    }
    const muxers = await run(FFMPEG, ['-hide_banner', '-muxers'], 10000);
    this.tool = muxers && /\bchromaprint\b/.test(muxers) ? { kind: 'ffmpeg', path: FFMPEG } : null;
    return this.tool;
  }

  // Huella de los primeros 2 minutos (lo mismo que hace fpcalc por defecto).
  async fingerprint(file, duration) {
    if (this.tool === undefined) await this.detect();
    if (!this.tool) return null;
    if (this.tool.kind === 'fpcalc') {
      const out = await run(this.tool.path, ['-json', '-length', '120', file]);
      try { const j = JSON.parse(out); return j.fingerprint ? { fingerprint: j.fingerprint, duration: Math.round(j.duration || duration || 0) } : null; } catch { return null; }
    }
    const out = await run(this.tool.path, ['-hide_banner', '-loglevel', 'error', '-i', file, '-t', '120', '-map', '0:a:0', '-f', 'chromaprint', '-fp_format', 'base64', '-']);
    const fp = out && out.trim();
    return fp ? { fingerprint: fp, duration: Math.round(duration || 0) } : null;
  }

  // AcoustID pide no más de 3 consultas por segundo.
  async lookup({ fingerprint, duration }) {
    const wait = this.last + 400 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.last = Date.now();
    const body = new URLSearchParams({ client: this.key, format: 'json', duration: String(duration), fingerprint, meta: 'recordings releasegroups' });
    const res = await fetch(`${API}/lookup`, { method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      signal: AbortSignal.timeout(20000) });
    const data = await res.json().catch(() => null);
    if (!data || data.status !== 'ok') {
      const msg = data && data.error ? data.error.message : `AcoustID respondió ${res.status}`;
      const err = new Error(/invalid api key|client/i.test(msg) ? 'La clave de AcoustID no es válida' : msg);
      err.fatal = /clave|key/i.test(err.message);
      throw err;
    }
    return data.results || [];
  }

  async check(item, duration) {
    const fp = await this.fingerprint(item.file, duration || item.duration);
    if (!fp) return { status: 'error', note: 'No se pudo sacar la huella' };
    const results = await this.lookup(fp);
    return { ...judge(results, item), checkedAt: Date.now() };
  }
}

module.exports = { AcoustId, judge, similar };
