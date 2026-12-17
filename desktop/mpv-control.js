'use strict';
// Abre mpv con el archivo original y lo sigue por su canal de control (JSON IPC) para saber por dónde va.
// mpv decodifica con la tarjeta de video de la computadora (4K, HDR10, Dolby Vision, audio tal cual):
// el server solo manda el archivo, no convierte nada.

const { spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

/** Dónde está mpv: el que viene con la app (Windows) o el instalado (Mac: Homebrew o mpv.app). */
function findMpv(resourcesPath) {
  const exe = process.platform === 'win32' ? 'mpv.exe' : 'mpv';
  const candidates = [
    resourcesPath && path.join(resourcesPath, 'mpv', exe),
    path.join(__dirname, 'mpv', exe),
  ];
  if (process.platform === 'darwin') {
    candidates.push('/opt/homebrew/bin/mpv', '/usr/local/bin/mpv', '/Applications/mpv.app/Contents/MacOS/mpv',
      path.join(os.homedir(), 'Applications/mpv.app/Contents/MacOS/mpv'));
  }
  for (const dir of (process.env.PATH || '').split(path.delimiter)) if (dir) candidates.push(path.join(dir, exe));
  return candidates.find((c) => c && fs.existsSync(c)) || null;
}

/** Opciones de mpv para la mejor imagen: HDR/Dolby Vision hacia la pantalla si la soporta, si no, bien convertido. */
function mpvArgs(info, cookie, ipcPath) {
  const args = [
    info.url,
    '--force-window=immediate',
    '--fullscreen',
    `--title=${info.title} · TicoVibes`,
    `--force-media-title=${info.title}`,
    `--input-ipc-server=${ipcPath}`,
    '--vo=gpu-next',
    '--hwdec=auto-safe',
    '--target-colorspace-hint=yes', // la pantalla HDR recibe HDR (Windows con «Usar HDR» encendido, Mac con XDR/EDR)
    '--tone-mapping=auto',
    '--cache=yes',
    '--demuxer-max-bytes=800MiB', // colchón grande: los 4K remux pesan 60-80 Mb/s
    '--demuxer-readahead-secs=60',
    '--keep-open=no',
    '--sub-auto=no',
    '--osd-font-size=36',
  ];
  if (cookie) args.push(`--http-header-fields-append=Cookie: ${cookie}`);
  if (info.start > 5) args.push(`--start=${Math.floor(info.start)}`);
  if (info.audioLang) args.push(`--alang=${langList(info.audioLang)}`);
  if (info.subLang === 'off') args.push('--sid=no');
  else if (info.subLang && info.subLang !== 'auto') args.push(`--slang=${langList(info.subLang)}`);
  else args.push('--slang=es,spa', '--subs-with-matching-audio=forced'); // automático: en español solo los forzados
  for (const s of info.subs || []) args.push(`--sub-file=${s.url}`);
  return args;
}

/** mpv usa códigos de 2 y 3 letras según el archivo: se le dan los dos. */
function langList(code) {
  const three = { es: 'spa', en: 'eng', pt: 'por', fr: 'fre,fra', it: 'ita', de: 'ger,deu', ja: 'jpn', ko: 'kor' };
  return [code, three[code]].filter(Boolean).join(',');
}

class MpvSession {
  /** onProgress({ id, t, duration, ended }) cada ~10 s, al pausar y al cerrar mpv. */
  constructor(bin, info, cookie, onProgress, onError) {
    this.info = info;
    this.onProgress = onProgress;
    this.t = info.start || 0;
    this.duration = info.duration || 0;
    this.lastSent = 0;
    this.ipcPath = process.platform === 'win32'
      ? `\\\\.\\pipe\\ticovibes-mpv-${process.pid}-${Date.now()}`
      : path.join(os.tmpdir(), `ticovibes-mpv-${process.pid}-${Date.now()}.sock`);
    this.proc = spawn(bin, mpvArgs(info, cookie, this.ipcPath), { stdio: 'ignore', windowsHide: false });
    this.proc.on('error', (e) => onError && onError(e));
    this.proc.on('exit', () => {
      clearInterval(this.timer);
      if (this.sock) this.sock.destroy();
      if (process.platform !== 'win32') fs.rm(this.ipcPath, { force: true }, () => {});
      this.send(true);
    });
    this.connect(0);
    this.timer = setInterval(() => this.send(false), 10000);
  }

  connect(tries) {
    if (this.proc.exitCode != null) return;
    const sock = net.connect(this.ipcPath);
    sock.on('connect', () => {
      this.sock = sock;
      const cmd = (c) => sock.write(`${JSON.stringify({ command: c })}\n`);
      cmd(['observe_property', 1, 'time-pos']);
      cmd(['observe_property', 2, 'duration']);
      cmd(['observe_property', 3, 'pause']);
    });
    let buf = '';
    sock.on('data', (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let m; try { m = JSON.parse(line); } catch { continue; }
        if (m.event !== 'property-change') continue;
        if (m.name === 'time-pos' && typeof m.data === 'number') this.t = m.data;
        if (m.name === 'duration' && typeof m.data === 'number') this.duration = m.data;
        if (m.name === 'pause' && m.data === true) this.send(false, true);
      }
    });
    sock.on('error', () => { if (!this.sock && tries < 40) setTimeout(() => this.connect(tries + 1), 250); });
  }

  send(ended, force) {
    if (!ended && !force && Math.abs(this.t - this.lastSent) < 5) return;
    this.lastSent = this.t;
    this.onProgress({ id: this.info.id, t: Math.round(this.t), duration: Math.round(this.duration), ended });
  }

  stop() { try { this.proc.kill(); } catch { /* ya se cerró */ } }
}

module.exports = { findMpv, mpvArgs, MpvSession };
