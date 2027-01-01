// Rutas de lo nuevo de la música (ver musica.js, escuchar.js, resumen.js, fiesta.js y traducir.js).
// El server las pregunta antes que las demás: handle() con la sesión de la persona y guest() sin sesión
// (la página y la API de los invitados de la fiesta, que traen su propia llave).
'use strict';

const fs = require('fs');
const path = require('path');
const { albumShuffle, smartSongs, FIELDS, SORTS } = require('./musica');
const { periodSummary, onThisDay } = require('./resumen');

const LABELS = {
  fields: {
    genero: 'Género', anio: 'Año', artista: 'Artista', bpm: 'Ritmo (BPM)', tono: 'Tono', agregado: 'Agregada a TicoVibes',
    escuchada: 'Veces escuchada', calificacion: 'Calificación', atmos: 'Dolby Atmos',
  },
  ops: {
    es: 'es', no_es: 'no es', antes: 'antes de', despues: 'después de', entre: 'entre', contiene: 'contiene', mayor: 'más de',
    menor: 'menos de', ultimos_dias: 'en los últimos (días)', mas_de: 'más de (veces)', nunca: 'nunca', no_en_dias: 'no en los últimos (días)',
    me_gusta: 'me gusta', me_encanta: 'me encanta', no_me_gusta: 'no me gusta', si: 'sí', no: 'no',
  },
  sorts: { azar: 'Al azar (cambia cada día)', mas_escuchadas: 'Más escuchadas primero', recientes: 'Agregadas hace poco primero', titulo: 'Por nombre', anio: 'Por año', artista: 'Por artista y álbum' },
};
// Qué hay que escribir en cada regla: nada, un texto, un número o dos números.
function inputOf(field, op) {
  if (['calificacion', 'atmos'].includes(field) || op === 'nunca') return 'nada';
  if (op === 'entre') return 'rango';
  if (['anio', 'bpm', 'agregado', 'escuchada'].includes(field)) return 'numero';
  return 'texto';
}
const smartOptions = () => ({
  fields: Object.entries(FIELDS).map(([id, ops]) => ({ id, label: LABELS.fields[id], ops: ops.map((o) => ({ id: o, label: LABELS.ops[o], input: inputOf(id, o) })) })),
  sorts: SORTS.map((id) => ({ id, label: LABELS.sorts[id] })),
});

