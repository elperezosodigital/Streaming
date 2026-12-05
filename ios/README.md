# TicoVibes para iPhone y iPad

App nativa (SwiftUI) para tu servidor TicoVibes. Es la misma app para:

- **iPhone** con iOS 18 o más nuevo (iPhone XS / XR en adelante).
- **iPad** con iPadOS 18 o más nuevo. Usa una barra lateral como Apple Music (Inicio, Películas, Series,
  Música y la Biblioteca: Artistas, Álbumes, Canciones, Dolby Atmos) y cuadrículas más anchas.
- **Mac con chip Apple (M1 en adelante)** y macOS 14 o más nuevo, como app "diseñada para iPad": se
  ve igual que en el iPad, en su propia ventana. En una Mac con Intel no funciona.

## Qué hace

- **Música en segundo plano**: sigue sonando con la pantalla apagada o en otra app. Se controla desde la
  pantalla de bloqueo, el Centro de control, los audífonos, el Apple Watch y CarPlay.
- **Widget "Reproduciendo"** para la pantalla de inicio (chico y mediano) y la de bloqueo, con anterior,
  pausa y siguiente. También hay un **botón para el Centro de control** ("Música TicoVibes").
- **Siri** (en español), sin configurar nada:
  - "Oye Siri, pon música en TicoVibes" (todo en aleatorio)
  - "Oye Siri, pon el álbum *Nombre* en TicoVibes" / "pon música de *Artista* en TicoVibes"
  - "Oye Siri, pausa TicoVibes", "siguiente canción en TicoVibes", "sigue con TicoVibes"
  - "Oye Siri, continuar viendo en TicoVibes", "ver *Película* en TicoVibes"
  - Todo aparece también en la app **Atajos**.
- **Películas y series** con "Continuar viendo" (se sincroniza con la web y la app de Android),
  temporadas, episodios y siguiente episodio.
- **Calidad**: Original (mp4/mov tal cual, incluso 4K HDR), 1080p, 720p o 480p. Una calidad para wifi
  y otra para datos móviles (en Perfil). Los MKV y las calidades bajas los convierte la PC mientras ves.
- Subtítulos, AirPlay al televisor e Imagen en imagen.
- Perfiles con PIN ("¿Quién está viendo?") y los 5 temas: cada usuario elige el suyo.

## Instalarla con Xcode (gratis)

Necesitas una Mac con **Xcode 16 o más nuevo** (gratis en la App Store) y tu Apple ID normal.

1. En la Mac, baja el código: en GitHub, botón verde **Code → Download ZIP** (rama
   `claude/project-thread-rjxebp` mientras no esté unida), y descomprímelo.
2. Abre `ios/TicoVibes.xcodeproj` con doble clic.
3. En Xcode: menú **Xcode → Settings → Accounts → +** y entra con tu Apple ID.
4. En la columna izquierda toca el proyecto **TicoVibes** (ícono azul). En **Build Settings** busca
   `BUNDLE_PREFIX` y cambia `cr.ticovibes` por algo tuyo, por ejemplo `com.hernan.ticovibes`
   (tiene que ser único en el mundo).
5. Pestaña **Signing & Capabilities**: en el destino **TicoVibes** elige tu equipo en **Team**
   ("Hernan (Personal Team)"). Haz lo mismo en el destino **TicoWidgetExtension**.
6. Conecta el iPhone con el cable, desbloquéalo y elígelo arriba en Xcode (al lado de "TicoVibes").
   La primera vez el iPhone pide activar el **Modo de desarrollador**
   (Configuración → Privacidad y seguridad → Modo de desarrollador) y reiniciar.
7. Toca el botón ▶︎ (Run). La primera vez, en el iPhone ve a
   **Configuración → General → VPN y gestión de dispositivos** y confía en tu Apple ID.
8. Abre TicoVibes, escribe la dirección del servidor (la IP de la PC, por ejemplo `192.168.1.10`, o
   la de Tailscale) y entra con tu usuario.

**En el iPad** es igual: conéctalo y elígelo arriba en vez del iPhone.

**En la Mac** (chip Apple): arriba, donde eliges el iPhone, escoge **Mi Mac (Diseñado para iPad)**
y toca ▶︎. La app queda en la carpeta Aplicaciones y se abre como cualquier otra. La música sigue
sonando con la ventana cerrada mientras la app esté abierta, y se controla con las teclas de música
del teclado y desde el Centro de control de la Mac.

Con la cuenta gratis la app **deja de abrir a los 7 días**: conecta el iPhone y vuelve a tocar ▶︎ en
Xcode (tus datos no se pierden). Con la cuenta de desarrollador de Apple (99 USD al año) dura un año y
se puede pasar a los demás por TestFlight.

**Si Xcode se queja de "App Groups"** con la cuenta gratis: en Signing & Capabilities borra el
cuadro **App Groups** de los dos destinos. Todo sigue funcionando; solo el widget dejaría de mostrar la
canción (los botones siguen sirviendo).

