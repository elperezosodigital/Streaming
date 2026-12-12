# Skill de Alexa "Tico Vibes"

Una skill propia, privada (solo para tu cuenta), que corre gratis en Amazon como
**Alexa-hosted** y le habla a tu servidor por `https://ticovibes.hernanshic.com` (Cloudflare).

> "Alexa, pídele a Tico Vibes que ponga Contramarea"
> "Alexa, abre Tico Vibes" → "Pon Lost temporada dos capítulo tres en la sala"
> "Alexa, pausa" / "Alexa, siguiente" (mientras suena música de TicoVibes en ese Echo)
> "Alexa, dile a Tico Vibes que pause la sala"

Qué pasa con cada pedido:

- **Música**: suena en el mismo Echo, con pausa, seguir, siguiente y anterior. Un artista suena completo
  en aleatorio; un álbum, en orden; una canción sigue con la próxima de su álbum. Si dices "…en la sala", va a ese reproductor.
  Alexa solo reproduce MP3/AAC: los FLAC, OGG o Atmos se mandan como copia AAC estéreo (necesita ffmpeg).
- **Películas y series**: van al reproductor de TicoVibes abierto (Fire TV, navegador con 📡).
  "…en la sala" elige cuál. El video nunca sale por internet, así que no se abre en el Echo Show.

## Requisitos

- Parte 1 de la guía de [acceso externo](../docs/acceso-externo.md) terminada (Cloudflare) y `voiceToken` puesto.
- Una cuenta de desarrollador de Amazon, gratis, **con el mismo correo de tus Echo**:
  https://developer.amazon.com/alexa/console/ask

## Crear la skill (unos 15 minutos)

1. En la consola de Alexa: **Create Skill**.
   - Nombre: `Tico Vibes`. Idioma: **Spanish (US)** (o el que tengan tus Echo: Alexa app →
     Dispositivos → tu Echo → Idioma).
   - Tipo: **Other** → **Custom**. Hosting: **Alexa-hosted (Node.js)**. Plantilla: **Start from Scratch**.
2. **Build → Interaction Model → JSON Editor**: borra todo, pega
   `modelos/es-US.json` (o `es-MX.json`, `es-ES.json` según el idioma) y toca **Save** y **Build skill**.
3. **Build → Interfaces**: activa **Audio Player** y guarda (para la música).
4. **Code**:
   - Reemplaza `index.js` por el de `lambda/index.js` de este repositorio.
   - Crea un archivo `config.js` (copia de `lambda/config.example.js`) con
     `https://ticovibes.hernanshic.com` y tu token.
   - No hace falta `package.json` ni librerías. Toca **Deploy**.
5. **Test**: cambia "Off" a **Development** y escribe `abre tico vibes`, luego `pon shrek`.
6. Listo: en modo desarrollo la skill ya funciona en todos los Echo de tu cuenta.
   **No la publiques**; así nadie más la puede usar.

Opcional y más seguro: copia el **Skill ID** (amzn1.ask.skill…) y ponlo en `skillId` de `config.js`.

## Otras personas (familia) y su propio perfil

- **Usar la skill en el Echo de otra persona:** consola de Alexa → **Distribution** → llena la ficha básica →
  **Availability → Beta Test** → agrega el correo de su cuenta de Amazon. Le llega una invitación para activarla.
  Hasta 500 personas; el beta dura 90 días y se renueva.
- **Que cada Echo use su perfil:** la persona entra a TicoVibes → **Perfil → Alexa → Vincular Alexa** y le dice
  a su Echo: "Alexa, pídele a tico vibes vincular el código 1234". El código sirve 10 minutos y una vez.
  Desde ahí "pon Lost" sigue donde va esa persona. Un Echo sin vincular usa el perfil de `voiceUser`.
  Los vínculos se guardan en `data/alexa.json`.

## Si algo no funciona

- "No pude hablar con TicoVibes": la PC está apagada, TicoVibes no corre, o el túnel está caído
  (`Get-ScheduledTask 'TicoVibes Cloudflare'` en la PC; en Cloudflare el túnel debe verse Healthy).
- "Token inválido": el token de `config.js` no coincide con `voiceToken` del servidor.
- Alexa no entiende un título raro: mira **Perfil → Alexa → Lo que oyó Alexa** (solo administrador) para ver
  qué escribió Alexa y qué hizo TicoVibes. Casi siempre se arregla bajando el modelo con tu biblioteca (abajo).

## Skill alojada en tu propio servidor (desde diciembre de 2026)

Amazon apagó las skills **Alexa-hosted** (hay que migrarlas antes de marzo de 2027). Ahora la skill corre dentro
de TicoVibes: `POST https://ticovibes.hernanshic.com/alexa`. Al actualizar TicoVibes se actualiza la skill;
ya no hay que pegar `index.js` en la consola.

- Consola de Alexa → **Build → Endpoint** → **HTTPS** → Default Region:
  `https://ticovibes.hernanshic.com/alexa` y en el tipo de certificado
  **"My development endpoint has a certificate from a trusted certificate authority"** → **Save Endpoints**.
- Amazon firma cada pedido y TicoVibes revisa la firma, la hora y el id de la skill (`alexaSkillId` en
  `config.json`; por defecto, la skill "Tico Vibes").
- Para volver atrás (si algo falla): Endpoint → **AWS Lambda ARN** con el ARN que traía.
- El modelo (frases) se sigue pegando en **Build → Interaction Model → JSON Editor** cuando cambie.

## Que Alexa entienda mejor tu música

1. Entra a TicoVibes en casa como administrador → **Perfil → Alexa** → elige el idioma de tus Echo y toca
   **Bajar modelo de Alexa**. Trae los artistas, álbumes y canciones de tu biblioteca.
2. Consola de Alexa → **Build → Interaction Model → JSON Editor**: borra todo, pega ese archivo, **Save** y **Build skill**.
3. Repítelo cuando agregues mucha música nueva.

Aunque no lo hagas, TicoVibes ya tolera los errores típicos de Alexa ("bad boni" → Bad Bunny, "dualipa" → Dua Lipa).

Frases que funcionan bien (con "Alexa, pídele a tico vibes…" o dentro de la skill):

- "…música de Malpaís" (todas sus canciones, en aleatorio; "…en orden" para el orden de los álbumes)
- "…el álbum Uno" / "…el disco Uno de Malpaís" (el álbum completo, en orden)
- "…la canción Contramarea" / "…Contramarea de Malpaís" (esa canción y sigue con su álbum)
- Mientras suena en el Echo: "Alexa, siguiente", "Alexa, anterior", "Alexa, pausa", "Alexa, continúa",
  "Alexa, pídele a tico vibes qué canción es esta".
- Las órdenes sueltas ("Alexa, siguiente") solo llegan a TicoVibes si la música de TicoVibes está sonando
  (o en pausa) en ese Echo. Para la tele o el navegador di "Alexa, dile a tico vibes siguiente en la sala".
