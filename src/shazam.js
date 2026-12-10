// Permiso (developer token) para que la app de Android use ShazamKit. Es un JWT firmado (ES256) con una
// llave de la cuenta de desarrollador de Apple que solo vive en el server: la app pide el permiso aquí
// y nunca ve la llave. El iPhone no lo necesita (ShazamKit viene en iOS).
'use strict';

const crypto = require('crypto');
const path = require('path');
const { JsonStore } = require('./store');

const b64url = (b) => Buffer.from(b).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

function makeToken({ keyId, teamId, key }, now = Math.floor(Date.now() / 1000), ttl = 12 * 3600) {
  const header = b64url(JSON.stringify({ alg: 'ES256', kid: keyId, typ: 'JWT' }));
  const payload = b64url(JSON.stringify({ iss: teamId, iat: now, exp: now + ttl }));
  const sig = crypto.sign('sha256', Buffer.from(`${header}.${payload}`), { key, dsaEncoding: 'ieee-p1363' });
  return `${header}.${payload}.${b64url(sig)}`;
}

class Shazam {
  constructor({ dataDir }) {
    this.store = new JsonStore(path.join(dataDir, 'shazam.json'));
    this.cache = null;
  }

  get config() {
    return { keyId: this.store.get('keyId') || '', teamId: this.store.get('teamId') || '', key: this.store.get('key') || '' };
  }

  publicSettings() {
    const c = this.config;
    return { configured: !!(c.keyId && c.teamId && c.key), keyId: c.keyId || null, teamId: c.teamId || null };
  }

  saveSettings({ keyId, teamId, key }) {
    const k = String(keyId || '').trim().toUpperCase();
    const t = String(teamId || '').trim().toUpperCase();
    if (!/^[A-Z0-9]{10}$/.test(k)) throw Object.assign(new Error('El Key ID son 10 letras y números'), { status: 400 });
    if (!/^[A-Z0-9]{10}$/.test(t)) throw Object.assign(new Error('El Team ID son 10 letras y números'), { status: 400 });
    let pem = typeof key === 'string' && key.trim() ? key.trim() : this.config.key;
    if (!pem) throw Object.assign(new Error('Pega el contenido de la llave .p8'), { status: 400 });
    try { crypto.createPrivateKey(pem); } catch { throw Object.assign(new Error('La llave .p8 no es válida'), { status: 400 }); }
    this.store.set('keyId', k); this.store.set('teamId', t); this.store.set('key', pem);
    this.store.saveNow();
    this.cache = null;
    return this.publicSettings();
  }

  // El mismo permiso sirve varias horas: se reusa hasta que le falte una hora para vencer.
  token() {
    const c = this.config;
    if (!c.keyId || !c.teamId || !c.key) throw Object.assign(new Error('Falta la llave de ShazamKit (la pone el administrador en Bibliotecas)'), { status: 409 });
    const now = Math.floor(Date.now() / 1000);
    if (!this.cache || this.cache.exp - now < 3600) this.cache = { token: makeToken(c, now), exp: now + 12 * 3600 };
    return this.cache;
  }
}

module.exports = { Shazam, makeToken };
