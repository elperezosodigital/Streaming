# TicoVibes para computadora (Windows y Mac)

Es la misma TicoVibes de la web (menú, música, radio, perfiles), pero las **películas y series se abren en
mpv** con el archivo **original**: 4K, HDR10, Dolby Vision y el audio tal cual. La computadora que mira hace
el trabajo; el server solo manda el archivo y **no convierte nada** (ideal porque el server no tiene buena
tarjeta de video). El avance se guarda igual que siempre («Continuar viendo» sigue en el celular y la tele),
y al terminar un episodio sigue el siguiente si así lo tienes en tus preferencias de video.

## Instalar

Los instaladores salen en GitHub → Releases → **escritorio-N** (se arman solos al unir cambios a `main`).

- **Windows:** `TicoVibes-win-x64.exe`. Ya trae mpv adentro. Para ver HDR, en Windows enciende
  Configuración → Pantalla → **Usar HDR**.
- **Mac:** primero instala mpv: abre Terminal y escribe `brew install mpv`. Luego abre
  `TicoVibes-mac-arm64.dmg` (Mac con M1 o más nueva) o `TicoVibes-mac-x64.dmg` (Intel) y arrastra TicoVibes a
  Aplicaciones. La primera vez: clic derecho → **Abrir** (no está firmada con Apple todavía).

Al abrirla pide la dirección del server: en la casa `192.168.1.223`, fuera de la casa la de Tailscale
(`100.115.34.68`). Se puede cambiar luego en el menú TicoVibes → «Cambiar de server…».

## En mpv

- Espacio: pausa · ← →: 5 s · ↑ ↓: 1 min · `f`: pantalla completa · `#`: idioma del audio · `j`: subtítulos ·
  `q`: cerrar (guarda por dónde ibas).

## Cómo funciona (para quien lo mantenga)

- `desktop/` es una app Electron. `main.js` abre la página del server y escucha `play`; `mpv-control.js`
  arranca mpv con `/stream/:id?direct=1` (el original con Range), la cookie de la sesión y
  `--input-ipc-server` para leer `time-pos` y `duration`; `preload.js` expone `window.ticoDesktop`.
- En la página, `public/ver.js` (`desktopPlay`) manda el video a la app en vez del reproductor del navegador
  y guarda el avance con `/api/progress/:id`.
- `.github/workflows/desktop.yml` arma el `.exe` (con mpv de shinchiro/mpv-winbuild-cmake) y los `.dmg`.
