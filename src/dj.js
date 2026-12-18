// Mezcla tipo DJ (versión sencilla de AutoMix de Apple Music o Mix de Spotify), con lo que ya mide el análisis
// del audio (src/audio.js): BPM, tono (rueda Camelot) y el segundo donde el final de cada canción baja de volumen.
//
//  - Orden: con el modo DJ prendido, lo que sigue en el autoplay se ordena para que cada canción pegue con la
//    anterior (tono vecino en la rueda Camelot y tempo parecido, o la mitad/el doble).
//  - Largo del cruce: 16 tiempos (4 compases) al tempo de las dos canciones, entre 4 y 12 segundos.
//  - Cuándo empieza: donde la canción que sale empieza a bajar (fadeAt, lo calcula el server con ffmpeg al
//    analizar). Si termina de golpe, se cruza en los últimos segundos, como el crossfade normal.
//
// Las apps (web, iPhone y Android) hacen la misma cuenta con transition(); el server la usa para el orden y la
// manda junto con el autoplay para que todas cuadren.
'use strict';

const { camelotNear } = require('./mixes');

const MIN_XF = 4;
const MAX_XF = 12;
const BEATS = 16;

// Qué tan bien pega el tempo: 1 igual (o mitad/doble), 0 si están muy lejos (más de 8 %).
function bpmNear(a, b) {
  if (!a || !b) return 0.3; // sin medir: neutral
  const r = Math.max(a, b) / Math.min(a, b);
  const off = Math.min(Math.abs(r - 1), Math.abs(r - 2));
  return Math.max(0, 1 - off / 0.08);
}

// Puntaje del paso de `a` a `b` (0 a 1).
function mixScore(a, b) {
  if (!a || !b) return 0;
  const key = a.camelot && b.camelot ? camelotNear(a.camelot, b.camelot) : 0.3;
  return 0.55 * key + 0.45 * bpmNear(a.bpm, b.bpm);
}

// Ordena `songs` para que cada una pegue con la anterior, empezando después de `from`.
// Va eligiendo la mejor siguiente, pero sin alejarse demasiado del orden que traía (lo parecido al gusto
// sigue adelante): entre las próximas `window` canciones.
function djOrder(from, songs, { window = 8 } = {}) {
  const rest = songs.slice();
  const out = [];
  let prev = from;
  while (rest.length) {
    let best = 0; let bestScore = -1;
    for (let i = 0; i < Math.min(window, rest.length); i++) {
      const s = mixScore(prev, rest[i]) - i * 0.02; // un poquito de preferencia por el orden original
      if (s > bestScore) { bestScore = s; best = i; }
    }
    prev = rest.splice(best, 1)[0];
    out.push(prev);
  }
  return out;
}

// Cómo cruzar de `a` (la que suena) a `b` (la siguiente). Devuelve { seconds, startAt }: startAt es el segundo
// de `a` donde empieza el cruce. `fallback`: los segundos de crossfade elegidos por la persona.
function transition(a, b, { fallback = 6 } = {}) {
  const tempo = (a && a.bpm) || (b && b.bpm) || 0;
  let seconds = tempo ? (BEATS * 60) / tempo : fallback;
  // Si las dos tienen tempo, al promedio (así el cruce dura lo mismo para las dos).
  if (a && b && a.bpm && b.bpm) seconds = (BEATS * 60) / ((a.bpm + b.bpm) / 2);
  seconds = Math.round(Math.min(MAX_XF, Math.max(MIN_XF, seconds)) * 10) / 10;
  const dur = a && a.duration;
  let startAt = dur ? dur - seconds : null;
  if (dur && a.fadeAt != null) {
    const tail = dur - a.fadeAt;
    // El final que baja: el cruce empieza justo ahí (la que sale se termina de apagar mientras entra la otra).
    if (tail >= 2 && tail <= 40) {
      seconds = Math.round(Math.max(2, Math.min(seconds, tail)) * 10) / 10;
      startAt = a.fadeAt;
    }
  }
  return { seconds, startAt: startAt == null ? null : Math.round(startAt * 10) / 10 };
}

module.exports = { djOrder, transition, mixScore, bpmNear };
