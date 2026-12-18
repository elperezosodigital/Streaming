// Usuarios y sesiones. Pensado para una casa: unas 10 personas, cada una con su tema y su
// "Continuar viendo". La contraseña es opcional (como en Jellyfin); el administrador siempre tiene una.
'use strict';

const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { JsonStore } = require('./store');
const { KID_AGES } = require('./ninos');

const THEMES = ['volcan', 'carreta', 'guaria', 'yiguirro', 'ola'];
const COLORS = ['#ce1126', '#f2a541', '#6b2c91', '#3e5c3a', '#0fa3b1', '#1d4e9e', '#d98e04', '#ff6b6b', '#2d6a4f', '#8c6239'];
const SESSION_DAYS = 180;
// Largo mínimo del PIN: 4 para todos y 6 para administradores (auditoría de seguridad n.º 1).
// Solo se revisa al poner o cambiar un PIN: los que ya existen siguen sirviendo para entrar.
const PIN_MIN = 4;
const ADMIN_PIN_MIN = 6;

function pinError(pin, admin) {
  const min = admin ? ADMIN_PIN_MIN : PIN_MIN;
  if (String(pin).length < min) {
    return admin ? `El PIN de un administrador debe tener al menos ${ADMIN_PIN_MIN} números` : `El PIN debe tener al menos ${PIN_MIN} números`;
  }
  return null;
}

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(password), salt, 32).toString('hex');
  return { salt, hash };
}

