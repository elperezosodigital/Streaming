# Siri: Atajos para TicoVibes (iPhone, iPad y Mac)

Los Atajos le hablan a la API de voz de TicoVibes por `https://ticovibes.hernanshic.com`
(Cloudflare), así que funcionan desde cualquier lado sin Tailscale.

Antes: termina la parte 1 de la guía de [acceso externo](../docs/acceso-externo.md) y ten a mano
tu `voiceToken` (está en `config.json` de la PC).

En la tele o el navegador donde quieres ver, abre TicoVibes y toca **📡** para darle
un nombre (por ejemplo "Sala"). Así aparece como reproductor para Siri y Alexa.

Los Atajos se crean en la app **Atajos**. En el Mac es la misma app y se sincronizan por iCloud,
así que basta hacerlos una vez. El nombre del atajo es la frase que le dices a Siri.

---

## Atajo 1: "Pon en TicoVibes" (manda a la tele)

> "Oye Siri, pon en TicoVibes" → "¿Qué quieres ver?" → "Lost temporada 2 capítulo 3 en la sala"
> (también sirve con música: "Contramarea en la sala")

1. **Solicitar entrada** (Ask for Input): tipo *Texto*, pregunta `¿Qué quieres ver?`
2. **Diccionario** (Dictionary), con dos claves de texto:
   - `q` → la variable *Entrada proporcionada*
3. **Obtener contenido de URL** (Get Contents of URL):
   - URL: `https://ticovibes.hernanshic.com/api/voice/play`
   - Método: **POST**
   - Encabezados: `Authorization` = `Bearer TU-TOKEN`
   - Cuerpo de la solicitud: **JSON** → elige el *Diccionario* del paso 2
     (o agrega el campo `q` con *Entrada proporcionada* directamente).
4. **Obtener valor del diccionario** (Get Dictionary Value): clave `speech`.
5. **Mostrar resultado** (Show Result) o **Hablar texto** (Speak Text): *Valor del diccionario*.

Si dices "…en la sala" al final, va al reproductor llamado "Sala". Si no dices dónde,
va al último que se conectó. Para fijarlo siempre a uno, agrega en el paso 2 la clave
`device` = `Sala`.

Si pides una serie sin capítulo ("pon Lost"), sigue donde ibas.

## Atajo 2: "Ver aquí en TicoVibes" (en el mismo iPhone o Mac)

1. **Solicitar entrada**: `¿Qué quieres ver?`
2. **Obtener contenido de URL**: igual que arriba, pero el JSON lleva
   `q` = *Entrada proporcionada* y `device` = `none`.
3. **Obtener valor del diccionario**: clave `url`.
4. **Abrir URL** (Open URLs): *Valor del diccionario*.

Se abre en el reproductor del iPhone o del Mac (sirve AirPlay). El enlace vence en 6 horas.

- **Música**: funciona desde cualquier lado.
- **Películas y series**: el enlace es de la dirección privada (Tailscale), así que fuera de casa
  necesitas Tailscale encendido en el iPhone.

## Atajo 3: "Pausa TicoVibes" / "Sigue TicoVibes" / "Siguiente en TicoVibes"

1. **Obtener contenido de URL**:
   - URL: `https://ticovibes.hernanshic.com/api/voice/control`
   - Método **POST**, encabezado `Authorization` = `Bearer TU-TOKEN`
   - JSON: `action` = `pause` (o `resume`, `next`, `previous`, `stop`).
     Opcional: `device` = `Sala`.

Haz un atajo por acción con el nombre que quieras decir.

---

## Referencia de la API

| Ruta                         | Cuerpo / parámetros                     | Respuesta                                 |
|------------------------------|-----------------------------------------|-------------------------------------------|
| `GET /api/voice/search?q=`   | `q`, opcional `kind=video\|audio`       | `results[]` con `id`, `title`, `showName`… |
| `POST /api/voice/play`       | `q` o `id`, opcional `device` (`none` = no mandar a ningún lado) | `title`, `device`, `url` (firmado), `speech` |
| `POST /api/voice/control`    | `action`, opcional `device`             | `device`, `speech`                        |
| `GET /api/voice/devices`     |                                         | `devices[]`                               |
| `GET /api/voice/link/:id`    |                                         | `url` firmado por 6 horas                 |

Todas llevan `Authorization: Bearer TU-TOKEN`.
