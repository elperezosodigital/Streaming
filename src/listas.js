// Pasa los pedidos de música a TicoVibes Listas (la página del celular, puerto 8765 en el mismo server).
// Cada pedido se AGREGA a la lista de descargas de quien lo pidió; si esa persona no tiene lista, se crea.
// Esto solo escribe en la lista: nada se descarga solo. Las descargas las escoge el administrador a mano.
'use strict';

// Mismo nombre válido que usa TicoVibes Listas para sus archivos.
const NOMBRE = /^[\p{L}\p{N} _-]{1,60}$/u;
// Igual que la página de Listas: sin tildes, minúsculas, solo letras y números.
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const clave = (x) => `${norm(x.t)}|${norm(x.a)}`;

// Nombre de lista para un usuario: se quitan los caracteres que Listas no acepta.
function nombreDeLista(userName) {
  const n = String(userName || '').replace(/[^\p{L}\p{N} _-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60).trim();
  return NOMBRE.test(n) ? n : null;
}

// Lo que se escribe en la lista: { t: título, a: artista }. Un pedido de artista entero queda con el
// artista como título, para que la lupa de Listas busque solo el nombre del artista.
function itemDePedido(r) {
  if (r.kind === 'pelicula' || r.kind === 'serie') return null; // Listas es solo para música
  const a = r.artist || '';
  const t = r.kind === 'artista' ? a : (r.title || '');
  if (!t) return null;
  return { t, a: r.kind === 'artista' ? '' : a };
}

class Listas {
  // url: dirección de TicoVibes Listas (por defecto http://127.0.0.1:8765). Vacía = apagado.
  constructor({ url, requests, fetchImpl, log } = {}) {
    this.url = String(url || '').replace(/\/+$/, '');
    this.requests = requests;
    this.fetch = fetchImpl || globalThis.fetch;
    this.log = log || ((m) => console.log(`[listas] ${m}`));
    this.cola = Promise.resolve(); // una cosa a la vez, para no pisar la misma lista
    this.timer = null;
  }

  get activo() { return !!this.url && typeof this.fetch === 'function'; }

  async pedir(metodo, ruta, cuerpo) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 10000);
    try {
      const res = await this.fetch(this.url + ruta, {
        method: metodo, signal: ctl.signal,
        headers: cuerpo ? { 'Content-Type': 'application/json' } : undefined,
        body: cuerpo ? JSON.stringify(cuerpo) : undefined,
      });
      const texto = await res.text();
      let datos = null; try { datos = JSON.parse(texto); } catch { /* vacío */ }
      return { code: res.status, datos };
    } finally { clearTimeout(t); }
  }

  // Busca la lista existente del usuario sin importar tildes ni mayúsculas ("Hernán" usa "Hernan").
  async listaDe(userName) {
    const r = await this.pedir('GET', '/listas');
    if (r.code !== 200) throw new Error(`Listas respondió ${r.code}`);
    const nombres = Array.isArray(r.datos) ? r.datos : (r.datos ? [r.datos] : []);
    const buscado = norm(userName);
    return nombres.find((n) => norm(n) === buscado) || nombreDeLista(userName);
  }

  // Agrega un pedido a la lista de su dueño. Devuelve true si quedó en la lista (nuevo o ya estaba).
  async agregar(r) {
    const item = itemDePedido(r);
    if (!item) return true; // nada que agregar
    const nombre = await this.listaDe(r.userName);
    if (!nombre) { this.log(`"${r.userName}" no sirve como nombre de lista; pedido ${r.id} sin pasar`); return true; }
    const ruta = `/listas/${encodeURIComponent(nombre)}`;
    const actual = await this.pedir('GET', ruta);
    if (actual.code !== 200 && actual.code !== 404) throw new Error(`Listas respondió ${actual.code}`);
    let lista = actual.code === 200 ? actual.datos : [];
    if (!Array.isArray(lista)) lista = lista ? [lista] : [];
    if (lista.some((x) => x && clave(x) === clave(item))) return true; // ya estaba: sin duplicados
    const guardar = await this.pedir('POST', ruta, [...lista, item]);
    if (guardar.code !== 200) throw new Error(`Listas no guardó (${guardar.code})`);
    this.log(`${actual.code === 404 ? 'Lista nueva' : 'Lista'} "${nombre}": + ${item.a ? item.a + ' - ' : ''}${item.t}`);
    return true;
  }

  // El pedido ya llegó a la biblioteca: se quita de la lista de su dueño para no bajarlo otra vez.
  // Si Listas no responde, se deja: es solo para no repetir descargas.
  quitar(r) {
    const item = itemDePedido(r);
    if (!this.activo || !item) return Promise.resolve(false);
    const tarea = this.cola.then(async () => {
      try {
        const nombre = await this.listaDe(r.userName);
        if (!nombre) return false;
        const ruta = `/listas/${encodeURIComponent(nombre)}`;
        const actual = await this.pedir('GET', ruta);
        if (actual.code !== 200) return false;
        const lista = Array.isArray(actual.datos) ? actual.datos : (actual.datos ? [actual.datos] : []);
        const queda = lista.filter((x) => !(x && clave(x) === clave(item)));
        if (queda.length === lista.length) return false;
        const guardar = await this.pedir('POST', ruta, queda);
        if (guardar.code !== 200) throw new Error(`Listas no guardó (${guardar.code})`);
        this.log(`Lista "${nombre}": - ${item.a ? item.a + ' - ' : ''}${item.t} (ya está en la biblioteca)`);
        return true;
      } catch (e) {
        this.log(`No se pudo quitar el pedido ${r.id} de la lista: ${e.message}`);
        return false;
      }
    });
    this.cola = tarea.then(() => {}, () => {});
    return tarea;
  }

  // Pasa todos los pedidos pendientes que todavía no están en una lista. Si Listas está apagada,
  // se intenta de nuevo más tarde.
  sincronizar() {
    if (!this.activo) return Promise.resolve();
    this.cola = this.cola.then(async () => {
      for (const r of this.requests.list()) {
        if (r.status !== 'pendiente' || r.listed) continue;
        try {
          if (await this.agregar(r)) this.requests.markListed(r.id);
        } catch (e) {
          this.log(`No se pudo pasar el pedido ${r.id}: ${e.message}. Se reintenta en unos minutos.`);
          return; // Listas no responde: no tiene caso seguir ahora
        }
      }
    });
    return this.cola;
  }

  start(cadaMs = 10 * 60 * 1000) {
    if (!this.activo) return;
    this.sincronizar();
    this.timer = setInterval(() => this.sincronizar(), cadaMs);
    this.timer.unref?.();
  }

  stop() { clearInterval(this.timer); this.timer = null; }
}

module.exports = { Listas, nombreDeLista, itemDePedido, norm };
