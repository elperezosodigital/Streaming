// Dice cuándo un proceso se queda detenido más de un segundo y qué llamada lo detuvo. Lo usan el servidor de prueba
// y su proxy: si los dos se detienen a la vez, la detenida es la máquina y no el servidor.
'use strict';
const fs = require('node:fs'), cp = require('node:child_process'), os = require('node:os');
const who = process.env.PAUSAS || 'proxy';
const say = (text) => process.stderr.write(`PAUSA ${new Date().toISOString().slice(11, 19)} ${who}: ${text}\n`);
for (const [mod, names] of [[fs, ['fsyncSync', 'writeFileSync', 'copyFileSync', 'renameSync', 'readFileSync', 'openSync']], [cp, ['spawn', 'execFile', 'execFileSync', 'spawnSync']]]) {
  for (const name of names) {
    const real = mod[name];
    const timed = function (...args) { const t = Date.now(); try { return real.apply(this, args); } finally { const ms = Date.now() - t; if (ms > 500) say(`${name} ${ms} ms ${String(args[0]).slice(-60)}`); } };
    mod[name] = Object.assign(timed, real);
    if (real[require('node:util').promisify.custom]) Object.defineProperty(timed, require('node:util').promisify.custom, { value: real[require('node:util').promisify.custom] });
  }
}
let last = Date.now();
setInterval(() => { const late = Date.now() - last - 250; last = Date.now(); if (late > 1000) say(`detenido ${late} ms; carga ${os.loadavg()[0].toFixed(1)}, memoria libre ${Math.round(os.freemem() / 1048576)} MB`); }, 250).unref();
