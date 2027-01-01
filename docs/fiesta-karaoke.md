# Fiesta y karaoke: el celular de micrófono en el Fire TV

La tele abre la fiesta (Fire TV: Música → «Fiesta y karaoke»; o la página web). Muestra el código, la letra y la fila, y toca la
música sin voz. Los celulares piden canciones y uno a la vez canta.

## Por dónde va la voz

1. **Directo (app del Fire TV):** celular → tele por el Wi-Fi (UDP, 10 ms por paquete, 24 kHz). El servidor solo reparte la dirección
   de la tele (solo direcciones de la casa) y una llave que cambia con cada cantante.
2. **Por el servidor:** si no se ven directo, o si la tele es la página web. HTTP, pedacitos de 100 ms. Se nota el retraso.

## El retraso del parlante

Un parlante Bluetooth guarda el sonido unos 150 a 300 ms antes de tocarlo. Eso no se puede quitar por programa: lo hace el parlante.
Lo que sí se hace:

- **Medirlo.** «Medir el retraso» toca unos tonos, el micrófono del celular los oye y la tele calcula el tiempo. Se guarda por parlante.
  Son dos medidas: la voz (`voiceOut`) y cuánto después de lo que dice el reproductor se oye la música (`musicLate`).
- **La letra** corre con la música que se oye, no con la que dice el reproductor.
- **La guía:** con audífonos en el celular suena la misma música, adelantada lo que tarda la voz en salir. Quien canta con ella sale a
  tiempo por el parlante. Sin audífonos la voz sale tarde siempre.

## Archivos

| Qué | Dónde |
| --- | --- |
| Paquetes, colchón, reloj, medición (con pruebas) | `android/.../FiestaAudio.kt`, `FiestaAudioTest.kt` |
| La tele | `android/.../FiestaHost.kt`, `ui/TvFiesta.kt` |
| El celular Android | `android/.../FiestaMic.kt`, `ui/MusicaUi.kt` |
| El iPhone | `ios/TicoVibes/Core/FiestaMic.swift`, `UI/MusicaViews.swift` |
| El servidor | `src/fiesta.js`, `src/rutas-musica.js` |

Si cambia el formato de un paquete, hay que cambiarlo en `FiestaAudio.kt` y en `FiestaMic.swift`.
