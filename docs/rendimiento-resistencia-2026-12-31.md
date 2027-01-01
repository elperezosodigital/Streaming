# Auditoría de rendimiento y resistencia — 31 de diciembre de 2026

Base examinada: `af18d9c9a55ce6a066336bb40107ae5d6fa4962a`. Servidor, web, suites existentes y árbol del repositorio. Copia aislada; no se accedió a datos de producción.

## Rendimiento medido

`node scripts/perf/catalog.js`: mediana de cinco ejecuciones, Node 26.13.1 en macOS, 130.000 elementos sintéticos de los que 30.000 son episodios de 1.500 series.

| Operación equivalente | Tiempo mediano |
|---|---:|
| Antes: un filtro sobre toda la colección para cada serie | 1.441,71 ms |
| Después: crear el índice + consultar todas las series | 9,35 ms |
| Después: consultas con el índice ya construido | 0,0885 ms |

Mejora incluyendo construcción: **154,14×**. Con índice precalculado: 16.290,56× en consultas. El benchmark mide exclusivamente el algoritmo de agrupación/consulta, no el DOM, clientes nativos, reproducción FFmpeg, disco ni red. Las cifras dependen de la distribución del catálogo y el equipo; no significa que toda la aplicación sea 100× más rápida.

## Cambios aplicados

- Índice del catálogo por serie, identificador y versión; actualización centralizada para la carga inicial y el refresco, que antes no actualizaba el mapa de versiones. Un colador reutilizable evita repetir la configuración de la comparación de títulos. Las peticiones independientes de perfil y configuración se solicitan en paralelo.
- Resumen del servidor por biblioteca en un solo recorrido de ítems y series.
- Negociación real de gzip/brotli: se respetan las preferencias y q=0; las respuestas medianas no bloquean el hilo con compresión síncrona. Si falla gzip, se devuelve el JSON original.
- Estáticos: compresión perezosa y compartida por variante, límite LRU (24 MiB de tamaño original y 256 entradas), invalidación cuando cambia el archivo. En el código base, solicitar 301 archivos dejaba 301 entradas; en la nueva prueba se mantienen como máximo 256.
- Rangos HTTP: análisis aislado y probado, incluidos valores enormes, archivos vacíos y rangos inválidos. El flujo de archivo se destruye al cerrarse la respuesta, no al finalizar el mensaje de solicitud.
- Suite automática de regresión y benchmark reproducible.

## Resistencia y limitaciones

`node --test test/performance-resilience.test.js`: **41 de 41** casos aprobados localmente. Casos de catálogo, versiones, datos vacíos, orden, caracteres especiales, catálogo grande, rangos dañados/límites, negociación, compresión simultánea, ETag, HEAD, actualización, recorridos de ruta y límite de caché.

Pruebas preexistentes seleccionadas sin servidor HTTP: 83 casos, 79 aprobados en la primera pasada. Tres fallos de karaoke se debieron a que la copia inicial no incluía el script Python auxiliar; tras incorporar el archivo original, la suite de karaoke obtuvo 4/4. Resultado neto: 82/83 pruebas existentes aprobadas. Un fallo de `fs.watch` se reproduce también con la biblioteca original (5/6 en su suite): se debe investigar en un entorno que permita eventos de archivos. No se da por corregido.

El sandbox devuelve EPERM al abrir un puerto localhost; no se certifican aquí las 36 pruebas de caos existentes ni el conjunto de integración HTTP. Se incluye propuesta de CI aislada en GitHub Actions para ejecutar el conjunto completo y publicar el informe de caos. No se compilaron los clientes Android, iOS, Roku o Alexa y no se desplegó nada a producción. Se recomienda validar en un servidor de pruebas antes de fusionar.

## Segunda fase: todas las plataformas

Se conserva el protocolo existente y se añade una respuesta ligera opcional de catálogo mediante X-Tico-Catalog-Tag (web, Android e iOS). Si cambia el contenido pesado, se devuelve el catálogo completo. El endpoint admite paginación opcional y mantiene el filtrado por permisos; todavía no hay sincronización por ítem ni paginación integral de todas las interfaces.

- Web: protección contra respuestas obsoletas y caché de sesión.
- Android/iOS: índices de biblioteca, reutilización del catálogo y limpieza al cerrar sesión.
- Samsung/LG/Vega: índice de catálogo en la interfaz TV compartida; Vega protege cambios de conexión contra respuestas antiguas.
- Roku: codificación del token una vez y no se agrega a URLs externas.
- Electron: política de origen exacto, validación de IPC y protección contra reproducción obsoleta.
- Alexa: conexiones reutilizadas, límite de respuesta y plazo total; Siri: selección estable de los mejores diez resultados; Apple Watch: deduplicación de descargas.
- Servidor: concurrencia FFmpeg limitada, ffprobe deduplicado por firma de archivo y caché LRU, plazo de análisis, índices de carátulas, lotes de metadatos, vigilancia alternativa si falla fs.watch, conservación del catálogo si desaparece un disco y métricas acotadas de peticiones disponibles al administrador.
- CI: pruebas de Node, benchmark, pruebas de caos y carga simulada con 10/50/100/500 clientes; sin despliegue automático desde el PR.

### Validación de segunda fase

169/169 pruebas locales seleccionadas aprobadas: 83 preexistentes y 86 nuevas (41 + 45). Esto reemplaza el resultado parcial de la primera fase; el fallo de vigilancia quedó corregido y su prueba volvió a pasar. La medición inicial de agrupación de catálogo (130.000 objetos) mostró 154,14× en frío; este resultado no representa la latencia global del producto ni garantiza ese factor en producción.

El entorno local no permite abrir sockets de escucha (EPERM), por lo que la integración HTTP, las 36 pruebas de caos existentes y la carga concurrente deben verificarse en CI. Se verificó la sintaxis de Swift y JavaScript editados, no la compilación completa de los clientes nativos ni los dispositivos físicos. La aceleración por GPU, la sincronización incremental por ítem, la paginación completa de interfaces y una refactorización integral de los módulos quedan pendientes de validación o implementación adicional. No se recomienda fusionar antes de aprobar CI y comprobar reproducción en dispositivos de prueba.


## Tercera fase — resultados reales de GitHub Actions y correcciones

La primera ejecución del PR #177 (commit 3705f350) registró 465/466 pruebas Node aprobadas y 35/36 escenarios de caos aprobados, sin caídas del servidor. Se identificaron una carrera entre cancelar la descarga y el análisis previo con ffprobe, y una respuesta de video dañado que cerraba la conexión sin enviar un estado HTTP. Carga simulada: 10/50/100/500 clientes, 1.320 solicitudes en total, cero errores. Con 500 clientes se completaron 1.000 solicitudes en 374 ms, p95 244,77 ms; prueba de catálogo y rangos, no 500 transcodificaciones ni dispositivos físicos.

Correcciones preparadas:
- Descargas: reserva del turno antes del primer await, cancelación del análisis pendiente, protección contra escrituras de una conversión cancelada y liberación del turno en finally.
- FFmpeg: respuesta HTTP 422 antes de emitir bytes cuando falla la conversión; intento por CPU antes de enviar datos si falla la ruta GPU. HLS usa una ruta verdaderamente de software y comparte argumentos de codificador con MP4.
- Catálogo: negociación optativa de diferencias por id en web, Android e iOS; historial serializado por usuario, permisos y modo de conexión, acotado a 32 MiB, 12 instantáneas y dos minutos. Si la base expiró o la diferencia es grande, se devuelve el catálogo completo. Las páginas con snapshot obsoleto devuelven 409.
- Interfaces: se limita la creación inicial de nodos en las listas grandes de web y TV compartida, con acceso a todos los resultados mediante Mostrar más; las búsquedas y colas mantienen el catálogo completo.
- CI: se añade fuzz del servidor aislado en datos temporales, con informe de errores y fallos explícitos de la tarea.
- Pruebas de regresión: cambios/altas/bajas/orden, separación de ámbitos, límites de historial, recuperación de una base incorrecta, paginación, cancelación durante análisis y respaldo de GPU.

