// Verificación en dos pasos y llaves de acceso, sin programas ni paquetes extra (solo crypto de Node).
//
// 1) Código de una app autenticadora (TOTP, RFC 6238: Google Authenticator, Microsoft Authenticator, 1Password,
//    la app Contraseñas del iPhone…). Es opcional y cada persona lo enciende en su perfil. Se pide SOLO al entrar
//    desde fuera de la casa (internet o Tailscale); en la Wi-Fi de la casa basta el PIN, como siempre.
//    Al encenderlo se dan 10 códigos de respaldo de un solo uso, por si se pierde el celular.
// 2) Llaves de acceso (passkeys / WebAuthn) para la página web: entrar con la huella, la cara o el PIN del
//    aparato, sin escribir nada. Se aceptan llaves ES256 y RS256, sin certificado del fabricante (attestation
//    «none»). Los navegadores solo las permiten en https (Tailscale o internet) o en localhost.
'use strict';

const crypto = require('crypto');

// ---------- Base32 (lo que se escribe en la app autenticadora) ----------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Encode(buf) {
  let bits = 0; let value = 0; let out = '';
  for (const b of buf) {
    value = (value << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function base32Decode(text) {
  const clean = String(text || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0; let value = 0; const out = [];
  for (const c of clean) {
    value = (value << 5) | B32.indexOf(c); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

// ---------- TOTP ----------
const STEP = 30;
function hotp(secret, counter, digits = 6) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', secret).update(msg).digest();
  const off = h[h.length - 1] & 15;
  const n = ((h[off] & 127) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(n % 10 ** digits).padStart(digits, '0');
}
function totp(secretB32, time = Date.now()) { return hotp(base32Decode(secretB32), Math.floor(time / 1000 / STEP)); }

// Devuelve el contador que coincidió (para no aceptar el mismo código dos veces) o null.
// Se acepta un paso antes y uno después por si el reloj del celular está un poco corrido.
function checkTotp(secretB32, code, time = Date.now(), lastCounter = -1) {
  const c = String(code || '').replace(/\D/g, '');
  if (c.length !== 6) return null;
  const key = base32Decode(secretB32);
  const now = Math.floor(time / 1000 / STEP);
  for (const k of [now, now - 1, now + 1]) {
    if (k <= lastCounter) continue;
    const want = Buffer.from(hotp(key, k));
    if (crypto.timingSafeEqual(want, Buffer.from(c))) return k;
  }
  return null;
}

function otpauthUri(secretB32, account) {
  const label = encodeURIComponent(`TicoVibes:${account}`);
  return `otpauth://totp/${label}?secret=${secretB32}&issuer=TicoVibes&algorithm=SHA1&digits=6&period=${STEP}`;
}

const sha256 = (t) => crypto.createHash('sha256').update(t).digest();
const sha256hex = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const b64u = (buf) => Buffer.from(buf).toString('base64url');
const fromB64u = (s) => Buffer.from(String(s || ''), 'base64url');

// Códigos de respaldo: 10 de 8 números («1234-5678»). Se guarda solo su hash.
function newBackupCodes(n = 10) {
  const codes = [];
  while (codes.length < n) {
    const c = String(crypto.randomInt(0, 1e8)).padStart(8, '0');
    if (!codes.includes(c)) codes.push(c);
  }
  return codes.map((c) => `${c.slice(0, 4)}-${c.slice(4)}`);
}
const backupHash = (code) => sha256hex(`respaldo:${String(code || '').replace(/\D/g, '')}`);

// ---------- CBOR (lo justo para leer lo que mandan las llaves de acceso) ----------
function cborDecode(buf, pos = 0) {
  const first = buf[pos++];
  if (first === undefined) throw new Error('CBOR incompleto');
  const major = first >> 5;
  let info = first & 31;
  let len = info;
  if (info === 24) len = buf[pos++];
  else if (info === 25) { len = buf.readUInt16BE(pos); pos += 2; }
  else if (info === 26) { len = buf.readUInt32BE(pos); pos += 4; }
  else if (info === 27) { len = Number(buf.readBigUInt64BE(pos)); pos += 8; }
  else if (info > 27) throw new Error('CBOR no soportado');
  switch (major) {
    case 0: return { value: len, pos };
    case 1: return { value: -1 - len, pos };
    case 2: if (pos + len > buf.length) throw new Error('CBOR incompleto'); return { value: buf.subarray(pos, pos + len), pos: pos + len };
    case 3: if (pos + len > buf.length) throw new Error('CBOR incompleto'); return { value: buf.toString('utf8', pos, pos + len), pos: pos + len };
    case 4: { const arr = []; for (let i = 0; i < len; i++) { const r = cborDecode(buf, pos); arr.push(r.value); pos = r.pos; } return { value: arr, pos }; }
    case 5: {
      const map = new Map();
      for (let i = 0; i < len; i++) { const k = cborDecode(buf, pos); const v = cborDecode(buf, k.pos); map.set(k.value, v.value); pos = v.pos; }
      return { value: map, pos };
    }
    case 7: return { value: info === 20 ? false : info === 21 ? true : null, pos };
    default: throw new Error('CBOR no soportado');
  }
}

// Datos del autenticador: hash del sitio, banderas, contador y (al registrar) la llave pública.
function parseAuthData(buf) {
  if (buf.length < 37) throw new Error('Datos de la llave incompletos');
  const out = { rpIdHash: buf.subarray(0, 32), flags: buf[32], signCount: buf.readUInt32BE(33) };
  out.up = !!(out.flags & 1); out.uv = !!(out.flags & 4);
  if (out.flags & 64) {
    const len = buf.readUInt16BE(53);
    out.credId = buf.subarray(55, 55 + len);
    const key = cborDecode(buf, 55 + len);
    out.cose = key.value;
  }
  return out;
}

// Llave COSE -> JWK (para crypto.createPublicKey). ES256 (-7) y RS256 (-257).
function coseToJwk(cose) {
  if (!(cose instanceof Map)) throw new Error('Llave no válida');
  const kty = cose.get(1); const alg = cose.get(3);
  if (kty === 2 && alg === -7 && cose.get(-1) === 1) return { alg: -7, jwk: { kty: 'EC', crv: 'P-256', x: b64u(cose.get(-2)), y: b64u(cose.get(-3)) } };
  if (kty === 3 && alg === -257) return { alg: -257, jwk: { kty: 'RSA', n: b64u(cose.get(-1)), e: b64u(cose.get(-2)) } };
  throw new Error('Este tipo de llave no se puede usar (solo ES256 o RS256)');
}

// El origen de la página (https://algo) tiene que ser del mismo sitio que la llave.
function originOk(origin, rpId) {
  try {
    const u = new URL(origin);
    if (u.hostname !== rpId) return false;
    return u.protocol === 'https:' || (u.protocol === 'http:' && (rpId === 'localhost' || rpId === '127.0.0.1'));
  } catch { return false; }
}

function hostOf(req) {
  const h = String(req.headers.host || 'localhost').trim().toLowerCase();
  if (h.startsWith('[')) return h.slice(1, h.indexOf(']'));
  return h.replace(/:\d+$/, '');
}

const CHALLENGE_MS = 5 * 60 * 1000;

class DosPasos {
  constructor({ users, now = () => Date.now() }) {
    this.users = users;
    this.now = now;
    this.challenges = new Map(); // reto -> { type, userId, rpId, exp }
  }

  // ---------- Estado de cada persona ----------
  enabled(user) { return !!(user && user.totp && user.totp.on); }
  // Se pide al entrar desde fuera de la casa (internet o Tailscale) si la persona lo encendió.
  required(user, remote) { return remote && this.enabled(user); }

  info(user) {
    return { dosPasos: this.enabled(user), respaldos: (user.backup || []).length,
      llaves: (user.passkeys || []).map((k) => ({ id: k.id, name: k.name, createdAt: k.createdAt, lastUsed: k.lastUsed || null })) };
  }

  save(user, changes) {
    const next = { ...user, ...changes };
    for (const [k, v] of Object.entries(changes)) if (v === undefined) delete next[k];
    return this.users.saveUser(next);
  }

  // Paso 1: una clave nueva (todavía apagada) para escribirla o escanearla en la app autenticadora.
  begin(user) {
    const secret = base32Encode(crypto.randomBytes(20));
    this.save(user, { totpPending: { secret, at: this.now() } });
    return { secret, uri: otpauthUri(secret, user.email || user.name) };
  }

  // Paso 2: con un código de la app se confirma que quedó bien y se encienden. Devuelve los códigos de respaldo.
  activate(user, code) {
    const p = user.totpPending;
    if (!p || this.now() - p.at > 30 * 60000) throw Object.assign(new Error('Empieza otra vez: la clave venció'), { status: 400 });
    const k = checkTotp(p.secret, code, this.now());
    if (k == null) throw Object.assign(new Error('Ese código no coincide. Revisa la hora del celular y prueba con el siguiente.'), { status: 400 });
    const codes = newBackupCodes();
    this.save(user, { totp: { on: true, secret: p.secret, since: this.now(), last: k }, totpPending: undefined, backup: codes.map(backupHash) });
    return codes;
  }

  disable(user) { return this.save(user, { totp: undefined, totpPending: undefined, backup: undefined }); }

  newBackup(user) {
    const codes = newBackupCodes();
    this.save(user, { backup: codes.map(backupHash) });
    return codes;
  }

  // Revisa el código al entrar: uno de la app (que no se haya usado ya) o uno de respaldo (que se gasta).
  verify(user, code) {
    if (!this.enabled(user)) return true;
    const fresh = this.users.get(user.id) || user;
    const k = checkTotp(fresh.totp.secret, code, this.now(), fresh.totp.last ?? -1);
    if (k != null) { this.save(fresh, { totp: { ...fresh.totp, last: k } }); return true; }
    const h = backupHash(code);
    const list = fresh.backup || [];
    if (String(code || '').replace(/\D/g, '').length === 8 && list.includes(h)) {
      this.save(fresh, { backup: list.filter((x) => x !== h) });
      return 'respaldo';
    }
    return false;
  }

  // ---------- Llaves de acceso ----------
  challenge(type, rpId, userId = null) {
    const c = b64u(crypto.randomBytes(32));
    for (const [k, v] of this.challenges) if (v.exp < this.now()) this.challenges.delete(k);
    if (this.challenges.size > 500) this.challenges.clear();
    this.challenges.set(c, { type, rpId, userId, exp: this.now() + CHALLENGE_MS });
    return c;
  }

  takeChallenge(clientData, type) {
    const pending = this.challenges.get(clientData.challenge);
    if (!pending || pending.type !== type || pending.exp < this.now()) return null;
    this.challenges.delete(clientData.challenge);
    return pending;
  }

  // Opciones para navigator.credentials.create() (registrar una llave en este aparato).
  registerOptions(user, rpId) {
    return {
      challenge: this.challenge('create', rpId, user.id),
      rp: { name: 'TicoVibes', id: rpId },
      user: { id: b64u(Buffer.from(user.id)), name: user.email || user.name, displayName: user.name },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'preferred' },
      attestation: 'none',
      excludeCredentials: (user.passkeys || []).map((k) => ({ type: 'public-key', id: k.id })),
      timeout: CHALLENGE_MS,
    };
  }

  // body: { id, clientDataJSON, attestationObject, name } (todo en base64url, como lo arma public/app.js).
  register(user, body) {
    const cdRaw = fromB64u(body.clientDataJSON);
    let cd;
    try { cd = JSON.parse(cdRaw.toString('utf8')); } catch { throw Object.assign(new Error('Respuesta de la llave no válida'), { status: 400 }); }
    const pending = cd.type === 'webauthn.create' ? this.takeChallenge(cd, 'create') : null;
    if (!pending || pending.userId !== user.id) throw Object.assign(new Error('El pedido venció. Prueba otra vez.'), { status: 400 });
    if (!originOk(cd.origin, pending.rpId)) throw Object.assign(new Error('La llave se hizo en otra página'), { status: 400 });
    let att;
    try { att = cborDecode(fromB64u(body.attestationObject)).value; } catch { throw Object.assign(new Error('Respuesta de la llave no válida'), { status: 400 }); }
    const authData = parseAuthData(Buffer.from(att.get('authData')));
    if (!authData.rpIdHash.equals(sha256(pending.rpId))) throw Object.assign(new Error('La llave es de otro sitio'), { status: 400 });
    if (!authData.up || !authData.credId) throw Object.assign(new Error('La llave no confirmó'), { status: 400 });
    const { alg, jwk } = coseToJwk(authData.cose);
    crypto.createPublicKey({ key: jwk, format: 'jwk' }); // que sea una llave de verdad
    const id = b64u(authData.credId);
    if (this.users.list().some((u) => (u.passkeys || []).some((k) => k.id === id))) throw Object.assign(new Error('Esa llave ya está guardada'), { status: 409 });
    const fresh = this.users.get(user.id);
    const key = { id, alg, jwk, rpId: pending.rpId, signCount: authData.signCount, name: String(body.name || '').trim().slice(0, 40) || 'Llave de acceso', createdAt: this.now() };
    this.save(fresh, { passkeys: [...(fresh.passkeys || []), key].slice(-10) });
    return key;
  }

  loginOptions(rpId) {
    return { challenge: this.challenge('get', rpId), rpId, userVerification: 'preferred', allowCredentials: [], timeout: CHALLENGE_MS };
  }

  // Entrar con una llave. Devuelve el usuario o lanza un error.
  login(body) {
    const fail = (msg = 'No se pudo entrar con esa llave') => Object.assign(new Error(msg), { status: 401 });
    let cd;
    const cdRaw = fromB64u(body.clientDataJSON);
    try { cd = JSON.parse(cdRaw.toString('utf8')); } catch { throw fail(); }
    const pending = cd.type === 'webauthn.get' ? this.takeChallenge(cd, 'get') : null;
    if (!pending) throw fail('El pedido venció. Prueba otra vez.');
    if (!originOk(cd.origin, pending.rpId)) throw fail();
    const id = String(body.id || '');
    const user = this.users.list().find((u) => (u.passkeys || []).some((k) => k.id === id));
    if (!user) throw fail('Esa llave ya no está guardada en TicoVibes');
    const key = user.passkeys.find((k) => k.id === id);
    if (key.rpId && key.rpId !== pending.rpId) throw fail('Esa llave es de otra dirección de TicoVibes');
    const authRaw = fromB64u(body.authenticatorData);
    const auth = parseAuthData(authRaw);
    if (!auth.rpIdHash.equals(sha256(pending.rpId)) || !auth.up) throw fail();
    if (body.userHandle && fromB64u(body.userHandle).toString() !== user.id) throw fail();
    const data = Buffer.concat([authRaw, sha256(cdRaw)]);
    const pub = crypto.createPublicKey({ key: key.jwk, format: 'jwk' });
    const sig = fromB64u(body.signature);
    const ok = key.alg === -7 ? crypto.verify('sha256', data, { key: pub, dsaEncoding: 'der' }, sig) : crypto.verify('sha256', data, pub, sig);
    if (!ok) throw fail();
    // Si el contador no sube, la llave pudo haberse copiado: no se deja entrar.
    if (auth.signCount && key.signCount && auth.signCount <= key.signCount) throw fail('Esa llave parece copiada. Bórrala y crea otra.');
    this.save(user, { passkeys: user.passkeys.map((k) => (k.id === id ? { ...k, signCount: auth.signCount, lastUsed: this.now() } : k)) });
    return this.users.get(user.id);
  }

  removeKey(user, id) {
    const list = user.passkeys || [];
    const next = list.filter((k) => k.id !== id);
    if (next.length === list.length) return false;
    this.save(user, { passkeys: next.length ? next : undefined });
    return true;
  }
}

module.exports = { DosPasos, base32Encode, base32Decode, hotp, totp, checkTotp, otpauthUri, cborDecode, parseAuthData, coseToJwk, hostOf, originOk, newBackupCodes };
