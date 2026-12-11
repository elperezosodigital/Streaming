# Identificar por audio

El botón **🔎 Identificar y pedir** puede escuchar:

| Qué | Dónde | Cómo | Qué tan confiable |
|---|---|---|---|
| Canción | iPhone/iPad | ShazamKit (viene en iOS) | Muy confiable |
| Canción | Android (celular y tablet) | ShazamKit para Android | Muy confiable |
| Película o serie por la canción que suena | iPhone y Android | Si Shazam dice que la canción es de una banda sonora, TicoVibes propone esa película o serie | Buena, cuando suena música |
| Película o serie por el diálogo | iPhone y Android | El teléfono graba 12 s, el server lo pasa a texto con Whisper y busca la frase en Wikiquote | **Baja**: solo con frases famosas y dichas con claridad |

El Fire TV y la página web no escuchan (no tienen micrófono a mano). La búsqueda escrita funciona en todos.

## 1. iPhone: activar ShazamKit (una vez)

1. Entra a [developer.apple.com → Identifiers](https://developer.apple.com/account/resources/identifiers/list).
2. Abre el identificador de la app: `com.elperezosodigital.ticovibes.app`.
3. Pestaña **App Services** → marca **ShazamKit** → **Save**.
4. Vuelve a sacar la app en TestFlight. La primera vez que toques «Escuchar», iOS pide permiso para el micrófono.

## 2. Android: llave y archivo de ShazamKit (una vez)

ShazamKit para Android necesita dos cosas de tu cuenta de Apple:

**a) La llave (para el server).**

1. En [developer.apple.com → Identifiers](https://developer.apple.com/account/resources/identifiers/list), toca **+** → **Media IDs** → descripción «TicoVibes Shazam», marca **ShazamKit** → registra.
2. En [Keys](https://developer.apple.com/account/resources/authkeys/list), toca **+**, nombre «TicoVibes Shazam», marca **Media Services (MusicKit, ShazamKit)** → **Configure** → elige el Media ID de arriba → guarda y **descarga el .p8** (solo se puede bajar una vez).
3. Anota el **Key ID** (10 caracteres, junto a la llave) y tu **Team ID** (arriba a la derecha en Membership).
4. En TicoVibes (web, como administrador): **⚙ Bibliotecas → Identificar por audio** → pega Key ID, Team ID y el contenido del .p8 → **Guardar**. La llave se queda en el server; las apps solo reciben un permiso que vence en 12 horas.

**b) El archivo de ShazamKit (para compilar la app).**
Apple lo entrega como `shazamkit-android-release.aar` y no permite subirlo al repo (que es público).

1. Bájalo de [developer.apple.com/shazamkit/android](https://developer.apple.com/shazamkit/android/).
2. Súbelo a tu Google Drive (carpeta TicoVibes), compártelo como «Cualquier persona con el link» y arma el link directo:
   `https://drive.google.com/uc?export=download&id=<ID del archivo>`.
3. En GitHub: repo → **Settings → Secrets and variables → Actions → New repository secret**, nombre `SHAZAMKIT_AAR_URL`, valor = ese link.
4. La próxima compilación de la app de Android ya trae «Escuchar canción». Sin el secreto, la app sale igual, pero sin ese botón.

## 3. Server: Whisper para los diálogos (una vez)

Whisper corre en el server (el audio no sale de la casa). En el Lenovo sin tarjeta gráfica, 12 s de diálogo tardan unos 10 a 30 s con el modelo `small`.

En el server, abre PowerShell **como administrador** y pega:

```powershell
irm https://raw.githubusercontent.com/elperezosodigital/Streaming/main/scripts/windows/instalar-whisper.ps1 | iex
```

El script (`scripts/windows/instalar-whisper.ps1`) baja `whisper-bin-x64.zip` de la última versión oficial de [whisper.cpp](https://github.com/ggml-org/whisper.cpp/releases) a `C:\TicoVibes\data\bin\whisper\` y el modelo `ggml-small.bin` (unos 466 MB) de [Hugging Face](https://huggingface.co/ggerganov/whisper.cpp/tree/main) a `C:\TicoVibes\data\models\`, revisando la huella SHA256 de cada uno. Si falta el runtime de Visual C++, lo instala. Al final hace una prueba: Windows dice una frase y Whisper la escribe. Se puede volver a correr: lo que ya está bien no se vuelve a bajar. Para el modelo `base` (142 MB, más rápido y acierta menos), antes de pegar el comando: `$env:TICOVIBES_WHISPER_MODELO='base'`.

En **⚙ Bibliotecas → Identificar por audio** debe decir «Whisper listo». No hace falta reiniciar: las apps ven el botón en un minuto.

También se pueden indicar otras rutas con las variables `WHISPER_PATH` y `WHISPER_MODEL`.

## Cómo funciona por dentro

- `GET /api/identify/capabilities` → `{ dialogue, shazamAndroid }`: qué botones mostrar.
- `GET /api/identify/shazam-token` → permiso JWT (ES256) firmado con la llave de Apple (`src/shazam.js`).
- `POST /api/identify/audio?type=pelicula|serie|video` (cuerpo = audio, máx. 4 MB) → `{ text, results, note }` (`src/dialogo.js`): ffmpeg → WAV 16 kHz → whisper-cli → búsqueda en es/en.wikiquote.org → TMDB. Uno a la vez.
- `GET /api/identify?type=cancion` también trae `related`: películas o series cuya banda sonora contiene la canción (`src/identify.js`).
