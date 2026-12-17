# Importar playlists de otros servicios

En **Música → Playlists → Importar playlist** (web, iPhone y Android) se pega el enlace de una playlist pública de:

Spotify · Apple Music · YouTube Music · Amazon Music · TIDAL · Deezer · SoundCloud · Pandora · Qobuz · Audiomack

TicoVibes lee la lista de canciones, busca cada una en la biblioteca y arma una playlist tuya con las que ya están.
Las que faltan van a **Pedidos** (y de ahí a TicoVibes Listas). Cuando una canción que faltaba llega a la biblioteca,
entra sola a la playlist después del siguiente escaneo.

## Qué tan bien lee cada servicio

| Servicio | Cómo se lee |
|---|---|
| Spotify | Reproductor público «embed» (igual que el Top 100). Hasta ~100 canciones por playlist. |
| Deezer | API pública de Deezer, sin llave. Playlists completas. |
| Apple Music | Apple Music API con la llave de Media Services (la del Top 100). Sin llave, la página pública. |
| YouTube / YouTube Music | Página pública de la playlist (las primeras ~100). |
| Amazon Music, TIDAL, SoundCloud, Pandora, Qobuz, Audiomack | Datos que trae la página pública. Algunos arman la página solo en el navegador: si dice que no pudo leerla, usar el plan B. |

## Plan B: pegar la lista

Si un enlace no funciona, exporta la playlist gratis en **tunemymusic.com** o **soundiiz.com** (o Exportify para
Spotify) como texto o CSV y pégala en el cuadro de abajo. También sirve escribir una canción por línea:
`Artista - Canción`.
