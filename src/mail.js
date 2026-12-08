// Correos (por ahora solo el link para recuperar la contraseña), mandados con Resend (resend.com).
// La clave y el remitente se ponen en ⚙ Bibliotecas y se guardan en data/mail.json, nunca en el repositorio.
'use strict';

const path = require('path');
const { JsonStore } = require('./store');

class Mail {
  constructor({ dataDir }) {
    this.settings = new JsonStore(path.join(dataDir, 'mail.json'));
    // Para las pruebas: un Resend falso.
    this.apiUrl = (process.env.RESEND_API_URL || 'https://api.resend.com').replace(/\/+$/, '');
  }

  get key() { return this.settings.get('resendKey') || process.env.RESEND_API_KEY || ''; }
  get from() { return this.settings.get('from') || ''; }
  get configured() { return !!(this.key && this.from); }

  // Lo que ve el navegador: nunca la clave.
  publicSettings() { return { configured: this.configured, keySaved: !!this.key, from: this.from }; }

  saveSettings({ resendKey, from }) {
    if (typeof resendKey === 'string' && resendKey.trim()) this.settings.set('resendKey', resendKey.trim());
    if (typeof from === 'string') {
      const f = from.trim();
      if (f && !/^[^<>@\s]*\s*<?[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+>?$/.test(f)) {
        throw Object.assign(new Error('El remitente debe ser un correo, por ejemplo: TicoVibes <no-responder@tudominio.com>'), { status: 400 });
      }
      this.settings.set('from', f);
    }
    this.settings.saveNow();
    return this.publicSettings();
  }

  async send({ to, subject, text, html }) {
    if (!this.configured) throw new Error('Correo sin configurar');
    const r = await fetch(`${this.apiUrl}/emails`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.key}`, 'Content-Type': 'application/json', 'User-Agent': 'TicoVibes' },
      body: JSON.stringify({ from: this.from, to: [to], subject, text, html }),
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) {
      const body = await r.text().catch(() => '');
      throw new Error(`Resend respondió ${r.status}: ${body.slice(0, 200)}`);
    }
    return true;
  }
}

module.exports = { Mail };
