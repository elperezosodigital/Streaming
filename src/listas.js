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

// Los pedidos del Top 100 (charts.js) son miles por los géneros: se reparten en 4 listas de tamaño parecido.
// El género sale de la nota del pedido ("Apple Music · Rock · #12"). Lo que no es de las otras tres
// (Global, Costa Rica, pop, latina, hip-hop, R&B, dance, electrónica o un género nuevo) queda en "Top 100".
const TOP100 = 'Top 100';
const TOP100_PARTES = [
  { nombre: 'Top 100 Blues y jazz', genero: /^(blues|jazz)$/ },
  { nombre: 'Top 100 Rock country y reggae', genero: /^(rock|country|reggae)$|^alternativ|metal/ },
  { nombre: 'Top 100 Clásica niños y fiestas', genero: /^clasica|nin[oa]s|infantil|inspiracion|cristian|festiv|navid|holiday/ },
];
const esTop100 = (r) => r.userId === 'top100';
function parteTop100(nota) {
  const genero = norm(String(nota || '').split(' · ')[1]);
  const p = TOP100_PARTES.find((x) => x.genero.test(genero));
  return p ? p.nombre : TOP100;
}
// De quién es la lista donde va un pedido: la de quien lo pidió, o la parte del Top 100 que le toca.
const duenoDeLista = (r) => (esTop100(r) ? parteTop100(r.note) : r.userName);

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
    this.top100Listo = false; // ya se repartió la lista "Top 100" vieja (se revisa una vez por arranque)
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
    const nombre = await this.listaDe(duenoDeLista(r));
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
        const nombre = await this.listaDe(duenoDeLista(r));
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

  // Lee una lista. Si no existe, vacía.
  async leer(nombre) {
    const r = await this.pedir('GET', `/listas/${encodeURIComponent(nombre)}`);
    if (r.code === 404) return [];
    if (r.code !== 200) throw new Error(`Listas respondió ${r.code}`);
    return Array.isArray(r.datos) ? r.datos : (r.datos ? [r.datos] : []);
  }

  async guardar(nombre, items) {
    const r = await this.pedir('POST', `/listas/${encodeURIComponent(nombre)}`, items);
    if (r.code !== 200) throw new Error(`Listas no guardó (${r.code})`);
  }

  // La lista "Top 100" de antes tenía todo junto: pasa cada canción a la parte que le toca.
  // Primero se escriben las partes y solo después se quitan de "Top 100", así un corte a la mitad no pierde nada
  // (al reintentar no se duplica). Lo que no tiene pedido (agregado a mano) se queda en "Top 100".
  async dividirTop100() {
    if (this.top100Listo) return;
    const destino = new Map();
    for (const r of this.requests.list()) {
      const item = esTop100(r) && itemDePedido(r);
      if (item && parteTop100(r.note) !== TOP100) destino.set(clave(item), parteTop100(r.note));
    }
    if (destino.size) {
      const vieja = await this.listaDe(TOP100);
      const partes = new Map();
      for (const x of await this.leer(vieja)) {
        const parte = x && destino.get(clave(x));
        if (!parte) continue;
        if (!partes.has(parte)) partes.set(parte, []);
        partes.get(parte).push(x);
      }
      const pasadas = new Set();
      for (const [parte, items] of partes) {
        const nombre = await this.listaDe(parte);
        const lista = await this.leer(nombre);
        const hay = new Set(lista.filter(Boolean).map(clave));
        const nuevas = items.filter((x) => !hay.has(clave(x)) && hay.add(clave(x)));
        if (nuevas.length) await this.guardar(nombre, [...lista, ...nuevas]);
        items.forEach((x) => pasadas.add(clave(x)));
        this.log(`Lista "${nombre}": ${nuevas.length} canciones que estaban en "${vieja}"`);
      }
      // Se vuelve a leer por si alguien la cambió mientras tanto.
      if (pasadas.size) await this.guardar(vieja, (await this.leer(vieja)).filter((x) => !(x && pasadas.has(clave(x)))));
    }
    this.top100Listo = true;
  }

  // Pasa todos los pedidos pendientes que todavía no están en una lista. Si Listas está apagada,
  // se intenta de nuevo más tarde.
  sincronizar() {
    if (!this.activo) return Promise.resolve();
    this.cola = this.cola.then(async () => {
      try { await this.dividirTop100(); } catch (e) {
        this.log(`No se pudo dividir la lista "${TOP100}": ${e.message}. Se reintenta en unos minutos.`);
        return;
      }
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

module.exports = { Listas, nombreDeLista, itemDePedido, parteTop100, norm };
