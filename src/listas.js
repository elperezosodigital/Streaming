// Pedidos de música -> TicoVibes Listas (la página del celular que busca en Soulseek, puerto 8765).
// Cada vez que cambian los pedidos, TicoVibes reescribe en Listas una lista (por defecto "Pedidos TicoVibes")
// con los pedidos PENDIENTES. Ahí aparecen como "Falta" para buscarlos con la lupa; la descarga la sigue
// escogiendo una persona a mano en Listas. Cuando el administrador marca un pedido como agregado o
// rechazado (o lo borra), sale de la lista en el siguiente envío.
'use strict';

const { JsonStore } = require('./store');

const NAME_RE = /^[\p{L}\p{N} _-]{1,60}$/u; // mismo formato de nombre que acepta Listas
const DEFAULTS = { enabled: true, url: 'http://localhost:8765', name: 'Pedidos TicoVibes' };
const RETRY_MS = 10 * 60 * 1000; // si Listas no contestó, se reintenta cada 10 minutos

const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Convierte los pedidos pendientes en canciones de Listas ({t: título, a: artista}).
//  - canción: t = canción, a = artista
//  - álbum: t = álbum, a = artista (la lupa busca "artista álbum" y encuentra la carpeta del álbum)
//  - artista: t = artista, a = '' (la lupa busca solo el nombre del artista)
function toItems(list) {
  const seen = new Set();
  const out = [];
  for (const r of list) {
    if (r.status !== 'pendiente') continue;
    const item = r.kind === 'artista' ? { t: r.artist || '', a: '' } : { t: r.title || '', a: r.artist || '' };
    if (!item.t) continue;
    const key = `${norm(item.t)}|${norm(item.a)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

class Listas {
  constructor(file, requests) {
    this.store = new JsonStore(file);
    this.requests = requests;
    this.status = { ok: null, at: null, count: 0, error: null };
    this.timer = null;
    this.retry = null;
  }

  settings() {
    const s = { ...DEFAULTS, ...(this.store.get('settings') || {}) };
    return { enabled: !!s.enabled, url: s.url, name: s.name };
  }

  publicSettings() { return { ...this.settings(), status: this.status }; }

  saveSettings(body = {}) {
    const s = this.settings();
    if (typeof body.enabled === 'boolean') s.enabled = body.enabled;
    if (body.url !== undefined) {
      const url = String(body.url).trim().replace(/\/+$/, '');
      let u;
      try { u = new URL(url); } catch { throw new Error('La dirección de Listas no es válida (ej.: http://localhost:8765)'); }
      if (!/^https?:$/.test(u.protocol)) throw new Error('La dirección de Listas debe empezar con http:// o https://');
      s.url = url;
    }
    if (body.name !== undefined) {
      const name = String(body.name).trim();
      if (!NAME_RE.test(name)) throw new Error('El nombre de la lista solo puede tener letras, números, espacios, - y _');
      s.name = name;
    }
    this.store.set('settings', s);
    this.store.saveNow();
    this.schedule(0);
    return this.publicSettings();
  }

  // Agrupa cambios seguidos (por ejemplo, marcar varios pedidos) en un solo envío.
  schedule(ms = 1500) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.sync().catch(() => {}); }, ms);
    if (this.timer.unref) this.timer.unref();
  }

  async sync() {
    clearTimeout(this.timer);
    const s = this.settings();
    if (!s.enabled) { this.status = { ok: null, at: null, count: 0, error: null }; return this.status; }
    const items = toItems(this.requests.list());
    try {
      const res = await fetch(`${s.url}/listas/${encodeURIComponent(s.name)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(items),
        signal: AbortSignal.timeout(10000) });
      if (!res.ok) throw new Error(`Listas contestó ${res.status}`);
      this.status = { ok: true, at: Date.now(), count: items.length, error: null };
      clearTimeout(this.retry);
    } catch (err) {
      const msg = err.name === 'TimeoutError' ? 'Listas tardó demasiado en contestar'
        : /Listas contestó/.test(err.message) ? err.message : 'No se pudo conectar con TicoVibes Listas';
      this.status = { ok: false, at: Date.now(), count: items.length, error: msg };
      clearTimeout(this.retry);
      this.retry = setTimeout(() => { this.sync().catch(() => {}); }, RETRY_MS);
      if (this.retry.unref) this.retry.unref();
    }
    return this.status;
  }

  stop() { clearTimeout(this.timer); clearTimeout(this.retry); }
}

module.exports = { Listas, toItems };
