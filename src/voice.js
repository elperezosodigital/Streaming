// Control por voz y control remoto: lo usan el Atajo de Siri, la skill de Alexa
// y cualquier reproductor (web, Fire TV, Android) que quiera recibir órdenes.
//
// Rutas (todas bajo /api/voice/, protegidas con un token propio):
//   GET  /api/voice/search?q=shrek            -> mejores coincidencias
//   POST /api/voice/play     {q|id|artist|album|song, device?, here?} -> entiende lo pedido (voz-buscar.js)
//                                              y lo manda a un reproductor (here: la música se queda en el Echo)
//   POST /api/voice/control  {action, device?} pause | resume | stop | next | previous
//   GET  /api/voice/devices                   -> reproductores conectados ahora
//   GET  /api/voice/link/:token?offset=ms     -> enlace firmado y temporal al archivo (token = id o id.cola)
//   GET  /api/voice/next/:token, /prev/:token -> siguiente / anterior de la cola o del álbum (Alexa)
//   POST /api/voice/log                       -> la skill avisa qué oyó y qué falló (historial para el admin)
//   POST /api/voice/link-account {code, alexaUser} -> une un Echo (usuario de Alexa) a un perfil de TicoVibes
//   (play acepta alexaUser: "continuar viendo" usa el perfil vinculado a ese Echo)
// Reproductores:
//   GET  /api/remote/events?device=Sala       -> órdenes en vivo (Server-Sent Events)
//                                              (usa la autenticación normal del sitio)
// Enlaces firmados (Alexa no puede mandar contraseña):
//   GET  /s/:id?exp=...&sig=...               -> igual que /stream/:id, sin contraseña.
//   Por la dirección pública (Cloudflare) solo sirven canciones; los de video llevan la privada.
'use strict';

const crypto = require('crypto');
const voz = require('./voz-buscar');

// ---------- Búsqueda tolerante (sin tildes, mayúsculas ni puntuación) ----------
const NUM_WORDS = {
  uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9,
  diez: 10, once: 11, doce: 12, trece: 13, catorce: 14, quince: 15, dieciseis: 16,
  diecisiete: 17, dieciocho: 18, diecinueve: 19, veinte: 20, primera: 1, primer: 1, primero: 1,
  segunda: 2, segundo: 2, tercera: 3, tercer: 3, tercero: 3, cuarta: 4, cuarto: 4, quinta: 5, quinto: 5,
};
const STOP = new Set(['el', 'la', 'los', 'las', 'de', 'del', 'un', 'una', 'y', 'en', 'pon', 'ponme',
  'reproduce', 'quiero', 'ver', 'escuchar', 'pelicula', 'serie', 'por', 'favor', 'the', 'a', 'of']);

