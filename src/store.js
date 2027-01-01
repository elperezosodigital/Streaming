// Pequeño almacén clave/valor guardado en un archivo JSON (sin base de datos).
'use strict';

const fs = require('fs');
const path = require('path');

// Cada cuánto se refresca la copia anterior (<archivo>.bak) de un almacén que cambia seguido.
const BAK_EVERY = 5 * 60 * 1000;
const BAK_ALWAYS_UNDER = 1024 * 1024;

class JsonStore {
  constructor(file) {
    this.file = file;
    this.data = {};
    this.timer = null;
    this.bakAt = 0; // cuándo se hizo la última copia anterior
    this.fails = 0; // guardados seguidos que no se pudieron hacer
    // true = sus cambios no alteran lo que se ve de la biblioteca (avance, sesiones…): ver src/memo.js.
    this.quiet = false;
    // true = se puede volver a sacar de los archivos (etiquetas). Guardarlo cuesta según su tamaño y detiene al
    // servidor mientras escribe: en un análisis largo se guarda menos seguido cuanto más tarda.
    this.derived = false;
    this.lastWrite = 0;
    this.turn = 0; // el guardado más nuevo manda: uno viejo que termina tarde no lo pisa
    this.load();
  }

  // Lee el archivo. Si está dañado (un corte de luz a media escritura lo deja vacío o a medias), NO se arranca
  // en blanco: se usa la copia anterior (<archivo>.bak) y el dañado se aparta con otro nombre para poder
  // revisarlo. Antes, un users.json dañado dejaba el servidor sin cuentas y cualquiera podía crearse un
  // administrador; y el primer guardado borraba para siempre lo que hubiera.
  load() {
    let text;
    try {
      text = fs.readFileSync(this.file, 'utf8');
    } catch (err) {
      if (err.code !== 'ENOENT') console.warn(`[datos] No se pudo leer ${this.file}: ${err.message}`);
      return;
    }
    const parsed = parseObject(text);
    if (parsed) { this.data = parsed; return; }
    const aside = `${this.file}.danado-${Date.now()}`;
    try { fs.copyFileSync(this.file, aside); } catch {}
    let bak = null;
    try { bak = parseObject(fs.readFileSync(`${this.file}.bak`, 'utf8')); } catch {}
    if (bak) {
      this.data = bak;
      console.warn(`[datos] ${path.basename(this.file)} estaba dañado: se recuperó de la copia anterior (.bak). El dañado quedó en ${path.basename(aside)}.`);
      // Se repone el archivo bueno sin tocar la copia anterior (el que está en el disco es el dañado).
      try { this.write(false); } catch (err) { console.warn(`[datos] No se pudo reponer ${this.file}: ${err.message}`); }
    } else {
      console.warn(`[datos] ${path.basename(this.file)} estaba dañado y no hay copia anterior: empieza vacío. El dañado quedó en ${path.basename(aside)}.`);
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
    JsonStore.changes++;
    if (!this.quiet) JsonStore.libChanges++;
    if (this.timer) return;
    this.timer = setTimeout(() => (this.derived ? this.saveAside() : this.saveNow()), this.derived ? Math.min(30000, Math.max(1000, this.lastWrite * 50)) : 1000);
  }

  // Igual que saveNow, pero sin detener al servidor mientras el disco trabaja. Solo para lo que se puede volver a sacar.
  async saveAside() {
    this.timer = null;
    const turn = ++this.turn, started = Date.now(), tmp = `${this.file}.aparte.tmp`;
    try {
      await fs.promises.mkdir(path.dirname(this.file), { recursive: true });
      const text = JSON.stringify(this.data);
      const out = await fs.promises.open(tmp, 'w');
      try { await out.writeFile(text); await out.sync().catch(() => {}); } finally { await out.close(); }
      if (Date.now() - this.bakAt > BAK_EVERY) await fs.promises.copyFile(this.file, `${this.file}.bak`).then(() => { this.bakAt = Date.now(); }, () => {});
      if (turn === this.turn) fs.renameSync(tmp, this.file);
      this.lastWrite = Date.now() - started;
    } catch {
      if (turn === this.turn) this.saveNow(); // avisa y vuelve a intentar
    }
  }

  // Nunca lanza un error: si no se puede escribir (disco lleno, antivirus con el archivo agarrado, disco
  // desconectado), lo dice en el registro y lo vuelve a intentar. Antes, ese error tumbaba todo el servidor.
  saveNow() {
    clearTimeout(this.timer);
    this.timer = null;
    this.turn++;
    try {
      const started = Date.now();
      this.write();
      this.lastWrite = Date.now() - started;
      if (this.fails) console.log(`[datos] ${path.basename(this.file)} se volvió a guardar bien.`);
      this.fails = 0;
      return true;
    } catch (err) {
      this.fails++;
      // Un aviso al fallar y después uno cada tanto, para no llenar el registro.
      if (this.fails === 1 || this.fails % 20 === 0) console.error(`[datos] No se pudo guardar ${this.file}: ${err.message}. Se intenta de nuevo en unos segundos.`);
      this.timer = setTimeout(() => this.saveNow(), Math.min(60000, 3000 * this.fails));
      if (this.timer.unref) this.timer.unref();
      return false;
    }
  }

  write(refreshBak = true) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    // Si el temporal de siempre está bloqueado, se prueba con otro nombre.
    const tmp = this.fails % 2 ? `${this.file}.${process.pid}.tmp` : `${this.file}.tmp`;
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeFileSync(fd, JSON.stringify(this.data));
      // Que llegue de verdad al disco antes de reemplazar el bueno: sin esto, un corte de luz justo después
      // puede dejar el archivo vacío.
      try { fs.fsyncSync(fd); } catch {}
    } finally { fs.closeSync(fd); }
    // Copia anterior: lo último que se sabe que estaba bien (se leyó o se escribió entero). Los archivos
    // chicos (cuentas, sesiones, avance) la refrescan en cada guardado; los grandes, cada 5 minutos.
    let small = false;
    try { small = fs.statSync(this.file).size < BAK_ALWAYS_UNDER; } catch {}
    if (refreshBak && (small || Date.now() - this.bakAt > BAK_EVERY)) {
      try { fs.copyFileSync(this.file, `${this.file}.bak`); this.bakAt = Date.now(); } catch {}
    }
    fs.renameSync(tmp, this.file);
  }
}

// Cuenta todos los cambios de todos los almacenes: quien guarda respuestas ya armadas (src/memo.js) sabe con
// esto si algo cambió desde que las armó.
JsonStore.changes = 0;
JsonStore.libChanges = 0;

function parseObject(text) {
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch { return null; }
}

module.exports = { JsonStore };
