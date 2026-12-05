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
