// Respuestas ya armadas que se reutilizan mientras nada haya cambiado.
// Armar la biblioteca entera para mandarla (decenas de miles de canciones) cuesta mucho más que todo lo demás
// junto, y casi siempre sale idéntica a la de hace un minuto. Aquí se guarda lo armado y se vuelve a usar
// mientras: no haya cambiado ningún almacén de datos (JsonStore), nadie haya hecho un cambio (pedidos que no
// son GET), la «firma» que pasa quien llama sea la misma, y no hayan pasado más de `ttl` ms (por si acaso).
'use strict';

const { JsonStore } = require('./store');

let requests = 0; // pedidos que cambian algo (POST, PUT, DELETE…)
function noteChange() { requests++; }

class Memo {
  // counter: 'lib' = solo almacenes que cambian lo que se ve de la biblioteca; 'all' = cualquiera.
  constructor({ max = 8, ttl = 30000, counter = 'lib' } = {}) {
    this.max = max; this.ttl = ttl; this.counter = counter;
    this.map = new Map();
    this.hits = 0; this.misses = 0;
  }

  stamp() { return `${this.counter === 'all' ? JsonStore.changes : JsonStore.libChanges}:${requests}`; }

  get(key, sig, make) {
    const now = Date.now();
    const stamp = this.stamp();
    const e = this.map.get(key);
    if (e && e.stamp === stamp && e.sig === sig && now - e.at < this.ttl) {
      this.hits++;
      this.map.delete(key); this.map.set(key, e); // el más usado queda al final (se borra de último)
      return e.value;
    }
    this.misses++;
    const value = make();
    this.map.delete(key);
    this.map.set(key, { stamp, sig, at: now, value });
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
    return value;
  }

  clear() { this.map.clear(); }
}

module.exports = { Memo, noteChange };
