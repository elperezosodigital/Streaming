# Skill de Alexa "Tico Vibes"

Una skill propia, privada (solo para tu cuenta), que corre gratis en Amazon como
**Alexa-hosted** y le habla a tu servidor por la dirección pública de voz.

> "Alexa, pídele a Tico Vibes que ponga Shrek"
> "Alexa, abre Tico Vibes" → "Pon Lost temporada dos capítulo tres en la sala"
> "Alexa, dile a Tico Vibes que pause la sala" / "…que ponga el siguiente"

Qué pasa con cada pedido:

- Si hay un reproductor de TicoVibes abierto (tele, Fire TV, navegador con 📡), la orden va ahí.
  "…en la sala" elige cuál.
- Si no hay ninguno y le hablas a un **Echo Show**, el video se abre en la pantalla del Echo.
  Amazon limita ese reproductor a 720p y MP4/H.264; los mkv se convierten al vuelo si hay ffmpeg.
- En un Echo sin pantalla te avisa que abras TicoVibes en algún lado.

## Requisitos

- Guía de [acceso externo](../docs/acceso-externo.md) terminada: Funnel encendido y `voiceToken` puesto.
- Una cuenta de desarrollador de Amazon, gratis, **con el mismo correo de tus Echo**:
  https://developer.amazon.com/alexa/console/ask

## Crear la skill (unos 15 minutos)

1. En la consola de Alexa: **Create Skill**.
   - Nombre: `Tico Vibes`. Idioma: **Spanish (US)** (o el que tengan tus Echo: Alexa app →
     Dispositivos → tu Echo → Idioma).
   - Tipo: **Other** → **Custom**. Hosting: **Alexa-hosted (Node.js)**. Plantilla: **Start from Scratch**.
2. **Build → Interaction Model → JSON Editor**: borra todo, pega
   `modelos/es-US.json` (o `es-MX.json`, `es-ES.json` según el idioma) y toca **Save** y **Build skill**.
3. **Build → Interfaces**: activa **Video App** y guarda (para el Echo Show).
4. **Code**:
   - Reemplaza `index.js` por el de `lambda/index.js` de este repositorio.
   - Crea un archivo `config.js` (copia de `lambda/config.example.js`) con tu dirección
     (`https://mi-pc.tu-red.ts.net:8443`) y tu token.
   - No hace falta `package.json` ni librerías. Toca **Deploy**.
5. **Test**: cambia "Off" a **Development** y escribe `abre tico vibes`, luego `pon shrek`.
6. Listo: en modo desarrollo la skill ya funciona en todos los Echo de tu cuenta.
   **No la publiques**; así nadie más la puede usar.

Opcional y más seguro: copia el **Skill ID** (amzn1.ask.skill…) y ponlo en `skillId` de `config.js`.

## Si algo no funciona

- "No pude hablar con TicoVibes": la PC está apagada, TicoVibes no corre, o Funnel está apagado
  (`tailscale funnel status`).
- "Token inválido": el token de `config.js` no coincide con `voiceToken` del servidor.
- Alexa no entiende un título raro: di "pon la película …" o pídelo por partes. Si un nombre
  falla mucho, avísame y agrego sinónimos.

## Música (más adelante)

Cuando haya música, la skill puede usar el reproductor de audio de Alexa para que suene en
cualquier Echo ("pon música de Malpaís"). Hoy la skill está pensada para películas y series.
