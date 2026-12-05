// Pequeño almacén clave/valor guardado en un archivo JSON (sin base de datos).
'use strict';

const fs = require('fs');
const path = require('path');

class JsonStore {
  constructor(file) {
    this.file = file;
    this.data = {};
    this.timer = null;
    try {
      this.data = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') console.warn(`[datos] No se pudo leer ${file}: ${err.message}`);
    }
  }

  get(key) { return this.data[key]; }
  all() { return this.data; }

  set(key, value) {
    this.data[key] = value;
    this.saveSoon();
  }

  delete(key) {
    delete this.data[key];
    this.saveSoon();
  }

  // Agrupa muchas escrituras seguidas en una sola, y escribe de forma atómica.
  saveSoon() {
    if (this.timer) return;
    this.timer = setTimeout(() => this.saveNow(), 1000);
  }

  saveNow() {
    clearTimeout(this.timer);
    this.timer = null;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data));
    fs.renameSync(tmp, this.file);
  }
}

module.exports = { JsonStore };
