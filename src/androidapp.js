'use strict';
// App de Android/Fire TV: el servidor mismo revisa GitHub cada minuto (pedido de Hernan, 2026-12-14) y, si hay una versión nueva, baja el APK a
// data/apps/android/. Así el botón «Buscar actualización» de la app nunca se queda con una copia vieja aunque
// la actualización de Windows (actualizar.ps1) no llegue a correr.
const fs = require('fs');
const path = require('path');

const RELEASES = 'https://github.com/elperezosodigital/Streaming/releases/latest/download/';

class AndroidApp {
  constructor({ dir, fetch = globalThis.fetch, base = RELEASES, log = console.log } = {}) {
    this.dir = dir; this.fetch = fetch; this.base = base; this.log = log; this.busy = false;
  }

  current() {
    try {
      const v = JSON.parse(fs.readFileSync(path.join(this.dir, 'version.json'), 'utf8').replace(/^﻿/, ''));
      const st = fs.statSync(path.join(this.dir, 'TicoVibes.apk'));
      return { versionCode: Number(v.versionCode) || 0, versionName: String(v.versionName || ''), size: st.size, url: '/app/android.apk' };
    } catch { return null; }
  }

  /** Revisa GitHub; si hay una versión más nueva que la guardada, la baja. Devuelve true si bajó una. */
  async check() {
    if (this.busy) return false;
    this.busy = true;
    const tmp = path.join(this.dir, 'TicoVibes.apk.part');
    try {
      const opts = { headers: { 'User-Agent': 'TicoVibes' }, redirect: 'follow' };
      const vr = await this.fetch(this.base + 'version.json', { ...opts, signal: AbortSignal.timeout(30000) });
      if (!vr.ok) throw new Error(`version.json respondió ${vr.status}`);
      const nueva = await vr.json();
      const code = Number(nueva.versionCode) || 0;
      if (!code || code <= ((this.current() || {}).versionCode || 0)) return false;
      const ar = await this.fetch(this.base + 'TicoVibes.apk', { ...opts, signal: AbortSignal.timeout(10 * 60000) });
      if (!ar.ok) throw new Error(`el APK respondió ${ar.status}`);
      const buf = Buffer.from(await ar.arrayBuffer());
      if (buf.length < 1024 || buf[0] !== 0x50 || buf[1] !== 0x4b) throw new Error('el APK bajado no es válido');
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, path.join(this.dir, 'TicoVibes.apk'));
      fs.writeFileSync(path.join(this.dir, 'version.json'), JSON.stringify({ versionCode: code, versionName: String(nueva.versionName || '') }));
      this.lastError = null;
      this.log(`[android] App Android actualizada a ${nueva.versionName || ''} (${code})`);
      return true;
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch {}
      // Revisa cada minuto: el mismo error solo se anota una vez para no llenar el registro.
      if (e.message !== this.lastError) this.log(`[android] No se pudo revisar la app de Android: ${e.message}`);
      this.lastError = e.message;
      return false;
    } finally { this.busy = false; }
  }

  start(every = 60 * 1000) {
    setTimeout(() => this.check(), 30 * 1000).unref();
    setInterval(() => this.check(), every).unref();
  }
}

module.exports = { AndroidApp };
