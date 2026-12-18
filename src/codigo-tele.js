// «Entrar en una tele» con un código (como Quick Connect de Jellyfin):
//  1. La tele (Fire TV o la web en la tele) pide un código de 6 letras y números y lo muestra en grande.
//  2. La persona lo escribe en su celular (Perfil → «Entrar en una tele») y lo aprueba.
//  3. La tele, que pregunta cada pocos segundos, recibe una sesión de esa persona y queda adentro.
// El código vence a los 10 minutos y sirve una sola vez. Todo vive en memoria: si el server se reinicia,
// la tele simplemente pide otro código.
'use strict';

const crypto = require('crypto');

const TTL = 10 * 60 * 1000;
// Sin letras que se confunden en la tele (0/O, 1/I/L, 5/S, 2/Z, 8/B).
const ALPHABET = 'ACDEFGHJKMNPQRTUVWXY34679';
const MAX_PENDING = 100; // en toda la casa
const MAX_PER_IP = 5; // por aparato a la vez

class TvCodes {
  constructor({ now = () => Date.now() } = {}) {
    this.now = now;
    this.codes = new Map(); // código -> { secret, device, ip, exp, userId?, token? }
  }

  cleanup() {
    const now = this.now();
    for (const [code, c] of this.codes) if (c.exp < now) this.codes.delete(code);
  }

  static normalize(code) {
    return String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  }

  // La tele pide un código. Devuelve { code, secret, expiresIn } o { error }.
  create({ device = '', ip = '' } = {}) {
    this.cleanup();
    if (this.codes.size >= MAX_PENDING) return { error: 'Hay demasiados códigos abiertos. Prueba en unos minutos.' };
    if ([...this.codes.values()].filter((c) => c.ip === ip && !c.userId).length >= MAX_PER_IP) {
      return { error: 'Este aparato ya pidió varios códigos. Usa el último o espera unos minutos.' };
    }
    let code;
    do {
      code = Array.from({ length: 6 }, () => ALPHABET[crypto.randomInt(0, ALPHABET.length)]).join('');
    } while (this.codes.has(code));
    const secret = crypto.randomBytes(24).toString('hex');
    this.codes.set(code, { secret, device: String(device || 'Tele').slice(0, 60), ip, exp: this.now() + TTL });
    return { code, secret, expiresIn: Math.round(TTL / 1000) };
  }

  // Lo que pregunta la tele con su secreto. Cuando ya está aprobado devuelve el token una sola vez.
  status(secret) {
    this.cleanup();
    if (!secret || typeof secret !== 'string') return { status: 'vencido' };
    for (const [code, c] of this.codes) {
      if (c.secret.length !== secret.length || !crypto.timingSafeEqual(Buffer.from(c.secret), Buffer.from(secret))) continue;
      if (!c.token) return { status: 'esperando', expiresIn: Math.max(0, Math.round((c.exp - this.now()) / 1000)) };
      this.codes.delete(code);
      return { status: 'aprobado', token: c.token, userId: c.userId };
    }
    return { status: 'vencido' };
  }

  // Quien escribió el código en su celular lo aprueba. makeToken(userId, device) crea la sesión.
  approve(code, user, makeToken) {
    this.cleanup();
    const c = this.codes.get(TvCodes.normalize(code));
    if (!c || c.token) return { error: 'Ese código no existe o ya venció. Mira el que muestra la tele.' };
    const token = makeToken(user.id, c.device);
    if (!token) return { error: 'No se pudo abrir la sesión' };
    c.userId = user.id;
    c.token = token;
    c.exp = Math.max(c.exp, this.now() + 60 * 1000); // un minuto para que la tele lo recoja
    return { ok: true, device: c.device };
  }
}

module.exports = { TvCodes, TTL, ALPHABET };
