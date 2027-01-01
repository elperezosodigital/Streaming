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
  // Una consulta conserva solo una página. Cada cambio de pantalla/filtro invalida
  // la solicitud anterior, incluso si el transporte no admite AbortController.
  function querySession(request, params) {
    var page = null, sequence = 0, controller = null;
    function cancel() {
      sequence++;
      if (controller) controller.abort();
      controller = null;
    }
    function check(body, offset, previous) {
      if (body && !body.page && Array.isArray(body.items) && Array.isArray(body.shows)) {
        var legacy = new Error('Servidor anterior'); legacy.legacy = true; throw legacy;
      }
      var p = body && body.page;
      if (!p || !Array.isArray(body.rows) || typeof p.snapshot !== 'string' || !/^[a-zA-Z0-9_-]{43}$/.test(p.snapshot) ||
          p.limit !== params.limit || p.offset !== offset || !integer(p.total) || p.total > 2000000 ||
          offset > p.total || body.rows.length !== Math.min(p.limit, p.total - offset) ||
          p.nextOffset !== (offset + body.rows.length < p.total ? offset + body.rows.length : null) ||
          (previous && (previous.snapshot !== p.snapshot || previous.total !== p.total))) fail('Consulta de pantalla inválida');
      var ids = new Set();
      body.rows.forEach(function(row) {
        if (!row || typeof row.id !== 'string' || !row.id || ids.has(row.id)) fail('Fila inválida');
        ids.add(row.id);
      });
      return p;
    }
    function go(offset) {
      if (offset > 0 && !page) offset = 0;
      cancel();
      var seq = sequence;
      controller = typeof AbortController === 'function' ? new AbortController() : null;
      var signal = controller && controller.signal;
      function active() {
        if (seq !== sequence) { var err = new Error('Consulta cancelada'); err.cancelled = true; throw err; }
      }
      function fetchPage(start, previous) {
        active();
        var url = '/api/library?view=' + encodeURIComponent(params.view) + '&limit=' + params.limit + '&offset=' + start;
        ['q','library','id','sort','genre','mine','atmos'].forEach(function(k) { if (params[k]) url += '&' + k + '=' + encodeURIComponent(params[k]); });
        if (previous) url += '&snapshot=' + encodeURIComponent(previous.snapshot);
        return Promise.resolve().then(function() { active(); return request(url, signal); }).then(function(body) {
          active();
          page = check(body, start, previous);
          return body;
        });
      }
      return fetchPage(offset, offset === 0 ? null : page).catch(function(err) {
        active();
        // Nunca mezclar viejas y nuevas páginas: si pierde el cursor, vuelve al inicio una sola vez.
        if (err && err.status === 409 && offset > 0) { page = null; return fetchPage(0, null); }
        throw err;
      });
    }
    return { go:go, cancel:cancel };
  }
  function movieBoot(body, id) {
    if (!body || !body.context || !body.context.me || body.context.publicMode || !body.row ||
        body.row.category !== 'movie' || (body.row.id !== id && !(Array.isArray(body.row.versions) && body.row.versions.some(function(v) { return v && v.id === id; })))) return null;
    return Object.assign({}, body.context, { items: [body.row], shows: [] });
  }
  function loadForMovie(request, id, stillCurrent) {
    function full() { return load(request, 2000).then(function(catalog) { return {catalog:catalog, partial:null}; }); }
    return Promise.resolve().then(function() { return request('/api/library?view=detail&boot=1&id=' + encodeURIComponent(id)); }).then(function(response) {
      var body = response.body;
      var lib = movieBoot(body, id);
      if (lib && stillCurrent()) return { catalog: {body:lib, tag:null, etag:null}, partial:id };
      if (body && Array.isArray(body.items) && Array.isArray(body.shows) && !body.page) return {catalog:response, partial:null};
      return full();
    }, function(e) { if (e.status !== 404) throw e; return full(); });
  }
  function homeBoot(body) {
    if (!body || !body.context || !body.context.me || typeof body.context.me.id !== 'string' || !body.counts || !Array.isArray(body.genres) || body.genres.length > 12) return null;
    var groups = ['movies','shows','albums','artists'];
    for (var g = 0; g < groups.length; g++) {
      var k = groups[g];
      if (!Array.isArray(body[k]) || body[k].length > 24 || !integer(body.counts[k]) || body.counts[k] < body[k].length) return null;
      var ids = new Set();
      for (var i = 0; i < body[k].length; i++) {
        var row = body[k][i];
        if (!row || typeof row.id !== 'string' || !row.id || ids.has(row.id)) return null;
        ids.add(row.id);
      }
    }
    if (!integer(body.counts.music)) return null;
    return Object.assign({}, body.context, { items:body.movies, shows:body.shows });
  }
  function loadForHome(request, stillCurrent) {
    function full() { return load(request, 2000).then(function(catalog) { return {catalog:catalog, home:null}; }); }
    return Promise.resolve().then(function() { return request('/api/library?view=home&boot=1'); }).then(function(response) {
      var body = response.body;
      var lib = homeBoot(body);
      if (lib && stillCurrent()) return {catalog:{body:lib, tag:null, etag:null}, home:body};
      if (body && Array.isArray(body.items) && Array.isArray(body.shows) && !body.page) return {catalog:response, home:null};
      if (lib) return full();
      fail('Inicio de catálogo inválido');
    }, function(e) { if (e.status !== 400 && e.status !== 404) throw e; return full(); });
  }
  // Sólo fichas solicitadas; las versiones canónicas se vinculan a sus IDs pedidos.
  function details(request, ids, stillCurrent) {
    var clean = Array.from(new Set(ids.filter(function(id) { return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(id); })));
    var result = new Map();
    function active() { if (stillCurrent && !stillCurrent()) { var e = new Error('Consulta cancelada'); e.cancelled = true; throw e; } }
    function batch(offset) {
      active();
      if (offset >= clean.length) return result;
      var keys = clean.slice(offset, offset + 60), wanted = new Set(keys);
      return Promise.resolve(request('/api/library?view=details&ids=' + encodeURIComponent(keys.join(',')))).then(function(body) {
        active();
        if (!body || !Array.isArray(body.rows) || body.rows.length > keys.length) fail('Fichas de catálogo inválidas');
        var returned = new Set();
        body.rows.forEach(function(row) {
          if (!row || typeof row.id !== 'string' || returned.has(row.id)) fail('Ficha inválida');
          returned.add(row.id);
          var matched = false;
          if (wanted.has(row.id)) { result.set(row.id, row); matched = true; }
          (Array.isArray(row.versions) ? row.versions : []).forEach(function(v) {
            if (v && wanted.has(v.id)) { result.set(v.id, row); matched = true; }
          });
          if (!matched) fail('Ficha no solicitada');
        });
        return batch(offset + 60);
      });
    }
    return Promise.resolve().then(function() { return batch(0); });
  }
  // Una cola explícita se reúne sólo al abrir su álbum/serie, comprobando continuidad e IDs entre páginas.
  function collect(request, params, stillCurrent) {
    var rows = [], seen = new Set(), offset = 0, snapshot = null, total = null;
    var limit = params.limit || 120;
    function active() { if (stillCurrent && !stillCurrent()) { var e = new Error('Consulta cancelada'); e.cancelled = true; throw e; } }
    function next() {
      active();
      var url = '/api/library?view=' + encodeURIComponent(params.view) + '&limit=' + limit + '&offset=' + offset;
      if (params.id) url += '&id=' + encodeURIComponent(params.id);
      if (params.mine) url += '&mine=1';
      if (params.q) url += '&q=' + encodeURIComponent(params.q);
      if (params.sort) url += '&sort=' + encodeURIComponent(params.sort);
      if (snapshot) url += '&snapshot=' + encodeURIComponent(snapshot);
      return Promise.resolve(request(url)).then(function(body) {
        active();
        var p = body && body.page;
        if (!p || !Array.isArray(body.rows) || p.limit !== limit || p.offset !== offset || !integer(p.total) ||
            p.total > 2000000 || p.total < offset || (total !== null && p.total !== total) ||
            typeof p.snapshot !== 'string' || !/^[a-zA-Z0-9_-]{43}$/.test(p.snapshot) || (snapshot && p.snapshot !== snapshot) ||
            body.rows.length !== Math.min(limit,p.total-offset) ||
            p.nextOffset !== (offset + body.rows.length < p.total ? offset + body.rows.length : null)) fail('Cola de catálogo inválida');
        body.rows.forEach(function(row) {
          if (!row || typeof row.id !== 'string' || !row.id || seen.has(row.id) || (params.view === 'episodes' && row.showId !== params.id)) fail('Fila de cola inválida');
          seen.add(row.id); rows.push(row);
        });
        total = p.total; snapshot = p.snapshot;
        if (p.nextOffset === null) return rows;
        offset = p.nextOffset;
        return next();
      });
    }
    return Promise.resolve().then(next);
  }
  return {load:load, validate:validate, querySession:querySession, movieBoot:movieBoot, loadForMovie:loadForMovie,
    homeBoot:homeBoot, loadForHome:loadForHome, details:details, collect:collect};
});
