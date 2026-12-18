// Une las ideas 9 a 16 de inteligencia artificial con el server: crea cada parte, las conecta con la biblioteca
// y el turno de fondo, y atiende sus rutas. Así src/server.js solo tiene unas pocas líneas de esto.
//
// Rutas (todas con sesión; las de /api/admin/ solo el administrador):
//   GET  /api/servicios-ia           qué funciones de IA están listas (las apps muestran solo esos botones)
//   GET  /api/servicios-ia/video/:id           capítulos, ¿hay resumen?, ¿hay caras?, ¿hay versión mejorada?
//   POST /api/servicios-ia/resumen {id, t}     resumen «hasta donde voy» (id de un video, o de una serie para «al volver»)
//   GET  /api/servicios-ia/caras/:id?t=        quién aparece en ese segundo     GET /api/servicios-ia/caras/foto/:persona
//   GET/PUT /api/me/locutor          encender o apagar el locutor     POST /api/servicios-ia/locutor {ids, prev}
//   GET  /locutor/<clip>             el audio de una presentación
//   POST /api/servicios-ia/asistente {mensajes}
//   GET  /api/fotos  /api/fotos/estado  /api/fotos/albumes  /api/fotos/dia  /api/fotos/personas  PUT /api/fotos/personas/:id
//   GET  /foto/:id  /foto/:id/mini
//   GET/PUT /api/admin/servicios-ia   POST /api/admin/servicios-ia/probar   POST /api/admin/servicios-ia/ahora
//   GET/POST /api/admin/servicios-ia/mejorar   DELETE /api/admin/servicios-ia/mejorar/:id
//   GET/POST /api/admin/servicios-ia/imagenes {id, extra}   DELETE /api/admin/servicios-ia/imagenes/:id (pósters que faltan)
'use strict';

const fs = require('fs');
const path = require('path');
const ninos = require('./ninos');
const mixes = require('./mixes');
const { recommend } = require('./recomendar');
const { IaServicios } = require('./ia-servicios');
const { Traductor, Resumen } = require('./ia-subtitulos');
const { Capitulos } = require('./ia-capitulos');
const { Caras } = require('./ia-caras');
const { Mejorar } = require('./ia-mejorar');
const { Locutor } = require('./ia-locutor');
const { Asistente } = require('./ia-asistente');
const { Fotos } = require('./ia-fotos');
const { ImagenesIa } = require('./ia-imagenes');

