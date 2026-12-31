'use strict';
// TicoVibes para Windows y Mac. Abre la página de TicoVibes del server (la misma de la web, con su menú,
// música y radio) y, al darle play a una película o serie, la abre en mpv con el archivo original.

const { app, BrowserWindow, Menu, dialog, ipcMain, session, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { webUrl, onServer } = require('./url-policy');
const { findMpv, MpvSession } = require('./mpv-control');

const configFile = () => path.join(app.getPath('userData'), 'config.json');
const readConfig = () => { try { return JSON.parse(fs.readFileSync(configFile(), 'utf8')); } catch { return {}; } };
const writeConfig = (c) => fs.writeFileSync(configFile(), JSON.stringify(c, null, 2));

let win = null;
let current = null; // mpv abierto ahora
let playGeneration = 0;
const connectPage = pathToFileURL(path.join(__dirname, 'conectar.html')).href;
function isConnectPage(value) { try { const u = new URL(value); u.search = ''; u.hash = ''; return u.href === connectPage; } catch { return false; } }

function serverOrigin() {
  const s = readConfig().server;
  return webUrl(s)?.origin || null;
}

function openServer() {
  const origin = serverOrigin();
  if (!origin) return win.loadFile(path.join(__dirname, 'conectar.html'));
  win.loadURL(origin + '/').catch(() => {
    win.loadFile(path.join(__dirname, 'conectar.html'), { query: { error: `No contestó ${origin}` } });
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1400, height: 900, minWidth: 900, minHeight: 600,
    backgroundColor: '#0b1426',
    title: 'TicoVibes',
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  // Solo el server elegido se abre dentro de la app; cualquier otro enlace va al navegador.
  win.webContents.setWindowOpenHandler(({ url }) => { if (webUrl(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => {
    const origin = serverOrigin();
    if (isConnectPage(url) || (origin && onServer(url, origin))) return;
    e.preventDefault(); if (webUrl(url)) shell.openExternal(url);
  });
  openServer();
}

/** La sesión de TicoVibes (cookie) para que mpv pueda pedir el archivo. */
async function cookieFor(origin) {
  const list = await session.defaultSession.cookies.get({ url: origin });
  return list.map((c) => `${c.name}=${c.value}`).join('; ');
}

ipcMain.on('play', async (e, info) => {
  const origin = serverOrigin();
  // Solo se abre lo que viene del server elegido.
  if (!origin || !e.senderFrame || !onServer(e.senderFrame.url, origin) || typeof info !== 'object' || !info) return;
  if (typeof info.url !== 'string' || !onServer(info.url, origin, '/stream/')) return;
  info.subs = (Array.isArray(info.subs) ? info.subs : []).filter((s) => s && typeof s.url === 'string' && onServer(s.url, origin, '/api/subs/'));
  const generation = ++playGeneration;
  const bin = findMpv(process.resourcesPath);
  if (!bin) {
    const r = await dialog.showMessageBox(win, {
      type: 'info', buttons: ['Cómo instalarlo', 'Cerrar'], defaultId: 0,
      message: 'Falta mpv, el reproductor que abre los 4K HDR sin convertir.',
      detail: process.platform === 'darwin'
        ? 'En la Mac: abre Terminal y escribe «brew install mpv». Luego vuelve a darle play.'
        : 'Vuelve a instalar TicoVibes (trae mpv adentro).',
    });
    if (r.response === 0) shell.openExternal('https://mpv.io/installation/');
    return;
  }
  const sender = e.sender;
  let cookie;
  try { cookie = await cookieFor(origin); } catch { return; }
  if (generation !== playGeneration || sender.isDestroyed() || serverOrigin() !== origin) return;
  if (current) current.stop();
  let player;
  player = new MpvSession(bin, info, cookie, (p) => {
    if (!sender.isDestroyed()) sender.send('progress', p);
    if (p.ended && current === player) current = null;
  }, (err) => dialog.showErrorBox('No se pudo abrir mpv', String(err && err.message || err)));
  current = player;
});

ipcMain.handle('connect', async (e, address) => {
  if (!e.senderFrame || !isConnectPage(e.senderFrame.url)) return { ok: false, error: 'Origen inválido' };
  let url;
  try {
    const raw = String(address || '').trim();
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `http://${raw}`);
    if (!webUrl(url.href)) throw new Error('URL inválida');
    // Sin puerto escrito: el de TicoVibes (8080), como en las apps del celular.
    if (url.protocol === 'http:' && !/:\d+/.test(raw.replace(/^https?:\/\//i, ''))) url.port = '8080';
  } catch { return { ok: false, error: 'Esa dirección no se entiende.' }; }
  try {
    const r = await fetch(`${url.origin}/api/ping`, { signal: AbortSignal.timeout(6000) });
    if (!r.ok) throw new Error(`contestó ${r.status}`);
  } catch (err) {
    return { ok: false, error: `No contestó ${url.origin} (${err.message}). Revisa que el server esté encendido y que estés en la casa o con Tailscale.` };
  }
  writeConfig({ ...readConfig(), server: url.origin });
  openServer();
  return { ok: true };
});

ipcMain.handle('server', () => serverOrigin() || '');

function buildMenu() {
  const mac = process.platform === 'darwin';
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac ? [{ role: 'appMenu' }] : []),
    {
      label: 'TicoVibes',
      submenu: [
        { label: 'Inicio', accelerator: 'CmdOrCtrl+H', click: () => openServer() },
        { label: 'Recargar', accelerator: 'CmdOrCtrl+R', click: () => win && win.reload() },
        { label: 'Cambiar de server…', click: () => win && win.loadFile(path.join(__dirname, 'conectar.html')) },
        { type: 'separator' },
        { role: 'togglefullscreen', label: 'Pantalla completa' },
        ...(mac ? [] : [{ type: 'separator' }, { role: 'quit', label: 'Salir' }]),
      ],
    },
    { role: 'editMenu', label: 'Editar' },
  ]));
}

app.whenReady().then(() => {
  buildMenu();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => {
  if (current) current.stop();
  if (process.platform !== 'darwin') app.quit();
});
