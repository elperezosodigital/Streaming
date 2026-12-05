# Mi Streaming

Servidor propio para ver mis videos y escuchar mi música desde el navegador,
en cualquier dispositivo de la casa. Código propio, sin Jellyfin ni Plex.

## Cómo funciona

```
 Carpetas en disco            Servidor (Node.js, sin dependencias)          Navegador
 ─────────────────            ────────────────────────────────────          ─────────
 Videos/  ──┐                 library.js   escanea y arma la lista           index.html
 Musica/  ──┴──▶  escaneo ──▶ server.js    /api/library   (lista)   ──▶     app.js
                               │           /stream/:id    (archivo)         <video> / <audio>
                               └─ transcode.js  ffmpeg al vuelo para mkv/avi
```

- **Escaneo**: recorre las carpetas configuradas y reconoce videos (mp4, webm, mov, mkv, avi…)
  y música (mp3, m4a, flac, ogg, wav…). La lista vive en memoria; el botón *Actualizar* vuelve a escanear.
- **Streaming**: los archivos se sirven con soporte de `Range`, así se puede adelantar y
  retroceder sin descargar el archivo completo.
- **Formatos que el navegador no entiende** (mkv, avi…): si `ffmpeg` está instalado, se
  convierten al vuelo a MP4. Si el video ya es H.264 solo se reempaqueta, casi sin gastar CPU.
- **Seguridad**: el navegador solo ve identificadores, nunca rutas del disco, y solo se puede
  pedir lo que está en la biblioteca. Opcionalmente, una contraseña protege todo el sitio.

## Requisitos

- [Node.js](https://nodejs.org) 18 o más nuevo.
- Opcional: [ffmpeg](https://ffmpeg.org/download.html) para reproducir mkv/avi.

## Instalar en Windows

1. Instala Node.js (versión LTS) desde https://nodejs.org.
2. Opcional, para mkv/avi: en PowerShell, `winget install Gyan.FFmpeg`.
3. Descarga este repositorio, copia `config.example.json` a `config.json` y pon tus carpetas.
   En JSON usa barras normales o dobles: `"D:/Peliculas"` o `"D:\\Peliculas"`.
4. En esa carpeta, abre PowerShell y ejecuta `npm start`.
5. La primera vez Windows preguntará por el Firewall: permite el acceso en **redes privadas**
   para poder entrar desde el celular o la tele.

## En el celular, la tablet o el iPhone

Abre la dirección del servidor en el navegador y elige **Añadir a pantalla de inicio**
(Safari en iPhone, Chrome en Android). Queda como un ícono más, a pantalla completa.

## Uso

```bash
cp config.example.json config.json   # y edita las rutas
npm start
```

Abre `http://localhost:8080`. Desde otro dispositivo de la misma red usa la IP de la
máquina, por ejemplo `http://192.168.1.50:8080`.

`config.json`:

| Campo       | Qué es                                                      |
|-------------|-------------------------------------------------------------|
| `port`      | Puerto (por defecto 8080)                                   |
| `videoDirs` | Lista de carpetas con videos                                |
| `musicDirs` | Lista de carpetas con música (ideal: `Artista/Álbum/canción`) |
| `password`  | Si no está vacío, el navegador pedirá esta contraseña       |

También se puede configurar con variables de entorno: `PORT`, `VIDEO_DIRS`, `MUSIC_DIRS`
(separadas por comas) y `PASSWORD`.

## Pruebas

```bash
npm test
```

## Próximos pasos posibles

- Carátulas de álbum y miniaturas de video.
- Recordar en qué minuto quedó cada video.
- Subtítulos (.srt).
- Leer etiquetas de las canciones (artista, álbum, número de pista).
- Acceso seguro desde fuera de casa.