La conexión local dejó de estar disponible durante esta fase. Se comprobó la sintaxis JS con el intérprete y 100 reconstrucciones de diferencias; la compilación nativa y las pruebas de integración del nuevo commit deben confirmarse en GitHub. Los clientes antiguos siguen usando la representación completa; las interfaces nativas no incorporan paginación remota integral. No se certifica el hardware GPU en runners compartidos ni se ha desplegado o fusionado el PR.

### Segunda ejecución de GitHub (8b2192ac)
476/477 pruebas de Node, 36/36 caos, cero caídas, y cero errores de carga. Fuzz: 275 rutas, 12.100 solicitudes, cero errores 500, cero solicitudes sin respuesta y cero caídas. La única regresión fue una expectativa del camino parcial de Quick Sync; se conserva la opción anterior y se introduce un modo CPU explícito para la recuperación, sin debilitar la prueba existente. Reejecución pendiente de este último ajuste.

## Cuarta fase — transporte paginado y perfil del ThinkCentre M920x

El propietario confirmó **16 GB RAM e Intel UHD Graphics 630 integrada**. Se creó el perfil optativo `resourceProfile: "m920x"` (o `TICOVIBES_PROFILE=m920x`) para configuración antes del arranque: dos FFprobe, dos conversiones MP4 directas, dos HLS, tres conversiones de reproducción compartidas y dos hilos del codificador CPU. Quick Sync se prueba primero; no se presupone GPU dedicada ni capacidad de convertir cientos de videos simultáneos. No se instala ni modifica la configuración del servidor real desde el PR.

- El protocolo HTTP de biblioteca sale del router principal y se prueba independientemente. Las páginas leen la instantánea serializada, no los objetos mutables. El ETag completo permite usar delta después de descargar el catálogo por páginas.
- Web/escritorio, Android, iOS, Roku y TV Samsung/LG/Vega usan la paginación remota al cargar el catálogo sin caché; validan offsets, totales y etiqueta estable, y recurren a la respuesta íntegra al detectar una instantánea inválida. Los clientes conservan los modelos completos en memoria para búsqueda global, progreso, colas y uso sin conexión; no se afirmó virtualización remota de todas las pantallas.
- Se comparte presupuesto de conversiones de reproducción MP4/HLS, liberado al finalizar el proceso. Los trabajos de fondo mantienen sus límites existentes.
- Diagnóstico reproducible con clip sintético: `node scripts/perf/hardware.js --json hardware-resultados.json`; exige hardware solo con `--require-hardware`. Localmente CPU MP4 y HLS se verificaron y se decodificaron las salidas; VideoToolbox no abrió sesión física. El M920x real no estaba accesible y su GPU UHD 630 todavía no fue probada físicamente.
- Se agregaron ocho pruebas unitarias y una de integración de páginas/recursos, además de ejecución diagnóstica en GitHub. 186 pruebas locales seleccionadas pasaron antes de añadir la última prueba específica UHD 630; el entorno no permite abrir puertos localhost. Validación completa en CI.
- La prueba de 72 horas se omitió expresamente a petición del propietario. Siguen pendientes pruebas de dispositivos físicos y la aceleración real del equipo, y la refactorización modular integral más allá del protocolo extraído.

## Quinta fase — consultas remotas por pantalla (continuación #178)

