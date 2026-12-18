// Correo semanal «Lo nuevo en TicoVibes»: películas, episodios y álbumes que entraron en los últimos 7 días.
// Sale los domingos después de las 9 a. m. (hora del server) a quien tenga correo y no lo haya apagado.
// Usa el mismo Resend del link de recuperar la contraseña. Si esa semana no entró nada, no se manda.
'use strict';

const path = require('path');
const { JsonStore } = require('./store');

const WEEK = 7 * 86400000;
const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

class Boletin {
  constructor({ dataDir, mail, now = () => Date.now(), log = console }) {
    this.store = new JsonStore(path.join(dataDir, 'boletin.json'));
    this.mail = mail;
    this.now = now;
    this.log = log;
    this.timer = null;
  }

  get enabled() { return this.store.get('enabled') !== false; }
  get seen() { return this.store.get('seen') || null; }
  isOff(userId) { return (this.store.get('off') || []).includes(userId); }

  setOff(userId, off) {
    const list = (this.store.get('off') || []).filter((id) => id !== userId);
    if (off) list.push(userId);
    this.store.set('off', list);
  }

  status(users = []) {
    return { enabled: this.enabled, mailReady: !!(this.mail && this.mail.configured), lastSent: this.store.get('lastSent') || 0,
      lastCount: this.store.get('lastCount') || 0, recipients: this.recipients(users).length };
  }

  saveSettings({ enabled } = {}) {
    if (typeof enabled === 'boolean') this.store.set('enabled', enabled);
    this.store.saveNow();
  }

  // Después de cada escaneo: anota cuándo se vio por primera vez cada archivo. La primera vez todo queda
  // como «viejo» para que el primer correo no traiga la biblioteca entera.
  observe(library) {
    const first = !this.seen;
    const seen = this.seen || {};
    const now = this.now();
    let changed = first;
    for (const id of library.items.keys()) if (seen[id] === undefined) { seen[id] = first ? 0 : now; changed = true; }
    for (const id of Object.keys(seen)) if (!library.items.has(id) && now - seen[id] > 4 * WEEK) { delete seen[id]; changed = true; }
    if (changed) this.store.set('seen', seen);
  }

  // Lo que entró desde `since`, agrupado: películas, series (con cuántos episodios) y álbumes.
  news(library, since = this.now() - WEEK) {
    const seen = this.seen || {};
    const movies = []; const shows = new Map(); const albums = new Map();
    for (const it of library.items.values()) {
      if (!(seen[it.id] > since)) continue;
      // Otra versión de algo que ya estaba (4K, doblada) o un extra: no es una película nueva.
      if (it.versionOf || it.category === 'extra') continue;
      if (it.kind === 'video' && it.showId) {
        const s = shows.get(it.showId) || { name: it.showName || 'Serie', count: 0 };
        s.count++; shows.set(it.showId, s);
      } else if (it.kind === 'video') movies.push({ title: it.title, year: it.year || null });
      else if (it.kind === 'audio') {
        const key = `${it.albumArtist || it.artist || ''}\n${it.album || ''}`;
        const a = albums.get(key) || { album: it.album || 'Sueltas', artist: it.albumArtist || it.artist || '', count: 0 };
        a.count++; albums.set(key, a);
      }
    }
    const byName = (a, b) => String(a.title || a.name || a.album).localeCompare(String(b.title || b.name || b.album), 'es');
    return { movies: movies.sort(byName), shows: [...shows.values()].sort(byName), albums: [...albums.values()].sort(byName) };
  }

  recipients(users) { return users.filter((u) => u.email && !u.kids && !this.isOff(u.id)); }

  compose(news, { name = '', url = '' } = {}) {
    const total = news.movies.length + news.shows.length + news.albums.length;
    const lines = [`¡Pura vida${name ? `, ${name}` : ''}! Esto entró a TicoVibes esta semana:`, ''];
    const html = [`<p>¡Pura vida${name ? `, ${esc(name)}` : ''}! Esto entró a TicoVibes esta semana:</p>`];
    const block = (title, rows) => {
      if (!rows.length) return;
      lines.push(title, ...rows.map((r) => `  - ${r}`), '');
      html.push(`<h3 style="margin:18px 0 6px">${esc(title)}</h3><ul style="margin:0;padding-left:20px">${rows.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>`);
    };
    const cut = (rows) => (rows.length > 25 ? [...rows.slice(0, 25), `y ${rows.length - 25} más`] : rows);
    block('Películas', cut(news.movies.map((m) => (m.year ? `${m.title} (${m.year})` : m.title))));
    block('Series', cut(news.shows.map((s) => `${s.name}: ${s.count} episodio${s.count > 1 ? 's' : ''} nuevo${s.count > 1 ? 's' : ''}`)));
    block('Música', cut(news.albums.map((a) => `${a.album}${a.artist ? ` · ${a.artist}` : ''}`)));
    if (url) { lines.push(`Abrir TicoVibes: ${url}`, ''); html.push(`<p style="margin-top:18px"><a href="${esc(url)}">Abrir TicoVibes</a></p>`); }
    lines.push('Si no quieres este correo, apágalo en tu Perfil.');
    html.push('<p style="color:#777;font-size:13px">Si no quieres este correo, apágalo en tu Perfil.</p>');
    return { total, subject: `Lo nuevo en TicoVibes (${total})`, text: lines.join('\n'),
      html: `<div style="font-family:system-ui,Segoe UI,Arial,sans-serif;font-size:15px;color:#222">${html.join('')}</div>` };
  }

  // Manda el correo de la semana. only = un solo usuario (la prueba del administrador).
  async send({ library, users, url = '', only = null, force = false }) {
    if (!this.mail || !this.mail.configured) throw Object.assign(new Error('Primero configura el correo (Resend) en ⚙ Bibliotecas'), { status: 400 });
    const news = this.news(library);
    const probe = this.compose(news);
    if (!probe.total && !force) return { sent: 0, total: 0 };
    const to = only ? [only] : this.recipients(users);
    let sent = 0;
    for (const u of to) {
      const m = this.compose(news, { name: u.name, url });
      try { await this.mail.send({ to: u.email, subject: m.subject, text: m.text, html: m.html }); sent++; }
      catch (err) { this.log.error(`[boletín] No salió para ${u.name}: ${err.message}`); }
    }
    if (!only) { this.store.set('lastSent', this.now()); this.store.set('lastCount', probe.total); this.store.saveNow(); }
    return { sent, total: probe.total };
  }

  // ¿Toca mandarlo? Domingo desde las 9 a. m. y sin haberlo mandado en los últimos 6 días.
  due() {
    if (!this.enabled || !this.mail || !this.mail.configured) return false;
    const d = new Date(this.now());
    if (d.getDay() !== 0 || d.getHours() < 9) return false;
    return this.now() - (this.store.get('lastSent') || 0) > 6 * 86400000;
  }

  start(getArgs) {
    const tick = () => {
      if (!this.due()) return;
      this.send(getArgs()).then((r) => { if (r.sent) this.log.log(`[boletín] Correo semanal enviado a ${r.sent} persona${r.sent > 1 ? 's' : ''}.`); })
        .catch((err) => this.log.error('[boletín]', err.message));
    };
    this.timer = setInterval(tick, 30 * 60 * 1000);
    this.timer.unref();
  }
}

module.exports = { Boletin };
