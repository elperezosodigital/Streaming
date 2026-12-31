# TicoVibes 🇨🇷

Servidor propio para ver mis películas y series y escuchar mi música desde el navegador,
en cualquier dispositivo de la casa. Código propio, sin Jellyfin ni Plex. El diseño se inspira
en la bandera, el escudo y los símbolos nacionales de Costa Rica.

## Qué hace

- **Bibliotecas como en Jellyfin**: desde la pantalla ⚙ *Bibliotecas* se crean bibliotecas de
  Películas, Series o Música, se eligen sus carpetas con un explorador (unidades C:, D:, SSD
  externos…) y se escanean. Una biblioteca puede tener varias carpetas, en varios discos.
- **Películas**: nombre y año salen de la carpeta (`Matrix (1999)`), o del `movie.nfo` si existe.
  Usa `poster.jpg`/`folder.jpg`; si no hay, saca una miniatura del video. Ignora trailers y extras.
- **Series**: temporadas y episodios (`Season 01`, `Temporada 1`, `S01E02`, `1x02`, `Specials`),
  con `tvshow.nfo` y pósters de serie y temporada. Pasa solo al siguiente episodio.
- **Datos de internet** (como Jellyfin): pósters, fondos, sinopsis, géneros, calificación y nombres
  de episodios desde [TMDB](https://www.themoviedb.org) (clave gratuita), y portadas de álbumes desde
  MusicBrainz + Cover Art Archive (sin clave). Se descargan una vez a `data/online/`. Lo que ya está
  en tus carpetas (`poster.jpg`, `.nfo`, `cover.jpg`) tiene prioridad.
- **Usuarios** (pensado para unas 10 personas): la primera vez se crea el administrador. Al abrir
  cada quien entra con su **correo y su PIN** (ya no hay lista de perfiles: nadie ve qué otros usuarios
  existen). Quien todavía no tiene correo entra con su nombre de usuario y le sale una ventana para
  ponerlo (y un PIN si no tenía). En *Perfil → Amigos* se agrega a alguien con su correo: solo los amigos
  ven tus playlists compartidas, lo que escuchas y lo que ves, y se unen a tu *Escuchar juntos*.
  Solo los administradores ven ⚙ *Bibliotecas*, donde también se agregan, quitan y hacen
  administradores a los usuarios.
- **Pedidos de música**: en *Música → Pedidos* cualquiera pide un álbum, canción o artista (con una
  nota). El administrador ve todos los pedidos y los marca como agregados o rechazados; cada usuario ve
  el estado de los suyos.
  Cada pedido nuevo también se **agrega solo a la lista de descargas de esa persona en TicoVibes Listas**
  (la página del celular, puerto 8765 en el mismo server); si la persona no tiene lista, se crea. No repite
  canciones que ya estén en la lista y no descarga nada: solo agrega. Si Listas está apagada, lo intenta de
  nuevo cada 10 minutos. Para apagarlo: `"listasUrl": ""` en `config.json`.
- **Descargas para ver sin conexión** (apps): las películas y episodios se preparan como MP4 completo
  por calidad, de a uno y con prioridad baja (`data/downloads/`, se borran solos si nadie los usa en 30
  días). Solo en la casa o por Tailscale, no por Cloudflare.
- **5 temas**: Volcán al amanecer, La rueda de carreta, Guaria Morada, El yigüirro que canta y La ola
  del Pacífico. Cada usuario elige el suyo en su perfil (tocando su nombre arriba a la derecha).
- **Continuar viendo**: cada usuario tiene el suyo, guardado en el servidor, así que puedes
  empezar en la tele y seguir en el celular.
- **Subtítulos**: `.srt` y `.vtt` junto al video (`Pelicula.es.srt`), también los `.srt` viejos en latin1.
- **Música**: lee artista, álbum, número de pista, año y carátula de las etiquetas de cada canción.
- **Dolby Atmos (audio espacial)**: reconoce la música en Atmos (E-AC-3 JOC en `.m4a`/`.mp4`, TrueHD
  Atmos en `.mkv`/`.mka`; hace falta ffmpeg 6.1 o más nuevo), la marca con el distintivo *Dolby Atmos*
  y tiene su sección en Música. El archivo se envía tal cual, sin convertir, para que suene en espacial
  en Safari/iPhone/Mac (AirPods) y en las apps. Si el navegador no puede leer ese audio (Chrome,
  Firefox), pide `?stereo=1` y TicoVibes le prepara una copia AAC estéreo una sola vez (`data/stereo/`).
  Para la música normal, lo recomendado es FLAC.
- **Formatos**: mp4/webm se envían directo, con avance y retroceso; mkv/avi se convierten al vuelo
  con ffmpeg (si el video ya es H.264 solo se reempaqueta, casi sin gastar CPU).
- **Calidad de imagen** (como YouTube): en el reproductor se elige Auto, Original, 1080p, 720p o 480p.
  Las calidades bajas se convierten al vuelo; el HDR se pasa a colores normales para que no se vea
  lavado. En Auto empieza con el original y baja un escalón si el video se traba.
- **Tarjeta gráfica**: al arrancar prueba NVIDIA (NVENC), Intel (Quick Sync) y AMD (AMF), y usa la
  primera que funcione; si no hay, usa el procesador.
- **Versiones livianas**: en ⚙ *Bibliotecas* se marcan películas o series en 4K y TicoVibes les
  prepara una versión 1080p por adelantado, de a una y con prioridad baja. Ideal para una PC sin
  buena tarjeta gráfica: después se reproducen sin convertir nada. Se guardan en `data/optimized/`.
- **Radio en vivo**: sección *Radio* en la web y en las apps. Arranca con 93 emisoras de Costa Rica
  (`src/radio-cr.json`); el administrador agrega más desde *Radio → Agregar emisoras*: la lista de
  Costa Rica, una búsqueda en Radio Browser (directorio gratis, sin clave) o pegando el enlace de la
  señal (también .pls, .m3u y .m3u8). La señal pasa por el servidor, así suena igual en casa, por
  Tailscale o por Cloudflare. Las emisoras en HLS (.m3u8) necesitan ffmpeg.
- **Análisis del audio** (*Bibliotecas → Análisis y estadísticas de música*, solo el administrador):
  en segundo plano, una canción a la vez y con prioridad baja (espera si se está convirtiendo un video),
  TicoVibes escucha cada canción y encuentra **FLAC falsos** (MP3/AAC convertidos: el sonido se corta
  de golpe en 16-20 kHz; también Hi-Res sacado de CD), **archivos dañados** (errores al decodificar,
  cortados, todo en silencio) y silencios a mitad de canción. Mide el **volumen** (EBU R128) para
  igualarlo en el reproductor (baja las fuertes hasta -14 LUFS; cada quien lo apaga en su perfil) y calcula
  **BPM y tono** (con código Camelot) aproximados, que salen en las listas de canciones. Con una clave
  gratis de **AcoustID** y `fpcalc` (la actualización nocturna lo baja a `data\bin`, versión oficial con
  SHA256 revisado) compara la huella del sonido con las etiquetas: avisa si suena como otra canción o si
  es la versión en vivo. Resultados en `data/audio-analysis.json` (`src/audio*.js`, `src/acoustid.js`).
- **Estadísticas de la música**: canciones, GB y calidad (Atmos, Hi-Res, CD, con pérdida, FLAC falso) por
  artista; álbumes incompletos (huecos en los números de pista y el total de la etiqueta, como "3/12");
  espacio libre de cada disco y a qué ritmo se llena (una foto por día en `data/disk-history.json`);
  y, si TicoVibes Listas está en el mismo server, cuánto de cada lista ya está y qué red trae más canciones
  (`src/musicstats.js`).
- **Privacidad**: el navegador nunca ve las rutas del disco, y sin entrar con un usuario no se ve nada.

## Cómo está hecho

```
 SSD / carpetas         Servidor (Node.js, sin dependencias npm)              Navegador
 ──────────────         ─────────────────────────────────────────            ─────────
 Películas/ ─┐          library.js    escanea (estructura de Jellyfin)        index.html
 Series/    ─┼─ escaneo ─▶ meta.js    etiquetas, carátulas, subtítulos,  ──▶  app.js
 Música/    ─┘             progreso   (guardado en data/)                     style.css
                        transcode.js  ffmpeg: calidades, GPU, HDR y miniaturas
                        optimize.js   cola de versiones livianas 1080p
                        online.js     datos de internet (TMDB, MusicBrainz)
                        users.js      usuarios, PIN (scrypt) y sesiones
                        audio.js      análisis del audio (hilo aparte: audio-worker.js + audio-dsp.js)
                        musicstats.js estadísticas de la música y de los discos
                        server.js     API + streaming con Range
```

Todo lo que el programa guarda (bibliotecas, miniaturas, etiquetas leídas, minuto donde quedaste)
va en la carpeta `data/`. Tus archivos nunca se modifican.

## Instalar en Windows

**Instalación automática (recomendada).** Abre PowerShell *como administrador* y pega:

```powershell
irm https://raw.githubusercontent.com/elperezosodigital/Streaming/main/scripts/windows/instalar.ps1 | iex
```

Instala lo que falte (Node.js LTS, ffmpeg y Git), deja el programa en `C:\TicoVibes`, crea la tarea
programada *TicoVibes* que lo arranca al encender la PC (aunque nadie inicie sesión), abre el puerto 8080
solo para la red de la casa y al final muestra la dirección para entrar. Volver a ejecutarlo actualiza
el programa sin tocar `data\`. El registro queda en `C:\TicoVibes\logs\ticovibes.log`.
Además se actualiza solo: la tarea *TicoVibes - Revisar cambios* mira GitHub cada 5 minutos y, apenas se une
un PR nuevo a `main`, baja el código y reinicia el servidor (si alguien está viendo algo, espera a que termine).
La tarea *TicoVibes - Actualizar* repite lo mismo cada noche a las 4:00 AM y baja la app de Android más reciente
(registro en `logs\actualizar.log`).

**SSD con formato Mac (APFS) leído a través de WSL.** Si el disco se monta en WSL con `apfs-fuse` (y se ve
como `\\wsl.localhost\Ubuntu\mnt\mac`), instala así para que TicoVibes corra con tu usuario y monte el disco
solo al iniciar sesión (solo lee el disco):

```powershell
$env:TICOVIBES_SSD_MAC='1'; irm https://raw.githubusercontent.com/elperezosodigital/Streaming/main/scripts/windows/instalar.ps1 | iex
```

Opcionales: `TICOVIBES_WSL_DISTRO` (por defecto `Ubuntu`) y `TICOVIBES_WSL_PUNTO` (por defecto `/mnt/mac`). Para que
arranque solo después de un reinicio, activa el inicio de sesión automático de Windows.

**Instalación a mano:**

1. Instala Node.js (versión LTS) desde https://nodejs.org.
2. Recomendado, para mkv/avi y miniaturas: en PowerShell, `winget install Gyan.FFmpeg`.
3. Descarga este repositorio y, en esa carpeta, abre PowerShell y ejecuta `npm start`.
4. La primera vez Windows preguntará por el Firewall: permite el acceso en **redes privadas**
   para poder entrar desde el celular o la tele.
5. Abre `http://localhost:8080`, entra a ⚙ *Bibliotecas* y agrega tus carpetas.
6. Opcional: en ⚙ *Bibliotecas → Datos de internet* pega tu clave de TMDB. Se obtiene gratis creando
   una cuenta en themoviedb.org y entrando a *Ajustes → API* (uso personal).

Desde otro dispositivo de la misma red usa la IP de la computadora, por ejemplo `http://192.168.1.50:8080`.

## En el celular, la tablet o el iPhone

Abre la dirección del servidor en el navegador y elige **Añadir a pantalla de inicio**
(Safari en iPhone, Chrome en Android). Queda como un ícono más, a pantalla completa.

## Opciones

Copia `config.example.json` a `config.json` si quieres cambiar algo:

| Campo      | Qué es                                                     |
|------------|------------------------------------------------------------|
| `port`     | Puerto (por defecto 8080)                                  |
| `password` | (Antiguo) Si existía, se vuelve el PIN del primer administrador |
| `dataDir`  | Dónde guardar los datos del programa (por defecto `data/`). Ponla en un disco con espacio si vas a preparar versiones livianas |
| `hwaccel`  | Tarjeta gráfica: `auto` (por defecto), `none`, `h264_nvenc`, `h264_qsv` o `h264_amf` |

También sirven las variables de entorno `PORT`, `PASSWORD`, `DATA_DIR` y `HWACCEL`.

### Perfil ThinkCentre M920x (16 GB)

En un equipo compacto que también sirve el catálogo y descarga archivos, añade
`"resourceProfile": "m920x"` al objeto existente de `config.json` (o define
`TICOVIBES_PROFILE=m920x` antes de iniciar Node). El perfil limita a 2 análisis
FFprobe, 2 conversiones directas, 2 HLS y **3 conversiones de reproducción en
total**, con 2 hilos del codificador CPU. Son valores iniciales, no una garantía
de capacidad. La reproducción directa no consume esos turnos. El modo `auto`
de GPU prueba Quick Sync primero y vuelve a CPU si no está disponible. El perfil UHD 630 evita forzar la decodificación física de AV1 y HEVC de muestreo o profundidad no admitidos. Las tareas
de fondo tienen sus propios controles existentes; no están incluidas en el límite de reproducción.

Para verificar la GPU en el servidor real, sin tocar tu biblioteca:
```powershell
$env:TICOVIBES_PROFILE = 'm920x'
node scripts/perf/hardware.js --json hardware-resultados.json
```
El diagnóstico genera un clip sintético y verifica MP4/HLS por CPU y, si existe,
por GPU. Añade `--require-hardware` si quieres que falle cuando no haya aceleración
física. No se considera verificada la GPU solo por aparecer en la lista de FFmpeg.
La opción se aplica al reiniciar el servidor. Se puede ajustar con
`TICOVIBES_MAX_PLAYBACK_TRANSCODES`, `TICOVIBES_MAX_LIVE_TRANSCODES`,
`TICOVIBES_MAX_HLS_JOBS`, `TICOVIBES_PROBE_CONCURRENCY` y `TICOVIBES_SOFTWARE_THREADS`.


Para fuera de casa, Siri y Alexa: `voiceToken`, `publicPort`, `publicUrl` y `privateUrl`
(o `VOICE_TOKEN`, `PUBLIC_PORT`, `PUBLIC_URL`, `PRIVATE_URL`).

## Desde fuera de casa, Siri y Alexa

- [Acceso externo](docs/acceso-externo.md): música y voz por Cloudflare Tunnel
  (`scripts\windows\cloudflare.ps1`), películas y series solo por Tailscale.
- [Respaldos](docs/respaldos.md): copia nocturna de la configuración, usuarios y progreso, y cómo restaurar
- [Atajos de Siri](siri/README.md) para iPhone, iPad y Mac.
- [Skill de Alexa](alexa/README.md) propia, privada y gratis.
- En cualquier reproductor, el botón **📡** le pone nombre ("Sala") para recibir órdenes de voz.

## Para apps (Android, Fire TV, Siri/Alexa)

- `GET /api/users` lista los perfiles: `{id, name, color, theme, isAdmin, hasPin}`.
- `POST /api/login` con `{userId, pin}` devuelve `{token, user}`. El token va en
  `Authorization: Bearer <token>` (o `?token=` en `/stream` y `/art`). También sirve Basic con
  `nombre:PIN`.
- Foto de perfil: `PUT /api/me/avatar` con la imagen (JPG/PNG/WebP, máx. 5 MB) como cuerpo, `DELETE /api/me/avatar`;
  el admin usa `/api/admin/users/:id/avatar`. Cada usuario trae `avatar` (URL o null), que se ve sin sesión.
- `GET/PUT /api/me` (tema y PIN), `/api/progress` es por usuario, `POST /api/logout`.
- Cada elemento trae `audioCodec`, `channels` y `atmos`. Para Atmos pide `/stream/:id` normal (va
  tal cual); `?stereo=1` solo para reproductores que no decodifican E-AC-3/TrueHD.
- Sin sesión, la API responde 401 con `{needsLogin: true}`.
- Pedidos: `GET /api/requests` (el admin ve todos), `POST /api/requests` `{kind: album|cancion|artista,
  artist, title, note}`, `PUT /api/requests/:id` `{status: pendiente|agregado|rechazado, adminNote}` (admin),
  `DELETE /api/requests/:id` (el dueño mientras está pendiente, o el admin).
- Descargas de video: `POST /api/download/:id?q=original|2160|1080|720|480` empieza a prepararla,
  `GET /api/download/:id/status?q=` da `{ready, status, progress, size, error}` y `GET /download/:id?q=`
  la envía (409 si no está lista; 403 si llega por Cloudflare). La música se baja de `/stream/:id`.
- Radio: `GET /api/radio` da `{stations: [{id, name, tags, logo, stream}]}`; `stream` (`/radio/:id`) es la
  señal en vivo (con `Icy-MetaData: 1` trae el título de la canción, `icy-metaint`), `logo` es
  `/api/radio/:id/logo` y `GET /api/radio/:id/now` da `{title}`. Solo admin: `POST /api/radio`,
  `PUT|DELETE /api/radio/:id`, `PUT /api/radio/order {ids}`, `GET /api/radio/catalog`, `GET /api/radio/search?q=&country=`.
- `POST /api/progress/:id` acepta `updatedAt` (ms) para el progreso visto sin conexión.
- `GET /api/app/android` (sin sesión) da `{versionCode, versionName, size, url}` de la app Android más nueva
  y `GET /app/android.apk` la descarga (sale de `data/apps/android/TicoVibes.apk` + `version.json`).
- `GET /api/status` (solo desde la misma PC) da `{watching, idleSeconds}` para la actualización nocturna.

## Pruebas

```bash
npm test
```

## Próximos pasos posibles

- App para Android y Fire TV.
- Subtítulos que vienen dentro del mkv, y elegir pista de audio.
