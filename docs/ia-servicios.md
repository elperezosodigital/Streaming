# Extras con IA (ideas 9 a 16)

Todo es opcional: TicoVibes funciona igual sin nada de esto. Cada función que no está lista queda apagada
y la web (⚙ Bibliotecas → **Extras con IA**) dice qué le falta.

| Función | Qué necesita | Dónde se ve |
|---|---|---|
| Traducir subtítulos al español | Proveedor de IA o clave de DeepL (Datos de internet) + ffmpeg | Pista «Español (traducido)» en web y apps |
| ¿Qué ha pasado hasta aquí? | Proveedor de IA y subtítulos | Al pausar un video y en la ficha de la serie |
| Capítulos automáticos | ffmpeg (con IA los capítulos tienen nombre) | Rayitas en la barra y lista de capítulos |
| Locutor entre canciones | Proveedor de IA + voz (Piper o API de voz) | Perfil → Locutor de radio (cada persona) |
| Asistente | Proveedor de IA | Botón 💬 Asistente (web) y el globito arriba (apps) |
| Quién aparece en pantalla | Servicio de caras compatible con CompreFace + clave de TMDB | Al pausar un video |
| Fotos familiares | Biblioteca de tipo «Fotos familiares» (búsqueda por texto y caras: immich-machine-learning) | Biblioteca → Fotos (web), TV → Fotos (apps) |
| Mejorar la imagen | ffmpeg (mejor con Real-ESRGAN) | Calidad «Mejorada con IA» al ver el video |
| Crear pósters y portadas que faltan | Servicio de imágenes compatible con OpenAI (por ejemplo gpt-image-1, con su clave; cada imagen se cobra) | ⚙ Bibliotecas → Extras con IA → Títulos sin imagen. Solo llena huecos: nunca cambia un póster que ya existe |

Video con IA no se genera: no hay una API estándar para eso y esta PC no tiene tarjeta gráfica.

Lo pesado (traducir, capítulos, caras, fotos y mejorar imagen) se hace **de noche** (23:00 a 6:00 por defecto,
se cambia en la misma página), de uno en uno, y se pausa si alguien está viendo un video. El botón
«Hacerlo ya» de cada trabajo no espera la noche.

## Instalar en el server (Windows)

PowerShell como administrador:

```
irm https://raw.githubusercontent.com/elperezosodigital/Streaming/main/scripts/windows/instalar-ia.ps1 | iex
```

Deja Ollama con `llama3.2:3b`, Piper con una voz en español (`data\bin\piper`, `data\models\piper`) y
Real-ESRGAN (`data\bin\realesrgan`). Después, en la web: proveedor `http://localhost:11434`, el modelo, y
voz «Piper en esta PC». Botón **Probar** en cada parte.

## Caras y fotos con Docker (opcional)

- **Caras**: CompreFace (`docker compose` del proyecto exadel-inc/CompreFace). En su web se crea un servicio
  de *reconocimiento* y se copia la clave de API. En TicoVibes: dirección (por ejemplo `http://localhost:8000`)
  y esa clave. TicoVibes le enseña las fotos del reparto de TMDB una sola vez por persona.
- **Fotos**: `ghcr.io/immich-app/immich-machine-learning` (puerto 3003). En TicoVibes: dirección
  `http://localhost:3003`. De noche revisa cada foto (búsqueda por lo que sale) y agrupa las caras.

Las claves se guardan en `data\ia-servicios.json` (nunca en el repo) y la web nunca las muestra.

## Para probar con servidores falsos

Variables de entorno: `IA_URL`, `IA_KEY`, `IA_MODEL`, `TTS_URL`, `TTS_KEY`, `CARAS_URL`, `CARAS_KEY`,
`FOTOS_ML_URL`, `DEEPL_API_URL`, `PIPER_PATH`, `PIPER_MODEL`, `REALESRGAN_PATH`. Pruebas:
`node --test test/ia-servicios.test.js test/ia-server.test.js`.
