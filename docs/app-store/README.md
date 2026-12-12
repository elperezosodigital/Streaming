# TicoVibes en la App Store

Todo lo que se copia y pega en App Store Connect (<https://appstoreconnect.apple.com>) para publicar la app de iPhone y iPad.

## 1. Direcciones (App Information)

| Campo | Valor |
|---|---|
| Política de privacidad (Privacy Policy URL) | https://github.com/elperezosodigital/Streaming/blob/main/docs/app-store/privacidad.md |
| Soporte (Support URL) | https://github.com/elperezosodigital/Streaming/blob/main/docs/app-store/soporte.md |
| Categoría principal | Entretenimiento (Entertainment) |
| Categoría secundaria | Música (Music) |
| Derechos de contenido (Content Rights) | "No, it does not contain, show, or access third-party content". La app no trae contenido: reproduce lo que el usuario tiene en su propio servidor. |
| Idioma principal | Español (México) |

## 2. Ficha de la tienda (versión 1.0)

**Nombre** (máx. 30): `TicoVibes`

**Subtítulo** (máx. 30): `Tu biblioteca, en todo lado`

**Texto promocional** (máx. 170):
> Tus películas, series y música, desde tu propia computadora a tu iPhone, iPad y Mac. Sin suscripciones y con cinco temas inspirados en Costa Rica.

**Descripción**:
> TicoVibes reproduce tu biblioteca personal de películas, series y música desde el servidor TicoVibes que instalas en tu computadora. Tú pones el contenido; la app lo lleva contigo.
>
> PELÍCULAS Y SERIES
> • Carátulas, resúmenes y temporadas ordenadas automáticamente.
> • Sigue donde quedaste, también en otro aparato.
> • Elige la calidad: original, 1080p, 720p o 480p, para ahorrar datos.
> • Descarga para ver sin conexión.
>
> MÚSICA
> • Tu música organizada por artistas, álbumes y canciones.
> • Arma tu propia biblioteca con "Agregar a mi biblioteca".
> • Calidad sin pérdida (FLAC) y Dolby Atmos cuando tus archivos lo tienen.
> • Pantalla de bloqueo, AirPlay y Siri en español.
>
> PARA TODA LA FAMILIA
> • Un perfil para cada persona, con su PIN, su progreso y su tema.
> • Explorar te muestra lo nuevo y lo que escuchan los demás en la casa.
> • Cinco temas inspirados en Costa Rica: Rueda de carreta, Volcán, Guaria morada, Yigüirro y Ola del Pacífico.
>
> IMPORTANTE: TicoVibes no incluye películas, series ni música. Necesitas un servidor TicoVibes con tu propia biblioteca.

**Palabras clave** (máx. 100, sin espacios después de las comas):
`peliculas,series,musica,servidor,biblioteca,streaming,flac,atmos,costa rica,media,reproductor,video`

**Copyright**: `2026 El Perezoso Digital`

## 3. Clasificación por edad (Age Rating)

Responder "None / No" a todo: la app no trae contenido propio, no tiene navegador web abierto, ni chat, ni compras, ni publicidad. Si Apple pide más, subir a 13+.

## 4. Privacidad de la app (App Privacy)

"Data Not Collected". El desarrollador no recoge datos: la app solo habla con el servidor que el usuario escribe, que no es de El Perezoso Digital. La app ya trae su manifiesto de privacidad (`PrivacyInfo.xcprivacy`).

## 5. Cifrado (Export Compliance)

Ya está resuelto en la app (`ITSAppUsesNonExemptEncryption = NO`): solo usa el HTTPS de Apple. App Store Connect no lo vuelve a preguntar.

## 6. Notas para el revisor (App Review Information)

**Sign-in required**: sí. Usuario y PIN del server demo (ver sección 7).

**Notes**:
> TicoVibes is a client for a self-hosted media server (similar to Plex or Jellyfin). The app contains no media of its own; users play the movies, shows and music they store on their own TicoVibes server.
>
> To review:
> 1. Open the app and enter the server address: DEMO_SERVER_ADDRESS
> 2. Pick the profile "Revisor" and enter PIN: DEMO_PIN
> 3. Movies, Shows and Music use public-domain and Creative Commons content uploaded only for this review.
>
> NSAllowsArbitraryLoads is enabled because users connect to their own server on the home network by IP address (for example http://192.168.1.10:8080), where TLS certificates are not available.
> Local network access is used only to reach the user's server at home.

**Contacto**: nombre, teléfono y correo de Hernan (se llenan a mano en App Store Connect; no quedan públicos).

## 7. Server demo para el revisor

Una copia de TicoVibes aparte, en server-ticovibes, con contenido libre de derechos (créditos en `C:\TicoVibes-demo\CREDITOS.txt`). Tu biblioteca no se toca. La radio y la TV en vivo están apagadas ahí (`radio: false`, `tv: false`), así que la app no muestra la pestaña Radio ni «En vivo».

1. En server-ticovibes, PowerShell como administrador:
   ```
   irm https://raw.githubusercontent.com/elperezosodigital/Streaming/main/scripts/windows/instalar-demo.ps1 | iex
   ```
   Baja unos 2,5 GB y deja la tarea "TicoVibes Demo" en el puerto 8090.
2. En el mismo server abre `http://127.0.0.1:8090`, crea el administrador del demo (con un PIN de 6 números o más, distinto al tuyo) y luego, en Usuarios, el usuario **Revisor** con un PIN de 4 dígitos.
3. En Cloudflare → Zero Trust → Networks → Tunnels → túnel **ticovibes** → Public Hostname → Add: subdominio `demo-ticovibes`, tu dominio, servicio `http://127.0.0.1:8090`.
4. Probar desde el iPhone con datos móviles: escribir `demo-ticovibes.<tu dominio>` en la app, entrar como Revisor y abrir una película.
5. Poner esa dirección y el PIN de Revisor en las notas de la sección 6.

Debe quedar encendido hasta que Apple apruebe, y también en cada actualización que se mande a revisión.

## 8. Capturas de pantalla

- iPhone 6,9" (1320 × 2868): de 3 a 10 capturas.
- iPad 13" (2064 × 2752): de 3 a 10 capturas, porque la app también corre en iPad.

Deben mostrar contenido libre de derechos (el del server demo), nunca carátulas de películas comerciales.

## 9. Mandar a revisión

1. Correr "Subir app iPhone a TestFlight" en GitHub Actions (como siempre).
2. En App Store Connect → TicoVibes → la versión 1.0 → **Build**: elegir la versión que subió.
3. Llenar lo de las secciones 1 a 8 y tocar **Add for Review** → **Submit to App Review**.
4. Apple suele contestar en uno o dos días. Si rechaza, el motivo llega en Resolution Center.
