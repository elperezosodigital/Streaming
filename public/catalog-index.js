// Índices compartidos por las vistas. Se construyen una vez por instantánea de la biblioteca.
'use strict';

(function (root, factory) {
  const catalog = factory();
  if (typeof module === 'object' && module.exports) module.exports = catalog;
  else root.TicoCatalog = catalog;
})(globalThis, function () {
  const collator = new Intl.Collator('es', { numeric: true, sensitivity: 'base' });
  const compare = (a, b) => collator.compare(String(a), String(b));
  const compareEpisode = (a, b) => (a.season - b.season) ||
    ((a.episode ?? 1e9) - (b.episode ?? 1e9)) || compare(a.title, b.title);
  const empty = Object.freeze([]);

  function buildIndex(items) {
    const byId = new Map();
    const versionMain = new Map();
    const byShow = new Map();
    const sorted = new Map();
    for (const item of items) {
      byId.set(item.id, item);
      for (const version of item.versions || []) versionMain.set(version.id, item);
      if (item.showId != null) {
        let group = byShow.get(item.showId);
        if (!group) byShow.set(item.showId, group = []);
        group.push(item);
      }
    }
    function forShow(id) { return byShow.get(id) || empty; }
    function episodes(id) {
      if (!sorted.has(id) && byShow.has(id)) sorted.set(id, forShow(id).slice().sort(compareEpisode));
      // Las vistas pueden ordenar/editar su lista sin dañar el índice compartido.
      return (sorted.get(id) || empty).slice();
    }
    return { byId, versionMain, forShow, episodes };
  }
  return { buildIndex, compare };
});