function crearIa({ dataDir, library, meta, online, fondo, users, amigos, personal, sendJSON, readBody, streamFile, serveFile, itemLabel }) {
  const ia = new IaServicios({ dataDir, online });
  const traductor = new Traductor({ dataDir, ia, fondo, meta, online });
  const resumen = new Resumen({ ia, meta, library });
  const capitulos = new Capitulos({ dataDir, ia, fondo, meta });
  const caras = new Caras({ dataDir, ia, fondo, online, library });
  const mejorar = new Mejorar({ dataDir, ia, fondo });
  const locutor = new Locutor({ dataDir, ia });
  const asistente = new Asistente({ ia });
  const fotos = new Fotos({ dataDir, ia, fondo });
  const imagenes = new ImagenesIa({ dataDir, ia });
  const trabajos = [traductor, capitulos, caras, fotos.indice, mejorar];

  const visibleItem = (it, kidAge) => !!it && ninos.allowedItem(it, (id) => library.shows.get(id), kidAge);
  const visibleShow = (sh, kidAge) => !!sh && (!kidAge || ninos.allowedTitle(sh, kidAge));

  // Qué puede usar esta persona ahora (las apps muestran solo estos botones).
  function funciones(user, { publicMode }) {
    const e = ia.estado();
    const casa = !publicMode;
    return {
      resumen: casa && e.resumen.listo, asistente: e.asistente.listo, locutor: e.locutor.listo, locutorActivo: locutor.activo(user.id),
      caras: casa && e.caras.listo, capitulos: casa && e.capitulos.activa, traducir: e.traducir.listo,
      fotos: casa && fotos.hay(), fotosIa: casa && fotos.indice.listo(), mejorar: casa,
    };
  }

  function contexto(user, { publicMode, kidAge }) {
    let items = [...library.items.values()];
    let shows = [...library.shows.values()];
    if (publicMode) { items = items.filter((i) => i.kind === 'audio'); shows = []; }
    if (kidAge) ({ items, shows } = ninos.filterLibrary({ items, shows }, kidAge));
    const progress = meta.progressFor(user.id);
    const byId = new Map(items.map((i) => [i.id, i]));
    const showById = new Map(shows.map((s) => [s.id, s]));
    return {
      user, kidAge, publicMode, items, shows, progress,
      autoplay: (seeds) => mixes.autoplay({ seeds, audio: items.filter((i) => i.kind === 'audio'), mine: personal.of(user.id), size: 30 }),
      recommend: ({ tipo, genero }) => {
        const rows = recommend({ items, shows, progress, ratings: personal.ratings(user.id), rows: 3, size: 12 });
        const seen = new Set();
        let out = [];
        for (const r of rows) for (const t of r.titles) {
          if (seen.has(t.id)) continue; seen.add(t.id);
          const x = t.type === 'show' || showById.has(t.id) ? showById.get(t.id) : byId.get(t.id);
          if (x) out.push(x);
        }
        // Sin historial todavía: lo mejor calificado que no ha visto.
        if (out.length < 4) {
          const watched = new Set(Object.keys(progress));
          out = out.concat(items.filter((i) => i.category === 'movie' && !watched.has(i.id)), shows)
            .filter((x, i, a) => a.indexOf(x) === i).sort((a, b) => (b.rating || 0) - (a.rating || 0));
        }
        const g = String(genero || '').toLowerCase();
        return out.filter((x) => (tipo === 'pelicula' ? x.category === 'movie' : tipo === 'serie' ? !!x.seasonImages : true))
          .filter((x) => !g || (x.genres || []).some((y) => y.toLowerCase().includes(g))).slice(0, 12);
      },
      continuing: () => Object.entries(progress).filter(([id, p]) => !p.finished && p.t > 60 && byId.has(id) && byId.get(id).kind === 'video')
        .sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0)).slice(0, 8)
        .map(([id, p]) => ({ id: byId.get(id).showId || id, titulo: itemLabel(byId.get(id)), minuto: Math.floor(p.t / 60) })),
      friendsActivity: () => {
        const out = [];
        for (const fid of amigos.of(user.id)) {
          const f = users.get(fid);
          if (!f) continue;
          for (const [id, p] of Object.entries(meta.progressFor(fid))) {
            const it = byId.get(id);
            if (!it || it.kind !== 'video' || Date.now() - (p.updatedAt || 0) > 21 * 86400000) continue;
            out.push({ amigo: f.name, titulo: itemLabel(it), id: it.showId || id, at: p.updatedAt });
          }
        }
        return out.sort((a, b) => b.at - a.at).slice(0, 10).map(({ at, ...x }) => ({ ...x, hace: `${Math.max(1, Math.round((Date.now() - at) / 86400000))} días` }));
      },
    };
  }

  const err = (res, e) => sendJSON(res, e.status || 500, { error: e.message });

  async function rutas(req, res, url, user, { publicMode = false, kidAge = 0 } = {}) {
    const p = url.pathname;
    const m = req.method;
    let x;
    if (!(p === '/api/servicios-ia' || p.startsWith('/api/servicios-ia/') || p === '/api/me/locutor' || p.startsWith('/locutor/') || p.startsWith('/api/admin/servicios-ia')
      || p === '/api/fotos' || p.startsWith('/api/fotos/') || p.startsWith('/foto/'))) return false;

    if (p === '/api/servicios-ia' && m === 'GET') return sendJSON(res, 200, funciones(user, { publicMode })), true;

    // ----- Administrador -----
    if (p === '/api/admin/servicios-ia' && m === 'GET') {
      await ia.detect();
      return sendJSON(res, 200, { ajustes: ia.publicSettings(), estado: ia.estado({ ffmpeg: capitulos.ffmpeg }),
        programas: { piper: !!ia.tools.piper, piperModelo: ia.tools.piperModel ? path.basename(ia.tools.piperModel) : null, realesrgan: !!ia.tools.realesrgan },
        deepl: !!online.deeplKey, tmdb: !!online.tmdbKey, deNoche: ia.esDeNoche(), trabajos: trabajos.map((t) => t.status()),
        fotos: fotos.estado(), fondo: fondo ? fondo.status() : null }), true;
    }
    if (p === '/api/admin/servicios-ia' && m === 'PUT') {
      try {
        const out = ia.save(await readBody(req));
        for (const t of trabajos) if (!t.running) t.start(); // por si ahora sí se puede
        return sendJSON(res, 200, { ajustes: out, estado: ia.estado({ ffmpeg: capitulos.ffmpeg }) }), true;
      } catch (e) { return err(res, e), true; }
    }
    if (p === '/api/admin/servicios-ia/probar' && m === 'POST') {
      const body = await readBody(req);
      const que = body.que;
      if (que === 'proveedor') return sendJSON(res, 200, await ia.probar()), true;
      if (que === 'caras') return sendJSON(res, 200, await caras.probar()), true;
      if (que === 'fotos') return sendJSON(res, 200, await fotos.indice.probar()), true;
      if (que === 'voz') {
        try {
          const file = await ia.voz('¡Pura vida! Así suena el locutor de TicoVibes.', path.join(dataDir, 'locutor', `prueba-${Date.now()}`));
          return sendJSON(res, 200, { ok: true, bytes: fs.statSync(file).size }), true;
        } catch (e) { return sendJSON(res, 200, { ok: false, error: e.message }), true; }
      }
      return sendJSON(res, 400, { error: 'Prueba desconocida' }), true;
    }
    if (p === '/api/admin/servicios-ia/ahora' && m === 'POST') {
      const body = await readBody(req);
      const t = trabajos.find((j) => j.nombre === body.trabajo);
      if (!t) return sendJSON(res, 400, { error: 'Trabajo desconocido' }), true;
      if (!t.puede()) return sendJSON(res, 409, { error: 'Esa función no está lista: revisa lo que falta arriba' }), true;
      t.hacerAhora();
      return sendJSON(res, 200, { ok: true, trabajo: t.status() }), true;
    }
    if (p === '/api/admin/servicios-ia/mejorar' && m === 'GET') return sendJSON(res, 200, mejorar.resumen(library)), true;
    if (p === '/api/admin/servicios-ia/mejorar' && m === 'POST') {
      const body = await readBody(req);
      const ids = [];
      for (const id of [].concat(body.ids || [])) {
        if (library.shows.has(id)) for (const ep of library.items.values()) { if (ep.showId === id) ids.push(ep.id); }
        else ids.push(id);
      }
      return sendJSON(res, 200, { agregados: mejorar.pedir(ids, library), ...mejorar.resumen(library) }), true;
    }
    if ((x = /^\/api\/admin\/servicios-ia\/mejorar\/([a-f0-9]{16})$/.exec(p)) && m === 'DELETE') {
      mejorar.quitar(x[1]);
      return sendJSON(res, 200, { ok: true }), true;
    }

    // ----- Crear con IA los pósters y portadas que faltan -----
    if (p === '/api/admin/servicios-ia/imagenes' && m === 'GET') return sendJSON(res, 200, { lista: imagenes.lista, titulos: imagenes.faltan(library) }), true;
    if (p === '/api/admin/servicios-ia/imagenes' && m === 'POST') {
      const body = await readBody(req);
      const t = imagenes.faltan(library).find((x) => x.id === body.id);
      if (!t) return sendJSON(res, 404, { error: 'Ese título ya tiene imagen o no existe' }), true;
      const src = library.shows.get(t.id) || library.items.get(t.id);
      try {
        const out = await imagenes.crear({ ...t, plot: src && src.plot }, { extra: body.extra });
        imagenes.apply(library);
        return sendJSON(res, 200, out), true;
      } catch (e) { return err(res, e), true; }
    }
    if ((x = /^\/api\/admin\/servicios-ia\/imagenes\/([a-f0-9]{12,16})$/.exec(p)) && m === 'DELETE') {
      imagenes.borrar(x[1]);
      imagenes.apply(library);
      return sendJSON(res, 200, { ok: true }), true;
    }

    // ----- Locutor (también fuera de casa, como la música) -----
    if (p === '/api/me/locutor' && m === 'GET') return sendJSON(res, 200, { on: locutor.activo(user.id), listo: locutor.listo }), true;
    if (p === '/api/me/locutor' && m === 'PUT') {
      const body = await readBody(req);
      return sendJSON(res, 200, { on: locutor.setActivo(user.id, !!body.on), listo: locutor.listo }), true;
    }
    if (p === '/api/servicios-ia/locutor' && m === 'POST') {
      if (!locutor.listo) return sendJSON(res, 409, { error: 'El locutor no está configurado en el server' }), true;
      if (!locutor.activo(user.id)) return sendJSON(res, 409, { error: 'Enciende el locutor en tu perfil' }), true;
      const body = await readBody(req);
      const songs = [].concat(body.ids || []).map((id) => library.items.get(id)).filter((it) => it && it.kind === 'audio');
      const prev = library.items.get(body.prev);
      return sendJSON(res, 200, { clips: locutor.preparar({ user, songs, prev: prev && prev.kind === 'audio' ? prev : null }) }), true;
    }
    if ((x = /^\/locutor\/([a-f0-9]{24}\.(?:mp3|m4a|wav))$/.exec(p)) && (m === 'GET' || m === 'HEAD')) {
      const file = locutor.archivo(x[1]);
      if (!file) return sendJSON(res, 404, { error: 'Ya no existe' }), true;
      const mime = { mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav' }[x[1].split('.').pop()];
      return streamFile({ file, size: fs.statSync(file).size, mime }, req, res), true;
    }

    // ----- Asistente -----
    if (p === '/api/servicios-ia/asistente' && m === 'POST') {
      if (!ia.on('asistente') || !ia.iaLista) return sendJSON(res, 409, { error: 'El asistente está apagado: el administrador tiene que configurar el proveedor de IA.' }), true;
      const body = await readBody(req);
      try { return sendJSON(res, 200, await asistente.conversar(contexto(user, { publicMode, kidAge }), body.mensajes)), true; } catch (e) { return err(res, e), true; }
    }

    // Lo demás es de video y fotos: solo en casa o por Tailscale.
    if (publicMode) return sendJSON(res, 404, { error: 'No disponible desde internet', publicMode: true }), true;

    // ----- Video: capítulos, resumen, caras -----
    if ((x = /^\/api\/servicios-ia\/video\/([a-f0-9]{16})$/.exec(p)) && m === 'GET') {
      const it = library.items.get(x[1]);
      if (!it || it.kind !== 'video' || !visibleItem(it, kidAge)) return sendJSON(res, 404, { error: 'No existe' }), true;
      const e = ia.estado();
      return sendJSON(res, 200, { capitulos: e.capitulos.activa ? capitulos.de(it) : [], resumen: e.resumen.listo, caras: e.caras.listo && caras.hecho(it), mejorada: !!mejorar.lista(it) }), true;
    }
    if (p === '/api/servicios-ia/resumen' && m === 'POST') {
      if (!ia.on('resumen') || !ia.iaLista) return sendJSON(res, 409, { error: 'El resumen está apagado: el administrador tiene que configurar el proveedor de IA.' }), true;
      const body = await readBody(req);
      const progress = meta.progressFor(user.id);
      let item = library.items.get(body.id);
      let t = Number(body.t);
      if (!item && library.shows.has(body.id)) {
        if (!visibleShow(library.shows.get(body.id), kidAge)) return sendJSON(res, 404, { error: 'No existe' }), true;
        const punto = resumen.puntoDeSerie(body.id, progress);
        if (!punto) return sendJSON(res, 422, { error: 'Todavía no has visto nada de esta serie.' }), true;
        item = punto.item; t = punto.t;
      }
      if (!item || item.kind !== 'video' || !visibleItem(item, kidAge)) return sendJSON(res, 404, { error: 'No existe' }), true;
      if (!Number.isFinite(t)) t = (progress[item.id] && progress[item.id].t) || 0;
      try { return sendJSON(res, 200, await resumen.hastaAqui({ item, t, progress })), true; } catch (e) { return err(res, e), true; }
    }
    if ((x = /^\/api\/servicios-ia\/caras\/([a-f0-9]{16})$/.exec(p)) && m === 'GET') {
      const it = library.items.get(x[1]);
      if (!it || !visibleItem(it, kidAge)) return sendJSON(res, 404, { error: 'No existe' }), true;
      const quien = caras.quien(it, Number(url.searchParams.get('t')) || 0);
      return sendJSON(res, 200, { revisado: quien != null, personas: quien || [] }), true;
    }
    if ((x = /^\/api\/servicios-ia\/caras\/foto\/(\d{1,12})$/.exec(p)) && m === 'GET') {
      const file = caras.fotoDe(x[1]);
      if (!file) return sendJSON(res, 404, { error: 'Sin foto' }), true;
      return serveFile(file, req, res, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=604800' }), true;
    }

    // ----- Fotos -----
    if (p === '/api/fotos/estado' && m === 'GET') return sendJSON(res, 200, fotos.estado()), true;
    if (p === '/api/fotos' && m === 'GET') {
      const q = (k) => url.searchParams.get(k);
      return sendJSON(res, 200, await fotos.lista({ antes: q('antes'), limite: q('limite'), album: q('album'), persona: q('persona'), q: q('q') || '', anio: q('anio'), mes: q('mes') })), true;
    }
    if (p === '/api/fotos/albumes' && m === 'GET') return sendJSON(res, 200, { albumes: fotos.albumes() }), true;
    if (p === '/api/fotos/dia' && m === 'GET') {
      const f = /^(\d{1,2})-(\d{1,2})$/.exec(url.searchParams.get('fecha') || '');
      const d = new Date();
      if (f) { d.setMonth(Number(f[1]) - 1); d.setDate(Number(f[2])); }
      return sendJSON(res, 200, { grupos: fotos.diaComoHoy(d) }), true;
    }
    if (p === '/api/fotos/personas' && m === 'GET') return sendJSON(res, 200, { personas: fotos.indice.personas(), listo: fotos.indice.listo() }), true;
    if ((x = /^\/api\/fotos\/personas\/([a-f0-9]{12})$/.exec(p)) && m === 'PUT') {
      try { return sendJSON(res, 200, fotos.indice.nombrar(x[1], (await readBody(req)).nombre)), true; } catch (e) { return err(res, e), true; }
    }
    if ((x = /^\/foto\/([a-f0-9]{16})(\/mini)?$/.exec(p)) && (m === 'GET' || m === 'HEAD')) {
      if (x[2]) {
        const file = await fotos.mini(x[1]);
        if (!file) return sendJSON(res, 404, { error: 'Sin miniatura' }), true;
        return serveFile(file, req, res, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=604800' }), true;
      }
      const v = await fotos.ver(x[1]);
      if (!v) return sendJSON(res, 404, { error: 'No existe' }), true;
      return streamFile({ file: v.file, size: v.size, mime: v.mime }, req, res), true;
    }

    return false;
  }

  // Lo que se puede pedir por el puerto público (Cloudflare): el locutor, el asistente (solo música) y saber qué hay.
  function publicAllowed(p, m) {
    if (p === '/api/servicios-ia') return m === 'GET';
    if (p === '/api/me/locutor') return m === 'GET' || m === 'PUT';
    if (p === '/api/servicios-ia/locutor' || p === '/api/servicios-ia/asistente') return m === 'POST';
    if (/^\/locutor\/[a-f0-9]{24}\.(mp3|m4a|wav)$/.test(p)) return m === 'GET' || m === 'HEAD';
    return false;
  }

  return {
    ia, traductor, resumen, capitulos, caras, mejorar, locutor, asistente, fotos, imagenes, trabajos, rutas, publicAllowed,
    setFfmpeg(on) { capitulos.ffmpeg = caras.ffmpeg = mejorar.ffmpeg = fotos.ffmpeg = ia.ffmpeg = !!on; },
    // Después de leer etiquetas y datos de internet: la pista «Español (traducido)» en cada video que la tenga.
    apply(lib) { traductor.apply(lib); imagenes.apply(lib); },
    // Al terminar el escaneo: cada trabajo revisa qué le falta (corren de noche).
    start(lib) { for (const t of trabajos) if (t !== fotos.indice) t.start(lib); },
    scanFotos(libraries) { return fotos.scan(libraries); },
    jobs() { return trabajos.map((t) => t.status()); },
    stream(item) { const f = mejorar.lista(item); return f ? { file: f, size: fs.statSync(f).size, mime: 'video/mp4' } : null; },
    flush() { for (const s of [traductor.store, capitulos.store, caras.store, mejorar.store, locutor.store, fotos.store, imagenes.store, ia.store]) if (s.timer) s.saveNow(); capitulos.stop(); },
  };
}

module.exports = { crearIa };