function createRutasMusica(d) {
  const { library, personal, escuchas, musica, escuchar, lyrics, traducciones, fiestas, amigos, sendJSON, readBody, readRaw,
    deviceName, streamFile, config } = d;
  const audioItems = () => [...library.items.values()].filter((i) => i.kind === 'audio');
  const song = (id) => { const it = library.items.get(id); return it && it.kind === 'audio' ? it : null; };
  const label = (c) => {
    if (!c) return null;
    const first = song(c.ids[c.index]) || song(c.ids[0]);
    const n = c.ids.filter((id) => song(id)).length;
    return { ...c, title: first ? first.title : 'Música', artist: first ? first.artist || first.albumArtist || '' : '', count: n };
  };
  const fail = (res, e) => sendJSON(res, e.status || 400, { error: e.message });
  const body = (req) => readBody(req).catch(() => ({}));
  const guestOrigin = (req) => {
    // El QR lleva a la dirección pública si hay (sirve también con datos del celular); si no, a la de la casa.
    if (config.publicUrl) return config.publicUrl.replace(/\/+$/, '');
    const proto = req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
    return `${proto}://${req.headers.host || 'localhost'}`;
  };
  const joinUrl = (req, v) => `${guestOrigin(req)}/fiesta/${v.code}?k=${v.key}`;

  // ---------- Sin sesión: invitados de la fiesta ----------
  async function guest(req, res, url) {
    const p = url.pathname;
    let m = /^\/fiesta\/(\d{4})$/.exec(p);
    if (m && req.method === 'GET') {
      const file = path.join(__dirname, '..', 'public', 'fiesta.html');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
      res.end(fs.readFileSync(file));
      return true;
    }
    m = /^\/api\/fiesta\/(\d{4})\/invitado(?:\/(cola|reaccion|buscar))?$/.exec(p);
    if (!m) return false;
    const code = m[1];
    try {
      if (!m[2] && req.method === 'POST') {
        const b = await body(req);
        return sendJSON(res, 200, fiestas.guestJoin(code, b.k, b.name)), true;
      }
      const g = req.method === 'GET' ? url.searchParams.get('g') : null;
      if (!m[2] && req.method === 'GET') {
        const { s } = fiestas.guest(code, g);
        const v = url.searchParams.get('v');
        if (v == null) return sendJSON(res, 200, fiestas.guestView(s, g)), true;
        let closed = false;
        req.on('close', () => { closed = true; });
        const out = await fiestas.wait(code, v, { guest: g });
        if (!closed) sendJSON(res, 200, out);
        return true;
      }
      if (m[2] === 'buscar' && req.method === 'GET') {
        const { g: info } = fiestas.guest(code, g);
        const t = Date.now();
        info.searches = (info.searches || []).filter((x) => t - x < 60000);
        if (info.searches.length >= 40) return sendJSON(res, 429, { error: 'Muchas búsquedas seguidas. Espera un momentito.' }), true;
        info.searches.push(t);
        const q = String(url.searchParams.get('q') || '').trim();
        if (q.length < 2) return sendJSON(res, 200, { results: [] }), true;
        const fold = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
        const words = fold(q).split(/\s+/).filter(Boolean);
        const results = [];
        for (const it of library.items.values()) {
          if (it.kind !== 'audio') continue;
          const hay = fold(`${it.title} ${it.artist || ''} ${it.albumArtist || ''}`);
          if (words.every((w) => hay.includes(w))) results.push({ id: it.id, title: it.title, artist: it.artist || it.albumArtist || '' });
          if (results.length >= 20) break;
        }
        return sendJSON(res, 200, { results }), true;
      }
      if (req.method === 'POST') {
        const b = await body(req);
        if (m[2] === 'cola') return sendJSON(res, 200, fiestas.guestAdd(code, b.g, b.id)), true;
        if (m[2] === 'reaccion') return sendJSON(res, 200, fiestas.guestReact(code, b.g, b.emoji)), true;
      }
    } catch (e) { return fail(res, e), true; }
    return false;
  }

  // ---------- Con sesión ----------
  async function handle(req, res, url, user) {
    const p = url.pathname;
    const me = req.method;
    let m;

    // ----- Seguir escuchando en otro aparato -----
    if (p === '/api/me/cola' && me === 'GET') {
      const cola = musica.queue(user.id);
      const aparato = url.searchParams.get('aparato') || '';
      const fresh = cola && Date.now() - cola.at < 14 * 86400000;
      return sendJSON(res, 200, { cola: label(cola), colas: musica.history(user.id).map(label),
        otroAparato: !!(fresh && aparato && cola.deviceId !== aparato) }), true;
    }
    if (p === '/api/me/cola' && (me === 'PUT' || me === 'POST')) {
      try { return sendJSON(res, 200, label(musica.saveQueue(user.id, await body(req), { deviceName: deviceName(req) }))), true; } catch (e) { return fail(res, e), true; }
    }
    if (p === '/api/me/cola' && me === 'DELETE') { musica.clearQueue(user.id); return sendJSON(res, 200, { ok: true }), true; }
    m = /^\/api\/me\/cola\/historial\/(\d{1,2})$/.exec(p);
    if (m && me === 'POST') {
      try { return sendJSON(res, 200, label(musica.restoreQueue(user.id, Number(m[1]), await body(req)))), true; } catch (e) { return fail(res, e), true; }
    }

    // ----- Fijados, carpetas, posponer, excluir y aleatorio de álbumes -----
    if (p === '/api/me/fijados' && me === 'GET') return sendJSON(res, 200, { pins: musica.pins(user.id) }), true;
    if (p === '/api/me/fijados' && me === 'PUT') {
      try { return sendJSON(res, 200, { pins: musica.setPins(user.id, (await body(req)).pins) }), true; } catch (e) { return fail(res, e), true; }
    }
    if (p === '/api/me/fijados/alternar' && me === 'POST') {
      try { return sendJSON(res, 200, { pins: musica.togglePin(user.id, await body(req)) }), true; } catch (e) { return fail(res, e), true; }
    }
    if (p === '/api/me/carpetas' && me === 'GET') return sendJSON(res, 200, { folders: musica.folders(user.id) }), true;
    if (p === '/api/me/carpetas' && me === 'POST') {
      try { return sendJSON(res, 200, { folders: musica.saveFolder(user.id, await body(req)) }), true; } catch (e) { return fail(res, e), true; }
    }
    m = /^\/api\/me\/carpetas\/([a-f0-9]{12})$/.exec(p);
    if (m && me === 'PUT') { try { return sendJSON(res, 200, { folders: musica.saveFolder(user.id, await body(req), m[1]) }), true; } catch (e) { return fail(res, e), true; } }
    if (m && me === 'DELETE') return sendJSON(res, 200, { folders: musica.deleteFolder(user.id, m[1]) }), true;
    if (p === '/api/me/pospuestas' && me === 'GET') return sendJSON(res, 200, { songs: musica.snoozeList(user.id) }), true;
    m = /^\/api\/me\/pospuestas\/([a-f0-9]{16})$/.exec(p);
    if (m && me === 'POST') {
      if (!song(m[1])) return sendJSON(res, 404, { error: 'No existe' }), true;
      return sendJSON(res, 200, musica.snooze(user.id, m[1], (await body(req)).days)), true;
    }
    if (m && me === 'DELETE') return sendJSON(res, 200, musica.unsnooze(user.id, m[1])), true;
    m = /^\/api\/me\/excluir\/([a-f0-9]{16})$/.exec(p);
    if (m && me === 'POST') {
      const it = song(m[1]);
      if (!it) return sendJSON(res, 404, { error: 'No existe' }), true;
      // Se deshace lo que contó esa escucha: el contador de Explorar/mezclas y el resumen.
      const d = personal.of(user.id);
      const pl = d.plays[it.id];
      let undone = false;
      if (pl && pl.n > 0) {
        d.plays = { ...d.plays };
        if (pl.n <= 1) delete d.plays[it.id]; else d.plays[it.id] = { ...pl, n: pl.n - 1 };
        personal.put(user.id, d);
        undone = true;
      }
      undone = escuchas.unsong(user.id, it) || undone;
      musica.noteExcluded(user.id, it.id);
      return sendJSON(res, 200, { ok: true, undone }), true;
    }
    if (p === '/api/me/albumes-aleatorio' && me === 'GET') {
      const only = url.searchParams.get('mia') === '1' ? new Set(personal.songs(user.id)) : null;
      return sendJSON(res, 200, { ids: albumShuffle(audioItems(), { onlyIds: only }) }), true;
    }

    // ----- Playlists inteligentes -----
    if (p === '/api/me/inteligentes/opciones' && me === 'GET') return sendJSON(res, 200, smartOptions()), true;
    if (p === '/api/me/inteligentes' && me === 'GET') {
      const audio = audioItems();
      const mine = personal.of(user.id);
      return sendJSON(res, 200, { playlists: musica.smartList(user.id).map((pl) => ({ ...pl, count: smartSongs(pl, { audio, mine, userId: user.id }).length })) }), true;
    }
    if (p === '/api/me/inteligentes' && me === 'POST') {
      try { return sendJSON(res, 200, musica.saveSmart(user.id, await body(req))), true; } catch (e) { return fail(res, e), true; }
    }
    m = /^\/api\/me\/inteligentes\/([a-f0-9]{12})$/.exec(p);
    if (m) {
      try {
        if (me === 'GET') {
          const pl = musica.smart(user.id, m[1]);
          return sendJSON(res, 200, { playlist: pl, songs: smartSongs(pl, { audio: audioItems(), mine: personal.of(user.id), userId: user.id }) }), true;
        }
        if (me === 'PUT') return sendJSON(res, 200, musica.saveSmart(user.id, await body(req), m[1])), true;
        if (me === 'DELETE') { musica.deleteSmart(user.id, m[1]); return sendJSON(res, 200, { ok: true }), true; }
      } catch (e) { return fail(res, e), true; }
    }
    // Vista previa: cuántas canciones y cuáles saldrían con estas reglas (sin guardar).
    if (p === '/api/me/inteligentes/probar' && me === 'POST') {
      try {
        const { cleanSmart } = require('./musica');
        const pl = { id: 'prueba', ...cleanSmart(await body(req)) };
        const ids = smartSongs(pl, { audio: audioItems(), mine: personal.of(user.id), userId: user.id });
        return sendJSON(res, 200, { count: ids.length, songs: ids.slice(0, 50) }), true;
      } catch (e) { return fail(res, e), true; }
    }

    // ----- Audiolibros y podcasts: marcadores, meta diaria y descarga automática -----
    if (p === '/api/me/marcadores' && me === 'GET') return sendJSON(res, 200, { bookmarks: escuchar.bookmarks(user.id, url.searchParams.get('key')) }), true;
    if (p === '/api/me/marcadores' && me === 'POST') {
      try { return sendJSON(res, 200, escuchar.addBookmark(user.id, await body(req))), true; } catch (e) { return fail(res, e), true; }
    }
    m = /^\/api\/me\/marcadores\/([a-f0-9]{12})$/.exec(p);
    if (m && me === 'PUT') { try { return sendJSON(res, 200, escuchar.editBookmark(user.id, m[1], await body(req))), true; } catch (e) { return fail(res, e), true; } }
    if (m && me === 'DELETE') { escuchar.deleteBookmark(user.id, m[1]); return sendJSON(res, 200, { ok: true }), true; }
    if (p === '/api/me/meta-escucha' && me === 'GET') return sendJSON(res, 200, escuchar.goal(user.id)), true;
    if (p === '/api/me/meta-escucha' && me === 'PUT') {
      try { return sendJSON(res, 200, escuchar.setGoal(user.id, (await body(req)).minutes)), true; } catch (e) { return fail(res, e), true; }
    }
    m = /^\/api\/me\/podcasts\/([a-f0-9]{12})\/auto$/.exec(p);
    if (m && me === 'PUT') {
      const out = escuchar.setAuto(user.id, m[1], !!(await body(req)).auto);
      if (out.auto) escuchar.autoDownload().catch(() => {});
      return sendJSON(res, 200, out), true;
    }

    // ----- Resumen de la semana y del mes; un día como hoy -----
    if (p === '/api/me/resumen/periodo' && me === 'GET') {
      escuchas.seed(user.id, personal.of(user.id).plays, library.items);
      return sendJSON(res, 200, periodSummary({ escuchas, userId: user.id, kind: url.searchParams.get('tipo'), offset: url.searchParams.get('atras'), items: library.items })), true;
    }
    if (p === '/api/me/un-dia-como-hoy' && me === 'GET') {
      return sendJSON(res, 200, onThisDay({ escuchas, userId: user.id, items: library.items })), true;
    }

    // ----- Letras: traducción y pronunciación -----
    m = /^\/api\/lyrics\/([a-f0-9]{16})\/(traduccion|pronunciacion)$/.exec(p);
    if (m && me === 'GET') {
      const it = song(m[1]);
      if (!it) return sendJSON(res, 404, { error: 'No existe' }), true;
      const l = await lyrics.get(it).catch(() => null);
      if (!l) return sendJSON(res, 404, { error: 'Esta canción no tiene letra' }), true;
      if (m[2] === 'pronunciacion') {
        const r = traducciones.pronounce(l);
        return sendJSON(res, 200, r ? { found: true, ...r } : { found: false, lines: [] }), true;
      }
      try { return sendJSON(res, 200, { found: true, ...(await traducciones.translate(it, l, { force: url.searchParams.get('otra') === '1' })) }), true; } catch (e) { return fail(res, e), true; }
    }

    // ----- Fiesta y karaoke en la tele -----
    if (p === '/api/fiesta' && me === 'GET') {
      const s = fiestas.mine(user.id);
      // Fiestas abiertas por amigos (para unirse sin escanear).
      const open = [...fiestas.jams.sessions.values()].filter((x) => x.kind === 'fiesta' && x !== s && amigos.areFriends(user.id, x.hostId))
        .map((x) => ({ code: x.code, hostName: x.hostName }));
      const v = s ? fiestas.view(s, user.id) : null;
      return sendJSON(res, 200, { mine: v && v.isHost ? { ...v, joinUrl: joinUrl(req, v) } : v, open }), true;
    }
    if (p === '/api/fiesta' && me === 'POST') {
      const v = fiestas.create(user, await body(req));
      return sendJSON(res, 200, { ...v, joinUrl: joinUrl(req, v) }), true;
    }
    m = /^\/api\/fiesta\/(\d{4})(?:\/(unirse|salir|cola|quitar|reaccion|control|microfono|mic|qr\.svg|qr\.png))?$/.exec(p);
    if (m) {
      const code = m[1];
      try {
        const s = fiestas.get(code);
        const member = fiestas.isMember(s, user.id);
        if (m[2] === 'unirse' && me === 'POST') {
          const b = await body(req);
          // Con la llave del QR o siendo amigo de quien la abrió.
          if (!member && !amigos.areFriends(user.id, s.hostId)) fiestas.checkKey(s, b.k);
          return sendJSON(res, 200, fiestas.join(user, code)), true;
        }
        if (!member) return sendJSON(res, 404, { code, ended: true }), true;
        if (!m[2] && me === 'GET') {
          const v = url.searchParams.get('v');
          if (v == null) { const out = fiestas.view(s, user.id); return sendJSON(res, 200, out.isHost ? { ...out, joinUrl: joinUrl(req, out) } : out), true; }
          let closed = false;
          req.on('close', () => { closed = true; });
          const out = await fiestas.wait(code, v, { userId: user.id });
          if (!closed) sendJSON(res, 200, out.isHost ? { ...out, joinUrl: joinUrl(req, out) } : out);
          return true;
        }
        if (!m[2] && me === 'DELETE') return sendJSON(res, 200, fiestas.end(user, code)), true;
        if ((m[2] === 'qr.svg' || m[2] === 'qr.png') && me === 'GET') {
          if (!fiestas.isHost(s, user.id)) return sendJSON(res, 403, { error: 'Solo la tele de la fiesta' }), true;
          const qr = require('./qr');
          const text = joinUrl(req, fiestas.view(s, user.id));
          const svg = m[2] === 'qr.svg';
          res.writeHead(200, { 'Content-Type': svg ? 'image/svg+xml' : 'image/png', 'Cache-Control': 'no-store' });
          res.end(svg ? qr.svg(text) : qr.png(text, { scale: 10 }));
          return true;
        }
        if (m[2] === 'mic' && me === 'POST') {
          const buf = await readRaw(req, 64 * 1024);
          return sendJSON(res, 200, fiestas.micChunk(user, code, buf)), true;
        }
        if (m[2] === 'mic' && me === 'GET') {
          let closed = false;
          req.on('close', () => { closed = true; });
          const out = await fiestas.micRead(user, code, Number(url.searchParams.get('despues')) || 0);
          if (closed) return true;
          if (!out) { res.writeHead(204, { 'Cache-Control': 'no-store' }); res.end(); return true; }
          res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Seq': String(out.seq), 'X-Formato': 'pcm16le;16000;1' });
          res.end(out.buf);
          return true;
        }
        if (me === 'POST') {
          const b = await body(req);
          if (m[2] === 'salir') return sendJSON(res, 200, fiestas.leave(user, code)), true;
          if (m[2] === 'cola') return sendJSON(res, 200, fiestas.add(user, code, b.id)), true;
          if (m[2] === 'quitar') return sendJSON(res, 200, fiestas.remove(user, code, b.index)), true;
          if (m[2] === 'reaccion') { fiestas.react(s, b.emoji, user.name); return sendJSON(res, 200, { ok: true }), true; }
          if (m[2] === 'control') return sendJSON(res, 200, fiestas.control(user, code, b)), true;
          if (m[2] === 'microfono') return sendJSON(res, 200, fiestas.takeMic(user, code, !!b.on, typeof b.key === 'string' ? b.key : null)), true;
        }
      } catch (e) { return fail(res, e), true; }
    }
    return false;
  }

  return { handle, guest };
}

