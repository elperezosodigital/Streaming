// Turnos FIFO para trabajos cortos (lo que alguien espera en pantalla pasa primero) y admisión inmediata para sesiones de streaming.
'use strict';
function boundedNumber(value, fallback, max = 32) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= max ? n : fallback;
}
function limiter(max) {
  if (!Number.isInteger(max) || max < 1) throw new RangeError('max inválido');
  let active = 0, head = 0;
  const queue = [], urgent = [];
  function next() {
    while (active < max && (urgent.length || head < queue.length)) {
      const { fn, resolve, reject } = urgent.length ? urgent.shift() : queue[head++];
      active++;
      Promise.resolve().then(fn).then(resolve, reject).finally(() => { active--; next(); });
    }
    if (head === queue.length) { queue.length = 0; head = 0; }
    else if (head > 1024 && head * 2 > queue.length) { queue.splice(0, head); head = 0; }
  }
  const run = (fn, first = false) => new Promise((resolve, reject) => { (first ? urgent : queue).push({ fn, resolve, reject }); next(); });
  run.status = () => ({ active, pending: urgent.length + queue.length - head, max });
  return run;
}
function gate(max) {
  if (!Number.isInteger(max) || max < 1) throw new RangeError('max inválido');
  let active = 0, rejected = 0;
  return {
    enter() {
      if (active >= max) { rejected++; return null; }
      active++;
      let released = false;
      return () => { if (!released) { active--; released = true; } };
    },
    status() { return { active, rejected, max }; },
  };
}
module.exports = { boundedNumber, limiter, gate };
