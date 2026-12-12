// Turno para los trabajos de fondo que nadie está esperando (análisis de audio, intros y créditos de las series,
// miniaturas al adelantar y subtítulos internos de toda la biblioteca). Antes podían correr los cuatro a la vez y
// competir por el procesador y el disco con quien estaba viendo algo; ahora va uno solo a la vez y todos esperan:
//   - mientras se convierte video (ver en otra calidad, versiones livianas, descargas) o se separa una voz (karaoke),
//   - mientras alguien ve una película o un episodio (aunque sea directo, para no pelearle el disco),
//   - si el admin los pausó desde la pantalla Recursos.
// Lo que alguien pide en el momento (la miniatura o los subtítulos del video que está abriendo, el karaoke del
// micrófono, una descarga) NO pasa por aquí: va de una vez, como antes.
'use strict';

const path = require('path');
const { JsonStore } = require('./store');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Fondo {
  constructor({ dataDir } = {}) {
    this.settings = dataDir ? new JsonStore(path.join(dataDir, 'fondo.json')) : null;
    this.holder = null; // quién tiene el turno: 'audio' | 'marcas' | 'miniaturas' | 'subtitulos'
    this.since = 0;
    this.busy = () => null; // lo pone el server: texto de por qué hay que esperar, o null
    this.waitMs = 20000;
  }

  get paused() { return !!(this.settings && this.settings.get('paused')); }
  setPaused(on) {
    if (!this.settings) return;
    this.settings.set('paused', !!on);
    this.settings.saveNow();
  }

  // Por qué no puede empezar ahora un trabajo de fondo (o null si puede).
  reason(name) {
    if (this.paused) return 'pausado';
    if (this.holder && this.holder !== name) return `turno de ${this.holder}`;
    return this.busy() || null;
  }

  // Toma el turno si se puede. true = adelante.
  take(name) {
    if (this.reason(name)) return false;
    if (this.holder !== name) { this.holder = name; this.since = Date.now(); }
    return true;
  }

  free(name) {
    if (this.holder === name) { this.holder = null; this.since = 0; }
  }

  // Espera el turno (revisando cada tanto). Devuelve false si `stop()` dice que ya no hace falta.
  async wait(name, stop = () => false) {
    for (;;) {
      if (stop()) return false;
      if (this.take(name)) return true;
      await sleep(this.waitMs);
    }
  }

  // Corre fn con el turno tomado y lo suelta al terminar.
  async run(name, fn) {
    await this.wait(name);
    try { return await fn(); } finally { this.free(name); }
  }

  status() {
    return { paused: this.paused, holder: this.holder, since: this.since || null, waiting: this.holder ? null : this.reason('') };
  }
}

module.exports = { Fondo };
