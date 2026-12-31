// Protocolo de cambios por id, compartido por el servidor (pruebas) y el navegador.
'use strict';
(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TicoCatalogSync = api;
})(typeof globalThis === 'object' ? globalThis : this, function() {
  function index(rows) {
    if (!Array.isArray(rows)) throw new Error('Catálogo inválido');
    const map = new Map();
    for (const row of rows) {
      if (!row || typeof row.id !== 'string' || !row.id || map.has(row.id)) throw new Error('Id inválido o duplicado');
      map.set(row.id, row);
    }
    return map;
  }
  function diffRows(before, after) {
    const old = index(before), next = index(after);
    const upsert = [];
    for (const [id, item] of next) {
      if (!old.has(id) || JSON.stringify(old.get(id)) !== JSON.stringify(item)) upsert.push(item);
    }
    const sameOrder = before.length === after.length && before.every((x, i) => x.id === after[i].id);
    return { upsert, order: sameOrder ? null : [...next.keys()] };
  }
  function applyRows(before, patch) {
    const rows = index(before);
    const changed = index(patch.upsert);
    if (patch.order === null) {
      for (const [id, row] of changed) {
        if (!rows.has(id)) throw new Error('Alta sin orden');
        rows.set(id, row);
      }
      return [...rows.values()];
    }
    if (!Array.isArray(patch.order)) throw new Error('Orden inválido');
    for (const [id, row] of changed) rows.set(id, row);
    const seen = new Set();
    const result = patch.order.map(id => {
      if (seen.has(id) || !rows.has(id)) throw new Error('Orden incompleto');
      seen.add(id); return rows.get(id);
    });
    for (const id of changed.keys()) if (!seen.has(id)) throw new Error('Cambio sin orden');
    return result;
  }
  function diff(before, after) {
    return { items: diffRows(before.items, after.items), shows: diffRows(before.shows, after.shows) };
  }
  function apply(before, response, tag) {
    const { catalogDelta, ...rest } = response;
    if (!catalogDelta || catalogDelta.base !== tag) throw new Error('Base del catálogo obsoleta');
    return { ...before, ...rest, items: applyRows(before.items, catalogDelta.items), shows: applyRows(before.shows, catalogDelta.shows) };
  }
  return { diffRows, applyRows, diff, apply };
});