// Lo que se puede pedir desde internet (puerto público): todo esto es solo música, igual que lo demás de música.
function publicMusicAllowed(req, p) {
  const m = req.method;
  if (/^\/fiesta\/\d{4}$/.test(p)) return m === 'GET';
  if (/^\/api\/fiesta\/\d{4}\/invitado(\/(cola|reaccion|buscar))?$/.test(p)) return m === 'GET' || m === 'POST';
  if (p === '/api/fiesta' || /^\/api\/fiesta\/\d{4}(\/(unirse|salir|cola|quitar|reaccion|control|microfono|mic|qr\.svg|qr\.png))?$/.test(p)) return true;
  if (p === '/api/me/cola' || /^\/api\/me\/cola\/historial\/\d{1,2}$/.test(p)) return true;
  if (p === '/api/me/fijados' || p === '/api/me/fijados/alternar' || p === '/api/me/carpetas' || /^\/api\/me\/carpetas\/[a-f0-9]{12}$/.test(p)) return true;
  if (p === '/api/me/pospuestas' || /^\/api\/me\/(pospuestas|excluir)\/[a-f0-9]{16}$/.test(p) || p === '/api/me/albumes-aleatorio') return true;
  if (p === '/api/me/inteligentes' || p === '/api/me/inteligentes/opciones' || p === '/api/me/inteligentes/probar' || /^\/api\/me\/inteligentes\/[a-f0-9]{12}$/.test(p)) return true;
  if (p === '/api/me/marcadores' || /^\/api\/me\/marcadores\/[a-f0-9]{12}$/.test(p) || p === '/api/me/meta-escucha' || /^\/api\/me\/podcasts\/[a-f0-9]{12}\/auto$/.test(p)) return true;
  if (p === '/api/me/resumen/periodo' || p === '/api/me/un-dia-como-hoy') return m === 'GET';
  return null; // no es de aquí: decide la lista del server
}

module.exports = { createRutasMusica, publicMusicAllowed, smartOptions };
