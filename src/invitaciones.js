// Invitaciones por enlace (como Wizarr): el administrador crea un enlace que vence en unos días y sirve para
// una persona (o unas pocas). Quien lo abre ve una página de bienvenida, pone su nombre, su correo y su PIN,
// y queda con la cuenta hecha (adulto o infantil y con el tema que el administrador escogió). Después ve una
// guía corta: instalar la app, instalar Tailscale para ver video fuera de casa y cómo entrar.
// Del enlace solo se guarda el hash: si alguien lee data\invitaciones.json no puede usarlo.
'use strict';

const crypto = require('crypto');
const path = require('path');
const { JsonStore } = require('./store');

const sha256 = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const DAY = 86400000;

class Invitaciones {
  constructor({ dataDir, now = () => Date.now() }) {
    this.store = new JsonStore(path.join(dataDir, 'invitaciones.json'));
    this.now = now;
    if (!Array.isArray(this.store.get('list'))) this.store.data.list = [];
  }

  list() { return this.store.get('list'); }

  // Lo que ve el administrador (nunca el hash).
  public(inv) {
    const now = this.now();
    const state = inv.revoked ? 'anulada' : inv.used >= inv.uses ? 'usada' : inv.expires < now ? 'vencida' : 'activa';
    return { id: inv.id, note: inv.note || '', kids: inv.kids || 0, theme: inv.theme || '', uses: inv.uses, used: inv.used,
      createdAt: inv.createdAt, expires: inv.expires, state, people: inv.people || [], sentTo: inv.sentTo || '' };
  }

  // days: de 1 a 30. uses: cuántas personas pueden usarlo (1 por defecto). kids: 0 (adulto), 7, 12 o 16.
  create({ days = 7, uses = 1, kids = 0, theme = '', note = '', by = '', kidAges = [7, 12, 16], themes = [] } = {}) {
    const d = Math.floor(Number(days));
    if (!(d >= 1 && d <= 30)) throw Object.assign(new Error('El enlace puede durar de 1 a 30 días'), { status: 400 });
    const n = Math.floor(Number(uses) || 1);
    if (!(n >= 1 && n <= 10)) throw Object.assign(new Error('Un enlace sirve para 1 a 10 personas'), { status: 400 });
    const k = Number(kids) || 0;
    if (k && !kidAges.includes(k)) throw Object.assign(new Error('Edad no válida'), { status: 400 });
    if (theme && themes.length && !themes.includes(theme)) throw Object.assign(new Error('Tema no válido'), { status: 400 });
    const token = crypto.randomBytes(24).toString('hex');
    const inv = { id: crypto.randomBytes(6).toString('hex'), hash: sha256(token), note: String(note || '').trim().slice(0, 80),
      kids: k, theme: theme || '', uses: n, used: 0, createdAt: this.now(), expires: this.now() + d * DAY, by: String(by).slice(0, 60), people: [] };
    const list = this.list().filter((x) => x.expires > this.now() - 30 * DAY); // las viejas se van solas
    list.push(inv);
    this.store.set('list', list);
    this.store.saveNow();
    return { ...this.public(inv), token };
  }

  // La invitación de un enlace, si todavía sirve.
  find(token) {
    if (!/^[a-f0-9]{48}$/.test(String(token || ''))) return null;
    const inv = this.list().find((x) => x.hash === sha256(token));
    if (!inv || inv.revoked || inv.used >= inv.uses || inv.expires < this.now()) return null;
    return inv;
  }

  // Usa un cupo del enlace (después de crear la cuenta).
  use(token, user) {
    const inv = this.find(token);
    if (!inv) return null;
    inv.used += 1;
    inv.people = [...(inv.people || []), { id: user.id, name: user.name, at: this.now() }];
    this.store.set('list', this.list());
    this.store.saveNow();
    return inv;
  }

  markSent(id, email) {
    const inv = this.list().find((x) => x.id === id);
    if (!inv) return;
    inv.sentTo = String(email).slice(0, 120);
    this.store.set('list', this.list());
  }

  revoke(id) {
    const inv = this.list().find((x) => x.id === id);
    if (!inv) return false;
    inv.revoked = true;
    this.store.set('list', this.list());
    this.store.saveNow();
    return true;
  }

  remove(id) {
    const list = this.list();
    const next = list.filter((x) => x.id !== id);
    this.store.set('list', next);
    this.store.saveNow();
    return next.length !== list.length;
  }
}

module.exports = { Invitaciones };
