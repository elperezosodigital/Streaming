# Inteligencia artificial en TicoVibes

Todo esto funciona **sin instalar nada**: cuando no hay un modelo de IA, TicoVibes usa un método propio más
sencillo. Lo pesado va de noche, como trabajo de fondo (uno a la vez y nunca mientras alguien ve video), porque
el server es un mini PC sin tarjeta gráfica. Se configura en la web: **⚙ Bibliotecas → Inteligencia artificial**.

| Qué | Dónde se ve | Sin instalar nada | Con IA (opcional) |
|---|---|---|---|
| Buscar por frase de diálogo y saltar a la escena | Web, iPhone, Android, Fire TV | Índice del texto de todos los subtítulos (sueltos, internos y generados) | — |
| Buscar por significado («la del robot que se enamora») y «Más como esto» | Web, iPhone, Android, Fire TV | Palabras, raíces y sinónimos en español e inglés (TF-IDF) | Embeddings (Ollama + `nomic-embed-text`) |
| Subtítulos generados cuando no hay | Todas (pista «Generados (IA)») | — | Whisper (whisper.cpp), de noche |
| Ajustar subtítulos desfasados | Reproductor (web, iPhone, Android, Fire TV) y reportes | Escucha la voz con ffmpeg y corre los subtítulos | — |
| Lo que pasó antes | Episodios (todas) | Sinopsis de TMDB de los 2-3 episodios anteriores | — |
| Reparto al pausar | Reproductor (todas) | Créditos de TMDB con foto (los del episodio incluyen invitados) | — |
| Canciones parecidas, radio de una canción y camino entre dos | Web, iPhone, Android, Fire TV | «Huella» de sonido del análisis de la música (bandas, brillo, golpes, BPM, tono) | AudioMuse-AI al lado |
| Playlists por descripción, con el porqué de cada canción | Web, iPhone, Android, Fire TV | Géneros, ánimo, actividad, BPM, energía y década | Modelo de lenguaje (Ollama u OpenAI) |

## Instalar (opcional)

- **Whisper** (subtítulos generados): `scripts\windows\instalar-whisper.ps1` (es el mismo de «Identificar por audio»).
  Se generan solo para videos que no tienen subtítulos ni en el idioma preferido ni en el que se habla (Whisper
  escribe lo que se dice, no traduce). Van en pedazos de 10 minutos entre la 1 y las 6 a. m. (se cambia en la
  pantalla); si alguien empieza a ver algo, paran y siguen después desde ahí. El administrador también puede
  pedirlos para un video desde el reproductor («Generar subtítulos con IA»). Quedan en `data\subs-ia\`.
- **Ollama** (buscar por significado y, si se quiere, playlists por descripción): `scripts\windows\instalar-ollama.ps1`.
  Después, en la pantalla: Dirección `http://127.0.0.1:11434`, Modelo `nomic-embed-text` → Guardar → Probar.
  Para playlists con modelo de lenguaje: `TICOVIBES_OLLAMA_CHAT=1` antes de correr el script (baja `llama3.2:3b`,
  unos 2 GB; en el mini PC tarda entre medio minuto y un par de minutos por playlist). También sirve un servicio
  en la nube compatible con OpenAI (dirección, clave y modelo); la clave queda en `data\ia.json` y nunca sale.
- **AudioMuse-AI** (opcional, para canciones parecidas): se instala aparte con Docker siguiendo
  <https://github.com/NeptuneHub/AudioMuse-AI> y se pone su dirección en la pantalla. TicoVibes le pregunta por
  `/api/search_tracks`, `/api/similar_tracks` y `/api/find_path` y empareja por título y artista; si no contesta,
  usa su propia huella de sonido. Sin AudioMuse-AI todo funciona igual.

## Cómo funciona por dentro

- `src/ia.js`: proveedor de IA (embeddings y chat; OpenAI u Ollama). Para pruebas: `IA_EMBED_URL`, `IA_CHAT_URL`,
  `AUDIOMUSE_URL` y compañía.
- `src/frases.js`: índice de frases (`data\frases\`), se pone al día después de cada escaneo y cada 20 minutos.
- `src/significado.js`: TF-IDF con sinónimos y, con IA, vectores en `data\significado.json` (turno de fondo
  «significado»). Las palabras clave de TMDB se piden una vez por título.
- `src/subgen.js`: subtítulos con Whisper (turno de fondo «subtitulos-ia»).
- `src/sincronizar.js`: energía de la banda de voz cada 20 ms (`data\voz\`), y busca el corrimiento (±2 min) y la
  velocidad (23,976/24/25) donde más líneas caen sobre voz. Se guarda en `data\subs-ajustes.json` y se aplica al
  servir el subtítulo; el archivo original no se toca. «Deshacer» lo borra.
- `src/antes.js`, `src/reparto.js` (`data\reparto.json`), `src/sonido.js`, `src/describir.js`.
- La huella de sonido sale del análisis de la música (`src/audio-dsp.js`): las canciones analizadas antes de esta
  versión se vuelven a analizar una vez, de fondo.

## Rutas

- `GET /api/frases?q=` · `GET /api/significado?q=` · `GET /api/parecidos/:id` · `GET /api/antes/:id` · `GET /api/reparto/:id`
- `POST|GET|DELETE /api/subs/:id/:n/ajustar` · `POST /api/admin/reportes/:id/ajustar`
- `GET /api/sonido/parecidas/:id` · `GET /api/sonido/radio/:id` · `GET /api/sonido/camino?de=&a=&n=` · `POST /api/me/playlist-ia`
  (estas cuatro también por el puerto público: son de música)
- `GET /api/ia` (qué hay) · `GET|PUT /api/admin/ia` · `POST /api/admin/ia/probar` · `POST|DELETE /api/admin/subs-ia/:id`
