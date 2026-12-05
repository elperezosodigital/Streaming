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
- **Continuar viendo**: recuerda el minuto donde quedaste, en el servidor, así que puedes
  empezar en la tele y seguir en el celular.
- **Subtítulos**: `.srt` y `.vtt` junto al video (`Pelicula.es.srt`), también los `.srt` viejos en latin1.
- **Música**: lee artista, álbum, número de pista, año y carátula de las etiquetas de cada canción.
- **Formatos**: mp4/webm se envían directo, con avance y retroceso; mkv/avi se convierten al vuelo
  con ffmpeg (si el video ya es H.264 solo se reempaqueta, casi sin gastar CPU).
- **Privacidad**: el navegador nunca ve las rutas del disco. Opcionalmente, una contraseña protege todo.

## Cómo está hecho

```
 SSD / carpetas         Servidor (Node.js, sin dependencias npm)              Navegador
 ──────────────         ─────────────────────────────────────────            ─────────
 Películas/ ─┐          library.js    escanea (estructura de Jellyfin)        index.html
 Series/    ─┼─ escaneo ─▶ meta.js    etiquetas, carátulas, subtítulos,  ──▶  app.js
 Música/    ─┘             progreso   (guardado en data/)                     style.css
                        transcode.js  ffmpeg: conversión y miniaturas
                        server.js     API + streaming con Range
```

Todo lo que el programa guarda (bibliotecas, miniaturas, etiquetas leídas, minuto donde quedaste)
va en la carpeta `data/`. Tus archivos nunca se modifican.

## Instalar en Windows

1. Instala Node.js (versión LTS) desde https://nodejs.org.
2. Recomendado, para mkv/avi y miniaturas: en PowerShell, `winget install Gyan.FFmpeg`.
3. Descarga este repositorio y, en esa carpeta, abre PowerShell y ejecuta `npm start`.
4. La primera vez Windows preguntará por el Firewall: permite el acceso en **redes privadas**
   para poder entrar desde el celular o la tele.
5. Abre `http://localhost:8080`, entra a ⚙ *Bibliotecas* y agrega tus carpetas.

Desde otro dispositivo de la misma red usa la IP de la computadora, por ejemplo `http://192.168.1.50:8080`.

## En el celular, la tablet o el iPhone

Abre la dirección del servidor en el navegador y elige **Añadir a pantalla de inicio**
(Safari en iPhone, Chrome en Android). Queda como un ícono más, a pantalla completa.

## Opciones

Copia `config.example.json` a `config.json` si quieres cambiar algo:

| Campo      | Qué es                                                     |
|------------|------------------------------------------------------------|
| `port`     | Puerto (por defecto 8080)                                  |
| `password` | Si no está vacío, el navegador pedirá esta contraseña      |
| `dataDir`  | Dónde guardar los datos del programa (por defecto `data/`) |

También sirven las variables de entorno `PORT`, `PASSWORD` y `DATA_DIR`.

Para Siri y Alexa: `voiceToken`, `voicePort` y `publicUrl` (o `VOICE_TOKEN`, `VOICE_PORT`, `PUBLIC_URL`).

## Desde fuera de casa, Siri y Alexa

- [Acceso externo con Tailscale](docs/acceso-externo.md): HTTPS privado para tus equipos y
  solo la voz pública, con token.
- [Atajos de Siri](siri/README.md) para iPhone, iPad y Mac.
- [Skill de Alexa](alexa/README.md) propia, privada y gratis.
- En cualquier reproductor, el botón **📡** le pone nombre ("Sala") para recibir órdenes de voz.

## Pruebas

```bash
npm test
```

## Próximos pasos posibles

- App para Android y Fire TV.
- Subtítulos que vienen dentro del mkv, y elegir pista de audio.
- Usuarios separados (cada uno con su "Continuar viendo").
