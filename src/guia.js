// Guía de programación de la TV en vivo (EPG): «ahora», «a continuación» y una grilla por horas.
// Los datos salen de una fuente XMLTV (el formato que usan casi todas las guías: un .xml o .xml.gz con
// <channel> y <programme>). El administrador pone en la web una dirección general y, si hace falta, una por
// canal. Si no hay guía, la TV sigue igual que siempre: simplemente no se muestra el programa.
// Ningún dato privado sale del server: solo se baja la guía.
'use strict';

const path = require('path');
const zlib = require('zlib');
const { JsonStore } = require('./store');

const KEEP_BEFORE = 6 * 3600000; // lo que ya pasó se guarda unas horas (para la grilla)
const KEEP_AFTER = 3 * 86400000; // y hasta tres días hacia adelante
const REFRESH_MS = 6 * 3600000; // se vuelve a bajar cada 6 horas
const MAX_BYTES = 40 * 1024 * 1024;

const isHttp = (u) => /^https?:\/\//i.test(String(u || ''));
const clip = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
const norm = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function decode(t) {
  return String(t || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&').trim();
}
const attr = (tag, name) => { const m = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"|\\b${name}\\s*=\\s*'([^']*)'`).exec(tag); return m ? decode(m[1] ?? m[2]) : null; };
// Primer <tag> del bloque; si hay varios con idioma, se prefiere el español.
function child(block, tag) {
  const re = new RegExp(`<${tag}(\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'g');
  let first = null; let m;
  while ((m = re.exec(block))) {
    const lang = attr(m[1] || '', 'lang');
    if (lang && /^es/i.test(lang)) return decode(m[2]);
    if (first == null) first = decode(m[2]);
  }
  return first;
}

// "20261218200000 -0600" -> milisegundos. Sin zona, se toma la hora de Costa Rica (-0600).
function xmltvTime(v) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?\s*([+-]\d{4})?/.exec(String(v || '').trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, s = '00', tz = '-0600'] = m;
  const off = (tz[0] === '-' ? -1 : 1) * (Number(tz.slice(1, 3)) * 60 + Number(tz.slice(3, 5)));
  return Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)) - off * 60000;
}

// Lee un XMLTV. Devuelve { channels: [{ id, names: [] }], programmes: [{ channel, start, stop, title, desc, category, episode }] }.
function parseXmltv(text, { from = -Infinity, to = Infinity } = {}) {
  const channels = [];
  const programmes = [];
  const reCh = /<channel\b([^>]*)>([\s\S]*?)<\/channel>/g;
  let m;
  while ((m = reCh.exec(text))) {
    const id = attr(m[1], 'id');
    if (!id) continue;
    const names = [];
    const reName = /<display-name\b[^>]*>([\s\S]*?)<\/display-name>/g;
    let n;
    while ((n = reName.exec(m[2]))) names.push(decode(n[1]));
    channels.push({ id, names });
  }
  const reP = /<programme\b([^>]*)>([\s\S]*?)<\/programme>/g;
  while ((m = reP.exec(text))) {
    const start = xmltvTime(attr(m[1], 'start'));
    const stop = xmltvTime(attr(m[1], 'stop'));
    const channel = attr(m[1], 'channel');
    if (!channel || !start) continue;
    const end = stop && stop > start ? stop : start + 30 * 60000;
    if (end < from || start > to) continue;
    const title = child(m[2], 'title');
    if (!title) continue;
    programmes.push({ channel, start, stop: end, title: clip(title, 200),
      sub: clip(child(m[2], 'sub-title'), 200) || null,
      desc: clip(child(m[2], 'desc'), 600) || null,
      category: clip(child(m[2], 'category'), 60) || null,
      episode: clip(child(m[2], 'episode-num'), 30) || null });
  }
  return { channels, programmes };
}

class Guia {
  // tv: el módulo de TV en vivo (para saber qué canales hay). fetchImpl para pruebas.
  constructor({ dataDir, tv, fetchImpl, now = () => Date.now() } = {}) {
    this.tv = tv;
    this.now = now;
    this.fetch = fetchImpl || ((...a) => fetch(...a));
    this.store = new JsonStore(path.join(dataDir, 'guia.json'));
    this.programs = new Map(); // id de canal de TicoVibes -> [programas ordenados]
    this.status = { running: false, at: null, error: null, matched: 0, programs: 0 };
    this.timer = null;
    const saved = this.store.get('cache');
    if (saved && saved.programs) {
      for (const [id, list] of Object.entries(saved.programs)) this.programs.set(id, list);
      this.status = { ...this.status, ...(saved.status || {}), running: false };
    }
  }

  // ---------- Ajustes (solo el administrador) ----------
  settings() {
    const s = this.store.get('settings') || {};
    return { url: s.url || process.env.GUIA_XMLTV_URL || '', channels: s.channels || {} };
  }
  saveSettings(body = {}) {
    const cur = this.settings();
    const next = { url: cur.url, channels: { ...cur.channels } };
    if (body.url !== undefined) {
      if (body.url && !isHttp(body.url)) throw Object.assign(new Error('La guía debe ser un enlace http(s) a un archivo XMLTV (.xml o .xml.gz)'), { status: 400 });
      next.url = clip(body.url, 1000);
    }
    if (body.channels && typeof body.channels === 'object') {
      for (const [id, v] of Object.entries(body.channels)) {
        if (!/^[a-f0-9]{12}$/.test(id)) continue;
        const url = v && v.url ? clip(v.url, 1000) : '';
        if (url && !isHttp(url)) throw Object.assign(new Error('La guía del canal debe ser un enlace http(s)'), { status: 400 });
        const xmltvId = v && v.xmltvId ? clip(v.xmltvId, 120) : '';
        if (url || xmltvId) next.channels[id] = { url: url || undefined, xmltvId: xmltvId || undefined };
        else delete next.channels[id];
      }
    }
    this.store.set('settings', next);
    this.store.saveNow();
    return this.adminView();
  }
  adminView() {
    const s = this.settings();
    const channels = (this.tv ? this.tv.list() : []).map((c) => ({ id: c.id, name: c.name, url: (s.channels[c.id] || {}).url || '',
      xmltvId: (s.channels[c.id] || {}).xmltvId || '', programs: (this.programs.get(c.id) || []).length }));
    return { url: s.url, channels, status: this.status, configured: this.configured() };
  }
  configured() { const s = this.settings(); return !!(s.url || Object.values(s.channels).some((c) => c.url)); }

  // ---------- Bajar y repartir la guía ----------
  async download(url) {
    const res = await this.fetch(url, { signal: AbortSignal.timeout(60000), headers: { 'User-Agent': 'TicoVibes/1.0 (guía de TV)' } });
    if (!res.ok) throw new Error(`La guía respondió ${res.status}`);
    let buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_BYTES) throw new Error('La guía es demasiado grande');
    if (buf[0] === 0x1f && buf[1] === 0x8b) buf = zlib.gunzipSync(buf, { maxOutputLength: MAX_BYTES * 6 });
    return buf.toString('utf8');
  }

  // A qué canal del XMLTV corresponde cada canal de TicoVibes: el id que puso el admin o el mismo nombre.
  match(list, xml) {
    const out = new Map();
    const s = this.settings();
    const byName = new Map();
    for (const ch of xml.channels) for (const n of [ch.id, ...ch.names]) if (!byName.has(norm(n))) byName.set(norm(n), ch.id);
    for (const c of list) {
      const want = (s.channels[c.id] || {}).xmltvId;
      if (want) { out.set(c.id, want); continue; }
      const hit = byName.get(norm(c.name)) || (c.number ? byName.get(norm(`${c.name} ${c.number}`)) || byName.get(norm(`canal ${c.number}`)) : null);
      if (hit) out.set(c.id, hit);
    }
    return out;
  }

  // Si ya se está bajando, se espera esa misma vuelta.
  refresh() {
    if (!this.refreshing) this.refreshing = this.doRefresh().finally(() => { this.refreshing = null; });
    return this.refreshing;
  }

  async doRefresh() {
    const s = this.settings();
    const list = this.tv ? this.tv.list() : [];
    this.status = { ...this.status, running: true, error: null };
    const now = this.now();
    const window = { from: now - KEEP_BEFORE, to: now + KEEP_AFTER };
    const next = new Map();
    const errors = [];
    try {
      // Fuentes: la general (para todos) y las propias de algunos canales (solo para ese canal).
      const sources = new Map();
      if (s.url) sources.set(s.url, list.filter((c) => !(s.channels[c.id] || {}).url));
      for (const c of list) {
        const u = (s.channels[c.id] || {}).url;
        if (u) sources.set(u, [...(sources.get(u) || []), c]);
      }
      for (const [url, chans] of sources) {
        if (!chans.length) continue;
        let xml;
        try { xml = parseXmltv(await this.download(url), window); } catch (e) { errors.push(e.message); continue; }
        const ids = this.match(chans, xml);
        // Una fuente propia de un solo canal sin <channel> que coincida: se toman todos sus programas.
        if (chans.length === 1 && !ids.size && (s.channels[chans[0].id] || {}).url === url) {
          const only = new Set(xml.programmes.map((p) => p.channel));
          if (only.size === 1) ids.set(chans[0].id, [...only][0]);
        }
        for (const [tvId, xId] of ids) {
          const progs = xml.programmes.filter((p) => p.channel === xId).map(({ channel, ...p }) => p).sort((a, b) => a.start - b.start);
          if (progs.length) next.set(tvId, progs);
        }
      }
      this.programs = next;
      const count = [...next.values()].reduce((n, l) => n + l.length, 0);
      this.status = { running: false, at: this.now(), error: errors.length ? errors[0] : null, matched: next.size, programs: count };
      this.store.set('cache', { programs: Object.fromEntries(next), status: this.status });
      this.store.saveNow();
    } catch (e) {
      this.status = { ...this.status, running: false, error: e.message };
    }
    return this.status;
  }

  start() {
    if (this.timer) return;
    const tick = () => { if (this.configured()) this.refresh().catch(() => {}); };
    if (this.configured() && (!this.status.at || this.now() - this.status.at > REFRESH_MS)) setTimeout(tick, 20000).unref();
    this.timer = setInterval(tick, REFRESH_MS);
    this.timer.unref();
  }

  // ---------- Lo que ven las apps ----------
  pub(p) { return p ? { title: p.title, sub: p.sub || null, desc: p.desc || null, category: p.category || null, start: p.start, stop: p.stop } : null; }

  nowNext(channelId, at = this.now()) {
    const list = this.programs.get(channelId) || [];
    const i = list.findIndex((p) => p.start <= at && p.stop > at);
    if (i >= 0) return { now: this.pub(list[i]), next: this.pub(list[i + 1]) };
    const n = list.find((p) => p.start > at);
    return n ? { now: null, next: this.pub(n) } : null;
  }

  // { [canal]: { now, next } } solo para los canales con guía.
  nowAll(ids, at = this.now()) {
    const out = {};
    for (const id of ids) { const nn = this.nowNext(id, at); if (nn) out[id] = nn; }
    return out;
  }

  // Grilla de `hours` horas desde la media hora actual.
  grid(ids, hours = 6, at = this.now()) {
    const h = Math.min(24, Math.max(1, Number(hours) || 6));
    const from = Math.floor(at / 1800000) * 1800000;
    const to = from + h * 3600000;
    return { from, to, channels: ids.map((id) => ({ id, programs: (this.programs.get(id) || [])
      .filter((p) => p.stop > from && p.start < to).map((p) => this.pub(p)) })).filter((c) => c.programs.length) };
  }

  has(id) { return (this.programs.get(id) || []).length > 0; }
}

module.exports = { Guia, parseXmltv, xmltvTime };
