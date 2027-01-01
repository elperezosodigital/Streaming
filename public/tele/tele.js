// TicoVibes en la tele: Samsung (Tizen), LG (webOS), Vega y el navegador de cualquier tele.
//
// Todo se maneja con el control remoto: flechas, OK y Atrás. El foco salta al elemento más cercano
// en la dirección de la flecha (como en Netflix). Diseño tipo Netflix: menú a la izquierda,
// portada grande y filas de carátulas.
//
// Escrito sin async/await, sin «?.» ni «??» y sin grid de CSS: así anda en teles desde 2018
// (Samsung Tizen 4 y LG webOS 4 traen navegadores viejos).
//
// Los envoltorios de cada marca (tv-apps/samsung y tv-apps/lg) solo guardan la dirección del server
// y abren SERVER/tele/?app=samsung|lg. Como la página la sirve el server, cada actualización del
// server llega sola a la tele.
(function () {
  'use strict';

  // ---------- Básicos ----------
  var Q = {};
  location.search.replace(/^\?/, '').split('&').forEach(function (kv) {
    if (!kv) return;
    var i = kv.indexOf('=');
    Q[decodeURIComponent(i < 0 ? kv : kv.slice(0, i))] = i < 0 ? '' : decodeURIComponent(kv.slice(i + 1).replace(/\+/g, ' '));
  });
  var APP = Q.app || (window.tizen ? 'samsung' : (window.PalmSystem || window.webOS) ? 'lg' : 'web');
  var IS_TV = APP === 'samsung' || APP === 'lg';
  var DEVICE = { samsung: 'Tele Samsung', lg: 'Tele LG', vega: 'Fire TV (Vega)' }[APP] || 'Tele (navegador)';

  function store(k, v) {
    try {
      if (v === undefined) return localStorage.getItem('tico.' + k);
      if (v === null) localStorage.removeItem('tico.' + k); else localStorage.setItem('tico.' + k, v);
    } catch (e) { return null; }
  }
  var token = store('token') || '';
  var sessionGeneration = 0, showRequest=0;

  function el(tag, attrs) {
    var n = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k === 'style') n.setAttribute('style', v);
      else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c == null || c === false) continue;
      if (Array.isArray(c)) c.forEach(function (x) { if (x) n.appendChild(typeof x === 'string' ? document.createTextNode(x) : x); });
      else n.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
    }
    return n;
  }
  // Un elemento que se puede enfocar con el control: clase «f» y Enter = clic.
  function fbtn(cls, label, onclick) {
    return el('button', { class: 'f ' + (cls || ''), onclick: onclick }, label);
  }
  function withToken(url) {
    if (!token) return url;
    if (/^(?:https?:)?\/\//i.test(url)) {
      try { if (new URL(url, location.href).origin !== location.origin) return url; }
      catch (e) { return url; }
    }
    return url + (url.indexOf('?') < 0 ? '?' : '&') + 'token=' + encodeURIComponent(token);
  }
  function bgUrl(url) { return url ? 'background-image:url("' + withToken(url) + '")' : ''; }

  function api(path, opts) {
    opts = opts || {};
    var generation = sessionGeneration, sessionToken = token;
    var headers = { Accept: 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    if (opts.body) headers['Content-Type'] = 'application/json';
    return fetch(path, { method: opts.method || 'GET', headers: headers, credentials: 'same-origin',
      body: opts.body ? JSON.stringify(opts.body) : undefined, keepalive: !!opts.keepalive, signal: opts.signal || undefined })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (r.status === 401 && !opts.noLogin) { if (generation === sessionGeneration && sessionToken === token) showLogin(); var authError = new Error(j.error || 'Entra de nuevo'); authError.status = 401; throw authError; }
          if (!r.ok) { var e = new Error(j.error || ('Error ' + r.status)); e.status = r.status; e.body = j; throw e; }
          return j;
        });
      });
  }

  var toastTimer = 0;
  function toast(msg, ms) {
    var t = document.getElementById('toast');
    t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, ms || 4000);
  }

  function fmtTime(s) {
    s = Math.max(0, Math.floor(s || 0));
    var h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60;
    return (h ? h + ':' + (m < 10 ? '0' : '') : '') + m + ':' + (x < 10 ? '0' : '') + x;
  }
  function fmtDur(s) {
    if (!s) return '';
    var h = Math.floor(s / 3600), m = Math.round(s % 3600 / 60);
    return h ? h + ' h ' + m + ' min' : m + ' min';
  }
  function norm(s) {
    return String(s || '').toLowerCase().normalize ? String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '') : String(s || '').toLowerCase();
  }
  function shuffle(a) {
    a = a.slice();
    for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)); var t = a[i]; a[i] = a[j]; a[j] = t; }
    return a;
  }

  // La pantalla se diseñó a 1920×1080; si la tele reporta otro tamaño se escala todo.
  function fit() {
    var k = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
    document.body.style.transform = k === 1 ? '' : 'scale(' + k + ')';
    document.body.style.webkitTransform = document.body.style.transform;
  }
  window.addEventListener('resize', fit);

  // ---------- Estado ----------
  var S = { me: null, items: [], byId: {}, shows: [], showById: {}, episodes: Object.create(null), movies: [], songs: [], latest: Object.create(null), hasVideo: false, progress: {}, tv: [], radio: [], playlists: [] };
  var app = document.getElementById('app');

  function myList() {
    try { return JSON.parse(store('lista.' + (S.me ? S.me.id : '')) || '[]'); } catch (e) { return []; }
  }
  function toggleMyList(id,item) {
    var l = myList(), i = l.indexOf(id);
    if (i < 0) l.unshift(id); else l.splice(i, 1);
    store('lista.' + S.me.id, JSON.stringify(l));
    if(S.home){
      S.favourites=S.favourites.filter(function(x){return (x.kind==='show'?x.show.id:x.item.id)!==id;});
      if(i<0&&item)S.favourites.unshift(asTitle(item));
      S.favourites=S.favourites.slice(0,24);
    }
    return i < 0;
  }

  // ---------- Foco con las flechas ----------
  var layers = []; // capas encima de todo (diálogos, menú del reproductor): el foco no sale de la de arriba
  function scope() {
    if (layers.length) return layers[layers.length - 1];
    if (player.node) return player.node;
    return app;
  }
  function visible(n) { return n.offsetParent !== null || n === document.activeElement; }
  function focusables() {
    var list = scope().querySelectorAll('.f');
    var out = [];
    for (var i = 0; i < list.length; i++) if (!list[i].disabled && visible(list[i])) out.push(list[i]);
    return out;
  }
  function rect(n) { return n.getBoundingClientRect(); }
  function nearest(cur, dir) {
    var r = rect(cur), best = null, bestScore = Infinity;
    // El menú de la izquierda es aparte: desde el contenido solo se entra con ← (ver keydown).
    var nav = document.getElementById('nav');
    var inNav = !!(nav && nav.contains(cur));
    var cx = (r.left + r.right) / 2, cy = (r.top + r.bottom) / 2;
    focusables().forEach(function (c) {
      if (c === cur) return;
      if (nav && nav.contains(c) !== inNav) return;
      var o = rect(c);
      if (!o.width && !o.height) return;
      var ox = (o.left + o.right) / 2, oy = (o.top + o.bottom) / 2, main, cross;
      if (dir === 'right') { if (ox <= cx + 2 || o.left < r.left + 2) return; main = Math.max(0, o.left - r.right); cross = gap(o.top, o.bottom, r.top, r.bottom); }
      else if (dir === 'left') { if (ox >= cx - 2 || o.right > r.right - 2) return; main = Math.max(0, r.left - o.right); cross = gap(o.top, o.bottom, r.top, r.bottom); }
      else if (dir === 'down') { if (oy <= cy + 2 || o.top < r.top + 2) return; main = Math.max(0, o.top - r.bottom); cross = Math.abs(ox - cx) * 0.6 + gap(o.left, o.right, r.left, r.right); }
      else { if (oy >= cy - 2 || o.bottom > r.bottom - 2) return; main = Math.max(0, r.top - o.bottom); cross = Math.abs(ox - cx) * 0.6 + gap(o.left, o.right, r.left, r.right); }
      var score = dir === 'left' || dir === 'right' ? main + cross * 4 : main * 2 + cross;
      if (score < bestScore) { bestScore = score; best = c; }
    });
    return best;
  }
  function gap(a1, a2, b1, b2) { return a2 < b1 ? b1 - a2 : b2 < a1 ? a1 - b2 : 0; }

  var lastContent = null; // último elemento enfocado fuera del menú
  function focus(n) {
    if (!n) return;
    n.focus();
    var nav = document.getElementById('nav');
    if (nav) {
      var inNav = nav.contains(n);
      nav.className = inNav ? 'open' : '';
      if (!inNav && app.contains(n)) lastContent = n;
    }
    keepVisible(n);
  }
  // Mueve las filas y la pantalla para que lo enfocado se vea (sin animaciones de scroll del navegador).
  function keepVisible(n) {
    var track = closest(n, 'track');
    if (track) {
      var x = Math.max(0, n.offsetLeft - 24);
      var max = Math.max(0, track.scrollWidth - (track.parentNode.offsetWidth - 60));
      x = Math.min(x, max);
      track.style.transform = 'translateX(' + (-x) + 'px)';
      track.style.webkitTransform = track.style.transform;
    }
    var sc = closest(n, 'scroller');
    if (!sc) return;
    if (closest(n, 'hero') || closest(n, 'top-of-page')) { sc.scrollTop = 0; return; }
    var box = closest(n, 'row-wrap') || n;
    var top = 0, p = box;
    while (p && p !== sc) { top += p.offsetTop; p = p.offsetParent; }
    var h = box.offsetHeight, view = sc.clientHeight;
    if (top - sc.scrollTop < 120) sc.scrollTop = Math.max(0, top - 120);
    else if (top + h - sc.scrollTop > view - 60) sc.scrollTop = top + h - view + 60;
  }
  function closest(n, cls) {
    while (n && n !== document.body) { if (n.classList && n.classList.contains(cls)) return n; n = n.parentNode; }
    return null;
  }
  function focusFirst(root) {
    var f = (root || scope()).querySelector('.f');
    if (f) focus(f);
  }

  // ---------- Pantallas (con historial para Atrás) ----------
  var stack = []; // { node, focus, onBack, root }
  var catalogGridSessions = [];
  function cancelCatalogGrid(owner) {
    catalogGridSessions = catalogGridSessions.filter(function(x) {
      if (!owner || x.owner===owner) {x.session.cancel();return false;}
      return true;
    });
  }
  function current() { return stack[stack.length - 1]; }
  // root = pantalla del menú (Inicio, Series…). Las demás se apilan encima.
  function show(node, opts) {
    opts = opts || {};
    var cur = current();
    if (cur) { cur.focus = document.activeElement; cur.node.parentNode && cur.node.parentNode.removeChild(cur.node); }
    if (opts.root) { cancelCatalogGrid(); stack = []; }
    var entry = { node: node, root: !!opts.root, name: opts.name, onBack: opts.onBack };
    stack.push(entry);
    app.insertBefore(node, app.firstChild);
    renderNav(opts.root ? opts.name : null, !!opts.nav);
    if (opts.focus !== false) focusFirst(opts.focusIn || node);
    return entry;
  }
  function back() {
    if (layers.length) { closeLayer(); return true; }
    if (player.node) { player.close(); return true; }
    var cur = current();
    if (cur && cur.onBack && cur.onBack()) return true;
    if (stack.length > 1) {
      stack.pop();
      cancelCatalogGrid(cur);
      if (cur.node.parentNode) cur.node.parentNode.removeChild(cur.node);
      var prev = current();
      app.insertBefore(prev.node, app.firstChild);
      renderNav(prev.root ? prev.name : null, !!document.getElementById('nav'));
      if (prev.focus && document.body.contains(prev.focus)) focus(prev.focus); else focusFirst(prev.node);
      return true;
    }
    // En la pantalla principal: primero al menú, luego a Inicio y al final «¿Salir?».
    var nav = document.getElementById('nav');
    if (nav && !nav.contains(document.activeElement)) { focus(nav.querySelector('.item.on') || nav.querySelector('.item')); return true; }
    if (cur && cur.name !== 'inicio') { go('inicio'); return true; }
    return false;
  }
  window.ticoBack = function () { // para envoltorios (Vega): true si se manejó el Atrás
    if (back()) return true;
    return false;
  };

  function openLayer(node, first) {
    var prev = document.activeElement;
    node._prev = prev;
    (player.node || document.body).appendChild(node);
    layers.push(node);
    focus(first || node.querySelector('.f'));
  }
  function closeLayer() {
    var n = layers.pop();
    if (!n) return;
    if (n.parentNode) n.parentNode.removeChild(n);
    if (n._onClose) n._onClose();
    if (n._prev && document.body.contains(n._prev)) focus(n._prev); else focusFirst();
  }

  function exitApp() {
    // En las apps de Samsung y LG la página del server no siempre puede cerrar la app: vuelve al
    // lanzador (archivo de la app, con permiso de cerrarla) y él la cierra.
    if (Q.launcher) { location.href = Q.launcher + (Q.launcher.indexOf('?') < 0 ? '?' : '&') + 'salir=1'; return; }
    try { if (window.tizen) return tizen.application.getCurrentApplication().exit(); } catch (e) {}
    try { if (window.webOS && webOS.platformBack) return webOS.platformBack(); } catch (e) {}
    try { if (window.PalmSystem && PalmSystem.platformBack) return PalmSystem.platformBack(); } catch (e) {}
    window.close();
  }
  function askExit() {
    var d = el('div', { class: 'dialog' }, el('div', { class: 'box' }, el('h2', { text: '¿Salir de TicoVibes?' }),
      fbtn('btn primary', 'Salir', exitApp), fbtn('btn', 'Quedarme', closeLayer)));
    openLayer(d);
  }

  // ---------- Teclas del control ----------
  var KEY_BACK = { 8: 1, 27: 1, 461: 1, 10009: 1 };
  function keyName(e) {
    var k = e.keyCode;
    if (KEY_BACK[k] || e.key === 'Back' || e.key === 'GoBack' || e.key === 'BrowserBack' || e.key === 'Escape') return 'back';
    if (k === 37) return 'left'; if (k === 38) return 'up'; if (k === 39) return 'right'; if (k === 40) return 'down';
    if (k === 13 || k === 32 && !isInput(document.activeElement)) return 'ok';
    if (k === 415 || e.key === 'MediaPlay') return 'play';
    if (k === 19 || e.key === 'MediaPause') return 'pause';
    if (k === 10252 || k === 179 || e.key === 'MediaPlayPause') return 'playpause';
    if (k === 413 || e.key === 'MediaStop') return 'stop';
    if (k === 417 || k === 228 || e.key === 'MediaFastForward') return 'ff';
    if (k === 412 || k === 227 || e.key === 'MediaRewind') return 'rw';
    if (k === 10233 || k === 176 || e.key === 'MediaTrackNext') return 'next';
    if (k === 10232 || k === 177 || e.key === 'MediaTrackPrevious') return 'prev';
    return null;
  }
  function isInput(n) { return n && (n.tagName === 'INPUT' || n.tagName === 'TEXTAREA'); }

  document.addEventListener('keydown', function (e) {
    var k = keyName(e);
    if (!k) return;
    var a = document.activeElement;
    // En un campo de texto, Borrar (8) borra letras; Atrás de la tele sigue saliendo.
    if (isInput(a) && e.keyCode === 8) return;
    if (isInput(a) && (k === 'left' || k === 'right') && a.value) return;
    if (player.node && player.key(k, e)) { e.preventDefault(); return; }
    if (k === 'playpause' || k === 'play' || k === 'pause' || k === 'next' || k === 'prev' || k === 'stop') {
      if (music.key(k)) { e.preventDefault(); return; }
    }
    if (k === 'back') {
      e.preventDefault();
      if (!back() && !layers.length) {
        if (APP === 'lg' || APP === 'samsung') askExit();
      }
      return;
    }
    if (k === 'ok') {
      if (a && a.classList && a.classList.contains('f') && !isInput(a)) { e.preventDefault(); a.click(); }
      return;
    }
    if (k === 'left' || k === 'right' || k === 'up' || k === 'down') {
      e.preventDefault();
      var cur = a && a.classList && a.classList.contains('f') && scope().contains(a) ? a : null;
      if (!cur) { focusFirst(); return; }
      var nav = document.getElementById('nav');
      // Del menú a la derecha: vuelve a donde estaba.
      if (k === 'right' && nav && nav.contains(cur) && lastContent && document.body.contains(lastContent) && visible(lastContent)) { focus(lastContent); return; }
      var n = nearest(cur, k);
      if (!n && k === 'left' && nav && !nav.contains(cur) && !layers.length && !player.node) n = nav.querySelector('.item.on') || nav.querySelector('.item');
      if (nav && nav.contains(cur) && (k === 'left')) n = null;
      if (n) focus(n);
    }
  });
  document.addEventListener('click', function (e) {
    // Con mouse o el puntero del control LG: lo que se toca queda enfocado.
    var n = closest(e.target, 'f');
    if (n && n !== document.activeElement) focus(n);
  }, true);

  // Samsung: las teclas de reproducción hay que pedirlas.
  if (window.tizen && tizen.tvinputdevice) {
    try {
      tizen.tvinputdevice.registerKeyBatch(['MediaPlayPause', 'MediaPlay', 'MediaPause', 'MediaStop', 'MediaFastForward', 'MediaRewind', 'MediaTrackNext', 'MediaTrackPrevious']);
    } catch (e) {}
  }

  // ---------- Menú de la izquierda ----------
  var NAV = [
    { id: 'buscar', ico: '⌕', label: 'Buscar' },
    { id: 'inicio', ico: '⌂', label: 'Inicio' },
    { id: 'series', ico: '▤', label: 'Series' },
    { id: 'peliculas', ico: '▶', label: 'Películas' },
    { id: 'milista', ico: '+', label: 'Mi lista' },
    { id: 'envivo', ico: '◉', label: 'En vivo' },
    { id: 'musica', ico: '♫', label: 'Música' },
    { id: 'perfil', ico: '☺', label: 'Perfil' },
  ];
  function renderNav(active, keep) {
    var old = document.getElementById('nav');
    if (!active && !keep) { if (old) old.parentNode.removeChild(old); return; }
    if (!active) return;
    if (old) old.parentNode.removeChild(old);
    var theme = (S.me && S.me.theme) || 'volcan';
    var nav = el('div', { id: 'nav' }, el('img', { class: 'logo', src: '/skins/' + theme + '/logo-192.png', alt: '' }));
    NAV.forEach(function (x) {
      if (x.id === 'envivo' && !S.tv.length && !S.radio.length) return;
      if ((x.id === 'series' || x.id === 'peliculas' || x.id === 'milista') && !hasVideo()) return;
      nav.appendChild(el('button', { class: 'f item' + (x.id === active ? ' on' : ''), onclick: function () { go(x.id); } },
        el('span', { class: 'ico', text: x.ico }), el('span', { class: 'lbl', text: x.label })));
    });
    app.appendChild(nav);
  }
  function hasVideo() { return S.hasVideo; }

  function go(name) {
    var f = SCREENS[name] || SCREENS.inicio;
    f();
  }

  // ---------- Carátulas ----------
  function posterOf(it) { return it.poster || ('/art/' + it.id); }
  function card(opts) {
    var img = el('div', { class: 'img', style: bgUrl(opts.img) }, opts.label ? el('div', { class: 't', text: opts.label }) : null);
    if (opts.progress) img.appendChild(el('div', { class: 'bar', style: 'width:' + Math.round(opts.progress * 100) + '%' }));
    if (opts.num) img.appendChild(el('div', { class: 'num', text: String(opts.num) }));
    return el('button', { class: 'f card ' + (opts.shape || ''), onclick: opts.onclick }, img,
      opts.cap ? el('div', { class: 'cap', text: opts.cap }) : null);
  }
  function row(title, cards, shape) {
    if (!cards.length) return null;
    var track = el('div', { class: 'track' }, cards);
    return el('div', { class: 'row-wrap' }, el('h2', { class: 'row-title', text: title }), el('div', { class: 'row ' + (shape || '') }, track));
  }
  function movieCard(it) {
    var p = S.progress[it.id];
    return card({ img: posterOf(it), cap: it.title + (it.year ? ' (' + it.year + ')' : ''),
      progress: p && !p.finished && p.duration ? p.t / p.duration : 0, onclick: function () { openMovie(it); } });
  }
  function showCard(sh) {
    return card({ img: '/art/' + sh.id, cap: sh.name + (sh.year ? ' (' + sh.year + ')' : ''), onclick: function () { openShow(sh); } });
  }
  function titleCard(x) { return x.kind === 'show' ? showCard(x.show) : movieCard(x.item); }

  function movies() { return S.movies.slice(); }
  function episodesOf(showId) { return (S.episodes[showId] || []).slice(); }
  function newest(list) { return list.slice().sort(function (a, b) { return (b.addedAt || b.mtime || 0) - (a.addedAt || a.mtime || 0); }); }
  function showsNewest() {
    var last = S.latest;
    if(S.home)return S.shows.slice();
    return S.shows.filter(function (s) { return last[s.id]; }).sort(function (a, b) { return last[b.id] - last[a.id]; });
  }
  function indexCatalog(items) {
    S.byId = Object.create(null);
    S.episodes = Object.create(null);
    S.latest = Object.create(null);
    S.movies = []; S.songs = []; S.hasVideo = false;
    items.forEach(function (i) {
      S.byId[i.id] = i;
      if (i.kind === 'video') {
        S.hasVideo = true;
        if (i.category === 'movie') S.movies.push(i);
      } else if (i.kind === 'audio') S.songs.push(i);
      if (i.showId) {
        (S.episodes[i.showId] || (S.episodes[i.showId] = [])).push(i);
        S.latest[i.showId] = Math.max(S.latest[i.showId] || 0, i.addedAt || i.mtime || 0);
      }
    });
    Object.keys(S.episodes).forEach(function (id) {
      S.episodes[id].sort(function (a, b) { return (a.season || 0) - (b.season || 0) || (a.episode || 0) - (b.episode || 0); });
    });
  }
  // Continuar viendo: una tarjeta por película o por serie (el episodio más reciente).
  function continueList() {
    if(S.home)return S.resume;
    var seen = {}, out = [];
    Object.keys(S.progress).map(function (id) { return { id: id, p: S.progress[id] }; })
      .filter(function (x) { return x.p && x.p.t > 30 && !x.p.finished && S.byId[x.id] && S.byId[x.id].kind === 'video'; })
      .sort(function (a, b) { return (b.p.updatedAt || 0) - (a.p.updatedAt || 0); })
      .forEach(function (x) {
        var it = S.byId[x.id], key = it.showId || it.id;
        if (seen[key]) return;
        seen[key] = 1;
        out.push(it);
      });
    return out;
  }
  function continueCard(it) {
    var p = S.progress[it.id];
    var cap = it.showId ? (it.series || it.showName) + ' · T' + it.season + ':E' + it.episode : it.title;
    return card({ shape: 'wide', img: it.backdrop || (it.showId ? '/art/' + it.id : posterOf(it)), cap: cap,
      progress: p && p.duration ? p.t / p.duration : 0, onclick: function () { playVideo(it, { from: p ? p.t : 0 }); } });
  }
  function genresOf(x) { return x.genres || []; }
  function genreRows(list, cardFn, limit) {
    var g = {};
    list.forEach(function (x) { genresOf(x).forEach(function (n) { (g[n] = g[n] || []).push(x); }); });
    return Object.keys(g).filter(function (n) { return g[n].length >= 3; })
      .sort(function (a, b) { return g[b].length - g[a].length; }).slice(0, limit || 8)
      .map(function (n) { return row(n, shuffle(g[n]).slice(0, 30).map(cardFn)); });
  }

  function hero(it, isShow) {
    var bg = it.backdrop || (isShow ? '/art/' + it.id : posterOf(it));
    var name = isShow ? it.name : it.title;
    return el('div', { class: 'hero' },
      el('div', { class: 'bg', style: bgUrl(bg) }), el('div', { class: 'shade' }),
      el('div', { class: 'txt' },
        el('h1', { text: name }),
        el('div', { class: 'meta' }, metaLine(it, isShow)),
        el('p', { text: it.plot || it.overview || '' }),
        fbtn('btn primary', '▶  Ver', function () { if (isShow) playShow(it); else resume(it); }),
        fbtn('btn', 'Más información', function () { if (isShow) openShow(it); else openMovie(it); })));
  }
  function metaLine(it, isShow) {
    var parts = [];
    if (it.year) parts.push(String(it.year));
    if (!isShow && it.duration) parts.push(fmtDur(it.duration));
    if (isShow) { var n = it.episodeCount == null ? episodesOf(it.id).length : it.episodeCount; parts.push(n + (n === 1 ? ' episodio' : ' episodios')); }
    if (it.height >= 2000) parts.push('4K');
    if (it.hdr) parts.push('HDR');
    if (it.atmos) parts.push('Dolby Atmos');
    if (it.rating) parts.push('★ ' + Number(it.rating).toFixed(1));
    if (genresOf(it).length) parts.push(genresOf(it).slice(0, 3).join(', '));
    return parts.join('   ·   ');
  }

  function page(children, opts) {
    opts = opts || {};
    var inner = el('div', { class: opts.noPad ? '' : 'pad' }, children);
    return el('div', { class: 'screen with-nav' }, el('div', { class: 'scroller' }, inner));
  }

  // ---------- Pantallas del menú ----------
  var SCREENS = {
    inicio: function () {
      if (!hasVideo()) return SCREENS.musica();
      var films = movies(), shows = showsNewest();
      var pool = films.map(function (i) { return { kind: 'movie', item: i }; }).concat(shows.map(function (s) { return { kind: 'show', show: s }; }));
      var withArt = pool.filter(function (x) { return x.kind === 'show' ? x.show.backdrop : x.item.backdrop; });
      var pick = shuffle(withArt.length ? withArt : pool)[0];
      var lista = S.home ? S.favourites : myList().map(function (id) { return S.byId[id] ? { kind: 'movie', item: S.byId[id] } : S.showById[id] ? { kind: 'show', show: S.showById[id] } : null; }).filter(Boolean);
      var top = S.home ? S.top : pool.slice().sort(function (a, b) { return views(b) - views(a); }).filter(function (x) { return views(x) > 0; }).slice(0, 10);
      var kids = [
        pick ? hero(pick.kind === 'show' ? pick.show : pick.item, pick.kind === 'show') : null,
        row('Continuar viendo', continueList().map(continueCard), 'wide'),
        row('Mi lista', lista.map(titleCard)),
        row('Top 10 en tu casa', top.map(function (x, i) { var c = titleCard(x); c.querySelector('.img').appendChild(el('div', { class: 'num', text: String(i + 1) })); return c; })),
        row('Películas nuevas', newest(films).slice(0, 30).map(movieCard)),
        row('Series con episodios nuevos', shows.slice(0, 30).map(showCard)),
      ].concat(genreRows(pool, titleCard, 6));
      show(page(kids, { noPad: false }), { root: true, name: 'inicio', nav: true });
    },
    peliculas: function () {
      var films = movies();
      var kids = [
        el('h1', { class: 'big top-of-page', text: 'Películas' }),
        row('Agregadas hace poco', newest(films).slice(0, 30).map(movieCard)),
      ].concat(genreRows(films, movieCard, 12));
      kids.push(el('div', { class: 'row-wrap' }, el('h2', { class: 'row-title', text: 'Todas (A–Z)' })));
      if(S.home)kids.push(genreButtons('movies'));
      kids.push(remoteGrid('movies', films, movieCard, 'title',S.home&&movieGenre?{genre:movieGenre}:{}));
      show(page(kids), { root: true, name: 'peliculas', nav: true });
    },
    series: function () {
      var shows = S.shows.filter(function (s) { return S.home ? s.episodeCount!==0 : episodesOf(s.id).length; });
      var kids = [
        el('h1', { class: 'big top-of-page', text: 'Series' }),
        row('Con episodios nuevos', showsNewest().slice(0, 30).map(showCard)),
      ].concat(genreRows(shows, showCard, 12));
      kids.push(el('div', { class: 'row-wrap' }, el('h2', { class: 'row-title', text: 'Todas (A–Z)' })));
      if(S.home)kids.push(genreButtons('shows'));
      kids.push(remoteGrid('shows', shows, function (sh) {
        // La ficha de serie necesita todos sus episodios; si la biblioteca cambió,
        // actualizar explícitamente en lugar de iniciar una cola incompleta.
        if (S.home || episodesOf(sh.id).length === sh.episodeCount || sh.episodeCount == null) return showCard(sh);
        return card({ img: '/art/' + sh.id, cap: sh.name, onclick: function () {
          var screen = current(), sessionToken = token;
          loadAll().then(function () {
            if (screen === current() && sessionToken === token && S.showById[sh.id]) openShow(S.showById[sh.id]);
          }).catch(function () { toast('No se pudo actualizar la serie.'); });
        } });
      }, 'name',S.home&&showGenre?{genre:showGenre}:{}));
      show(page(kids), { root: true, name: 'series', nav: true });
    },
    milista: function () {
      if(S.home){remoteMyList();return;}
      var l = myList().map(function (id) { return S.byId[id] ? movieCard(S.byId[id]) : S.showById[id] ? showCard(S.showById[id]) : null; }).filter(Boolean);
      show(page([el('h1', { class: 'big top-of-page', text: 'Mi lista' }),
        l.length ? gridOf(l) : el('p', { class: 'empty', text: 'Todavía no tienes nada aquí. En una película o serie, elige «+ Mi lista».' })]),
      { root: true, name: 'milista', nav: true });
    },
    envivo: function () { liveScreen(); },
    musica: function () { musicScreen(); },
    buscar: function () { searchScreen(); },
    perfil: function () { profileScreen(); },
  };
  function asTitle(it) {return it.kind==='video'?{kind:'movie',item:it}:{kind:'show',show:it};}
  function remoteMyList(){
    var ids=myList(),offset=0,retry=null,grid=el('div'),label=el('span',{class:'meta'});
    var prev=fbtn('btn','← Anterior',function(){visit(Math.max(0,offset-60));});
    var next=fbtn('btn','Siguiente →',function(){visit(retry===null?offset+60:retry);});
    var owner=show(page([el('h1',{class:'big top-of-page',text:'Mi lista'}),grid,el('div',{class:'row-wrap'},prev,label,next)]),{root:true,name:'milista',nav:true});
    var gen=sessionGeneration;
    function active(){return current()===owner&&gen===sessionGeneration;}
    function visit(start){
      retry=null;next.textContent='Siguiente →';prev.disabled=next.disabled=true;label.textContent='Cargando…';
      TicoCatalogPages.details(api,ids.slice(start,start+60),active).then(function(map){
        if(!active())return;
        offset=start;grid.innerHTML='';
        grid.appendChild(gridOf(ids.slice(start,start+60).map(function(id){return map.get(id);}).filter(Boolean).map(asTitle),titleCard));
        prev.disabled=start===0;next.disabled=start+60>=ids.length;label.textContent=ids.length?(start+1)+'–'+Math.min(start+60,ids.length)+' de '+ids.length:'Mi lista está vacía';
        focus(grid.querySelector('.f')||(!next.disabled?next:prev));
      }).catch(function(e){if(active()){label.textContent='No se pudo cargar.';next.disabled=false;retry=start;next.textContent='Reintentar';}});
    }
    visit(0);
  }
  function views(x) {
    if (x.kind === 'show') return episodesOf(x.show.id).filter(function (e) { var p = S.progress[e.id]; return p && (p.t > 0 || p.finished); }).length;
    var p = S.progress[x.item.id];
    return p && (p.t > 0 || p.finished) ? 1 : 0;
  }
  function gridOf(cards, makeCard) {
    // Las teles de poca memoria no crean miles de tarjetas al entrar; siete por fila.
    var out = el('div', { class: 'grid' }), offset = 0, more = null;
    function next() {
      if (more && more.parentNode) more.parentNode.removeChild(more);
      var first = null, end = Math.min(cards.length, offset + 140);
      for (; offset < end; offset += 7) {
        var batch = cards.slice(offset, Math.min(end, offset + 7));
        if (makeCard) batch = batch.map(makeCard);
        if (!first) first = batch[0];
        out.appendChild(el('div', { class: 'row-wrap' }, batch));
      }
      if (offset < cards.length) {
        more = fbtn('btn', 'Mostrar más (' + offset + ' de ' + cards.length + ')', function () {
          var card = next();
          if (card) focus(card);
        });
        out.appendChild(more);
      }
      return first;
    }
    next();
    return out;
  }

  // Como en la web, la cuadrícula remota conserva una página de tarjetas,
  // no miles de nodos. La lista local se usa solo si el servidor es anterior.
  // Sintaxis ES5 para Tizen/webOS antiguos y foco controlado por las flechas.
  function remoteGrid(view, fallbackRows, makeCard, titleKey, params) {
    var out = el('div'), grid = el('div'), label = el('span', { class: 'meta', text: 'Cargando…', role: 'status' });
    var nav = el('div', { class: 'row-wrap' });
    var first = fbtn('btn', '← Anterior', function () { if (lastPage) visit(Math.max(0, lastPage.offset - lastPage.limit), true); });
    var next = fbtn('btn', 'Siguiente →', function () { if (retryOffset !== null) visit(retryOffset, true); else if (lastPage && lastPage.nextOffset !== null) visit(lastPage.nextOffset, true); });
    var lastPage = null, retryOffset = null, session = null, owner = null;
    var startToken = token, startUser = S.me && S.me.id;
    first.disabled = next.disabled = true;
    nav.appendChild(first); nav.appendChild(label); nav.appendChild(next);
    out.appendChild(grid); out.appendChild(nav);
    function active() { return owner && stack.indexOf(owner) >= 0 && startToken === token && startUser === (S.me && S.me.id) && catalogGridSessions.some(function(x){return x.session===session;}); }
    function local() {
      out.innerHTML = '';
      var rows = fallbackRows.slice().sort(function(a,b) { return norm(a[titleKey]) < norm(b[titleKey]) ? -1 : norm(a[titleKey]) > norm(b[titleKey]) ? 1 : 0; });
      out.appendChild(gridOf(rows, makeCard));
    }
    function visit(offset, moveFocus) {
      if (!active()) return;
      retryOffset = null; first.disabled = next.disabled = true;
      label.textContent = 'Cargando…'; next.textContent = 'Siguiente →';
      session.go(offset).then(function (result) {
        if (!active()) return;
        lastPage = result.page;
        grid.innerHTML = '';
        var rows = view === 'shows' ? result.rows.filter(function(sh) { return sh.episodeCount !== 0; }) : result.rows;
        grid.appendChild(gridOf(rows, makeCard));
        first.disabled = lastPage.offset === 0;
        next.disabled = lastPage.nextOffset === null;
        label.textContent = lastPage.total ? (lastPage.offset + 1) + '–' + (lastPage.offset + result.rows.length) + ' de ' + lastPage.total : 'Sin resultados';
        if (app.contains(grid) && (moveFocus || !app.contains(document.activeElement))) focus(grid.querySelector('.f') || (!next.disabled ? next : !first.disabled ? first : null));
      }).catch(function (e) {
        if (!active() || e.cancelled || e.name === 'AbortError') return;
        if (e.legacy && !S.home) { local(); return; }
        grid.innerHTML = '';
        retryOffset = offset; next.disabled = false;
        label.textContent = 'No se pudo cargar.';
        next.textContent = 'Reintentar';
        if (moveFocus && app.contains(next)) focus(next);
      });
    }
    // show() instala el nodo y cancela la pantalla raíz anterior de forma síncrona.
    setTimeout(function () {
      owner = current();
      if (!owner || !owner.node.contains(out) || token !== startToken) return;
      if (!TicoCatalogPages.querySession) { local(); return; }
      session = TicoCatalogPages.querySession(function (url, signal) { return api(url, {signal:signal}); }, Object.assign({view:view,limit:56},params||{}));
      catalogGridSessions.push({owner:owner,session:session});
      visit(0, false);
    }, 0);
    return out;
  }

  // ---------- Película ----------
  function openMovie(it) {
    var p = S.progress[it.id];
    var started = p && p.t > 30 && !p.finished;
    var inList = myList().indexOf(it.id) >= 0;
    var listBtn = fbtn('btn', inList ? '✓  Mi lista' : '+  Mi lista', function () {
      var on = toggleMyList(it.id,it); listBtn.textContent = on ? '✓  Mi lista' : '+  Mi lista';
    });
    var node = el('div', { class: 'screen detail' },
      el('div', { class: 'bg', style: bgUrl(it.backdrop || posterOf(it)) }), el('div', { class: 'shade' }),
      el('div', { class: 'info' },
        el('h1', { text: it.title }),
        el('div', { class: 'meta' }, metaLine(it)),
        started ? el('div', { class: 'meta', text: 'Vas en ' + fmtTime(p.t) + ' de ' + fmtTime(p.duration || it.duration) }) : null,
        el('p', { class: 'plot', text: it.plot || it.overview || '' }),
        fbtn('btn primary', started ? '▶  Continuar' : '▶  Ver', function () { playVideo(it, { from: started ? p.t : 0 }); }),
        started ? fbtn('btn', '↺  Desde el inicio', function () { playVideo(it, { from: 0 }); }) : null,
        listBtn,
        it.trailer ? fbtn('btn', 'Tráiler', function () { playYoutube('https://www.youtube.com/embed/' + it.trailer + '?autoplay=1', it.title); }) : null));
    show(node);
  }
  function resume(it) {
    var p = S.progress[it.id];
    playVideo(it, { from: p && !p.finished ? p.t : 0 });
  }

  // ---------- Serie ----------
  function nextEpisode(sh) {
    var eps = episodesOf(sh.id);
    if (!eps.length) return null;
    var latest = null;
    eps.forEach(function (e) { var p = S.progress[e.id]; if (p && (p.t > 0 || p.finished) && (!latest || (p.updatedAt || 0) >= (latest.p.updatedAt || 0))) latest = { e: e, p: p }; });
    if (!latest) return { ep: eps[0], from: 0 };
    if (!latest.p.finished) return { ep: latest.e, from: latest.p.t };
    var i = eps.indexOf(latest.e);
    return eps[i + 1] ? { ep: eps[i + 1], from: 0 } : { ep: eps[0], from: 0 };
  }
  function fetchShow(sh,callback) {
    if(!S.home || (S.activeShow===sh.id && S.episodes[sh.id])) {callback(sh);return;}
    var generation=sessionGeneration, owner=current(),request=++showRequest;
    var active=function(){return generation===sessionGeneration&&owner===current()&&request===showRequest;};
    toast('Cargando episodios…',2000);
    TicoCatalogPages.collect(api,{view:'episodes',id:sh.id},active).then(function(episodes){
      if(!active())return;
      if(!episodes.length)throw Error('No hay episodios');
      S.episodes=Object.create(null);S.episodes[sh.id]=episodes;S.activeShow=sh.id;S.activeShowInfo=sh;
      callback(sh);
    }).catch(function(e){if(active()&&!e.cancelled)toast('No se pudo cargar la serie.');});
  }
  function playShow(sh) {
    if(S.home && S.activeShow!==sh.id){fetchShow(sh,playShow);return;}
    var n = nextEpisode(sh);
    if (n) playVideo(n.ep, { from: n.from });
  }
  function openShow(sh) {
    if(S.home && S.activeShow!==sh.id){fetchShow(sh,openShow);return;}
    var eps = episodesOf(sh.id);
    var seasons = [];
    eps.forEach(function (e) { if (seasons.indexOf(e.season || 0) < 0) seasons.push(e.season || 0); });
    var n = nextEpisode(sh);
    var season = n ? (n.ep.season || 0) : seasons[0];
    var inList = myList().indexOf(sh.id) >= 0;
    var listBtn = fbtn('btn', inList ? '✓  Mi lista' : '+  Mi lista', function () {
      var on = toggleMyList(sh.id,sh); listBtn.textContent = on ? '✓  Mi lista' : '+  Mi lista';
    });
    var playLabel = n && n.from > 30 ? '▶  Continuar T' + n.ep.season + ':E' + n.ep.episode : n && (n.ep.season !== seasons[0] || n.ep.episode > 1) ? '▶  Ver T' + n.ep.season + ':E' + n.ep.episode : '▶  Ver';
    var epsBox = el('div', { class: 'eps' });
    var node = el('div', { class: 'screen detail' },
      el('div', { class: 'bg', style: bgUrl(sh.backdrop || '/art/' + sh.id) }), el('div', { class: 'shade' }),
      el('div', { class: 'info' },
        el('h1', { text: sh.name }),
        el('div', { class: 'meta' }, metaLine(sh, true)),
        el('p', { class: 'plot', text: sh.plot || sh.overview || '' }),
        fbtn('btn primary', playLabel, function () { playShow(sh); }), listBtn,
        sh.trailer ? fbtn('btn', 'Tráiler', function () { playYoutube('https://www.youtube.com/embed/' + sh.trailer + '?autoplay=1', sh.name); }) : null),
      epsBox);
    function drawSeason(s, focusTabs) {
      epsBox.innerHTML = '';
      var tabs = el('div', { class: 'seasons' });
      seasons.forEach(function (x) {
        tabs.appendChild(fbtn('btn' + (x === s ? ' on' : ''), x ? 'Temporada ' + x : 'Especiales', function () { drawSeason(x, true); }));
      });
      var cards = eps.filter(function (e) { return (e.season || 0) === s; }).map(function (e) {
        var p = S.progress[e.id];
        var img = el('div', { class: 'img', style: bgUrl('/art/' + e.id) });
        if (p && p.duration && (p.t > 0 || p.finished)) img.appendChild(el('div', { class: 'bar', style: 'width:' + (p.finished ? 100 : Math.round(p.t / p.duration * 100)) + '%' }));
        return el('button', { class: 'f ep', onclick: function () { playVideo(e, { from: p && !p.finished ? p.t : 0 }); } }, img,
          el('div', { class: 'n', text: e.episode + '. ' + (e.title || 'Episodio ' + e.episode) + (e.duration ? '  ·  ' + fmtDur(e.duration) : '') }));
      });
      epsBox.appendChild(seasons.length > 1 ? tabs : el('div'));
      epsBox.appendChild(el('div', { class: 'row wide', style: 'height:330px' }, el('div', { class: 'track' }, cards)));
      if (focusTabs) focus(tabs.querySelector('.on'));
    }
    drawSeason(season);
    show(node);
  }

  // ---------- Reproductor de video ----------
  var BAD_AUDIO = { dts: 1, dca: 1, truehd: 1, mlp: 1 }; // las teles no los tocan en su navegador
  var player = {
    node: null, video: null, it: null, src: null, offset: 0, sources: [], idle: 0, saveTimer: 0, lastSaved: 0, quality: 'auto', sub: -1, nextShown: false,
    close: function () {
      if (!this.node) return;
      this.save(true);
      clearInterval(this.saveTimer); clearTimeout(this.idle); clearTimeout(this.stall);
      if (this.video) { try { this.video.pause(); this.video.removeAttribute('src'); this.video.load(); } catch (e) {} }
      while (layers.length) closeLayer();
      this.node.parentNode.removeChild(this.node);
      this.node = null; this.video = null;
      var cur = current();
      // Al volver, la pantalla de detalle muestra el avance nuevo.
      if (this.it && cur && !cur.root && this.it.kind === 'video') {
        var it = this.it;
        stack.pop(); if (cur.node.parentNode) cur.node.parentNode.removeChild(cur.node);
        if (it.showId && (S.showById[it.showId] || S.activeShowInfo && S.activeShowInfo.id===it.showId)) openShow(S.showById[it.showId] || S.activeShowInfo); else if (!it.showId) openMovie(it); else focusFirst();
      } else if (cur && cur.focus && document.body.contains(cur.focus)) focus(cur.focus);
      else focusFirst();
      this.it = null;
    },
    save: function (force) {
      var it = this.it, v = this.video;
      if (!it || !v || it.kind !== 'video' || this.live) return;
      var t = this.time(), d = this.duration();
      if (!d || t < 5) return;
      if (!force && Math.abs(t - this.lastSaved) < 10) return;
      this.lastSaved = t;
      var finished = t > d - Math.max(30, d * 0.05);
      S.progress[it.id] = finished ? { t: 0, duration: d, finished: true, updatedAt: Date.now() } : { t: t, duration: d, updatedAt: Date.now() };
      if(S.home){
        S.resume=S.resume.filter(function(row){return (row.showId||row.id)!==(it.showId||it.id);});
        var next=finished?this.nextEp():it;
        if(next)S.resume.unshift(next);
        S.resume=S.resume.slice(0,40);
      }
      api('/api/progress/' + it.id, { method: 'POST', body: { t: t, duration: d }, keepalive: true, noLogin: true }).catch(function () {});
    },
    time: function () { return this.video ? this.offset + (this.video.currentTime || 0) : 0; },
    duration: function () {
      if (this.live) return 0;
      var d = this.it && this.it.duration;
      if (d) return d;
      var v = this.video;
      return v && isFinite(v.duration) ? v.duration + this.offset : 0;
    },
    poke: function () {
      var self = this;
      if (!this.node) return;
      this.node.classList.remove('idle');
      clearTimeout(this.idle);
      this.idle = setTimeout(function () { if (self.node && self.video && !self.video.paused && !layers.length) self.node.classList.add('idle'); }, 4500);
    },
    key: function (k) {
      var v = this.video;
      if (!v) return false;
      var idle = this.node.classList.contains('idle');
      var a = document.activeElement;
      if (k === 'playpause' || k === 'play' || k === 'pause') {
        if (k === 'play' || (k === 'playpause' && v.paused)) v.play(); else v.pause();
        this.poke(); return true;
      }
      if (k === 'stop') { this.close(); return true; }
      if (this.live) { this.poke(); return false; }
      if (k === 'ff' || k === 'rw') { this.seekBy(k === 'ff' ? 30 : -10); return true; }
      if (k === 'next' && this.nextEp()) { this.playNext(); return true; }
      if (layers.length) return false;
      if (idle) {
        // Con la barra escondida: ← → adelantan/atrasan, OK pausa, ↑ ↓ muestran los controles.
        if (k === 'left' || k === 'right') { this.seekBy(k === 'right' ? 10 : -10); focus(this.seekBar); return true; }
        if (k === 'ok') { if (v.paused) v.play(); else v.pause(); this.poke(); focus(this.seekBar); return true; }
        if (k === 'up' || k === 'down') { this.poke(); focus(this.seekBar); return true; }
        if (k === 'back') return false;
      }
      this.poke();
      if (a === this.seekBar) {
        if (k === 'left' || k === 'right') { this.seekBy(k === 'right' ? 10 : -10); return true; }
        if (k === 'ok') { if (v.paused) v.play(); else v.pause(); return true; }
      }
      return false;
    },
    seekBy: function (d) {
      var t = Math.max(0, Math.min(this.time() + d, (this.duration() || 1e9) - 3));
      this.pending = (this.pending == null ? this.time() : this.pending) + d;
      this.pending = Math.max(0, Math.min(this.pending, (this.duration() || 1e9) - 3));
      this.poke(); this.drawBar(this.pending);
      var self = this;
      clearTimeout(this.seekTimer);
      // Se espera un momento por si la persona sigue apretando (en MP4 convertido, cada salto reinicia ffmpeg).
      this.seekTimer = setTimeout(function () { var to = self.pending; self.pending = null; self.seekTo(to); }, this.src && this.src.kind === 'mp4' ? 700 : 250);
      return t;
    },
    seekTo: function (t) {
      if (!this.video) return;
      if (this.src.kind === 'mp4') { this.load(this.src, t); return; }
      try { this.video.currentTime = t; } catch (e) {}
    },
    drawBar: function (t) {
      if (!this.node) return;
      var d = this.duration(), now = t == null ? this.time() : t;
      var pct = d ? Math.min(100, now / d * 100) : 0;
      this.cur.style.width = pct + '%'; this.knob.style.left = pct + '%';
      this.tNow.textContent = fmtTime(now);
      this.tLeft.textContent = d ? '-' + fmtTime(d - now) : '';
      var v = this.video;
      if (v && v.buffered && v.buffered.length && d) this.buf.style.width = Math.min(100, (this.offset + v.buffered.end(v.buffered.length - 1)) / d * 100) + '%';
    },
    nextEp: function () {
      var it = this.it;
      if (!it || !it.showId) return null;
      var eps = episodesOf(it.showId), i = -1;for(var j=0;j<eps.length;j++)if(eps[j].id===it.id){i=j;break;}
      return eps[i + 1] || null;
    },
    playNext: function () {
      var n = this.nextEp();
      if (!n) return;
      this.save(true);
      this.open(n, 0);
    },
    // Fuentes en orden de preferencia. Las teles leen el archivo original (4K, HDR, MKV) mejor que
    // nadie; si falla, el server lo convierte (HLS si la tele lo entiende, si no MP4 al vuelo).
    sourcesFor: function (it) {
      var hls = !!document.createElement('video').canPlayType('application/vnd.apple.mpegurl');
      var q = this.quality;
      var conv = function (qq) { return hls ? { kind: 'hls', q: qq } : { kind: 'mp4', q: qq }; };
      if (q !== 'auto' && q !== 'orig') return [conv(q), { kind: 'mp4', q: q }];
      var out = [];
      var audioOk = !BAD_AUDIO[String(it.audioCodec || '').toLowerCase()];
      var simple = it.mime === 'video/mp4' && /^(h264|avc)/i.test(it.videoCodec || 'h264') && !it.hdr;
      if (q === 'orig' || (IS_TV && audioOk) || simple) out.push({ kind: 'direct' });
      out.push(conv('1080'));
      if (hls) out.push({ kind: 'mp4', q: '1080' });
      return out;
    },
    urlFor: function (src, t) {
      var id = this.it.id;
      if (src.kind === 'direct') return withToken('/stream/' + id + '?direct=1');
      if (src.kind === 'hls') return withToken('/hls/' + id + '/' + src.q + '/index.m3u8');
      return withToken('/stream/' + id + '?q=' + src.q + (t > 0 ? '&t=' + Math.floor(t) : ''));
    },
    load: function (src, from) {
      var self = this, v = this.video;
      this.src = src;
      this.offset = src.kind === 'mp4' ? Math.floor(from || 0) : 0;
      this.spin.hidden = false; this.msg.hidden = true;
      clearTimeout(this.stall);
      v.innerHTML = '';
      v.src = this.urlFor(src, from);
      this.addSubs();
      var started = false;
      v.onloadedmetadata = function () {
        if (src.kind !== 'mp4' && from > 0) { try { v.currentTime = from; } catch (e) {} }
      };
      v.onplaying = function () { started = true; self.spin.hidden = true; clearTimeout(self.stall); };
      v.onwaiting = function () { self.spin.hidden = false; };
      v.onerror = function () { if (!started || src.kind === 'direct') self.fallback(from); else self.fail('Se cortó la conexión con el server.'); };
      // Si en 25 s no arranca, se prueba lo siguiente (por ejemplo, un MKV que la tele no abre).
      this.stall = setTimeout(function () { if (!started) self.fallback(from); }, src.kind === 'direct' ? 15000 : 45000);
      var pr = v.play();
      if (pr && pr.catch) pr.catch(function () {});
    },
    fallback: function (from) {
      var i = this.sources.indexOf(this.src);
      var nxt = this.sources[i + 1];
      var t = Math.max(from || 0, this.time());
      if (nxt) { this.load(nxt, t); return; }
      this.fail('No se pudo reproducir. Prueba otra calidad en «Calidad».');
    },
    fail: function (m) { this.spin.hidden = true; this.msg.textContent = m; this.msg.hidden = false; this.poke(); },
    addSubs: function () {
      var it = this.it, v = this.video, self = this;
      (it.subtitles || []).forEach(function (s, i) {
        var off = self.src && self.src.kind === 'mp4' && self.offset ? '?offset=' + self.offset : '';
        v.appendChild(el('track', { kind: 'subtitles', label: s.label || ('Subtítulos ' + (i + 1)), srclang: s.lang || '', src: withToken('/api/subs/' + it.id + '/' + i + off) }));
      });
      setTimeout(function () { self.applySub(); }, 300);
    },
    applySub: function () {
      var tt = this.video ? this.video.textTracks : [];
      for (var i = 0; i < tt.length; i++) tt[i].mode = i === this.sub ? 'showing' : 'disabled';
    },
    // Subtítulo inicial según la preferencia del perfil (auto: los forzados en español, si hay).
    pickSub: function (it) {
      var pref = (S.me && S.me.video && S.me.video.subLang) || 'auto';
      var subs = it.subtitles || [];
      for (var i = 0; i < subs.length; i++) {
        if (pref !== 'auto' && pref !== 'off' && subs[i].lang === pref && !/forzad/i.test(subs[i].label)) return i;
        if (pref === 'auto' && /forzad/i.test(subs[i].label || '') && (subs[i].lang === 'es' || !subs[i].lang)) return i;
      }
      return -1;
    },
    open: function (it, from) {
      var self = this;
      this.it = it; this.live = false; this.sub = this.pickSub(it); this.nextShown = false; this.lastSaved = from || 0;
      this.sources = this.sourcesFor(it);
      this.top.innerHTML = '';
      this.top.appendChild(document.createTextNode(it.showId ? (it.series || it.showName) : it.title));
      if (it.showId) this.top.appendChild(el('small', { text: 'T' + it.season + ':E' + it.episode + '  ' + (it.title || '') }));
      this.ctl.innerHTML = '';
      this.ctl.appendChild(fbtn('btn', '⏯', function () { if (self.video.paused) self.video.play(); else self.video.pause(); }));
      this.ctl.appendChild(fbtn('btn', '↺ 10', function () { self.seekBy(-10); }));
      this.ctl.appendChild(fbtn('btn', '10 ↻', function () { self.seekBy(10); }));
      if ((it.subtitles || []).length) this.ctl.appendChild(fbtn('btn', 'Subtítulos', function () { self.subMenu(); }));
      this.ctl.appendChild(fbtn('btn', 'Calidad', function () { self.qualityMenu(); }));
      if (this.nextEp()) this.ctl.appendChild(fbtn('btn', 'Siguiente episodio ⏭', function () { self.playNext(); }));
      if (this.nextBox) { this.nextBox.parentNode && this.nextBox.parentNode.removeChild(this.nextBox); this.nextBox = null; }
      this.load(this.sources[0], from || 0);
      focus(this.seekBar);
      this.poke();
    },
    build: function () {
      var self = this;
      this.video = el('video', { autoplay: true });
      this.cur = el('div', { class: 'cur' }); this.buf = el('div', { class: 'buf' }); this.knob = el('div', { class: 'knob' });
      this.seekBar = el('div', { class: 'f seek', tabindex: '0' }, this.buf, this.cur, this.knob);
      this.tNow = el('span'); this.tLeft = el('span');
      this.ctl = el('div', { class: 'ctl' });
      this.top = el('div', { class: 'top' });
      this.spin = el('div', { class: 'spin' });
      this.msg = el('div', { class: 'msg', hidden: true });
      this.osd = el('div', { class: 'osd' }, this.seekBar, el('div', { class: 'times' }, this.tNow, this.tLeft), this.ctl);
      this.node = el('div', { id: 'player' }, this.video, this.top, this.spin, this.msg, this.osd);
      document.body.appendChild(this.node);
      var v = this.video;
      v.ontimeupdate = function () {
        if (self.pending == null) self.drawBar();
        self.save(false);
        self.maybeNext();
      };
      v.onpause = function () { self.poke(); self.save(true); };
      v.onended = function () {
        if (self.live) return;
        self.save(true);
        if (self.nextEp() && (!S.me || !S.me.video || S.me.video.autoNext !== false)) self.playNext(); else self.close();
      };
      this.saveTimer = setInterval(function () { self.save(false); }, 15000);
    },
    // Últimos 30 s de un episodio: tarjeta «Siguiente episodio».
    maybeNext: function () {
      var n = this.nextEp(), d = this.duration(), self = this;
      if (!n || !d || this.nextShown || this.time() < d - 30) return;
      this.nextShown = true;
      this.nextBox = el('div', { class: 'next-up' }, el('div', { text: 'Siguiente: T' + n.season + ':E' + n.episode + ' ' + (n.title || '') }),
        fbtn('btn primary', '▶  Ver ahora', function () { self.playNext(); }));
      this.node.appendChild(this.nextBox);
      this.poke();
      focus(this.nextBox.querySelector('.f'));
    },
    menu: function (title, opts) {
      var box = el('div', { class: 'menu' }, el('h3', { text: title }));
      var first = null;
      opts.forEach(function (o) {
        var b = fbtn('opt' + (o.on ? ' on' : ''), o.label, function () { closeLayer(); o.pick(); });
        if (o.on || !first) first = o.on ? b : first || b;
        box.appendChild(b);
      });
      openLayer(box, first);
    },
    subMenu: function () {
      var self = this;
      var opts = [{ label: 'Sin subtítulos', on: this.sub < 0, pick: function () { self.sub = -1; self.applySub(); } }];
      (this.it.subtitles || []).forEach(function (s, i) {
        opts.push({ label: s.label || ('Subtítulos ' + (i + 1)), on: self.sub === i, pick: function () { self.sub = i; self.applySub(); } });
      });
      this.menu('Subtítulos', opts);
    },
    qualityMenu: function () {
      var self = this, it = this.it;
      var list = [{ q: 'auto', label: 'Automática' + (this.src && this.src.kind === 'direct' ? ' (original)' : '') }, { q: 'orig', label: 'Original' + (it.height >= 2000 ? ' (4K)' : '') }];
      if (it.height >= 2000) list.push({ q: '2160', label: '4K convertida (lenta)' });
      list.push({ q: '1080', label: '1080p' }, { q: '720', label: '720p' }, { q: '480', label: '480p' });
      this.menu('Calidad', list.map(function (x) {
        return { label: x.label, on: self.quality === x.q, pick: function () {
          var t = self.time();
          self.quality = x.q; self.sources = self.sourcesFor(it); self.load(self.sources[0], t);
        } };
      }));
    },
  };

  function playVideo(it, opts) {
    if(S.home && it.showId && S.activeShow!==it.showId) {
      var generation=sessionGeneration,owner=current();
      var active=function(){return generation===sessionGeneration&&owner===current();};
      TicoCatalogPages.details(api,[it.showId],active).then(function(map){
        var sh=map.get(it.showId);
        if(!sh||!active())return;
        fetchShow(sh,function(){var ep=episodesOf(sh.id).filter(function(e){return e.id===it.id;})[0];if(ep)playVideo(ep,opts);});
      }).catch(function(){if(active())toast('No se pudo cargar el episodio.');});
      return;
    }
    music.pause();
    if (!player.node) player.build();
    player.open(it, (opts && opts.from) || 0);
  }

  // TV en vivo: señal HLS de cada canal o YouTube cuando transmiten.
  function playLive(c) {
    toast('Buscando la señal de ' + c.name + '…', 2500);
    api('/api/tv/' + c.id + '/live').then(function (v) {
      if (!v.live) { toast((v.reason || 'No está en vivo en este momento') + '.', 5000); return; }
      if (v.type === 'youtube') { playYoutube(v.embed, c.name); return; }
      music.pause();
      if (!player.node) player.build();
      var p = player;
      p.it = { id: c.id, title: c.name, kind: 'live' }; p.live = true; p.sources = [];
      p.top.innerHTML = ''; p.top.appendChild(document.createTextNode(c.name)); p.top.appendChild(el('small', { text: 'En vivo' }));
      p.ctl.innerHTML = '';
      p.ctl.appendChild(fbtn('btn', '⏯', function () { if (p.video.paused) p.video.play(); else p.video.pause(); }));
      p.osd.querySelector('.times').hidden = true; p.seekBar.hidden = true;
      var hls = !!p.video.canPlayType('application/vnd.apple.mpegurl');
      p.src = { kind: 'live' }; p.offset = 0; p.spin.hidden = false; p.msg.hidden = true;
      p.video.innerHTML = '';
      p.video.src = hls ? v.url : withToken(v.web || ('/tv/' + c.id));
      p.video.onplaying = function () { p.spin.hidden = true; };
      p.video.onerror = function () { p.fail(c.name + ' no responde en este momento.'); };
      p.video.play();
      focus(p.ctl.querySelector('.f'));
      p.poke();
    }).catch(function (e) { toast(e.message); });
  }
  function playYoutube(embed, title) {
    music.pause();
    if (!player.node) player.build();
    var p = player;
    p.it = { id: 'yt', title: title, kind: 'live' }; p.live = true;
    p.video.pause();
    p.video.hidden = true; p.osd.hidden = true; p.spin.hidden = true;
    p.top.innerHTML = ''; p.top.appendChild(document.createTextNode(title));
    var f = el('iframe', { src: embed, allow: 'autoplay; fullscreen', allowfullscreen: true });
    p.node.appendChild(f);
    var hold = fbtn('', '', function () {}); hold.style.cssText = 'position:absolute;left:-50px;top:0;width:1px;height:1px;';
    p.node.appendChild(hold);
    focus(hold);
    p.poke();
  }
  // ---------- En vivo: TV y radio ----------
  function liveScreen() {
    var kids = [el('h1', { class: 'big top-of-page', text: 'En vivo' })];
    var always = S.tv.filter(function (c) { return c.always; }), yt = S.tv.filter(function (c) { return !c.always; });
    var tvCard = function (c) {
      return card({ shape: 'wide', img: c.logo, label: c.logo ? '' : c.name, cap: (c.number ? c.number + ' · ' : '') + c.name, onclick: function () { playLive(c); } });
    };
    kids.push(row('TV · Al aire siempre', always.map(tvCard), 'wide'));
    kids.push(row('TV · Cuando transmiten en YouTube', yt.map(tvCard), 'wide'));
    kids.push(row('Radio', S.radio.map(function (s) {
      return card({ shape: 'sq', img: s.logo, label: s.logo ? '' : s.name, cap: s.name, onclick: function () { music.playRadio(s); } });
    }), 'square'));
    if (!S.tv.length && !S.radio.length) kids.push(el('p', { class: 'empty', text: 'Este server no tiene canales ni emisoras.' }));
    show(page(kids), { root: true, name: 'envivo', nav: true });
  }

  // ---------- Música ----------
  function albums() {
    var map = {};
    S.songs.forEach(function (i) {
      var artist = i.albumArtist || i.artist || 'Desconocido';
      var key = artist + '|' + (i.album || i.folder);
      var a = map[key] || (map[key] = { key: key, artist: artist, name: i.album || i.folder || 'Sin álbum', year: i.year, tracks: [], added: 0, atmos: false });
      a.tracks.push(i);
      a.added = Math.max(a.added, i.addedAt || i.mtime || 0);
      if (i.atmos) a.atmos = true;
    });
    return Object.keys(map).map(function (k) {
      var a = map[k];
      a.tracks.sort(function (x, y) { return (x.disc || 0) - (y.disc || 0) || (x.track || 0) - (y.track || 0) || (norm(x.title) < norm(y.title) ? -1 : 1); });
      a.cover = '/art/' + a.tracks[0].id;
      return a;
    });
  }
  function albumCard(a) {
    return card({ shape: 'sq', img: a.cover, cap: a.name + ' · ' + a.artist, onclick: function () { openAlbum(a); } });
  }
  var musicSection='albums', movieGenre='',showGenre='';
  function activeScreenTask() {var owner=current(),gen=sessionGeneration;return function(){return owner===current()&&gen===sessionGeneration;};}
  function remoteAlbumCard(a){
    return card({shape:'sq',img:'/art/'+a.coverId,cap:a.title+' · '+a.artist,onclick:function(){
      var active=activeScreenTask();
      TicoCatalogPages.collect(api,{view:'tracks',id:a.id},active).then(function(tracks){
        if(active()&&tracks.length)openAlbum({name:a.title,artist:a.artist,year:a.year,tracks:tracks,cover:'/art/'+a.coverId});
      }).catch(function(e){if(active()&&!e.cancelled)toast('No se pudo cargar el álbum.');});
    }});
  }
  function remoteArtistCard(a){
    return card({shape:'sq',img:'/art/'+a.coverId,cap:a.name,onclick:function(){
      var grid=remoteGrid('albums',[],remoteAlbumCard,'title',{id:a.id});
      show(page([el('h1',{class:'big top-of-page',text:a.name}),
        fbtn('btn primary','▶ Reproducir',function(){
          var active=activeScreenTask();
          TicoCatalogPages.collect(api,{view:'tracks',id:a.id},active).then(function(tracks){if(active()&&tracks.length)music.play(tracks,0);}).catch(function(){if(active())toast('No se pudo cargar el artista.');});
        }),grid]));
    }});
  }
  function remoteSongCard(song){
    return card({shape:'sq',img:'/art/'+song.id,cap:song.title+' · '+(song.artist||''),onclick:function(){music.play([song],0);}});
  }
  function remotePlaylistCard(pl){
    var ids=(pl.songs||pl.items||[]).map(function(x){return x.id||x;});
    return card({shape:'sq',img:ids.length?'/art/'+ids[0]:null,cap:pl.name+' · '+ids.length+' canciones',onclick:function(){
      var active=activeScreenTask();
      TicoCatalogPages.details(api,ids,active).then(function(map){
        if(!active())return;
        var tracks=ids.map(function(id){return map.get(id);}).filter(function(row){return row&&row.kind==='audio';});
        if(tracks.length)openAlbum({name:pl.name,artist:'Playlist',tracks:tracks,cover:'/art/'+tracks[0].id});
        else toast('No hay canciones disponibles.');
      }).catch(function(e){if(active()&&!e.cancelled)toast('No se pudo cargar la playlist.');});
    }});
  }
  function remoteMusicScreen(){
    var kids=[el('h1',{class:'big top-of-page',text:'Música'})];
    kids.push(fbtn('btn primary','⤮ Aleatorio con toda la música',function(){
      var active=activeScreenTask();
      api('/api/library?view=sample').then(function(data){
        if(active()&&Array.isArray(data.rows)&&data.rows.length<=300&&data.rows.length)music.play(data.rows,0);
      }).catch(function(){if(active())toast('No se pudo cargar la música.');});
    }));
    kids.push(row('Agregados hace poco',S.home.albums.map(remoteAlbumCard),'square'));
    var playlistSlot=el('div');kids.push(playlistSlot);
    var choices=el('div',{class:'row-wrap'});
    [['albums','Álbumes'],['artists','Artistas'],['music','Canciones'],['atmos','Dolby Atmos']].forEach(function(x){
      choices.appendChild(fbtn('btn'+(musicSection===x[0]?' on':''),x[1],function(){musicSection=x[0];go('musica');}));
    });
    kids.push(choices);
    var view=musicSection==='atmos'?'albums':musicSection,make=view==='artists'?remoteArtistCard:view==='music'?remoteSongCard:remoteAlbumCard;
    kids.push(remoteGrid(view,[],make,view==='artists'?'name':'title',musicSection==='atmos'?{atmos:1}:{}));
    show(page(kids),{root:true,name:'musica',nav:true});
    var active=activeScreenTask();
    api('/api/me/playlists').then(function(pl){
      if(!active())return;
      var playlists=(pl.playlists||[]).concat(pl.shared||[]);
      var list=row('Tus playlists',playlists.map(remotePlaylistCard),'square');
      if(list)playlistSlot.appendChild(list);
    }).catch(function(){if(active())playlistSlot.appendChild(el('p',{class:'meta',text:'No se pudieron consultar las playlists.'}));});
  }
  function genreButtons(view){
    var node=el('div',{class:'row-wrap'}),selected=view==='movies'?movieGenre:showGenre;
    [''].concat(S.home.genres.map(function(g){return g.name;})).forEach(function(name){
      node.appendChild(fbtn('btn'+(selected===name?' on':''),name||'Todos los géneros',function(){
        if(view==='movies')movieGenre=name;else showGenre=name;
        go(view==='movies'?'peliculas':'series');
      }));
    });
    return node;
  }
  function musicScreen() {
    if(S.home){remoteMusicScreen();return;}
    var all = albums();
    var kids = [el('h1', { class: 'big top-of-page', text: 'Música' })];
    if (!all.length) kids.push(el('p', { class: 'empty', text: 'Todavía no hay música en este server.' }));
    var songs = S.songs.slice();
    if (songs.length) kids.push(el('div', { class: 'row-wrap' }, fbtn('btn primary', '⤮  Aleatorio con toda la música', function () { music.play(shuffle(songs).slice(0, 300), 0); })));
    kids.push(row('Agregados hace poco', all.slice().sort(function (a, b) { return b.added - a.added; }).slice(0, 30).map(albumCard), 'square'));
    kids.push(row('Tus playlists', S.playlists.map(function (pl) {
      var tracks = (pl.songs || pl.items || []).map(function (x) { return S.byId[x.id || x]; }).filter(Boolean);
      return tracks.length ? card({ shape: 'sq', img: '/art/' + tracks[0].id, cap: pl.name + ' · ' + tracks.length + ' canciones',
        onclick: function () { openAlbum({ name: pl.name, artist: 'Playlist', tracks: tracks, cover: '/art/' + tracks[0].id }); } }) : null;
    }).filter(Boolean), 'square'));
    kids.push(row('Dolby Atmos', all.filter(function (a) { return a.atmos; }).map(albumCard), 'square'));
    kids.push(el('div', { class: 'row-wrap' }, el('h2', { class: 'row-title', text: 'Todos los álbumes' })));
    var sorted = all.sort(function (a, b) { return norm(a.artist + a.name) < norm(b.artist + b.name) ? -1 : 1; });
    var grid = el('div', { class: 'grid' });
    for (var i = 0; i < sorted.length; i += 6) grid.appendChild(el('div', { class: 'row-wrap' }, sorted.slice(i, i + 6).map(albumCard)));
    kids.push(grid);
    show(page(kids), { root: true, name: 'musica', nav: true });
  }
  function openAlbum(a) {
    var list = el('div', { class: 'tracks' });
    a.tracks.forEach(function (t, i) {
      list.appendChild(el('div', { class: 'row-wrap' }, el('button', { class: 'f trk' + (music.cur() === t ? ' playing' : ''), onclick: function () { music.play(a.tracks, i); } },
        el('span', { class: 'no', text: String(t.track || i + 1) }), t.title + (a.artist === 'Playlist' && t.artist ? ' · ' + t.artist : ''),
        t.atmos ? el('span', { class: 'tag', style: 'margin-left:16px', text: 'ATMOS' }) : null,
        el('span', { class: 'd', text: fmtTime(t.duration) }))));
    });
    var node = el('div', { class: 'screen' }, el('div', { class: 'scroller' }, el('div', { class: 'pad', style: 'padding-left:100px' },
      el('div', { class: 'album-head top-of-page' }, el('div', { class: 'cover', style: bgUrl(a.cover) }),
        el('h1', { text: a.name }), el('div', { class: 'meta', text: a.artist + (a.year ? ' · ' + a.year : '') + ' · ' + a.tracks.length + ' canciones' }),
        fbtn('btn primary', '▶  Reproducir', function () { music.play(a.tracks, 0); }),
        fbtn('btn', '⤮  Aleatorio', function () { music.play(shuffle(a.tracks), 0); })),
      list)));
    show(node);
  }

  var music = {
    audio: null, queue: [], i: 0, radio: null,
    cur: function () { return this.radio ? null : this.queue[this.i]; },
    ensure: function () {
      if (this.audio) return this.audio;
      var self = this, a = this.audio = new Audio();
      a.onended = function () { if (self.i < self.queue.length - 1) self.go(self.i + 1); };
      a.onplay = a.onpause = function () { self.drawMini(); };
      a.onerror = function () {
        // FLAC u otro formato que la tele no abre: el server manda una copia AAC.
        var t = self.cur();
        if (t && a.src.indexOf('stereo=1') < 0) { a.src = withToken('/stream/' + t.id + '?stereo=1'); a.play(); }
        else if (self.radio) toast('La emisora no responde.');
      };
      return a;
    },
    play: function (list, i) {
      if (player.node) player.close();
      this.queue = list; this.radio = null;
      this.go(i || 0);
      openNowPlaying();
    },
    go: function (i) {
      var a = this.ensure(), t = this.queue[i];
      if (!t) return;
      this.i = i;
      a.src = withToken('/stream/' + t.id);
      a.play();
      this.drawMini();
      if (np.node) np.draw();
      api('/api/played/' + t.id, { method: 'POST', noLogin: true }).catch(function () {});
    },
    playRadio: function (s) {
      var a = this.ensure();
      this.radio = s; this.queue = []; this.i = 0;
      a.src = withToken(s.stream || ('/radio/' + s.id));
      a.play();
      this.drawMini();
      toast('Sonando ' + s.name, 2500);
    },
    pause: function () { if (this.audio && !this.audio.paused) this.audio.pause(); },
    key: function (k) {
      if (!this.audio || (!this.cur() && !this.radio)) return false;
      var a = this.audio;
      if (k === 'playpause') { if (a.paused) a.play(); else a.pause(); }
      else if (k === 'play') a.play();
      else if (k === 'pause') a.pause();
      else if (k === 'stop') { a.pause(); this.queue = []; this.radio = null; this.drawMini(); }
      else if (k === 'next' && !this.radio) this.go(Math.min(this.i + 1, this.queue.length - 1));
      else if (k === 'prev' && !this.radio) { if (a.currentTime > 3) a.currentTime = 0; else this.go(Math.max(0, this.i - 1)); }
      return true;
    },
    drawMini: function () {
      var m = document.getElementById('mini');
      var t = this.cur(), r = this.radio;
      if (!t && !r) { if (m) m.parentNode.removeChild(m); return; }
      if (!m) { m = el('div', { id: 'mini' }); document.body.appendChild(m); }
      m.innerHTML = '';
      m.appendChild(el('div', { class: 'art', style: bgUrl(t ? '/art/' + t.id : r.logo) }));
      m.appendChild(el('div', { class: 't', text: t ? t.title : r.name }));
      m.appendChild(el('div', { class: 'a', text: t ? (t.artist || '') + (t.album ? ' · ' + t.album : '') : 'Radio en vivo' }));
      m.appendChild(el('div', { class: 'pp', text: this.audio.paused ? '❚❚ En pausa  ·  ⏯ para seguir' : '⏯ pausa' }));
      m.hidden = !!np.node && np.node.parentNode != null;
    },
  };

  // Pantalla «Reproduciendo»
  var np = { node: null, timer: 0, draw: function () {
    var t = music.cur();
    if (!this.node || !t) return;
    this.cover.setAttribute('style', bgUrl('/art/' + t.id));
    this.title.textContent = t.title;
    this.artist.textContent = (t.artist || '') + (t.album ? ' · ' + t.album : '') + (t.atmos ? '  ·  Dolby Atmos' : '');
  } };
  function openNowPlaying() {
    np.cover = el('div', { class: 'cover' }); np.title = el('h1'); np.artist = el('div', { class: 'a' });
    var bar = el('div'); var seek = el('div', { class: 'seek' }, bar);
    var pp = fbtn('btn primary', '❚❚', function () { var a = music.audio; if (a.paused) a.play(); else a.pause(); });
    np.node = el('div', { class: 'screen np' }, np.cover, np.title, np.artist, seek,
      fbtn('btn', '⏮', function () { music.key('prev'); }), pp, fbtn('btn', '⏭', function () { music.key('next'); }));
    clearInterval(np.timer);
    np.timer = setInterval(function () {
      var a = music.audio;
      if (!np.node || !np.node.parentNode || !a) return;
      bar.style.width = (a.duration ? a.currentTime / a.duration * 100 : 0) + '%';
      pp.textContent = a.paused ? '▶' : '❚❚';
    }, 500);
    np.draw();
    var cur = current();
    if (cur && cur.node.classList.contains('np')) { stack.pop(); cur.node.parentNode && cur.node.parentNode.removeChild(cur.node); }
    show(np.node, { focusIn: pp, focus: false });
    focus(pp);
    music.drawMini();
    var origBack = function () { setTimeout(function () { music.drawMini(); }, 0); return false; };
    current().onBack = origBack;
  }

  // ---------- Buscar ----------
  function searchScreen() {
    var input = el('input', { class: 'f', type: 'text', placeholder: 'Película, serie, artista o canción', autocomplete: 'off' });
    var results = el('div');
    var timer = 0;
    function run() {
      if(!app.contains(input))return;
      var q = norm(input.value.trim());
      results.innerHTML = '';
      if(S.home){
        cancelCatalogGrid(current());
        if(q.length<2)return;
        var types=hasVideo()?[['movies','Películas',movieCard,'title'],['shows','Series',showCard,'name']]:[];
        types.push(['albums','Álbumes',remoteAlbumCard,'title'],['artists','Artistas',remoteArtistCard,'name'],['music','Canciones',remoteSongCard,'title']);
        types.forEach(function(x){
          results.appendChild(el('h2',{class:'row-title',text:x[1]}));
          results.appendChild(remoteGrid(x[0],[],x[2],x[3],{q:q,limit:28}));
        });
        return;
      }
      if (q.length < 2) return;
      var has = function (s) { return norm(s).indexOf(q) >= 0; };
      var films = movies().filter(function (i) { return has(i.title); }).slice(0, 30);
      var shows = S.shows.filter(function (s) { return has(s.name) && episodesOf(s.id).length; }).slice(0, 30);
      var al = albums().filter(function (a) { return has(a.name) || has(a.artist); }).slice(0, 30);
      var songs = S.songs.filter(function (i) { return has(i.title); }).slice(0, 30);
      [row('Películas', films.map(movieCard)), row('Series', shows.map(showCard)), row('Álbumes y artistas', al.map(albumCard), 'square'),
        row('Canciones', songs.map(function (s) { return card({ shape: 'sq', img: '/art/' + s.id, cap: s.title + ' · ' + (s.artist || ''), onclick: function () { music.play([s], 0); } }); }), 'square')]
        .forEach(function (r) { if (r) results.appendChild(r); });
      if (!results.firstChild) results.appendChild(el('p', { class: 'empty', text: 'No hay nada con «' + input.value.trim() + '».' }));
    }
    input.addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(run, 350); });
    input.addEventListener('keydown', function (e) { if (e.keyCode === 13) { run(); var f = results.querySelector('.f'); if (f) { e.preventDefault(); input.blur(); focus(f); } } });
    show(page([el('h1', { class: 'big top-of-page', text: 'Buscar' }), el('div', { class: 'search-box top-of-page' }, input), results]),
      { root: true, name: 'buscar', nav: true });
  }

  // ---------- Perfil ----------
  function profileScreen() {
    var me = S.me || {};
    var kids = [el('h1', { class: 'big top-of-page', text: me.name || 'Perfil' }),
      el('p', { class: 'meta', text: 'Tema: ' + (me.theme || 'volcan') + '   ·   ' + DEVICE + '   ·   Server: ' + location.host }),
      el('div', { class: 'row-wrap', style: 'margin-top:40px' },
        fbtn('btn primary', 'Cambiar de usuario', function () {
          api('/api/logout', { method: 'POST', noLogin: true }).catch(function () {}).then(function () { token = ''; store('token', null); showLogin(); });
        }),
        Q.launcher ? fbtn('btn', 'Cambiar de server', function () { location.href = Q.launcher + (Q.launcher.indexOf('?') < 0 ? '?' : '&') + 'cambiar=1'; }) : null,
        fbtn('btn', 'Actualizar biblioteca', function () { loadAll().then(function () { toast('Listo: biblioteca al día.'); go('perfil'); }); })),
      el('p', { class: 'empty', text: 'El tema, la foto y el PIN se cambian desde el celular o la web. Las películas y series se ven en casa o por Tailscale; por internet solo está la música.' })];
    show(page(kids), { root: true, name: 'perfil', nav: true });
  }

  // ---------- Entrar ----------
  function showLogin(err) {
    sessionGeneration++;
    if (player.node) player.close();
    music.pause();music.queue=[];music.radio=null;music.drawMini();
    S.home=null;S.me=null;S.items=[];S.shows=[];S.showById={};S.resume=[];S.top=[];S.favourites=[];S.activeShow=null;S.activeShowInfo=null;S.progress={};S.playlists=[];S.radio=[];S.tv=[];musicSection='albums';movieGenre='';showGenre='';indexCatalog([]);
    cancelCatalogGrid();
    stack = [];
    app.innerHTML = '';
    var email = el('input', { class: 'f', type: 'email', autocomplete: 'username', value: store('email') || '' });
    var pin = el('input', { class: 'f', type: 'password', inputmode: 'numeric', autocomplete: 'current-password' });
    var msg = el('div', { class: 'err', text: err || '' });
    var go = fbtn('btn primary', 'Entrar', submit);
    function submit() {
      msg.textContent = 'Entrando…';
      api('/api/login', { method: 'POST', body: { email: email.value.trim(), pin: pin.value, device: DEVICE }, noLogin: true }).then(function (r) {
        token = r.token; store('token', token); store('email', email.value.trim());
        start();
      }).catch(function (e) { msg.textContent = e.message || 'No se pudo entrar'; pin.value = ''; });
    }
    [email, pin].forEach(function (i) { i.addEventListener('keydown', function (e) { if (e.keyCode === 13) { e.preventDefault(); if (i === email) focus(pin); else submit(); } }); });
    var node = el('div', { class: 'login', style: 'background-image:url("/skins/volcan/fondo.webp")' },
      el('div', { class: 'box' }, el('img', { src: '/skins/volcan/logo-192.png', alt: '' }), el('h1', { text: 'TicoVibes' }),
        el('label', { class: 'field' }, el('span', { text: 'Correo' }), email),
        el('label', { class: 'field' }, el('span', { text: 'PIN' }), pin), go, msg));
    app.appendChild(node);
    focus(email.value ? pin : email);
  }

  // ---------- Arranque ----------
  function loadAll() {
    var generation = sessionGeneration, sessionToken = token;
    return Promise.all([
      TicoCatalogPages.loadForHome(function(url){return api(url).then(function(body){return {body:body};});},
        function(){return generation===sessionGeneration&&sessionToken===token;}),
      api('/api/progress').catch(function () { return {}; }),
      api('/api/tv').catch(function () { return { channels: [] }; }),
      api('/api/radio').catch(function () { return { stations: [] }; }),

    ]).then(function (r) {
      if (generation !== sessionGeneration || sessionToken !== token) { var stale = new Error('Sesión modificada'); stale.status = 401; throw stale; }
      var lib = r[0].catalog.body; S.home = r[0].home; S.activeShow=null; S.activeShowInfo=null; S.resume=[]; S.top=[]; S.favourites=[];
      S.me = lib.me; S.items = lib.items || []; S.shows = lib.shows || [];
      indexCatalog(S.items);
      S.showById = {}; S.shows.forEach(function (s) { S.showById[s.id] = s; });
      S.progress = r[1] || {};
      S.tv = r[2].channels || []; S.radio = r[3].stations || [];
      S.playlists=[];
      document.documentElement.setAttribute('data-theme', (S.me && S.me.theme) || 'volcan');
      if(S.home){
        S.hasVideo=S.home.counts.movies>0||S.home.counts.shows>0;
        var active=function(){return generation===sessionGeneration&&sessionToken===token;};
        return Promise.all([api('/api/library?view=continue').catch(function(){return {};}),
          TicoCatalogPages.details(api,myList().slice(0,24),active).catch(function(){return new Map();})]).then(function(result){
            if(!active())throw Object.assign(Error('Sesión modificada'),{status:401});
            var res=result[0];
            S.resume=(res.movies||[]).slice(0,20).concat((res.shows||[]).slice(0,20)).sort(function(a,b){return (b.continueUpdatedAt||0)-(a.continueUpdatedAt||0);});
            S.top=(res.top||[]).slice(0,10).map(asTitle);
            S.favourites=myList().slice(0,24).map(function(id){return result[1].get(id);}).filter(Boolean).map(asTitle);
          });
      }
      return api('/api/me/playlists').catch(function(){return {};}).then(function(pl){
        if(generation!==sessionGeneration||sessionToken!==token)throw Object.assign(Error('Sesión modificada'),{status:401});
        S.playlists=(pl.playlists||[]).concat(pl.shared||[]);
      });
    });
  }
  function start() {
    app.innerHTML = '';
    app.appendChild(el('div', { class: 'empty', style: 'position:absolute;left:0;right:0;top:480px;text-align:center', text: 'Cargando tu biblioteca…' }));
    loadAll().then(function () {
      app.innerHTML = '';
      go('inicio');
    }).catch(function (e) {
      if (e && e.status === 401) return;
      app.innerHTML = '';
      app.appendChild(el('div', { class: 'dialog' }, el('div', { class: 'box' }, el('h2', { text: 'No se pudo cargar TicoVibes' }),
        el('p', { class: 'muted', text: e.message || '' }), fbtn('btn primary', 'Reintentar', start),
        Q.launcher ? fbtn('btn', 'Cambiar de server', function () { location.href = Q.launcher + '?cambiar=1'; }) : null)));
      focusFirst(app);
    });
  }

  fit();
  // Sin sesión guardada, la cookie igual puede servir (si se abrió en el navegador de la tele).
  if (token) start();
  else api('/api/me', { noLogin: true }).then(function () { start(); }).catch(function () { showLogin(); });
})();
