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

  // calm (ms): mientras un trabajo de fondo anota datos sin parar (analizar archivos, bajar metadatos), cada
  // anotación botaba lo armado y cada consulta volvía a armar la biblioteca entera. Con calm se acepta lo armado
  // hace menos de ese tiempo, pero nunca si alguien pidió un cambio (noteChange) o si la firma es otra.
  get(key, sig, make, calm = 0) {
    const now = Date.now();
    const stamp = this.stamp(), asked = requests;
    const e = this.map.get(key);
    const same = e && e.sig === sig && (e.stamp === stamp ? now - e.at < this.ttl : e.asked === asked && now - e.at < Math.min(calm, this.ttl));
    if (same) {
      this.hits++;
      this.map.delete(key); this.map.set(key, e); // el más usado queda al final (se borra de último)
      return e.value;
    }
    this.misses++;
    const value = make();
    this.map.delete(key);
    this.map.set(key, { stamp, asked, sig, at: now, value });
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
    return value;
  }

  clear() { this.map.clear(); }
}

module.exports = { Memo, noteChange };