## TestFlight para tus usuarios (cuenta de desarrollador)

Con TestFlight cada persona instala la app desde la app **TestFlight** de Apple, sin cables ni Xcode,
en iPhone, iPad y Mac con chip Apple. Cada versión dura 90 días; subir una nueva la renueva.

### Una sola vez

1. **Elige tu prefijo** (va a ser parte del identificador de la app y no se puede cambiar después),
   por ejemplo `com.hernanguevara.ticovibes`. Abajo lo llamamos *PREFIJO*.
2. **Registra el identificador**: en [developer.apple.com/account](https://developer.apple.com/account) →
   Certificates, IDs & Profiles → **Identifiers** → **+** → App IDs → App.
   - Description: `TicoVibes`. Bundle ID: *Explicit*, `PREFIJO.app`.
   - En Capabilities marca **App Groups**. Guarda.
3. **Crea la app** en [App Store Connect](https://appstoreconnect.apple.com) → Apps → **+** → Nueva app:
   plataforma iOS, nombre `TicoVibes` (si ya está tomado en la tienda, usa por ejemplo `TicoVibes Casa`;
   no se publica), idioma Español, Bundle ID el que registraste, SKU `ticovibes`, acceso completo.
4. **Crea la clave para GitHub**: App Store Connect → Usuarios y acceso → **Integraciones** →
   Claves de API de App Store Connect → **+**. Nombre `GitHub`, acceso **Administrador** (hace falta
   para que GitHub firme la app). Descarga el archivo `.p8` (Apple lo deja bajar una sola vez) y anota
   el **ID de la clave** y el **ID del emisor** (arriba de la lista).
5. **Tu Team ID**: en developer.apple.com/account → Membership details (10 letras y números).
6. **Guárdalo en GitHub** (nunca lo pegues en un chat): en el repositorio → Settings →
   Secrets and variables → Actions.
   - Pestaña **Secrets** → New repository secret, uno por uno:
     `APPSTORE_KEY_ID` (ID de la clave), `APPSTORE_ISSUER_ID` (ID del emisor),
     `APPLE_TEAM_ID` (Team ID) y `APPSTORE_KEY` (abre el `.p8` con TextEdit y pega todo el texto,
     incluidas las líneas BEGIN y END).
   - Pestaña **Variables** → New repository variable: `BUNDLE_PREFIX` con tu *PREFIJO*.

### Cada vez que quieras mandar una versión

En GitHub → **Actions** → **Subir app iPhone a TestFlight** → **Run workflow**. En unos 15 minutos la
versión aparece en App Store Connect → TestFlight.

(Sin GitHub también se puede: en Xcode pon tu *PREFIJO* en `BUNDLE_PREFIX`, elige "Any iOS Device",
menú **Product → Archive** y luego **Distribute App → TestFlight & App Store**.)

### Invitar a la familia

- **Hasta 100 personas que sean parte de tu cuenta** (Usuarios y acceso): entran a TestFlight sin
  revisión de Apple. Sirve si les das un rol limitado como "Marketing".
- **Lo más simple para ~10 personas**: App Store Connect → TestFlight → **Pruebas externas** → **+** →
  grupo `Familia` → agrega la versión. La primera vez Apple la revisa (normalmente menos de un día);
  en "Información de la prueba" explica que es una app para ver tu propia biblioteca en tu servidor
  personal. Después agrega correos o activa el **enlace público** y mándalo por WhatsApp.
- Cada persona instala **TestFlight** de la App Store, abre la invitación y toca Instalar.

## Instalarla sin Mac (Sideloadly, desde Windows)

Cada vez que cambia el código, GitHub compila la app en una Mac en la nube y deja un archivo
`TicoVibes-sin-firmar.ipa` (pestaña **Actions → App iPhone → Artifacts**). Con
[Sideloadly](https://sideloadly.io) en la PC con Windows y tu Apple ID se instala por cable. También
dura 7 días con la cuenta gratis.

## Para el servidor

La app usa la misma API que la web y la app de Android, más `/hls/:id/:calidad/index.m3u8` (en
`src/hls.js`), que entrega en HLS lo que el iPhone no lee directo (MKV y calidades más bajas).
Necesita ffmpeg en la PC, igual que la conversión de la web.

## Código

- `TicoVibes/Core`: API, modelos y estado (usuario, tema, biblioteca, progreso).
- `TicoVibes/Player`: reproductor de música (segundo plano, pantalla de bloqueo) y de video.
- `TicoVibes/UI`: pantallas. `TicoVibes/Intents`: Siri y Atajos.
- `Shared`: temas, lo que se comparte con el widget y los botones del widget.
- `TicoWidget`: widget y control del Centro de control.
- El proyecto usa carpetas sincronizadas de Xcode 16: un archivo nuevo en estas carpetas entra solo.