function checkPassword(user, password) {
  if (!user.hash) return true; // sin contraseña
  const { hash } = hashPassword(password || '', user.salt);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(user.hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const AVATAR_MAX = 5 * 1024 * 1024;
const AVATAR_MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
function imageType(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: 'jpg' };
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { ext: 'png' };
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return { ext: 'webp' };
  return null;
}

const RESET_MINUTES = 30;
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const sha256 = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

// Cómo le gusta ver a cada persona (igual en todas sus apps): idioma del audio y de los subtítulos,
// estilo de los subtítulos, y si la intro se salta sola y el siguiente episodio empieza solo.
// soloDialogos: subtítulos sin descripciones de sonidos ([música], (risas), ♪…).
// cinema: modo cine (tráilers antes de la película) y cuántos; dialogBoost: realce de diálogos y volumen parejo;
// clipsFeed: la pestaña «Clips» (feed vertical) en el celular. Todo apagado de entrada.
const VIDEO_DEFAULTS = { audioLang: '', subLang: 'auto', subSize: 'm', subColor: 'white', subBg: 'shadow',
  autoNext: true, autoSkipIntro: false, soloDialogos: false,
  cinema: false, cinemaCount: 2, dialogBoost: false, clipsFeed: false };
const VIDEO_CHOICES = { audioLang: ['', 'es', 'en', 'pt', 'fr', 'it', 'de', 'ja', 'ko'], subLang: ['auto', 'off', 'es', 'en', 'pt', 'fr'],
  subSize: ['s', 'm', 'l', 'xl'], subColor: ['white', 'yellow', 'cyan', 'green'], subBg: ['none', 'shadow', 'box'] };
function videoPrefs(v) {
  const out = { ...VIDEO_DEFAULTS };
  if (!v || typeof v !== 'object') return out;
  for (const [k, list] of Object.entries(VIDEO_CHOICES)) if (list.includes(v[k])) out[k] = v[k];
  for (const k of ['autoNext', 'autoSkipIntro', 'soloDialogos', 'cinema', 'dialogBoost', 'clipsFeed']) if (typeof v[k] === 'boolean') out[k] = v[k];
  if ([1, 2, 3].includes(v.cinemaCount)) out.cinemaCount = v.cinemaCount;
  return out;
}

class Users {
  constructor({ dataDir }) {
    this.store = new JsonStore(path.join(dataDir, 'users.json'));
    this.sessions = new JsonStore(path.join(dataDir, 'sessions.json'));
    // Links para recuperar la contraseña: se guarda solo el hash del token, vence en 30 minutos y sirve una vez.
    this.resets = new JsonStore(path.join(dataDir, 'resets.json'));
    for (const [h, r] of Object.entries(this.resets.all())) if (r.expires < Date.now()) this.resets.delete(h);
    this.avatarDir = path.join(dataDir, 'avatars');
    if (!this.store.get('list')) this.store.set('list', []);
    // Limpiar sesiones vencidas.
    const now = Date.now();
    for (const [token, s] of Object.entries(this.sessions.all())) {
      if (now - s.lastSeen > SESSION_DAYS * 86400000) this.sessions.delete(token);
    }
  }

  list() { return this.store.get('list'); }
  get(id) { return this.list().find((u) => u.id === id) || null; }
  get needsSetup() { return this.list().length === 0; }

  // Lo que se puede mostrar (nunca la contraseña).
  public(u) {
    // Nombres acordados con la app de Android/Fire TV.
    // avatar: URL de la foto de perfil (cambia con cada foto nueva, así no se queda la vieja en caché) o null.
    return { id: u.id, name: u.name, color: u.color, theme: u.theme, isAdmin: !!u.admin, hasPin: !!u.hash,
      kids: KID_AGES.includes(u.kids) ? u.kids : 0, // perfil infantil: edad máxima (0 = adulto)
      avatar: u.avatar ? `/api/users/${u.id}/avatar?v=${u.avatar.v}` : null };
  }

  // Lo que ve la misma persona (o el administrador): además, su correo para recuperar la contraseña.
  // needsEmail / needsPin: la app le pide a la persona que complete su cuenta (correo y PIN) al entrar.
  // Los perfiles infantiles no necesitan correo: entran con su nombre y el adulto les pone el PIN.
  private(u) {
    // libs: bibliotecas que puede ver (null = todas). dosPasos / llaves: si entra con código o con llave de acceso.
    return { ...this.public(u), email: u.email || null, video: videoPrefs(u.video),
      needsEmail: !u.email && !u.kids, needsPin: !u.hash, libs: Array.isArray(u.libs) ? u.libs : null,
      dosPasos: !!(u.totp && u.totp.on), llaves: (u.passkeys || []).length };
  }

  // ---------- Correo y recuperar la contraseña ----------
  validateEmail(email, exceptId = null) {
    const e = String(email || '').trim().toLowerCase();
    if (!e) return { email: '' };
    if (e.length > 120 || !EMAIL_RE.test(e)) return { error: 'Ese correo no parece válido' };
    // El correo ahora sirve para entrar: no puede repetirse entre dos usuarios.
    if (this.list().some((u) => u.id !== exceptId && u.email === e)) return { error: 'Ese correo ya lo usa otra cuenta' };
    return { email: e };
  }

  findByEmail(email) {
    const e = String(email || '').trim().toLowerCase();
    return (e && this.list().find((u) => u.email === e)) || null;
  }

  // Para entrar: con el correo, o con el nombre de usuario si todavía no tiene correo puesto.
  findByLogin(who) {
    const w = String(who || '').trim();
    if (!w) return null;
    if (w.includes('@')) return this.findByEmail(w);
    return this.findByName(w);
  }

  // Por nombre de usuario o por correo.
  findForReset(who) {
    const w = String(who || '').trim().toLowerCase();
    if (!w) return null;
    return this.list().find((u) => u.email && u.email === w) || this.findByName(w);
  }

  createReset(id) {
    // Un link nuevo anula los anteriores de esa persona.
    for (const [h, r] of Object.entries(this.resets.all())) if (r.userId === id) this.resets.delete(h);
    const token = crypto.randomBytes(32).toString('hex');
    this.resets.set(sha256(token), { userId: id, expires: Date.now() + RESET_MINUTES * 60000 });
    this.resets.saveNow();
    return token;
  }

  resetUser(token) {
    if (!/^[a-f0-9]{64}$/.test(String(token || ''))) return null;
    const r = this.resets.get(sha256(token));
    if (!r || r.expires < Date.now()) return null;
    return this.get(r.userId);
  }

  // Cambia la contraseña con el link: revisa el largo antes de gastar el link y cierra todas las sesiones.
  useReset(token, password) {
    const user = this.resetUser(token);
    if (!user) throw Object.assign(new Error('El link venció o ya se usó. Pide otro.'), { status: 400 });
    if (!password) throw Object.assign(new Error('Escribe la contraseña nueva'), { status: 400 });
    const updated = this.update(user.id, { password });
    for (const [h, r] of Object.entries(this.resets.all())) if (r.userId === user.id) this.resets.delete(h);
    this.resets.saveNow();
    return updated;
  }

  // ---------- Foto de perfil ----------
  // La app achica y recorta la foto antes de subirla; aquí solo se revisa que sea una imagen de verdad.
  setAvatar(id, buf) {
    const user = this.get(id);
    if (!user) throw Object.assign(new Error('No existe ese usuario'), { status: 404 });
    const type = imageType(buf);
    if (!type) throw Object.assign(new Error('La foto debe ser JPG, PNG o WebP'), { status: 400 });
    if (buf.length > AVATAR_MAX) throw Object.assign(new Error('La foto es muy pesada (máximo 5 MB)'), { status: 413 });
    fs.mkdirSync(this.avatarDir, { recursive: true });
    this.dropAvatarFiles(id);
    const tmp = path.join(this.avatarDir, `${id}.${type.ext}.tmp`);
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, path.join(this.avatarDir, `${id}.${type.ext}`));
    return this.saveUser({ ...user, avatar: { ext: type.ext, v: Date.now() } });
  }

  removeAvatar(id) {
    const user = this.get(id);
    if (!user) throw Object.assign(new Error('No existe ese usuario'), { status: 404 });
    this.dropAvatarFiles(id);
    const next = { ...user };
    delete next.avatar;
    return this.saveUser(next);
  }

  avatarFile(id) {
    const user = this.get(id);
    if (!user || !user.avatar) return null;
    const file = path.join(this.avatarDir, `${id}.${user.avatar.ext}`);
    return fs.existsSync(file) ? { file, mime: AVATAR_MIME[user.avatar.ext] } : null;
  }

  dropAvatarFiles(id) {
    for (const ext of Object.keys(AVATAR_MIME)) fs.rmSync(path.join(this.avatarDir, `${id}.${ext}`), { force: true });
  }

  saveUser(next) {
    this.store.set('list', this.list().map((u) => (u.id === next.id ? next : u)));
    this.store.saveNow();
    return next;
  }

  validateName(name, exceptId = null) {
    const n = String(name || '').trim();
    if (!n) return 'Escribe un nombre';
    if (n.length > 30) return 'El nombre es muy largo';
    if (this.list().some((u) => u.id !== exceptId && u.name.toLowerCase() === n.toLowerCase())) return 'Ya existe un usuario con ese nombre';
    return null;
  }

  create({ name, password, admin = false, theme, email, kids = 0 }) {
    const err = this.validateName(name);
    if (err) throw Object.assign(new Error(err), { status: 400 });
    if (admin && !password) throw Object.assign(new Error('El administrador necesita contraseña'), { status: 400 });
    const perr = password ? pinError(password, admin) : null;
    if (perr) throw Object.assign(new Error(perr), { status: 400 });
    const list = this.list();
    const user = {
      id: crypto.randomBytes(6).toString('hex'),
      name: String(name).trim(),
      admin: !!admin,
      theme: THEMES.includes(theme) ? theme : 'volcan',
      color: COLORS[list.length % COLORS.length],
      createdAt: Date.now(),
    };
    if (KID_AGES.includes(Number(kids)) && !admin) user.kids = Number(kids);
    if (password) Object.assign(user, hashPassword(password));
    if (email) {
      const v = this.validateEmail(email);
      if (v.error) throw Object.assign(new Error(v.error), { status: 400 });
      if (v.email) user.email = v.email;
    }
    this.store.set('list', [...list, user]);
    this.store.saveNow();
    return user;
  }

  update(id, changes) {
    const user = this.get(id);
    if (!user) throw Object.assign(new Error('No existe ese usuario'), { status: 404 });
    const next = { ...user };
    if (changes.name != null) {
      const err = this.validateName(changes.name, id);
      if (err) throw Object.assign(new Error(err), { status: 400 });
      next.name = String(changes.name).trim();
    }
    if (changes.theme != null) {
      if (!THEMES.includes(changes.theme)) throw Object.assign(new Error('Tema no válido'), { status: 400 });
      next.theme = changes.theme;
    }
    if (changes.admin != null) next.admin = !!changes.admin;
    if (changes.kids !== undefined) {
      const k = Number(changes.kids) || 0;
      if (k && !KID_AGES.includes(k)) throw Object.assign(new Error('Edad no válida'), { status: 400 });
      if (k) next.kids = k; else delete next.kids;
    }
    // Permisos por biblioteca (src/permisos.js): null = todas; una lista = solo esas. El server ya la limpió.
    if (changes.libs !== undefined) {
      if (Array.isArray(changes.libs)) next.libs = changes.libs.map(String); else delete next.libs;
    }
    if (next.admin && next.kids) throw Object.assign(new Error('Un perfil infantil no puede ser administrador'), { status: 400 });
    if (changes.video != null) next.video = videoPrefs({ ...(user.video || {}), ...changes.video });
    if (changes.email !== undefined) {
      const v = this.validateEmail(changes.email, id);
      if (v.error) throw Object.assign(new Error(v.error), { status: 400 });
      if (v.email) next.email = v.email; else delete next.email;
    }
    if (changes.password !== undefined) {
      const perr = changes.password ? pinError(changes.password, next.admin) : null;
      if (perr) throw Object.assign(new Error(perr), { status: 400 });
      if (changes.password) Object.assign(next, hashPassword(changes.password));
      else { delete next.hash; delete next.salt; }
    }
    if (next.admin && !next.hash) throw Object.assign(new Error('El administrador necesita contraseña'), { status: 400 });
    // Siempre debe quedar al menos un administrador.
    const list = this.list().map((u) => (u.id === id ? next : u));
    if (!list.some((u) => u.admin)) throw Object.assign(new Error('Debe quedar al menos un administrador'), { status: 400 });
    this.store.set('list', list);
    this.store.saveNow();
    if (changes.password !== undefined) this.logoutUser(id, changes.keepToken);
    return next;
  }

  remove(id) {
    const list = this.list().filter((u) => u.id !== id);
    if (!list.some((u) => u.admin)) throw Object.assign(new Error('Debe quedar al menos un administrador'), { status: 400 });
    this.store.set('list', list);
    this.store.saveNow();
    this.logoutUser(id);
    this.dropAvatarFiles(id);
  }

  // ---------- Sesiones ----------
  login(id, password, device = '') {
    const user = this.get(id);
    if (!user || !checkPassword(user, password)) return null;
    const token = crypto.randomBytes(24).toString('hex');
    this.sessions.set(token, { userId: id, device: String(device).slice(0, 60), createdAt: Date.now(), lastSeen: Date.now() });
    this.sessions.saveNow();
    return token;
  }

  // ¿El PIN es correcto? (sin abrir sesión: la verificación en dos pasos puede faltar todavía)
  checkPin(user, pin) { return !!user && checkPassword(user, pin); }

  // Abre una sesión sin PIN: solo después de entrar con una llave de acceso, con una invitación o con
  // «Entrar en una tele» (la aprobó la persona desde su celular).
  startSession(id, device = '') {
    if (!this.get(id)) return null;
    const token = crypto.randomBytes(24).toString('hex');
    this.sessions.set(token, { userId: id, device: String(device).slice(0, 60), createdAt: Date.now(), lastSeen: Date.now() });
    this.sessions.saveNow();
    return token;
  }

  fromToken(token) {
    if (!token) return null;
    const s = this.sessions.get(token);
    if (!s) return null;
    const user = this.get(s.userId);
    if (!user) return null;
    if (Date.now() - s.lastSeen > 3600000) this.sessions.set(token, { ...s, lastSeen: Date.now() });
    return user;
  }

  findByName(name) {
    const n = String(name || '').trim().toLowerCase();
    return this.list().find((u) => u.name.toLowerCase() === n) || null;
  }

  // Para clientes simples (Basic auth): usuario y contraseña sin sesión.
  checkCredentials(name, password) {
    const user = this.findByName(name);
    return user && checkPassword(user, password) ? user : null;
  }

  // ---------- Aparatos con la sesión abierta ----------
  // El id que se muestra no es el token (que sirve para entrar), sino un resumen suyo.
  sessionsOf(userId, currentToken = null) {
    return Object.entries(this.sessions.all()).filter(([, s]) => s.userId === userId)
      .map(([token, s]) => ({ id: sha256(token).slice(0, 16), device: s.device || 'Aparato', createdAt: s.createdAt, lastSeen: s.lastSeen, current: token === currentToken }))
      .sort((a, b) => b.lastSeen - a.lastSeen);
  }

  // Cierra una sesión por su id. Con userId solo cierra las de esa persona. Devuelve la sesión cerrada.
  revokeSession(id, userId = null) {
    for (const [token, s] of Object.entries(this.sessions.all())) {
      if (sha256(token).slice(0, 16) !== id || (userId && s.userId !== userId)) continue;
      this.sessions.delete(token);
      this.sessions.saveNow();
      return s;
    }
    return null;
  }

  logout(token) {
    this.sessions.delete(token);
    this.sessions.saveNow();
  }

  logoutUser(id, keepToken = null) {
    for (const [token, s] of Object.entries(this.sessions.all())) {
      if (s.userId === id && token !== keepToken) this.sessions.delete(token);
    }
    this.sessions.saveNow();
  }
}

module.exports = { videoPrefs, Users, THEMES, PIN_MIN, ADMIN_PIN_MIN, RESET_MINUTES };
