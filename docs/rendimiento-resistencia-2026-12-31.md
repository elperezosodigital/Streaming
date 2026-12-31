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