function normalize(s) {
  return String(s || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// "temporada 2 capitulo 3", "t2 e3", "s02e03", "2x03" -> { season: 2, episode: 3 }
function parseEpisode(text) {
  const t = normalize(text).split(' ').map((w) => (NUM_WORDS[w] !== undefined ? String(NUM_WORDS[w]) : w)).join(' ');
  let m = /\bs(\d{1,2}) ?e(\d{1,3})\b/.exec(t) || /\b(\d{1,2})x(\d{1,3})\b/.exec(t);
  if (m) return { season: +m[1], episode: +m[2] };
  const s = /\b(?:temporada|season|t)\s?(\d{1,2})\b/.exec(t);
  const e = /\b(?:capitulo|episodio|episode|cap|ep|e)\s?(\d{1,3})\b/.exec(t);
  if (s || e) return { season: s ? +s[1] : null, episode: e ? +e[1] : null };
  return null;
}

function stripEpisodeWords(text) {
  return normalize(text)
    .replace(/\b(temporada|season|capitulo|episodio|episode|cap|ep)\s?\S*/g, ' ')
    .replace(/\bs\d{1,2} ?e\d{1,3}\b|\b\d{1,2}x\d{1,3}\b/g, ' ')
    .trim();
}

function episodeOf(item) {
  if (item.season != null || item.episode != null) return { season: item.season ?? null, episode: item.episode ?? null };
  const text = `${item.folder} ${item.title}`;
  const m = /s(\d{1,2})\s?e(\d{1,3})/i.exec(text) || /\b(\d{1,2})x(\d{1,3})\b/.exec(text);
  if (m) return { season: +m[1], episode: +m[2] };
  const s = /(?:temporada|season)\s?(\d{1,2})/i.exec(normalize(item.folder));
  const e = /(?:capitulo|episodio|episode|cap|ep)\s?(\d{1,3})/i.exec(normalize(item.title));
  if (s || e) return { season: s ? +s[1] : null, episode: e ? +e[1] : null };
  return null;
}

// "dos" -> "2", para que "Shrek dos" encuentre "Shrek 2" (y "Shrek Dos" también).
function numberize(text) {
  return text.split(' ').map((w) => (NUM_WORDS[w] !== undefined && w !== 'un' && w !== 'una' ? String(NUM_WORDS[w]) : w)).join(' ');
}

function haystack(item) {
  return numberize(normalize(`${item.showName || ''} ${item.folder || ''} ${item.title} ${item.year || ''}`));
}

const voiceIndex = new WeakMap();
const voiceCollator = new Intl.Collator('es', { numeric: true });
function indexed(item) {
  const old = voiceIndex.get(item);
  if (old && old.rawTitle === item.title && old.rawShow === item.showName && old.rawFolder === item.folder && old.rawYear === item.year) return old;
  const next = { rawTitle: item.title, rawShow: item.showName, rawFolder: item.folder, rawYear: item.year,
    hay: haystack(item), title: numberize(normalize(item.title)), show: normalize(item.showName) };
  voiceIndex.set(item, next);
  return next;
}
function score(item, qWords, qJoined, matchers) {
  const { hay, title, show } = indexed(item);
  if (!qWords.length) return 0;
  let hits = 0;
  for (let i = 0; i < qWords.length; i++) {
    const w = qWords[i];
    if (matchers[i].test(hay)) hits += 1;
    else if (w.length >= 4 && hay.includes(w)) hits += 0.6;
  }
  let s = hits / qWords.length;
  if (title === qJoined || (show && show === qJoined)) s += 1;
  else if (title.startsWith(qJoined)) s += 0.5;
  else if (hay.includes(qJoined)) s += 0.3;
  return s;
}

function search(items, query, { kind, limit = 5 } = {}) {
  const ep = parseEpisode(query);
  const base = ep ? stripEpisodeWords(query) : normalize(query);
  const qWords = numberize(base).split(' ').filter((w) => w && !STOP.has(w));
  const qJoined = qWords.join(' ');
  if (!qWords.length) return [];
  const matchers = qWords.map(w => new RegExp(`\\b${w}\\b`));
  const results = [];
  for (const item of items) {
    if (kind && item.kind !== kind) continue;
    let s = score(item, qWords, qJoined, matchers);
    if (s <= 0.34) continue;
    if (ep) {
      const ie = episodeOf(item);
      if (!ie) s -= 0.5;
      else {
        if (ep.season != null && ie.season != null) s += ie.season === ep.season ? 0.5 : -1;
        if (ep.episode != null && ie.episode != null) s += ie.episode === ep.episode ? 0.8 : -1;
      }
    }
    if (s > 0.34) results.push({ item, score: Math.round(s * 100) / 100 });
  }
  results.sort((a, b) => b.score - a.score || voiceCollator.compare(a.item.title, b.item.title));
  return results.slice(0, limit);
}

// ---------- Módulo ----------
// Para "pon Lost" sin decir capítulo: el episodio a medias, o el siguiente al último terminado.
function nextEpisode(items, showId, progressOf) {
  const eps = items.filter((i) => i.showId === showId)
    .sort((a, b) => ((a.season || 0) - (b.season || 0)) || ((a.episode || 0) - (b.episode || 0)));
  if (!eps.length) return null;
  let inProgress = null;
  let lastDone = -1;
  let lastDoneAt = 0;
  eps.forEach((ep, i) => {
    const pr = progressOf(ep.id);
    if (!pr) return;
    if (pr.finished) { if ((pr.updatedAt || 0) >= lastDoneAt) { lastDone = i; lastDoneAt = pr.updatedAt || 0; } }
    else if (pr.t > 0 && (!inProgress || (pr.updatedAt || 0) > (inProgress.pr.updatedAt || 0))) inProgress = { ep, pr };
  });
  if (inProgress && (inProgress.pr.updatedAt || 0) > lastDoneAt) return { item: inProgress.ep, t: inProgress.pr.t };
  return { item: eps[Math.min(lastDone + 1, eps.length - 1)], t: 0 };
}

function createVoice({ library, token, secret, streamItem, publicUrl, privateUrl, progressOf = () => null, defaultUser = () => null,
  alexaUser = () => null, linkAlexa = () => null, stereoReady = () => true, prepareStereo = () => {}, log = () => {} }) {
  const signKey = secret || crypto.randomBytes(32).toString('hex');
  const players = new Map(); // nombre -> Set de respuestas SSE abiertas
  const lastPlayed = new Map(); // nombre -> id
  const deviceUser = new Map(); // nombre -> id del perfil que abrió ese reproductor
  // Colas de Alexa: "música de Malpaís" pone todas sus canciones. El token de cada canción en el Echo
  // es "<id>.<cola>", así "siguiente" y "anterior" saben por dónde va. Viven en memoria: si el
  // servidor se reinicia, se sigue con el álbum de la canción.
  const queues = new Map(); // id de cola -> [ids]
  function newQueue(ids) {
    const qid = crypto.randomBytes(4).toString('hex');
    queues.set(qid, ids);
    if (queues.size > 300) queues.delete(queues.keys().next().value);
    return qid;
  }
  function parseToken(tok) {
    const m = /^([a-f0-9]{16})(?:\.([a-f0-9]{8}))?(r)?$/.exec(String(tok || ''));
    return m ? { id: m[1], qid: m[2] || null, retried: !!m[3] } : null;
  }
  // Canción que está "delta" lugares de la actual (1 = siguiente, -1 = anterior).
  function neighbor(tok, delta) {
    const t = parseToken(tok);
    const cur = t && library.items.get(t.id);
    if (!cur || cur.kind !== 'audio') return null;
    const q = t.qid && queues.get(t.qid);
    if (q) {
      const i = q.indexOf(cur.id);
      const id = i >= 0 ? q[i + delta] : null;
      const item = id && library.items.get(id);
      return item ? { item, qid: t.qid } : null;
    }
    const album = [...library.items.values()].filter((i) => i.kind === 'audio' && i.folder === cur.folder).sort(voz.trackOrder);
    const item = album[album.findIndex((i) => i.id === cur.id) + delta];
    return item ? { item, qid: null } : null;
  }
  // Deja listas de antemano las copias que Alexa necesita (FLAC, Atmos…), una tras otra.
  function warm(list) {
    const pending = list.filter((it) => it && it.kind === 'audio' && !alexaNative(it) && !stereoReady(it)).slice(0, 3);
    pending.reduce((p, it) => p.then(() => prepareStereo(it)).catch(() => {}), Promise.resolve());
  }

  function safeEqual(a, b) {
    const x = Buffer.from(String(a));
    const y = Buffer.from(String(b));
    return x.length === y.length && crypto.timingSafeEqual(x, y);
  }

  function tokenOk(req, url) {
    if (!token) return false; // sin token configurado, la API de voz queda apagada
    const h = req.headers.authorization || '';
    const given = h.startsWith('Bearer ') ? h.slice(7) : url.searchParams.get('token');
    return !!given && safeEqual(given, token);
  }

  function sign(id, ttlSeconds = 6 * 3600) {
    const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
    const sig = crypto.createHmac('sha256', signKey).update(`${id}.${exp}`).digest('base64url');
    return `/s/${id}?exp=${exp}&sig=${sig}`;
  }

  function signatureOk(id, url) {
    const exp = Number(url.searchParams.get('exp'));
    const sig = url.searchParams.get('sig') || '';
    if (!exp || exp < Date.now() / 1000) return false;
    const want = crypto.createHmac('sha256', signKey).update(`${id}.${exp}`).digest('base64url');
    return safeEqual(sig, want);
  }

  // Música: por la dirección pública (Cloudflare). Video: solo por la privada (Tailscale/casa).
  function linkFor(req, item) {
    const path = sign(item.id);
    if (item.kind === 'video' && privateUrl) return privateUrl.replace(/\/$/, '') + path;
    if (item.kind === 'video') {
      const proto = req.headers['x-forwarded-proto'] || 'http';
      return `${proto}://${req.headers.host}${path}`;
    }
    // Alexa solo reproduce MP3/AAC: lo demás (flac, ogg, Atmos) va como copia AAC estéreo.
    return absolute(req, path) + (alexaNative(item) ? '' : '&stereo=1&alexa=1');
  }

  function alexaNative(item) {
    return ['mp3', 'm4a', 'aac', 'mp4'].includes(String(item.ext || '').toLowerCase()) && !item.atmos;
  }

  // Enlace para el Echo empezando en "offsetMs". Si la copia AAC aún no está, el MP3 en vivo no se
  // puede adelantar: se le pide al servidor que empiece ya en ese punto (&t=) y el Echo arranca en 0.
  // (Antes, "Alexa, continúa" con un FLAC recién pedido fallaba y había que decirlo dos veces.)
  function alexaLink(req, item, offsetMs = 0, retry = false) {
    const url = linkFor(req, item);
    if (item.kind !== 'audio') return { url, offset: offsetMs };
    if (retry && alexaNative(item)) return { url: `${url}&stereo=1&alexa=1&live=1${offsetMs ? `&t=${Math.floor(offsetMs / 1000)}` : ''}`, offset: 0 };
    if (alexaNative(item) || (stereoReady(item) && !retry)) return { url, offset: offsetMs };
    return { url: `${url}${offsetMs ? `&live=1&t=${Math.floor(offsetMs / 1000)}` : ''}`, offset: 0 };
  }

  function absolute(req, path) {
    if (publicUrl) return publicUrl.replace(/\/$/, '') + path;
    const proto = req.headers['x-forwarded-proto'] || 'http';
    const host = req.headers['x-forwarded-host'] || req.headers.host;
    return `${proto}://${host}${path}`;
  }

  function pub(item) {
    return { id: item.id, title: item.title, folder: item.folder, kind: item.kind,
      showName: item.showName, season: item.season, episode: item.episode, art: `/art/${item.id}` };
  }

  function spoken(item) {
    if (item.showName && item.episode != null) return `${item.showName}, temporada ${item.season}, capítulo ${item.episode}`;
    return item.title;
  }

  function send(res, status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  }

  async function readBody(req) {
    let raw = '';
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 10000) throw new Error('Cuerpo demasiado grande');
    }
    if (!raw) return {};
    try { return JSON.parse(raw); } catch { return Object.fromEntries(new URLSearchParams(raw)); }
  }

  function pickDevice(name) {
    if (name) {
      const want = normalize(name);
      for (const key of players.keys()) if (normalize(key) === want) return key;
      for (const key of players.keys()) if (normalize(key).includes(want)) return key;
      return null;
    }
    const keys = [...players.keys()];
    return keys.length ? keys[keys.length - 1] : null; // el último que se conectó
  }

  function broadcast(device, msg) {
    const conns = players.get(device);
    if (!conns) return 0;
    const data = `data: ${JSON.stringify(msg)}\n\n`;
    for (const res of conns) res.write(data);
    return conns.size;
  }

  // Devuelve true si atendió la petición.
  // publicMode: la petición llegó por la dirección pública, donde solo se sirve música.
  async function route(req, res, url, { publicMode = false } = {}) {
    const p = url.pathname;

    let m = /^\/s\/([a-f0-9]{16})$/.exec(p);
    if (m) {
      const item = library.items.get(m[1]);
      if (!item || !signatureOk(m[1], url)) { send(res, 403, { error: 'Enlace vencido o inválido' }); return true; }
      if (publicMode && item.kind !== 'audio') { send(res, 403, { error: 'El video solo se ve por Tailscale o en casa' }); return true; }
      await streamItem(item, req, res, url);
      return true;
    }

    if (!p.startsWith('/api/voice/')) return false;
    if (!tokenOk(req, url)) {
      send(res, token ? 401 : 503, { error: token ? 'Token inválido' : 'Configura voiceToken para usar la voz' });
      return true;
    }
    const items = [...library.items.values()];

    if (p === '/api/voice/search' && req.method === 'GET') {
      const kind = url.searchParams.get('kind') || undefined;
      const results = search(items, url.searchParams.get('q') || '', { kind });
      send(res, 200, { results: results.map((r) => ({ ...pub(r.item), score: r.score })) });
      return true;
    }

    if (p === '/api/voice/devices' && req.method === 'GET') {
      send(res, 200, { devices: [...players.keys()] });
      return true;
    }

    // Enlace de una canción del Echo (token "<id>" o "<id>.<cola>"). ?offset=ms para retomar.
    m = /^\/api\/voice\/link\/([a-f0-9.r]{16,26})$/.exec(p);
    if (m && req.method === 'GET') {
      const t = parseToken(m[1]);
      const item = t && library.items.get(t.id);
      if (!item) { send(res, 404, { error: 'No existe' }); return true; }
      const { url: link, offset } = alexaLink(req, item, Number(url.searchParams.get('offset')) || 0, !!url.searchParams.get('retry'));
      send(res, 200, { ...pub(item), token: m[1], url: link, offset, mime: item.needsTranscode ? 'video/mp4' : item.mime,
        artist: item.kind === 'audio' ? voz.artistOf(item) || undefined : undefined });
      return true;
    }

    // Siguiente / anterior de la cola (o del álbum) para el Echo.
    m = /^\/api\/voice\/(next|prev)\/([a-f0-9.r]{16,26})$/.exec(p);
    if (m && req.method === 'GET') {
      const found = neighbor(m[2], m[1] === 'next' ? 1 : -1);
      if (!found) { send(res, 404, { error: m[1] === 'next' ? 'Fin de la cola' : 'Es la primera' }); return true; }
      const next = found.item;
      const q = found.qid && queues.get(found.qid);
      if (q) warm(q.slice(q.indexOf(next.id) + 1, q.indexOf(next.id) + 3));
      const { url: link, offset } = alexaLink(req, next, 0);
      send(res, 200, { ...pub(next), token: found.qid ? `${next.id}.${found.qid}` : next.id, url: link, offset, mime: next.mime,
        artist: voz.artistOf(next) || undefined });
      return true;
    }

    // La skill avisa lo que oyó y cómo terminó (para ver qué falla). Solo se guarda, no hace nada.
    if (p === '/api/voice/log' && req.method === 'POST') {
      const body = await readBody(req);
      log({ via: 'alexa', ...Object.fromEntries(Object.entries(body).slice(0, 12).map(([k, v]) => [k, String(v).slice(0, 300)])) });
      send(res, 200, { ok: true });
      return true;
    }

    if (p === '/api/voice/link-account' && req.method === 'POST') {
      const body = await readBody(req);
      const code = String(body.code || '').replace(/\D/g, '').padStart(4, '0');
      const user = body.alexaUser ? linkAlexa(code, String(body.alexaUser)) : null;
      if (!user) { send(res, 404, { error: 'Código inválido', speech: 'Ese código no sirve o ya venció. Pide uno nuevo en tu perfil de TicoVibes.' }); return true; }
      send(res, 200, { user: user.name, speech: `Listo, ${user.name}. Este dispositivo ya usa tu perfil de TicoVibes.` });
      return true;
    }

    if (p === '/api/voice/play' && req.method === 'POST') {
      const body = await readBody(req);
      // "pon Lost en la sala": si termina con el nombre de un reproductor conectado, se lo quitamos.
      if (!body.device && body.q) {
        const nq = normalize(body.q);
        for (const name of players.keys()) {
          const n = normalize(name);
          const m2 = new RegExp(`\\s+(?:en|a)\\s+(?:(?:la|el|mi)\\s+)?${n.replace(/ /g, '\\s+')}$`).exec(nq);
          if (m2) { body.device = name; body.q = nq.slice(0, m2.index); break; }
        }
      }
      let item = body.id ? library.items.get(String(body.id)) : null;
      let t = 0;
      let queue = null;
      let what = null;
      const asked = body.q || [body.song, body.album, body.artist].filter(Boolean).join(' de ');
      if (!item && (body.q || body.artist || body.album || body.song) && !(body.q && parseEpisode(body.q))) {
        // Entender qué se pidió: artista, álbum, canción, película o serie (tolera errores de Alexa).
        const found = voz.resolve(library.items, { q: body.q, artist: body.artist, album: body.album, song: body.song,
          prefer: body.here ? 'audio' : undefined });
        if (found && (!body.kind || (body.kind === 'audio') === ['artist', 'album', 'song'].includes(found.match.type))) {
          const e = found.match;
          what = e;
          if (['artist', 'album', 'song'].includes(e.type)) {
            queue = voz.queueFor(found).slice(0, 500);
            item = queue[0];
          } else if (e.type === 'show') {
            const target = pickDevice(body.device);
            const userId = alexaUser(body.alexaUser) || (target && body.device !== 'none' && deviceUser.get(target)) || defaultUser();
            const next = nextEpisode(items, e.showId, (id) => progressOf(id, userId));
            if (next) ({ item, t } = next);
            else item = e.item;
          } else item = e.item;
        } else if (!found && !body.q && (body.artist || body.album || body.song)) {
          // Alexa pudo poner el nombre en la casilla equivocada ("pon Shrek" como artista): se busca en todo.
          const again = voz.resolve(library.items, { q: asked, prefer: body.here ? 'audio' : undefined });
          if (again) {
            what = again.match;
            if (['artist', 'album', 'song'].includes(what.type)) { queue = voz.queueFor(again).slice(0, 500); item = queue[0]; } else if (what.type === 'show') {
              const next = nextEpisode(items, what.showId, (id) => progressOf(id, alexaUser(body.alexaUser) || defaultUser()));
              item = next ? next.item : what.item; t = next ? next.t : 0;
            } else item = what.item;
          }
        }
      }
      if (!item && body.q) {
        // Temporada y capítulo, o algo que lo anterior no encontró: búsqueda por palabras.
        const [best] = search(items, body.q, { kind: body.kind });
        if (best && (parseEpisode(body.q) || best.score >= 1)) item = best.item;
        // Pidió la serie, no un capítulo: seguimos donde iba.
        if (item && item.showId && !parseEpisode(body.q)) {
          // El "Continuar viendo" es del perfil abierto en ese reproductor, o del perfil de voz.
          const target = pickDevice(body.device);
          const userId = alexaUser(body.alexaUser) || (target && body.device !== 'none' && deviceUser.get(target)) || defaultUser();
          const q = normalize(body.q).split(' ').filter((w) => !STOP.has(w)).join(' ');
          const show = normalize(item.showName);
          if (show && (show.includes(q) || q.includes(show))) {
            const next = nextEpisode(items, item.showId, (id) => progressOf(id, userId));
            if (next) ({ item, t } = next);
          }
        }
      }
      if (!item) {
        log({ via: body.here ? 'alexa' : 'voz', heard: asked, result: 'no encontrado' });
        send(res, 404, { error: 'No encontré nada con ese nombre', speech: `No encontré ${(body.q ? voz.parseRequest(body.q).text : asked) || 'eso'} en tu biblioteca.` });
        return true;
      }
      // Alexa pide "aquí" para la música: suena en el Echo salvo que se nombre un reproductor.
      const keepHere = body.here && item.kind === 'audio' && !body.device;
      const device = keepHere ? null : pickDevice(body.device);
      let sentTo = null;
      if (device && body.device !== 'none') {
        broadcast(device, { action: 'play', id: item.id, title: item.title, t, queue: queue ? queue.map((i) => i.id) : undefined });
        lastPlayed.set(device, item.id);
        sentTo = device;
      }
      let token = item.id;
      if (queue && queue.length > 1) token = `${item.id}.${newQueue(queue.map((i) => i.id))}`;
      if (keepHere) warm(queue || [item]);
      const { url: link, offset } = keepHere ? alexaLink(req, item, 0) : { url: linkFor(req, item), offset: 0 };
      const name = what && ['artist', 'album', 'song'].includes(what.type) ? voz.describe(what) : spoken(item);
      const speech = sentTo ? `Poniendo ${name} en ${sentTo}.` : `Encontré ${name}.`;
      log({ via: body.here ? 'alexa' : 'voz', heard: asked, result: name, type: what ? what.type : item.kind, device: sentTo || undefined });
      send(res, 200, { ...pub(item), t, device: sentTo, url: link, offset, token, say: name, speech,
        artist: item.kind === 'audio' ? voz.artistOf(item) || undefined : undefined, count: queue ? queue.length : 1 });
      return true;
    }

    if (p === '/api/voice/control' && req.method === 'POST') {
      const body = await readBody(req);
      const action = String(body.action || '');
      if (!['pause', 'resume', 'stop', 'next', 'previous'].includes(action)) {
        send(res, 400, { error: 'Acción desconocida' });
        return true;
      }
      const device = pickDevice(body.device);
      if (!device) { send(res, 404, { error: 'No hay reproductores conectados', speech: 'No hay ningún reproductor de TicoVibes abierto.' }); return true; }
      broadcast(device, { action });
      send(res, 200, { device, action, speech: 'Listo.' });
      return true;
    }

    send(res, 404, { error: 'No encontrado' });
    return true;
  }

  // Un reproductor se suscribe para recibir órdenes. Pasa por la autenticación normal del sitio.
  function events(req, res, url, user) {
    const name = (url.searchParams.get('device') || 'Reproductor').slice(0, 40);
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    res.write(`data: ${JSON.stringify({ action: 'hello', device: name })}\n\n`);
    if (!players.has(name)) players.set(name, new Set());
    else { const s = players.get(name); players.delete(name); players.set(name, s); } // pasa a ser el más reciente
    players.get(name).add(res);
    if (user && user.id) deviceUser.set(name, user.id);
    const ping = setInterval(() => res.write(': ping\n\n'), 25000);
    req.on('close', () => {
      clearInterval(ping);
      const set = players.get(name);
      if (set) { set.delete(res); if (!set.size) { players.delete(name); deviceUser.delete(name); } }
    });
  }

  return { route, events, sign };
}

module.exports = { createVoice, search, normalize, parseEpisode, nextEpisode };