La compilación iOS del head anterior `a53b95a` terminó con éxito en [CI 53056634505](https://github.com/elperezosodigital/Streaming/actions/runs/53056634505): simulador, iPhone sin firma y revisión del paquete (widget, Siri, segundo plano). CI de servidor y TV Samsung/LG también terminó en verde para ese SHA; no equivale a validación física.

Contrato nuevo optativo, sin cambiar `/api/library` legado ni sus páginas/delta:
- `GET /api/library?view=movies|shows|music|episodes|items&limit=60&q=...&library=...&sort=title|recent`. Para episodios, indicar `id` de serie; orden predeterminado de temporadas/episodios.
- Las respuestas tienen `rows` y `page: { snapshot, limit, offset, total, nextOffset }`. Para avanzar repetir filtros y tamaño, usando `offset=nextOffset&snapshot=...`. El máximo es 120 títulos por página, la búsqueda admite 160 caracteres. El detalle independiente es `view=detail&id=...`, y devuelve `{row}` o 404.
- Los resultados salen exclusivamente de la representación que ya filtró el router por usuario, bibliotecas, edad y modo público. Cada cursor está ligado criptográficamente al ámbito, etiqueta del catálogo, consulta y tamaño; por reinicio, cambios del catálogo o filtros devuelve 409. El cliente debe recomenzar en la primera página. No se mantienen instantáneas obsoletas para el nuevo contrato.
- Índices débiles por representación, caché LRU con máximo 12 consultas / 500.000 referencias de filas / 30 segundos; sin copia adicional de cada título. Los índices se liberan al soltar la representación. El primer cálculo aún puede recorrer y ordenar el catálogo autorizado.
- Web/escritorio: las cuadrículas de películas y series consultan páginas de 60 resultados, con anterior/siguiente, búsqueda remota, estado de error/reintento, cancelación y recuperación del cursor. El cliente antiguo sirve de respaldo si el servidor devuelve el esquema íntegro. La navegación a un título nuevo que aún no existe en el índice local actualiza la biblioteca completa.
- **Pendiente:** el arranque todavía conserva el catálogo completo para Explorar, música, filas destacadas, colas y otras integraciones. No se afirma reducción del 100 % de la RAM de cliente ni primera pantalla completamente independiente. Android/iOS/Roku/TV y asistentes deben migrarse al mismo contrato de consultas; se mantuvo su comportamiento existente.
- Pruebas locales: 112/112 seleccionadas (incluidas nueve nuevas del contrato y cliente), Node 26.13.1. El test HTTP local no pudo arrancar por `listen EPERM 127.0.0.1`; se añadieron pruebas HTTP y autorización para CI, además de un escenario nuevo de caos y 11 solicitudes de fuzz dirigidas.
- Benchmark local `node scripts/perf/catalog-query.js`: 130.000 elementos sintéticos, 65.000 películas. Catálogo JSON íntegro 24.626.692 bytes; página de 60 películas 10.943 bytes (2.250,45× menos bytes antes de comprimir). Mediana 7 muestras en el mismo proceso: decodificación del catálogo 96,88 ms; consulta fría con índices y ordenación 44,00 ms; consulta caliente + JSON encode/decode 0,054 ms. No mide red, compresión, render, arranque total ni el M920x real. El antiguo cliente todavía carga la biblioteca en el arranque.

### Arranque selectivo de fichas de película

Un enlace directo web/escritorio a `#/peliculas/<id>` ahora puede iniciar con una sola ficha autorizada mediante `view=detail&boot=1&id=<id>`. El contexto ligero se devuelve únicamente si existe el título autorizado. No descarga las canciones, playlists ni el catálogo completo para esta primera pantalla. Si el servidor es anterior se reutiliza su respuesta íntegra; si la navegación cambia o el usuario pide una función que necesita datos globales, se carga explícitamente la biblioteca. La reproducción remota de títulos que no están en el índice parcial también activa esa carga. Las demás pantallas de inicio siguen pendientes de migración. La selección evita reutilizar un cursor vacío después de un fallo de red durante la recuperación de 409. Selección local final: 115/115 pruebas, 3 nuevas pruebas específicas de arranque y reintento después del primer commit de esta fase.

### Cuadrículas remotas en la TV compartida

Samsung Tizen, LG webOS, Vega y navegador de TV comparten `public/tele/tele.js`. Se migraron los listados A–Z de películas y series al protocolo remoto, 56 tarjetas por página; anterior/siguiente, recuperación de cursor, reintento, regreso a la pantalla y conservación del foco del mando. El código permanece compatible con navegadores antiguos (sin introducir sintaxis async/await ni encadenamiento opcional en la TV). Al cambiar de pantalla raíz o sesión se cancela la consulta; las respuestas de una sesión anterior no se instalan. Ante serie recién cambiada, la ficha pide actualizar la biblioteca para conservar todos sus episodios. La compatibilidad legada sigue con la cuadrícula local. La pantalla Inicio, búsqueda global, música y reproducción de la TV aún necesitan la biblioteca completa; no se afirma que la TV ya tenga arranque completamente paginado.

### Respuesta HTTP 413 ante cuerpos gigantes

El CI del primer commit de consultas (53058814408) pasó 497/497 pruebas Node, fuzz y carga; caos quedó 36/37 (cero caídas), porque el caso existente de JSON autenticado de 3 MB recibió ECONNRESET antes de leer el 413. El escenario de consulta nuevo pasó 60/60. Se extrajo el lector JSON a `src/http-body.js`, preservando máximo 100 KB y timeout de entrada 20 s. Para rechazos por tamaño se descarta sin almacenar un máximo de 8 MiB, durante hasta 1,5 s; si acaba de llegar el cuerpo, devuelve 413 y deja que HTTP cierre normalmente. Si el cliente no termina, supera el tope o vence el tiempo, se corta después de responder. El handler original nunca procesa un cuerpo rechazado. Se añadieron cinco pruebas de lector, límites, cierre y tiempo; el test de caos sigue sin cambios en su criterio. Validación local seleccionada: 120/120; falta confirmar que el 413 estricto y el resto de la suite pasan en CI. El arranque aislado local llegó hasta el bind, bloqueado por EPERM del entorno.

### Clientes nativos: cuadrículas de TV (iOS, Android y Android TV)

- El CI final anterior completó correctamente los siete flujos: servidor 53059506146, Android 53059506058, iOS 53059506093, Roku 53059506108, Vega 53059506085, Samsung/LG 53059506057 y escritorio 53059506052. La suite anterior del servidor terminó 505/505, caos 37/37, fuzz 12.111 y carga 1.320 sin errores.
- Las cuadrículas A–Z de las pantallas TV → Series/Películas activas (iPhone/iPad, Android móvil y Android TV/Fire TV) consultan 60 títulos con el cursor del servidor; los botones reemplazan la página, sin acumular resultados. Los clientes validan tamaño, offset, total, continuidad, cursor e IDs únicos; ante un fallo se ofrece reiniciar la consulta. El cursor y las respuestas no se reutilizan al cambiar sesión, ruta o revisión. Fuera de casa/sin conexión se conservan exclusivamente las descargas y se pagina localmente; el formato íntegro legado también permite navegación local.
- iOS abre las fichas de serie de la cuadrícula remota obteniendo sólo sus episodios por páginas de hasta 120, valida la continuidad e IDs y conserva la cola completa de esa serie. Android conserva el detalle existente cuando el título está en la biblioteca local y carga puntualmente el título/episodios si acaba de llegar al servidor.
- Aún no es un arranque nativo sin catálogo completo: Inicio, búsqueda global, géneros, música, otras pantallas y asistentes todavía dependen de la biblioteca local; Roku no está migrado en esta fase. Los episodios de la serie elegida se acumulan deliberadamente para mantener la reproducción. Prueba seleccionada Node: 20/20. Compilación y ejecución en dispositivos Android/iOS deben verificarse en sus CI y equipos reales.

### Continuación tras la fusión de #178

El PR #178 fue fusionado externamente en `71c44c4db1bf616e75e54c561d6c5212a7f1ef27`. Su último head `726595d` obtuvo los siete workflows en verde (servidor: 504/505 en el primer intento por detección de silencio FFmpeg, 505/505 en el segundo). La continuación se basa en ese commit de main, no reescribe el PR fusionado. No se autoriza merge ni despliegue en esta fase.

- El protocolo optativo agrega `view=home&boot=1`: 24 películas recientes, 24 series con recuentos autorizados, 24 álbumes, 24 artistas, recuentos y hasta 12 géneros; no devuelve la lista íntegra. `view=albums`, `view=artists`, `view=tracks&id=…` y `view=albums&id=<artista>` navegan por agrupaciones de audio con IDs derivados de identidades normalizadas, evitando colisiones de concatenación. La ficha y los recuentos/arte se derivan de los ítems visibles, incluida la biblioteca solicitada; los grupos no revelan otras bibliotecas o permisos. Se mantienen los contratos antiguos.
- `genre` permite género exacto sin distinguir acentos en películas/series; se agregaron ordenaciones por calificación y pista. Los cursores incluyen filtro, biblioteca, grupo, orden, tamaño y sesión. El índice de música se crea al necesitarlo; la caché de consultas mantiene sus límites y el resumen de Inicio tiene máximo 8 entradas por representación inmutable (WeakMap).
- Pruebas locales seleccionadas 23/23; se añadieron un caso de caos HTTP y diez casos fuzz dirigidos. CI del nuevo PR debe confirmar los escenarios completos.
- Benchmark local Node 26.13.1, dataset sintético de 130.000 objetos (65.000 vídeos, 65.000 canciones, 6.500 álbumes y 1.600 artistas): JSON completo 30.425.492 bytes frente a Inicio 15.219 bytes (1.999,18× menos bytes sin comprimir); decodificación íntegra mediana 118,40 ms, consulta inicial fría 444,55 ms (incluye índices, agrupación y ordenación) y respuesta caliente con encode/decode mediana 0,034 ms. No mide red, DOM, arranque real ni hardware M920x. El protocolo todavía debe integrarse a los flujos de cliente correspondientes.

### Roku: Inicio acotado y catálogo por pantalla

- Roku prueba `view=home&boot=1` al entrar; en el protocolo nuevo no baja `/api/library` completo ni construye índices/árboles globales de ContentNodes. Muestra hasta 24 títulos por categoría, filas recientes y accesos a géneros, mejor valorados, catálogo A–Z, álbumes, artistas y canciones. Sólo el servidor legado (respuesta íntegra anterior o consulta no soportada 400/404) activa la ruta antigua; un fallo de red o sesión no provoca una descarga masiva.
- Las páginas remotas reemplazan 40 tarjetas, con límite, snapshot, offset/total y validación de IDs; un 409 reinicia una vez y Atrás cancela la tarea. Búsqueda por categoría y Mi lista utilizan consultas explícitas; esta última pagina en grupos de 60 IDs. Inicio de sesión/progreso y TV/radio existentes se conservan. Las series, álbumes y artistas abiertos reúnen exclusivamente su propia cola en páginas de 120 para mantener reproducción/avance; el árbol de serie activo es el único retenido para siguiente episodio.
- `view=details&ids=…` permite recuperar hasta 60 fichas de una lista autorizada, omite IDs no visibles y deduplica versiones canónicas. Se usa para Continuar viendo y favoritos en Roku. Nuevas pruebas de contrato y casos de integración HTTP para Inicio, grupos, lote, revocación de permisos y token. Localmente 24/24 tests seleccionados, XML de Task válido; compilador BrighterScript y servidor HTTP se validan en CI. La navegación/foco/reproducción en un Roku físico queda por comprobar.

### Web y escritorio: Inicio incremental

- Explorar, Biblioteca y enlaces a artistas/álbumes remotos arrancan con el resumen de Inicio; los carruseles de recomendaciones, estacionales, mezclas y favoritos resuelven los IDs solicitados mediante lotes autorizados de 60 como máximo. Las filas familiares se consultan por grupo. Se conserva el fallback explícito del servidor antiguo; un fallo o respuesta malformada no activa una descarga masiva.
- Las fichas de álbum y artista enlazadas desde Inicio consultan sus propios grupos; la cola de un álbum se reúne exclusivamente al abrirlo. El control remoto resuelve sus propias fichas y episodios, y Autoplay resuelve los IDs devueltos por el servidor si la biblioteca está parcial. Cancelación mediante generación de sesión y, para las consultas de pantalla, época/AbortController.
- Se diferencia el álbum sin etiquetas por su carpeta y biblioteca para no mezclar archivos no relacionados. Pruebas seleccionadas de contrato/cliente: 27/27. Comprobados sintaxis de los cuatro scripts web modificados; dispositivo y navegador reales pendientes.
- Siguen dependiendo del catálogo íntegro las rutas web no migradas (por ejemplo, búsqueda y vistas generales de música); el cambio a una de éstas inicia la carga explícita. No se considera finalizada la migración de todos los clientes.

### Música web: búsquedas y vistas personales paginadas

- Consulta optativa `mine=1` para artistas, álbumes, pistas y canciones: el servidor cruza exclusivamente canciones personales con el catálogo ya autorizado, y firma el cursor con el ámbito personal y la huella de pertenencia. Revocar un permiso o agregar/quitar canciones invalida los cursores anteriores. La caché conserva únicamente una proyección personal por representación débil; los metadatos se referencian, no se duplican.
- Recientes, Artistas, Álbumes y Canciones consultan la página visible (60 filas); el buscador de música general ofrece pestañas de tipo de resultado y el selector conserva TicoVibes/Mi biblioteca. El arranque parcial no descarga las listas de IDs de biblioteca personal o playlists: se consultan las pistas personales del álbum seleccionado y las playlists cuando se abre el diálogo para agregar.
- Reproducir todas las canciones, álbumes al azar, seguir una fila anterior o reproducir un artista reúne explícitamente únicamente la consulta o IDs de esa acción. Las demás rutas de música (playlists, estilos y otros flujos especiales) conservan temporalmente su implementación íntegra. Los fijados con identidad antigua conservan su enlace; la portada puede resolverse al abrir la ficha.
- Se extrajo `public/catalog-views.js` de `app.js` para las vistas musicales remotas, reutilizando la navegación y componentes existentes. Pruebas de contrato/cliente: 28/28, con caso de aislamiento por cuenta y membresía; falta confirmar CI del commit.

### Películas y series web: inicio, búsqueda y fichas

- Los listados de Películas y Series ya arrancan con Inicio acotado y ofrecen cuadrícula remota; las fichas de serie consultan sus propios episodios por páginas para conservar las temporadas, opciones de versión y la cola de reproducción. Las recomendaciones y búsquedas semánticas/frases resuelven sus IDs autorizados mediante lotes, y las filas configuradas por el administrador no necesitan el índice global.
- `view=continue` computa hasta 20 películas y 20 episodios a partir del progreso del usuario filtrado por el índice autorizado; respeta ocultos y propone el siguiente episodio, sin entregar toda la serie a la primera pantalla. La cola de serie se solicita al reproducir. Inicio incluye hasta 20 avisos de salida por categoría.
- Pruebas locales seleccionadas: 29/29, incluido siguiente episodio, ocultos y filtro por biblioteca. Nuevos casos HTTP de música personal, cambio de cursor, continuar viendo y permisos. El servidor del commit anterior `ba59f1b` completó correctamente su workflow (53070498925); falta CI de esta fase.

### Siri (App Intents) y estabilidad HTTP

- Las consultas de entidades de Álbum, Artista y Video de App Intents se resuelven con páginas de hasta 20 por categoría, lotes de hasta 40 IDs y filtros en el servidor; no hay listas ilimitadas de sugerencias. Se valida la identidad de sesión/servidor después de cada petición. Para IDs legados se conserva la resolución local acotada; no se usa una respuesta de autorización fallida como fallback.
- La reproducción solicitada de álbum/artista reúne las pistas de ese grupo, la película se recupera por ID y la serie pide únicamente sus episodios; Continuar viendo obtiene la lista acotada ordenada por el progreso original. Si se pide música aleatoria sin catálogo cargado, empieza con un conjunto de hasta 120 pistas y Autoplay existente. En HomePod mediante la extensión antigua y Apple Watch queda trabajo de migración. Swift frontend parse completado; no sustituye la compilación iOS.
- El CI de `50436fa` obtuvo 514/516 pruebas; fallaron dos integraciones por `fetch failed` (`control.test.js:195` y `musica-b-server.test.js:72`); benchmark, caos, carga, reproducción M920x simulada y fuzz terminaron correctamente. Se corrigió una carrera plausible en Control: liberar respuestas de stream en finish y close (idempotente) y no destruir respuestas ya finalizadas, evitando cortar conexiones HTTP reutilizadas. Además, ambas integraciones ahora esperan el mensaje exacto de puerto abierto (no cualquier «listo») y terminan con diagnóstico si el servidor sale o no arranca. No se declara demostrada la causa de ambas fallas hasta confirmar CI.
- 31/31 pruebas seleccionadas, incluyendo regresión de socket reutilizado y arranque fragmentado. La suite completa debe repetirse.

### TV compartida: Samsung, LG, Vega y navegador

- Inicio utiliza el resumen acotado del nuevo protocolo, recientes, progreso acotado, Top 10 y hasta 24 favoritos resueltos por lote; el antiguo servidor conserva el arranque íntegro. No se mantienen todos los episodios ni canciones: una serie solicitada conserva sólo su cola de episodios; los álbumes y playlists cargan sus propias pistas al abrirlos.
- Películas/Series permiten género y página reemplazable; búsqueda por categoría usa páginas independientes de 28 y cancela la anterior al cambiar consulta. Música usa páginas de álbumes, artistas, canciones y Dolby Atmos, y consulta playlists cuando se abre la sección. Mi lista recupera 60 IDs por página. Las consultas se cancelan al cambiar cuenta/pantalla; se conserva la navegación por foco del mando y la sintaxis compatible con televisores antiguos.
- `view=sample` genera una muestra aleatoria sin reemplazo de hasta 300 pistas autorizadas en servidor; el cliente no baja toda la música para aleatorio. `atmos=1` filtra álbumes y canciones y forma parte de la identidad del cursor; el resumen de continuar añade los diez títulos más vistos. 32/32 pruebas seleccionadas, incluyendo filtro, límite y muestra sin duplicados; sintaxis de TV comprobada.
- Los cinco workflows ejecutados en `3588a74` finalizaron verdes, incluido servidor (53071063941). Los cambios de TV y Siri deben pasar sus propios CI; queda pendiente validación en televisores físicos.

### Arranque determinista de servidores de prueba

En el CI de `0b665ab`, las dos integraciones que antes fallaron pasaron; apareció un fallo HTTP distinto en `admin-ideas.test.js:411` al iniciar (`fetch failed`, 519/520). Fuzz y pruebas de resistencia restantes pasaron. La auditoría de las 71 suites encontró 32 pruebas aún esperando cualquier mensaje «listo», que también puede ser un diagnóstico de Demucs anterior al bind de HTTP. Todas usan ahora el helper de arranque que espera la línea exacta del listener y, cuando la prueba usa el puerto público, ambas señales; con timeout y detección de salida del proceso. Se eliminó la espera arbitraria de radio y se preservaron las aserciones originales. 33/33 pruebas seleccionadas y sintaxis de las suites modificadas, pendiente de CI de integración.

### Android: páginas musicales y búsqueda de vídeo

- Se amplió el cliente tipado de consultas con filtros de texto, género, orden, pertenencia personal y Atmos; se verifica que tamaño, cursor, total e IDs coincidan. Se añadió un lector de Inicio separado de la caché íntegra y resolución de pistas de un grupo seleccionado.
- La búsqueda musical y las secciones de artistas, álbumes, canciones y Atmos muestran una sola página de 60 resultados, con cancelación, reinicio de cursor 409 y respaldo explícito de servidor antiguo. La cuadrícula de álbumes mantiene carátulas; las fichas de grupos usan IDs del servidor y sólo recuperan las pistas del álbum elegido. Se mantienen las acciones de descargar y reproducir aleatoriamente existentes.
- En el teléfono, la búsqueda de películas y series separa categorías con páginas remotas y conserva la sección de búsqueda semántica. En modo sin conexión conserva la ruta local.
- El arranque de Android y las rutas especiales aún conservan el catálogo íntegro; el lector de Inicio está listo para integrarse, no se considera suficiente hasta migrar las dependencias restantes. Pendiente CI Android de este cambio.
- El commit anterior `5e5e994` pasó servidor completo, Android, escritorio, Roku, Samsung/LG y Vega. El workflow iPhone seguía en ejecución al consultar. La corrección de espera de listeners se publicó en `2dc4c1f`, con todos los workflows iniciados. Pruebas locales de contrato/servidor: 33/33.

### iPhone: filtros de vídeo y agrupaciones musicales

- La búsqueda por título se separa por películas y series con cursores del servidor, cancela consultas obsoletas y mantiene la búsqueda semántica/frases y el pedido de contenido. Los géneros abren páginas del catálogo autorizado; 409 reinicia desde cero y la ruta offline/legada mantiene datos locales.
- Álbumes y artistas consultan páginas de 60 grupos personales, incluido Dolby Atmos. Se conservan carátulas, controles de reproducción/descarga, y la ficha de álbum solicita sólo las pistas del grupo elegido. El artista pide sus propios álbumes y materializa sus pistas al elegir reproducir. La API Swift tiene lector de Inicio acotado y comprobación de límites; no se ha sustituido aún el arranque inicial de AppModel ni la búsqueda global de música.
- Swift frontend parse de API y vistas completado; la compilación iPhone debe hacerse en GitHub Actions. No se ha probado en dispositivo físico.

### SiriKit / HomePod antiguo

- La extensión deja de necesitar una copia completa de la música cuando el servidor admite páginas. Entrega a la app una búsqueda acotada (hasta 160 caracteres) que ésta resuelve con su sesión, hasta 20 resultados por categoría, sin copiar token ni credenciales al App Group. El servidor legado conserva la resolución local anterior; al cerrar sesión se elimina el archivo de Siri.
- La reproducción de grupos se materializa al seleccionar la coincidencia y una playlist recupera sus pistas autorizadas en lotes de hasta 60. Una petición sin nombre usa la muestra aleatoria de hasta 300 canciones; no descarga un catálogo entero. No se presupone que SiriKit o AirPlay funcionan en el HomePod físico.
- `bash scripts/test-siri-catalog.sh`: cinco comprobaciones de contrato Swift (serialización, límites, compatibilidad y orden de resultados). La prueba equivalente se ejecutó localmente con éxito, y se verificó sintaxis Swift de la extensión. Pendiente compilación iOS y prueba autorizada HomePod.

### Segunda corrección de parada HTTP

El workflow de `18c41ce` volvió a fallar en `test/control.test.js:195` (521/522), al detener desde administración justo después de leer un archivo de longitud fija. Aunque el cliente ya recibió Content-Length, Node puede no haber emitido todavía finish, y el siguiente pedido puede viajar en la misma conexión. Se distingue ahora respuesta abierta de cuerpo completo ya entregado al pipe (marca débil, sin retener respuestas), y no se destruye una respuesta acabada o con todo su cuerpo encolado. Lectura de archivo completo se limita al tamaño anunciado incluso si el archivo crece durante la lectura. La prueba de regresión verifica cuerpo encolado, writableEnded, finish y respuesta pendiente; el fallo HTTP registra el código de causa real si reaparece, sin reintento automático ni omitir aserciones. 33/33 pruebas seleccionadas locales; a comprobar en CI.

En ese mismo workflow, el fuzz, caos (38/38, cero caídas), benchmark y carga sí completaron. En runner Linux Node 22, dataset de 130.000 objetos: 30.425.492 vs 15.568 bytes de Inicio (1.954,36×), decode íntegro 165,67 ms; consulta fría 385,02 ms; consulta caliente + decode 0,052 ms. Carga sintética 500 usuarios / 1.000 peticiones: p95 209,03 ms, p99 216,19 ms, 0 errores; utilización del bucle de eventos 0,715; RSS del servidor 117.297.152 bytes. Perfil M920x simulado: MP4 210 ms, HLS 216 ms por software; no se detectó codificador físico y no se acredita QSV. Estos resultados no equivalen al equipo físico ni al arranque del dispositivo.

### Búsqueda musical iPhone

- El buscador muestra categorías remotas: Artistas, Álbumes y Canciones, seis por categoría en Mejores resultados, 60 por pantalla al ampliar una categoría. Se conservan las playlists, el selector personal/general, las carátulas y la navegación por estado del host para no perder la consulta cuando se abre una ficha. Canciones personales usa la página remota; reproducir una canción desde la lista usa la cola visible, mientras las acciones globales conservan sus controles.
- Se corrigió el error real del build `53072956916` que refería variables de filtros de la cuadrícula desde la ficha de serie independiente; se inicializa su ámbito propio con los filtros neutros. Análisis sintáctico Swift pasó. La compilación completa del head debe repetirse.


### Continuación del PR #181 tras el traspaso

El head de traspaso `cfea571` completó los siete workflows de pull request (servidor/web, Android, iPhone, escritorio, Roku, Samsung/LG y Vega) en verde; el build iPhone de push también pasó. Esto certifica compilación, pruebas y simulación de ese SHA, no equipos físicos ni los commits posteriores.

- Android: la orden remota de reproducción puede pedir un título puntual si falta en la copia local y materializar los episodios de su serie seleccionada. Antes de lanzar el reproductor comprueba generación, usuario, URL y credencial actuales. El cambio de perfil corta SSE, reportes y sincronía, borra el catálogo de RemoteControl y cancela recargas anteriores; una respuesta tardía no debe publicar la biblioteca de la cuenta anterior. `catalogDetails` resuelve IDs explícitos en lotes de 60 y conserva el orden, omitiendo los no autorizados. El reporte y transferencia de la cola de música usan la fila de Media3 cuando el resumen de Inicio no contiene la canción.
- Web: abrir Playlists y una playlist desde Inicio parcial consulta `/api/me/playlists` y luego únicamente los IDs de la lista elegida mediante `view=details`, en lotes de 60, manteniendo orden y longitud de la cola. Las respuestas ajenas, duplicadas o malformadas se rechazan; un error de red no provoca descarga íntegra. El análisis sintáctico de `public/app.js` pasó. Las acciones de importación, edición, reproducción y compartir conservan sus rutas.
- Android `Aparatos.handle` resuelve las órdenes explícitas de reproducir/agregar en lotes, y `follow` materializa la cola del grupo sólo cuando se recibe. Una cola pendiente no debe enviar la anterior al grupo; las peticiones repetidas del mismo grupo conservan la consulta en curso. Sigue pendiente validación de comportamiento con varios aparatos físicos.
- **Pendiente al corte de esta sección:** `MainActivity.reload()` y `AppModel.refresh()` todavía solicitaban el catálogo íntegro en el arranque online. La actualización posterior de Android se describe abajo; iOS y las pantallas especiales siguen pendientes. El comportamiento en equipos reales y QSV del Lenovo no se ha medido. La prueba de 72 horas sigue cancelada.

Los checks del último SHA deben verificarse después de cada commit. No fusionar ni desplegar hasta completar y revisar el trabajo.

### Android acotado: portada, Música TV y playlists seleccionadas

En los commits posteriores al traspaso, `MainActivity.reload()` ya consulta `view=home&boot=1` y sólo vuelve a `api.library()` ante protocolo legado conocido o 400/404. La representación parcial queda marcada `catalogOnly`; no se publica como biblioteca íntegra en los widgets. La ficha de serie solicita sus episodios al abrirla. Esto no completa las rutas de Explorar, acciones globales ni iOS.

La pestaña Música de Android TV usa páginas de álbumes recientes, artistas, álbumes y canciones personales (60 por página); no confunde una portada sin pistas con una biblioteca vacía ni abre Pedidos por ese motivo. El teléfono conserva visible la sección Atmos en una portada parcial. Las playlists listan el número de IDs declarados y, al abrir una, resuelven sólo esos IDs autorizados en lotes de hasta 60, preservan el orden y evitan reproducir una lista vacía por ausencia de catálogo local. Un error de red o autorización muestra reintento; no activa una descarga íntegra. La portada de las listas no abiertas puede carecer de mosaico de carátulas hasta que sus pistas se consulten.

La recarga de playlists respeta la cancelación y valida cuenta, credencial y ruta antes de publicar datos; las respuestas tardías de Mi biblioteca y perfil se descartan tras un cambio de sesión. El primer intento de playlists falló en CI por falta del import Kotlin de `catalogDetails` (job 164367936386); se corrigió en `b09e4b6` y sus dos builds Android pasaron. Los builds Android de `3059381` pasaron; su suite de servidor detectó un error de la prueba de firma, descrito abajo. El head posterior requiere sus propios checks. No hay medición de primer render en dispositivo, QSV físico ni prueba de 72 horas.

### Continuidad de música y prueba de firma

Con el catálogo acotado, Android identifica canciones en la fila Media3 por el metadato de audio y guarda hasta 500 IDs cercanos a la canción actual; ya no depende de que todas las pistas existan en `RemoteControl.library`. “Seguir donde ibas” resuelve únicamente los IDs de esa fila mediante `view=details`, conserva el orden y el minuto, y verifica la sesión antes de reproducir o adelantar. Si la consulta falla, conserva la oferta para reintentar. La fila aparece en Música móvil con catálogo parcial. Los pines antiguos de álbum y artista consultan el grupo autorizado sólo cuando se tocan; para álbumes de carpeta se comprueba la carpeta de una pista del grupo y se rechaza una coincidencia ambigua. La carga de pines verifica sesión y se limpia al cambiar de perfil. Sin prueba física de esa navegación.

El servidor en `3059381` falló 1/522 en `test/voice.test.js:177`: la prueba sustituía el primer carácter de la firma por `X`, lo que no altera una firma que ya empieza con `X`. La petición válida respondió 200; la aserción esperaba 403. El test ahora garantiza un carácter diferente antes de exigir 403. No se cambió la autorización de video ni la validación de firmas. En `e0acd7b`, servidor/web pasó 522/522 y fuzz; Android pasó ambos builds. El head posterior con pines requiere sus propios checks.

Las playlists inteligentes de Android también resuelven los IDs de la lista elegida mediante `catalogDetails`, conservan el orden y muestran error/reintento cuando falla la consulta. La carga de reglas y opciones comprueba cancelación y cuenta; los estados globales de pines, carpetas y listas inteligentes se limpian al cambiar de perfil. La carpeta muestra metadatos de playlists y la ficha individual hace su propia consulta. `e244893` y `93dd687` pasaron los dos builds Android y el workflow servidor/web; no certifican el head posterior.

### Explorar Android desde Inicio acotado y acciones elegidas

- La portada móvil muestra hasta 20 álbumes recientes del resumen autorizado `view=home&boot=1`, con carátula y enlace al grupo remoto. Este resumen adicional es pequeño y se solicita de nuevo sólo al abrir esa vista; no sustituye las filas de Explorar que aún necesitan migración.
- Una mezcla o Top 100 abiertos resuelven solamente los IDs de esa lista mediante `view=details` en lotes de 60. Mantienen el orden, distinguen canciones ausentes y muestran reintento ante fallos; la cola elegida se reproduce completa. “Álbumes completos al azar” también materializa por ID sólo la selección generada al pulsar el botón, con guardas de sesión. En el servidor legado se conserva la ruta local.
- En `724c13b` el build Android encontró un import faltante de `Icons.Filled.Refresh` en Top 100; se corrigió en `18d8a5f`. Repetir ambos builds Android y la suite completa del último SHA antes de declarar verde. Otras filas de Explorar, acciones globales y el arranque iOS aún requieren trabajo; no hay medición de primer render ni validación física.

### iPhone: selecciones de playlists y continuidad sin catálogo íntegro

- Las playlists normales presentan los recuentos de IDs y resuelven las pistas de la lista seleccionada sólo cuando faltan en la biblioteca local; la API recupera lotes de hasta 60 y mantiene orden y duplicados. Las carátulas no materializan todas las canciones. Las acciones globales de playlists se preparan por acción explícita; no se ocultan ni ejecutan sobre la muestra inicial. Se impide enviar una reordenación cuando faltan IDs y se muestra error/reintento.
- Se descartan respuestas tardías de creación, importación y cambios de playlists y de Mi biblioteca cuando cambia sesión o ruta. La unión de IDs usa conjuntos en vez de buscar repetidamente por toda la lista.
- La continuidad de música de iPhone resuelve sólo la fila elegida; conserva el ID de inicio y minuto, evita iniciar una canción equivocada si falta ese ID, y comprueba generación, credencial, ruta y estado del reproductor antes de aplicar. La sesión anterior no aporta pines, carpetas, reglas ni ofertas de continuidad al perfil nuevo. Las peticiones de guardado de cola capturan el cliente autenticado de origen.
- Análisis sintáctico Swift local aprobado en los archivos editados. No es compilación iOS: el entorno local dispone únicamente de Command Line Tools, no de Xcode. El workflow de iPhone está en cola. El arranque íntegro de `AppModel.refresh()` y otras vistas que requieren datos completos siguen pendientes de migración; no se declara terminada esa etapa.

### iPhone: Explorar, Top 100, mezclas, inteligentes y Mi lista de video

- Se comparte el lector de detalles por lotes, con validación de IDs y respuesta; las listas musicales seleccionadas mantienen sus filas, orden y contexto de cuenta sin requerir toda la biblioteca. Mezclas, charts y playlists inteligentes distinguen la carga del contenido vacío y permiten reintentar.
- Explorar consulta exclusivamente los IDs que faltan en sus filas; se eliminó la construcción de un mapa de todas las pistas por álbum durante cada render. Una pista remota puede incluir un resumen de álbum autorizado que abre su ficha de grupo; el modelo admite ese campo opcional sin romper el formato legado.
- Mi lista de video consulta los títulos guardados que faltan, y decodifica explícitamente película o resumen de serie, sin tratar un resumen como película ni abrir una serie sin sus episodios. Se conserva el acceso local cuando se está fuera de casa o sin conexión.
- El login directo limpia la caché de otra sesión antes de mostrar datos al usuario nuevo y restaura sólo el progreso de su perfil. Las respuestas tardías de calificaciones/recomendaciones tampoco se aplican entre cuentas.
- Se añadió `scripts/test-ios-catalog.sh` para verificar el contrato Foundation de los modelos y el índice de catálogo, y se integró en el workflow iOS sin sustituir los builds reales. La compilación Xcode sigue pendiente de los runners; estas mejoras por sí solas todavía no eliminan la descarga íntegra inicial de AppModel. No se ha desplegado, fusionado ni ejecutado la prueba de 72 horas.

### Estabilidad HTTP y CarPlay (continuación)

- El workflow de servidor/web de `5ad9059` falló 1 de 522 pruebas: la primera petición de `admin-ideas.test.js` recibió `fetch failed`, sin causa de transporte detallada. El servidor permite ahora `PORT=0`, publica el puerto asignado por el sistema y actualiza la dirección de Alexa. La integración de administración usa ese puerto y registra código de transporte, ruta y estado del proceso si vuelve a fallar. No se presume que el puerto fuera la causa demostrada del fallo. Cuatro pruebas locales de reconocimiento de listener pasaron; la integración HTTP necesita el runner.
- CarPlay deja de pedir la biblioteca completa al conectarse a un servidor moderno: recibe páginas de 40 álbumes, conserva el snapshot y permite avanzar/retroceder sin acumular niveles de navegación. Mezclas y playlists resuelven los IDs de la selección al abrir; álbumes cargan sólo sus pistas. Se mantiene una ruta local para el formato legado; la cola no se corta aunque tenga más de 40 canciones. Los índices conservan la posición absoluta, y se comprueba la cuenta/ruta y pantalla de origen antes de aplicar respuestas.
- Se descartan resultados tardíos de pruebas de conectividad al cambiar sesión o servidor. La prueba Swift de contrato incorpora cuatro ventanas de paginación (primera, intermedia, final y vacía). Este cambio no elimina aún el arranque íntegro de AppModel en iPhone ni certifica CarPlay físico.

- GitHub confirmó que el workflow servidor/web del commit de corrección HTTP `cf5d28b` terminó verde, incluidos sus jobs de pruebas y fuzz. También pasaron Android, Roku y Samsung/LG; faltaban verificar Vega, escritorio e iPhone en ese corte.
- CarPlay: 14/14 comprobaciones Foundation locales pasaron; el build real todavía requiere el runner macOS.
- Las listas de IA musical (parecidas, radio, camino y playlist por descripción) resuelven IDs seleccionados usando la API por lotes. El selector de canción de destino consulta hasta 31 resultados y muestra hasta 30, con debounce, cancelación y fallback legado explícito. Las frases que abren un video, clips y canales 24/7 pueden resolver un elemento puntual por ID; se comprueba sesión/ruta antes de abrir. El feed de clips retira su observador de finalización al desaparecer. Análisis sintáctico de los archivos Swift modificados aprobado; no es prueba de reproducción en equipo físico.

### Sesiones del Apple Watch

- Antes, una credencial vacía recibida del teléfono se ignoraba al salir de la cuenta. Ahora se invalida la sesión, el catálogo y la cola activa; no se borran archivos de audio descargados. El catálogo transferido lleva una huella SHA-256 de la credencial, no la credencial en el archivo. El reloj sólo publica una copia con huella correspondiente a la sesión actual; si llega el archivo primero, lo mantiene pendiente en memoria. Una copia antigua sin huella requiere volver a sincronizar desde el iPhone actualizado.
- El teléfono publica el contexto sin esperar a que llegue la carátula, vuelve a intentar si falla y descarta respuestas tardías; las pruebas de ruta del reloj se cancelan al invalidar sesión, y las descargas no publican archivos de una sesión sustituida. Se mantiene la copia offline existente y el acceso a las canciones autorizadas del catálogo actual. Esta etapa no sustituye todavía la transferencia de catálogo completa del Watch por paginación; tampoco certifica el dispositivo real.
- La búsqueda por significado de video y las recomendaciones similares de iPhone resuelven metadatos que faltan mediante lotes y distinguen series de películas; una serie se abre por su ficha remota y no se construye un objeto ficticio sin episodios.

## Etapa final del PR #181 (1 de enero de 2027)

### Qué cambió

- **iPhone:** abre con la portada acotada y pide lo demás por pantalla. La biblioteca completa queda solo para servidores anteriores al catálogo por pantallas.
- **Apple Watch:** pide sus listas, álbumes y canciones por páginas y lotes de hasta 60 ids, con instantánea firmada.
- **Android:** arranque acotado igual que el iPhone, títulos por id y géneros de música resueltos en el servidor (`CatalogMemory.kt`).
- **Web y escritorio:** las pantallas comunes, también con entrada directa a su dirección, arrancan con un solo pedido pequeño y completan títulos por id (`ensureTitles`, en `public/catalog-views.js`).
- **Servidor:** `src/server.js` pasa de 3.518 a 1.787 líneas; las rutas viven en `src/rutas-*.js`. `public/app.js` pasa de 5.046 a 1.954; las pantallas viven en `public/vistas-*.js`. Las cantidades son de esta rama justo antes de separar.

Todavía bajan la biblioteca entera, a propósito: `#/bibliotecas`, `#/estadisticas` y el botón «Actualizar álbum», los tres solo para el administrador. Un 401, 403, 409, corte de red o JSON inválido nunca provoca la descarga completa.

### Antes y después medido

`ANTES=<copia de main> node scripts/perf/arranque.js` levanta cada servidor con la misma biblioteca sintética: 12.000 canciones, 1.500 películas y 3.000 episodios, sin etiquetas ni sinopsis. Mediana de 15 pedidos en un contenedor Linux (Xeon 2,1 GHz, Node 22), por la red interna y con gzip.

| Pantalla | Pedidos | Por la red | JSON que se interpreta | Mediana de respuesta |
|---|---:|---:|---:|---:|
| Antes: biblioteca completa al abrir | 1 | 414 kB | 5.465 kB | 25,8 ms |
| Ahora: portada al abrir | 1 | 5,7 kB | 24,1 kB | 0,9 ms |
| Cuadrícula de 60 películas | 1 | 1,6 kB | 19,7 kB | 0,8 ms |
| Ficha de un álbum | 2 | 3,4 kB | 3,4 kB | 1,4 ms |
| Playlist de 100 canciones | 2 | 4,2 kB | 58,7 kB | 2,4 ms |
| Buscar en música | 1 | 3,1 kB | 3,1 kB | 0,6 ms |

- Con 20 aperturas a la vez, el conjunto tardó 596 ms antes y 11 ms ahora. El mismo proceso hace de los 20 clientes, así que los 596 ms incluyen descomprimir e interpretar 20 bibliotecas.
- La memoria del servidor no mejora: 151 MB antes y 154 MB ahora. El CPU del servidor por pedido tampoco cambia de forma apreciable (2 ms y 0,7 ms, cerca de la resolución del contador).
- La primera consulta tras cambiar la biblioteca es más cara, porque arma los índices: 488 ms con 130.000 títulos en `catalog-query.js`. Las siguientes toman menos de 0,1 ms.
- La web ahora pide 9 scripts pequeños más. Juntos, `app.js` y las vistas ocupan 85,7 kB en gzip frente a 81,8 kB de `app.js` en `main`.

Estas cifras son de transporte y servidor con datos sintéticos; las de las apps están más abajo. No son tiempos de apertura en un teléfono ni del ThinkCentre, y no justifican una mejora general de «100×».

### Recorrido real de las apps

`.github/workflows/recorrido.yml` abre las apps en un simulador de iPhone y un emulador de Android, contra un servidor con 16.500 títulos de prueba. Entra con PIN, abre playlists, artistas, álbumes y canciones, reproduce audio y video, busca y abre una serie. En iPhone también prueba la sesión vencida y la apertura sin servidor. Falla si una app pide la biblioteca completa, si el servidor rechaza una consulta o si responde un 5xx.

| Abrir la app | Por la red, antes | Por la red, ahora | Memoria, antes | Memoria, ahora |
|---|---:|---:|---:|---:|
| iPhone, recién instalada | 360 kB | 25 kB | 574 MB | 403 MB |
| iPhone, siguientes veces | 5,3 kB | 19,6 kB | 517 MB | 408 MB |
| Android | 361 kB | 21 kB | 111 MB | 57 MB |

- Medianas de `b3ab0d0` contra `main`: 2 o 3 aperturas por caso en iPhone y 4 en Android.
- El iPhone ya guardaba la biblioteca en el aparato y respondía 304, así que al reabrir ahora baja unos 14 kB más.
- El tiempo hasta ver la pantalla no mejoró de forma medible. En Android fue de 4,7 a 4,0 s en una corrida y de 3,8 a 3,8 s en otra. En iPhone las aperturas en frío variaron entre 14 y 60 s con las dos versiones, por lo lenta que es esa Mac virtual, y las siguientes fueron de 11,0 a 9,6 s.

Mientras el simulador recién creado se prepara, la carga de la Mac de GitHub llega a 600 y el servidor, que corre en esa misma Mac, queda detenido hasta 67 s. Por eso el recorrido de iPhone espera a que se calme y lee una sola vez cada archivo repetido. El de Android hace el análisis completo mientras navega.

En la MacBook del propietario, con el simulador de iPhone 17 e iOS 27.3 (`d774a19` contra `5d13a71`, medianas de 3), pasaron los siete pasos y ninguna respuesta tardó 1 s:

| Abrir la app | Tiempo, antes | Tiempo, ahora | Memoria, antes | Memoria, ahora | Por la red, antes | Por la red, ahora |
|---|---:|---:|---:|---:|---:|---:|
| Recién instalada | 4,2 s | 3,8 s | 610 MB | 405 MB | 370 kB | 30 kB |
| Siguientes veces | 4,1 s | 3,7 s | 568 MB | 405 MB | 10,7 kB | 29,9 kB |

Con tres mediciones, la diferencia de tiempo es orientativa. Al reabrir se bajan unos 19 kB más que antes.

Las tablas de GitHub son de equipos virtuales: sirven para comparar las dos versiones, no como tiempos de un teléfono.

### Fallas que salieron al recorrer y repasar

- **iPhone:** pedía la portada con el token en la dirección. El servidor contestaba 400, la app lo tomaba por un servidor anterior y bajaba la biblioteca completa. Ahora el token va solo en el encabezado y el servidor lo ignora en la dirección.
- **Android:** el buscador de Música había perdido «Mejores resultados» y abría en Álbumes, así que una canción no aparecía. Quedó igual que en el iPhone.
- **iPhone, fiesta:** buscar canciones para pedir no encontraba nada con la portada acotada. Ahora busca en el servidor.
- **Carátulas que trababan las consultas:** mientras el servidor analizaba archivos nuevos, sacar una carátula esperaba detrás de toda la fila. En el iPhone esas esperas ocupaban las conexiones y las búsquedas vencían a los 12 s. Ahora la carátula que alguien espera pasa primero (de más de 8 s a unos 0,1 s con 16.500 archivos en fila) y las consultas del iPhone usan conexiones propias. La fila única ya estaba en `main`; con las consultas por pantalla se volvió visible.
- **Consultas lentas durante el análisis:** cada archivo analizado botaba la biblioteca ya armada, así que cada letra de una búsqueda la volvía a armar completa. En el recorrido, la búsqueda de música del iPhone vencía a los 12 s. Pasaba lo mismo durante las horas que dura el análisis de audio de la música. Ahora, mientras corre un trabajo de fondo, lo armado vale hasta 5 s; un cambio pedido por una persona y el final del trabajo lo renuevan enseguida. Con 16.500 títulos en análisis, 33 consultas seguidas pasaron de hasta 2,35 s a menos de 0,04 s en el contenedor.
- **Reproducir durante el análisis:** empezar un video esperaba detrás de todos los archivos por analizar. Ahora pasa primero, y el análisis usa prioridad baja de procesador.
- **Guardado de etiquetas:** durante el análisis se reescribía el archivo completo de etiquetas cada segundo y el servidor se detenía mientras tanto. Ahora se guarda aparte, sin detenerlo, cada 1 a 30 s según lo que tarde. Son datos que se vuelven a leer de los archivos; cuentas, avance y listas se guardan igual que antes.
- **iPhone, mientras carga:** decía «Todavía no hay música» antes de recibir respuesta. Ahora muestra que está cargando.
- **CarPlay:** sin señal las listas salían vacías aunque hubiera descargas. Ahora muestra lo descargado. Se agregó lo mismo en Android Auto.

### Complejidad

Puntos de decisión contados por texto (`if`, `for`, `while`, `case`, `catch`, `&&`, `||`, `?`), justo antes de separar y ahora:

| Parte | Archivo mayor, antes | Archivo mayor, ahora | Total antes | Total ahora |
|---|---:|---:|---:|---:|
| Servidor (`server.js` y `rutas-*`) | 3.518 líneas, 2.185 puntos | 1.787 líneas, 840 puntos | 2.402 | 2.412 |
| Web (`app.js`, `vistas-*`, `catalog-views`) | 5.054 líneas, 2.459 puntos | 1.954 líneas, 1.072 puntos | 2.590 | 2.590 |

La separación reparte la lógica, no la reduce.

### Comprobaciones locales

- `npm test`: 533 de 533.
- `scripts/caos/caos.js`: 38 de 38, sin caídas. `fuzz.js`: 275 rutas y 12.121 pedidos, sin errores 500 ni pedidos sin respuesta.
- `scripts/caos/comparar-rutas.js`: 329 rutas y 3.822 pedidos contra el servidor anterior a la separación. La única diferencia fue el código aleatorio de las fiestas.
- Recorrido de unas 40 pantallas web en Chromium sin errores de página.
- Catálogo del iPhone: 32 comprobaciones. Catálogo del reloj: 30. La de Siri solo corre en macOS (usa App Groups) y queda para GitHub Actions.

### Sin validar

- Prueba de 72 horas: omitida por decisión del propietario.
- ThinkCentre M920x con QSV, teléfonos, reloj, CarPlay y teles físicos. En el contenedor no hay codificador de video físico.
