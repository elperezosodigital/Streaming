# TicoVibes para Android y Fire TV

App nativa (Kotlin + Jetpack Compose + ExoPlayer/Media3) que se conecta al servidor TicoVibes de la casa.
Un solo APK sirve para celulares, tablets, Android TV y Fire TV.

## Qué hace
- Inicio estilo Netflix/Jellyfin: *Continuar viendo*, *Agregados recientemente*, Películas, Series y Música.
- Series agrupadas por temporada (carpetas `Temporada 1`/`Season 1` o nombres `S01E02`/`1x02`), con el próximo episodio listo.
- Recuerda dónde quedaste en cada video y sigue solo con el siguiente episodio.
- Lee MKV directo en el dispositivo (sin gastar CPU del servidor); si el dispositivo no puede, pide la versión convertida con ffmpeg.
- Control remoto: flechas para moverse, OK para elegir, ◀ ▶ saltan 10 s en el reproductor, botones multimedia y Alexa (pausa/reanudar) funcionan.
- Colores de la bandera y el escudo de Costa Rica; ícono y banner para el inicio de Fire TV.

## Cómo conseguir el APK
Cada cambio en `android/` se compila solo en GitHub Actions: pestaña **Actions → App Android (TicoVibes)**,
abre la última corrida y descarga el artefacto **TicoVibes-apk** (viene en un .zip; adentro está `TicoVibes.apk`).

## Instalar
- **Celular o tablet Android:** copia el APK al teléfono, ábrelo y permite "instalar apps desconocidas".
- **Fire TV:** Configuración → Mi Fire TV → Opciones para desarrolladores → activa *Apps de origen desconocido*.
  Instala la app **Downloader**, y abre el enlace donde tengas el APK (por ejemplo, el servidor de la casa o Google Drive),
  o usa `adb connect IP_DEL_FIRETV` y `adb install TicoVibes.apk` desde la computadora.

La primera vez pide la dirección del servidor (por ejemplo `192.168.1.50`; si no pones puerto usa 8080) y la contraseña si la configuraste.

## Compilar en tu computadora
Con Android Studio: abre la carpeta `android/` y dale *Run*. O en terminal: `cd android && ./gradlew assembleDebug`.

## Suposiciones sobre la API del servidor
- `GET /api/library` → `{ scannedAt, ffmpeg, items: [{ id, kind, title, folder, ext, mime, size, mtime, needsTranscode }] }` (confirmado).
- Campos opcionales que la app usa si el servidor los agrega: `series`, `season`, `episode`, `year`, `poster` (URL o ruta), `overview`.
- `GET /stream/:id?direct=1` debería mandar el archivo original con Range aunque sea MKV/AVI (pendiente en el servidor).
  Sin eso, la app recibe la versión convertida y adelantar dentro del video es limitado.
