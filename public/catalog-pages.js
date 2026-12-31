// Transporte paginado reutilizado en web, escritorio y TV (compatible con navegadores antiguos).
(function(root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TicoCatalogPages = factory();
})(typeof globalThis === 'object' ? globalThis : this, function() {
  'use strict';
  function fail(message) { var err = new Error(message); err.catalogPage = true; throw err; }
  function integer(value) { return typeof value === 'number' && isFinite(value) && value >= 0 && Math.floor(value) === value; }
  function validate(body, offset, showOffset, expected) {
    var page = body && body.page;
    if (!page || !Array.isArray(body.items) || !Array.isArray(body.shows) ||
        !integer(page.limit) || page.limit < 1 || page.limit > 2000 ||
        !integer(page.totalItems) || !integer(page.totalShows) || page.totalItems > 2000000 || page.totalShows > 2000000 ||
        page.offset !== offset || page.showOffset !== showOffset || typeof page.catalogTag !== 'string' || !page.catalogTag) fail('Página de biblioteca inválida');
    if (expected && (page.catalogTag !== expected.catalogTag || page.limit !== expected.limit ||
        page.totalItems !== expected.totalItems || page.totalShows !== expected.totalShows)) fail('Instantánea de biblioteca distinta');
    var itemCount = Math.min(page.limit, Math.max(0, page.totalItems - offset));
    var showCount = Math.min(page.limit, Math.max(0, page.totalShows - showOffset));
    if (body.items.length !== itemCount || body.shows.length !== showCount ||
        page.nextOffset !== (offset + itemCount < page.totalItems ? offset + itemCount : null) ||
        page.nextShowOffset !== (showOffset + showCount < page.totalShows ? showOffset + showCount : null)) fail('Página incompleta');
    return page;
  }
  function load(request, size) {
    size = size || 1000;
    function once() {
      return Promise.resolve().then(function() { return request('/api/library?limit=' + size); }).then(function(first) {
        if (!first || !first.body || !Array.isArray(first.body.items) || !Array.isArray(first.body.shows)) fail('Biblioteca incompleta');
        if (!first.body.page) return first; // servidor antiguo
        var page = validate(first.body, 0, 0);
        var expected = page, data = first.body;
        delete data.page;
        // Solo una página en vuelo: no agota la memoria ni la red de las teles antiguas.
        function next() {
          if (page.nextOffset === null && page.nextShowOffset === null) {
            if (data.items.length !== expected.totalItems || data.shows.length !== expected.totalShows) fail('Biblioteca incompleta');
            return {body:data, tag:expected.catalogTag, etag:first.fullEtag || null};
          }
          var offset = page.nextOffset === null ? expected.totalItems : page.nextOffset;
          var showOffset = page.nextShowOffset === null ? expected.totalShows : page.nextShowOffset;
          var url = '/api/library?limit=' + expected.limit + '&offset=' + offset + '&showOffset=' + showOffset + '&snapshot=' + encodeURIComponent(expected.catalogTag);
          return request(url).then(function(r) {
            page = validate(r.body, offset, showOffset, expected);
            // push en vez de concat: evita copiar todo el catálogo en cada página.
            for (var i = 0; i < r.body.items.length; i++) data.items.push(r.body.items[i]);
            for (var j = 0; j < r.body.shows.length; j++) data.shows.push(r.body.shows[j]);
            return next();
          });
        }
        return next();
      });
    }
    function retryable(error) { return error && (error.status === 409 || error.catalogPage === true); }
    return once().catch(function(error) {
      if (!retryable(error)) throw error;
      return once().catch(function(second) {
        if (!retryable(second)) throw second;
        return request('/api/library').then(function(full) {
          if (!full || !full.body || full.body.page || !Array.isArray(full.body.items) || !Array.isArray(full.body.shows)) fail('Biblioteca completa inválida');
          return full;
        });
      });
    });
  }
  return {load:load, validate:validate};
});
