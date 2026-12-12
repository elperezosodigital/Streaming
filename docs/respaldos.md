# Respaldos de TicoVibes

Cada noche (3:00 a. m. por defecto, antes de la actualización de las 4:00) TicoVibes guarda un `.zip` con todo lo
que no se puede volver a bajar ni calcular:

- `config.json`
- `data\` completo **menos** las cachés: usuarios y contraseñas (cifradas), sesiones, progreso, «Mi lista»,
  playlists, escuchas y resumen anual, bibliotecas, pedidos, radio, ajustes (TMDB, correo, Shazam, Alexa),
  fotos de perfil, análisis de audio, marcas de intro, etc.

Se dejan fuera (TicoVibes las rehace solo): `art`, `online`, `optimized`, `stereo`, `hls`, `karaoke`,
`trickplay`, `subs`, `lyrics`, `downloads`, `apps`, `bin` y `models`. Un archivo de más de 50 MB también se salta.

Los respaldos se llaman `TicoVibes-respaldo-AAAA-MM-DD.zip`, van a `C:\TicoVibes\respaldos` y se guardan los
últimos 14. Todo se cambia en **⚙ Bibliotecas → Respaldos**, donde también están «Respaldar ahora» y el botón
para bajar cada uno. Si el server estaba apagado a la hora del respaldo, lo hace al encender; si falla, lo
reintenta cada hora y la pantalla muestra el error.

## Subirlos a Google Drive

TicoVibes corre como SYSTEM y no ve la unidad `G:` de Google Drive (esa unidad es solo de tu sesión de Windows).
Por eso el respaldo se escribe en una carpeta normal y Drive la sube:

1. En el server, abre **Google Drive para computadoras** → ⚙ **Preferencias** → **Mi computadora** →
   **Agregar carpeta**.
2. Elige `C:\TicoVibes\respaldos` y marca **Sincronizar con Google Drive**.
3. En drive.google.com aparecen en **Computadoras → (nombre del server) → respaldos**.

Los respaldos viejos que TicoVibes borra se van a la papelera de Drive. Los `.zip` llevan las claves que
pusiste en TicoVibes: no compartas esa carpeta. Nada de esto va al repositorio.

## Restaurar

En el server, PowerShell como administrador:

```powershell
irm https://raw.githubusercontent.com/elperezosodigital/Streaming/main/scripts/windows/restaurar-respaldo.ps1 | iex
```

Usa el respaldo más nuevo. Para otro (por ejemplo uno bajado de Drive en un server nuevo):

```powershell
$env:TICOVIBES_RESPALDO = 'C:\Users\TU-USUARIO\Downloads\TicoVibes-respaldo-2026-12-10.zip'
irm https://raw.githubusercontent.com/elperezosodigital/Streaming/main/scripts/windows/restaurar-respaldo.ps1 | iex
```

El script revisa que el `.zip` esté sano, detiene TicoVibes, copia lo que va a reemplazar a
`C:\TicoVibes\antes-de-restaurar-<fecha>\`, pone el respaldo y vuelve a arrancar.

En un server nuevo: primero `instalar.ps1`, después restaurar. Ojo: el progreso y los metadatos van atados a la
ruta completa de cada archivo, así que los discos tienen que quedar con las mismas letras (o usar
**Cambiar ruta de un disco** después).
