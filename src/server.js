// TicoVibes: servidor de streaming que sirve la biblioteca y el reproductor web.
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { Library, TYPE_LABELS, idFor } = require('./library');
const { planRelocation, buildIdMap, migrateData } = require('./relocate');
const { JsonStore } = require('./store');
const { workStatus, hasFfmpeg, probe, streamTranscoded, detectCapabilities, caps, QUALITIES, makeStereo, streamLiveMp3 } = require('./transcode');
const { Meta } = require('./meta');
const { createVoice } = require('./voice');
const { alexaModel } = require('./alexa-modelo');
const { createAlexaEndpoint } = require('./alexa-endpoint');
const { createHandler: createAlexaSkill } = require('../alexa/lambda/index.js');
const { Optimizer } = require('./optimize');
const { Online } = require('./online');
const { Users, THEMES } = require('./users');
const { Requests } = require('./requests');
const { markArrived } = require('./llegados');
const { SanarBiblioteca } = require('./sanar-biblioteca');
const { Identify } = require('./identify');
const { Dialogo } = require('./dialogo');
const { Shazam } = require('./shazam');
const { Listas } = require('./listas');
const { Charts } = require('./charts');
const { Importer } = require('./importar');
const { Escuchar } = require('./escuchar');
const { Downloads, DOWNLOAD_QUALITIES } = require('./downloads');
const { Control, isRemote, capQuality, REPORT_KINDS } = require('./control');
const { Boletin } = require('./boletin');
const { Invitaciones } = require('./invitaciones');
const { findDuplicates } = require('./duplicados');
const { Casa } = require('./casa');
const { Limpieza } = require('./limpieza');
const { Revision } = require('./revision');
const permisos = require('./permisos');
const { DosPasos, hostOf } = require('./dospasos');
const { Hls, playlist } = require('./hls');
const { Personal, explore } = require('./personal');
const mixes = require('./mixes');
const { Jams } = require('./jam');
const { Escuchas, summary } = require('./resumen');
const { Radio } = require('./radio');
const { Tv } = require('./tv');
const { Mail } = require('./mail');
const { Amigos } = require('./amigos');
const { Avisos } = require('./avisos');
const { AudioAnalysis } = require('./audio');
const { AcoustId } = require('./acoustid');
const { musicStats, DiskHistory, spaceReport } = require('./musicstats');
const { AndroidApp } = require('./androidapp');
const { Lyrics } = require('./lyrics');
const { Karaoke } = require('./karaoke');
const { Marcas } = require('./marcas');
const { Trickplay } = require('./trickplay');
const { recommend } = require('./recomendar');
const ninos = require('./ninos');
const { EmbeddedSubs } = require('./subtitulos');
const { Fondo } = require('./fondo');
// Inteligencia artificial (docs/inteligencia-artificial.md): todo funciona sin modelos instalados.
const { Ia } = require('./ia');
const { Frases } = require('./frases');
const { Significado } = require('./significado');
const { SubGen } = require('./subgen');
const { Sincronizar } = require('./sincronizar');
const { previously } = require('./antes');
const { Reparto } = require('./reparto');
const { Sonido } = require('./sonido');
const { Describir } = require('./describir');
const recursos = require('./recursos');
const { Respaldo } = require('./respaldo');
const { SaludDiscos } = require('./discos');
const { Vigilante } = require('./vigilar');
const { TvCodes } = require('./codigo-tele');
const { Guia } = require('./guia');
const { Canales, choices: canalChoices, progTitle } = require('./canales');
const { Filas } = require('./filas');
const { Escenas, clipsFeed } = require('./escenas');
const { cinemaTrailers } = require('./cine');
const { Trivia } = require('./trivia');
const { Grabador } = require('./grabar');
const { Trakt, letterboxdCsv } = require('./trakt');
const { Musica } = require('./musica');
const { Traducciones } = require('./traducir');
const { Fiestas } = require('./fiesta');
const { createRutasMusica, publicMusicAllowed } = require('./rutas-musica');
const { Aparatos } = require('./aparatos');
const { Adivina } = require('./adivina');
const { Scrobble } = require('./scrobble');
const { Palabras } = require('./palabras');
const dj = require('./dj');
const { crearIa } = require('./ia-rutas');
const zlib = require('zlib');
const { Memo, noteChange } = require('./memo');
const { encodingQuality, parseRange } = require('./http-media');
const { heavyPart, pageSpec, pageOf, unchanged, CatalogHistory, pageMatches } = require('./catalog-delivery');
const { createStatic } = require('./estaticos');
const { HttpMetrics } = require('./http-metrics');
const httpMetrics = new HttpMetrics();

// ---------- Configuración ----------
function loadConfig() {
  const file = process.env.CONFIG || path.join(__dirname, '..', 'config.json');
  let cfg = {};
  if (fs.existsSync(file)) cfg = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); // el Bloc de notas a veces agrega BOM
  const list = (v) => (v ? v.split(',').map((s) => s.trim()).filter(Boolean) : null);
  const root = path.join(__dirname, '..');
  return {
    port: Number(process.env.PORT || cfg.port || 8080),
    host: process.env.HOST || cfg.host || '0.0.0.0',
    // "videoDirs" (versión anterior) se trata como películas.
    movieDirs: list(process.env.MOVIE_DIRS) || cfg.movieDirs || list(process.env.VIDEO_DIRS) || cfg.videoDirs || [],
    showDirs: list(process.env.SHOW_DIRS) || cfg.showDirs || [],
    musicDirs: list(process.env.MUSIC_DIRS) || cfg.musicDirs || [],
    password: process.env.PASSWORD || cfg.password || '',
    // Voz (Siri/Alexa): token secreto.
    voiceToken: process.env.VOICE_TOKEN || cfg.voiceToken || '',
    // Puerto público (para Cloudflare Tunnel): solo música, login y voz. Nada de video ni administración.
    // "voicePort" es el nombre anterior y sigue sirviendo.
    publicPort: Number(process.env.PUBLIC_PORT || cfg.publicPort || process.env.VOICE_PORT || cfg.voicePort || 0),
    // Dirección pública (ej. https://musica.midominio.com) y privada para video (ej. https://mi-pc.tu-red.ts.net).
    publicUrl: process.env.PUBLIC_URL || cfg.publicUrl || '',
    privateUrl: process.env.PRIVATE_URL || cfg.privateUrl || '',
    lanUrl: process.env.LAN_URL || cfg.lanUrl || '',
    // Perfil cuyo "Continuar viendo" usa la voz cuando el reproductor no dice quién es (por defecto, el administrador).
    voiceUser: process.env.VOICE_USER || cfg.voiceUser || '',
    // Skill de Alexa que puede usar POST /alexa (ids amzn1.ask.skill…, separados por coma).
    alexaSkillIds: list(process.env.ALEXA_SKILL_IDS) || (cfg.alexaSkillId ? [].concat(cfg.alexaSkillId) : null) ||
      ['amzn1.ask.skill.3414e1f4-23b8-4b67-9f0d-6859b784f990'], // la skill "Tico Vibes" de Hernan
    // Tarjeta gráfica para convertir: "auto", "none", "h264_nvenc", "h264_qsv" o "h264_amf".
    hwaccel: process.env.HWACCEL || cfg.hwaccel || 'auto',
    // smartctl (smartmontools) para leer la salud SMART de discos por USB; si no se pone, se busca solo.
    smartctl: process.env.SMARTCTL_PATH || cfg.smartctl || '',
    // Aquí se guardan miniaturas, etiquetas leídas y el minuto donde quedaste.
    dataDir: path.resolve(root, process.env.DATA_DIR || cfg.dataDir || 'data'),
    // Radio en vivo: "radio": false la apaga (p. ej. el server demo para la revisión de Apple).
    // Las apps esconden la pestaña Radio cuando /api/setup dice radio: false.
    // TicoVibes Listas (página del celular en el mismo server): los pedidos de música se agregan a la
    // lista de descargas de quien los pidió. "listasUrl": "" lo apaga. Solo agrega; nada se descarga solo.
    listasUrl: String(process.env.LISTAS_URL ?? cfg.listasUrl ?? 'http://127.0.0.1:8765'),
    radio: !/^(0|false|no|off)$/i.test(String(process.env.RADIO ?? cfg.radio ?? true)),
    // TV en vivo de Costa Rica (señales oficiales de los canales). "tv": false la apaga, igual que la radio.
    tv: !/^(0|false|no|off)$/i.test(String(process.env.TV ?? cfg.tv ?? true)),
    // Lo nuevo entra solo: vigila las carpetas de las bibliotecas y escanea la que cambió (src/vigilar.js).
    // "vigilar": false lo apaga; "vigilarMinutos" es cada cuánto revisa los discos que no avisan (10 por defecto).
    vigilar: !/^(0|false|no|off)$/i.test(String(process.env.VIGILAR ?? cfg.vigilar ?? true)),
    vigilarMinutos: Math.max(1, Number(process.env.VIGILAR_MINUTOS || cfg.vigilarMinutos || 10)),
  };
}

const config = loadConfig();
const meta = new Meta(config);

// Bibliotecas: se crean y editan desde la pantalla "Bibliotecas" y se guardan en data/libraries.json.
const libStore = new JsonStore(path.join(config.dataDir, 'libraries.json'));
if (!libStore.get('list')) {
  // Primera vez: si hay carpetas en config.json o variables de entorno, se convierten en bibliotecas.
  const seed = [];
  if (config.movieDirs.length) seed.push({ name: 'Películas', type: 'movies', paths: config.movieDirs });
  if (config.showDirs.length) seed.push({ name: 'Series', type: 'shows', paths: config.showDirs });
  if (config.musicDirs.length) seed.push({ name: 'Música', type: 'music', paths: config.musicDirs });
  libStore.set('list', seed.map((l) => ({ id: crypto.randomBytes(6).toString('hex'), ...l })));
  libStore.saveNow();
}
const library = new Library({ libraries: libStore.get('list') });
const vigilante = new Vigilante({ library, everyMs: config.vigilarMinutos * 60 * 1000 });
const optimizer = new Optimizer(config);
const online = new Online(config);
const users = new Users(config);
const mail = new Mail(config);
const avisos = new Avisos({ dataDir: config.dataDir });
// Quién está viendo ahora, límites por persona, historial, registro de acciones y reportes de problemas.
const control = new Control({ dataDir: config.dataDir });
// Correo semanal con lo nuevo (domingos).
const boletin = new Boletin({ dataDir: config.dataDir, mail });
// Invitaciones por enlace con vencimiento y guía de bienvenida.
const invitaciones = new Invitaciones({ dataDir: config.dataDir });
// Señales para la casa inteligente (Home Assistant): empezar, pausa, créditos y terminar.
const casa = new Casa({ dataDir: config.dataDir });
// Sugerencias de limpieza y la fila «Se va pronto» (nunca borra archivos).
const limpieza = new Limpieza({ dataDir: config.dataDir });
// Revisión nocturna de archivos dañados (ffmpeg de madrugada, con el turno de los trabajos de fondo).
const revision = new Revision({ dataDir: config.dataDir, mail, users, publicUrl: config.publicUrl });
// Verificación en dos pasos (código de la app autenticadora) y llaves de acceso.
const dosPasos = new DosPasos({ users });
// Insignia «Nuevo» en los pósters: cuándo entró cada archivo (lo anota el correo semanal en cada escaneo).
library.addedAt = (id) => (boletin.seen || {})[id] || null;
// «Entrar en una tele» con un código que se aprueba desde el celular.
const tvCodes = new TvCodes();
const requests = new Requests(path.join(config.dataDir, 'requests.json'));
const listas = new Listas({ url: config.listasUrl, requests });
const identify = new Identify({ online, library });
const dialogo = new Dialogo({ dataDir: config.dataDir, identify, online });
const shazam = new Shazam(config);
const charts = new Charts({ dataDir: config.dataDir, requests, listas, library, shazam });
const hls = new Hls(config);
const radio = new Radio({ dataDir: config.dataDir });
const tv = new Tv({ dataDir: config.dataDir });
// Guía de programación (XMLTV) de la TV en vivo: «ahora» y «a continuación» (src/guia.js).
const guia = new Guia({ dataDir: config.dataDir, tv });
// Canales propios 24/7 que calculan qué toca según la hora (src/canales.js).
const canales = new Canales({ dataDir: config.dataDir });
// Filas de temporada y filas de Inicio que arma el administrador (src/filas.js).
const filas = new Filas({ dataDir: config.dataDir });
// Escenas guardadas y compartidas entre amigos (src/escenas.js).
const escenas = new Escenas({ dataDir: config.dataDir, probe });
// Trivia en la tele con los celulares como controles (src/trivia.js).
const trivia = new Trivia();
// Grabar TV en vivo (src/grabar.js).
const grabador = new Grabador({ dataDir: config.dataDir, tv });
// Trakt y Letterboxd (src/trakt.js).
const trakt = new Trakt({ dataDir: config.dataDir });
const personal = new Personal(config.dataDir);
const sanarBiblioteca = new SanarBiblioteca({ dataDir: config.dataDir, personal, meta });
// Podcasts y audiolibros (con progreso y velocidad de cada usuario).
const escuchar = new Escuchar({ dataDir: config.dataDir, personal });
// Importar playlists de Spotify, Apple Music, YouTube Music, Deezer, etc. (lo que falta va a Pedidos).
const importer = new Importer({ library, personal, requests, listas, shazam, newId: () => crypto.randomBytes(6).toString('hex') });
// Amigos: sin amistad nadie ve el nombre, la foto ni lo que escucha o ve otra persona.
const amigos = new Amigos(config.dataDir);
const jams = new Jams({ file: path.join(config.dataDir, 'juntos.json'), logFile: path.join(config.dataDir, 'applogs', 'ver-juntos-servidor.txt') });
const lyrics = new Lyrics({ dataDir: config.dataDir });
const karaoke = new Karaoke({ dataDir: config.dataDir });
const escuchas = new Escuchas(config.dataDir);
// Estos almacenes cambian a cada rato mientras alguien ve o escucha algo y no alteran lo que se ve de la
// biblioteca: sus cambios no botan la biblioteca ya armada (src/memo.js).
for (const st of [meta.progress, users.sessions, control.history, control.log, escuchas.store]) st.quiet = true;
// Lo nuevo de la música: seguir en otro aparato, fijados, carpetas, posponer, playlists inteligentes (musica.js),
// traducción y pronunciación de letras (traducir.js) y la fiesta con karaoke en la tele (fiesta.js).
const musica = new Musica({ dataDir: config.dataDir });
const traducciones = new Traducciones({ dataDir: config.dataDir, online });
const fiestas = new Fiestas({ dataDir: config.dataDir,
  song: (id) => { const it = library.items.get(id); return it && it.kind === 'audio' ? { id, title: it.title, artist: it.artist || it.albumArtist || '' } : null; },
  // Al pedir una canción en la fiesta, se pide de una vez su karaoke (si está instalado): así ya está sin voz al sonar.
  onAdd: (id) => { const it = library.items.get(id); if (it && karaoke.available && karaoke.status(it).state === 'none') karaoke.request(it); } });
const marcas = new Marcas({ dataDir: config.dataDir });
const trickplay = new Trickplay({ dataDir: config.dataDir });
const embeddedSubs = new EmbeddedSubs({ dataDir: config.dataDir, meta });
const acoustid = new AcoustId(config);
const audioAnalysis = new AudioAnalysis({ dataDir: config.dataDir, acoustid });
// IA: proveedor configurable, buscador de frases, búsqueda por significado, subtítulos generados y ajustados,
// reparto al pausar, canciones parecidas por sonido y playlists por descripción.
const ia = new Ia({ dataDir: config.dataDir });
const frases = new Frases({ dataDir: config.dataDir });
frases.store.quiet = true; // el índice de frases no cambia lo que se ve de la biblioteca
const significado = new Significado({ dataDir: config.dataDir, ia, online });
const subgen = new SubGen({ dataDir: config.dataDir, dialogo });
const sincronizar = new Sincronizar({ dataDir: config.dataDir });
const reparto = new Reparto({ dataDir: config.dataDir, online });
const sonido = new Sonido({ audioAnalysis, ia });
const describir = new Describir({ ia, audioAnalysis });
meta.subShift = frases.shift = (item, n) => sincronizar.get(item, n);
subgen.onDone = () => frases.start(library);
const diskHistory = new DiskHistory(config);
// Mis aparatos (controlar lo que suena en otro, pasar la música) y grupos que suenan juntos en varios cuartos.
const aparatos = new Aparatos({ dataDir: config.dataDir });
// Adivina la canción (solo o en grupo con código).
const adivina = new Adivina();
// Enviar lo escuchado a Last.fm y ListenBrainz.
const scrobble = new Scrobble({ dataDir: config.dataDir });
// Letras palabra por palabra (estimadas, o con whisper.cpp de madrugada).
const palabras = new Palabras({ dataDir: config.dataDir, dialogo, karaoke, lyrics });
palabras.playsOf = (id) => personal.everyone().reduce((n, u) => n + (((u.plays || {})[id] || {}).n || 0), 0);
{
  const admin = users.list().find((u) => u.admin);
  if (admin) meta.migrateProgress(admin.id);
}
optimizer.library = library;
const downloads = new Downloads({ dataDir: config.dataDir, optimizer });
downloads.library = library;
optimizer.onIdle = () => downloads.next();
// Después de cada escaneo: etiquetas de los archivos, luego metadatos de internet, luego la cola de versiones livianas.
// Al final, el análisis del audio de la música (FLAC falsos, volumen, BPM y tono), en segundo plano.
// Los pedidos pendientes que ya están en la biblioteca pasan solos a «Agregado» (con etiquetas leídas y otra
// vez con los nombres de TMDB, que pueden cambiar el título de una película).
const arrived = (lib) => {
  // Canciones de «Mi biblioteca» y de las playlists que cambiaron de nombre o de carpeta: pasan a su id nuevo.
  try { sanarBiblioteca.run(lib); } catch (err) { console.error('[mi biblioteca]', err); }
  try { avisos.requestsArrived(markArrived({ requests, library: lib, listas })); } catch (err) { console.error('[pedidos]', err); }
  // Canciones que faltaban en playlists importadas y ya llegaron: entran solas a su playlist.
  try { const n = importer.fillPending(); if (n) console.log(`[importar] ${n} canciones nuevas entraron a playlists importadas`); } catch (err) { console.error('[importar]', err); }
};
// Episodios nuevos de las series que cada quien sigue (aviso al celular). Los perfiles infantiles solo de lo que les toca.
const newEpisodes = (lib) => {
  try {
    avisos.checkEpisodes({ library: lib, users: users.list(), progressFor: (id) => meta.progressFor(id),
      ratingsFor: (id) => personal.ratings(id),
      canSee: (u, show) => { const age = ninos.kidAge(u); return !age || ninos.allowedTitle(show, age); } });
  } catch (err) { console.error('[avisos]', err); }
};
library.onScanned = (lib) => {
  escuchar.scanLibraries(lib.libraries).catch((err) => console.error('[audiolibros]', err));
  iaServ.scanFotos(lib.libraries).catch((err) => console.error('[fotos]', err)); // bibliotecas de fotos familiares
  meta.enrich(lib)
    .catch((err) => console.error('[etiquetas]', err))
    // Con la resolución ya leída, la versión principal de cada título es la de mejor calidad.
    .then(() => { lib.regroup(); audioAnalysis.applyAll(lib); marcas.apply(lib); embeddedSubs.apply(lib); subgen.apply(lib); iaServ.apply(lib); online.apply(lib); arrived(lib); return online.fetchAll(lib); })
    .catch((err) => console.error('[internet]', err))
    .finally(() => {
      arrived(lib); newEpisodes(lib); optimizer.next(); audioAnalysis.start(lib);
      try { boletin.observe(lib); } catch (err) { console.error('[boletín]', err); }
      // Series: dónde está la intro y los créditos. Videos: subtítulos internos y miniaturas al adelantar.
      marcas.start(lib); embeddedSubs.start(lib); trickplay.start(lib);
      palabras.start(lib); // letras palabra por palabra con whisper.cpp (de madrugada, si está instalado)
      // IA: índice de frases, fichas para buscar por significado y subtítulos generados (de noche).
      frases.start(lib); significado.build(lib); significado.start(lib); subgen.start(lib);
      iaServ.start(lib); // IA de noche: traducir subtítulos, capítulos, caras y mejorar imagen (src/ia-rutas.js)
    });
};
// El análisis espera mientras se convierte video (ver, preparar versiones livianas o descargas).
audioAnalysis.blocked = () => !!optimizer.current || !!downloads.current || hls.jobs.size > 0 || activity.transcoding > 0 || !!karaoke.current;
// El karaoke (separar la voz con Demucs) también espera mientras se convierte video: los dos usan mucho procesador.
karaoke.blocked = () => !!optimizer.current || !!downloads.current || hls.jobs.size > 0 || activity.transcoding > 0;
// Lo de las series y videos (marcas, miniaturas, subtítulos internos) también espera.
marcas.blocked = trickplay.blocked = embeddedSubs.blocked = () => !!optimizer.current || !!downloads.current || hls.jobs.size > 0 || activity.transcoding > 0 || !!karaoke.current;
// Turno de los trabajos de fondo (src/fondo.js): uno a la vez, y ninguno mientras se convierte video, se separa
// una voz o alguien está viendo una película o un episodio.
const fondo = new Fondo({ dataDir: config.dataDir });
fondo.busy = () => {
  if (optimizer.current || downloads.current || hls.jobs.size > 0 || activity.transcoding > 0) return 'convirtiendo video';
  if (karaoke.current) return 'separando una voz (karaoke)';
  if (Date.now() - activity.videoLast < 90000) return 'alguien está viendo video';
  return null;
};
audioAnalysis.fondo = marcas.fondo = trickplay.fondo = embeddedSubs.fondo = revision.fondo = palabras.fondo = significado.fondo = subgen.fondo = fondo;
revision.hasFfmpeg = () => ffmpegAvailable;
// Señales para la casa: el panel «Ahora mismo» dice cuándo empieza y termina cada reproducción.
function playInfo(s) {
  const item = library.items.get(s.itemId);
  const user = users.get(s.userId);
  if (!item || !user) return null;
  return { user, item, label: s.title, device: s.device, remote: s.remote, show: item.showId ? library.shows.get(item.showId) : null };
}
control.onStart = (s) => { const info = playInfo(s); if (info) casa.started(info); };
control.onEnd = (s) => { const info = playInfo(s); if (info) casa.ended(info); };
// Última vez que alguien vio cada archivo (historial del panel y avance de cada persona), para la limpieza.
function watchedMap() {
  const out = new Map();
  const put = (id, at) => { if (at > (out.get(id) || 0)) out.set(id, at); };
  for (const h of control.history.get('list') || []) put(h.i, h.end || h.start || 0);
  for (const [k, mine] of Object.entries(meta.progress.all())) {
    if (!k.startsWith('u:') || !mine) continue;
    for (const [id, pr] of Object.entries(mine)) put(id, (pr && pr.updatedAt) || 0);
  }
  return out;
}
const limpiezaCtx = () => ({ lastWatched: watchedMap(), ratings: users.list().map((u) => personal.ratings(u.id) || {}) });
// Los subtítulos internos salen de a poco y los generados de noche: el buscador de frases se pone al día cada
// 20 minutos (solo lee lo que cambió). Los subtítulos de IA revisan cada 10 minutos si ya es de noche.
setInterval(() => { if (library.items.size) frases.start(library); }, 20 * 60 * 1000).unref();
setInterval(() => { if (library.items.size) subgen.start(library); }, 10 * 60 * 1000).unref();
setInterval(() => { if (library.items.size) significado.start(library); }, 6 * 3600 * 1000).unref();
// Inteligencia artificial (ideas 9 a 16): proveedor de IA configurable, trabajos de noche, locutor, asistente y fotos.
const iaServ = crearIa({ dataDir: config.dataDir, library, meta, online, fondo, users, amigos, personal,
  sendJSON, readBody, streamFile, serveFile, itemLabel });
// Respaldo nocturno de la configuración, usuarios y progreso (src/respaldo.js, docs/respaldos.md).
const respaldo = new Respaldo({
  root: path.join(__dirname, '..'), dataDir: config.dataDir,
  configFile: process.env.CONFIG || path.join(__dirname, '..', 'config.json'),
});
const cpu = new recursos.CpuSampler();
// Salud de los discos: espacio y SMART, con avisos por correo a los administradores (src/discos.js; solo lee).
const saludDiscos = new SaludDiscos({ dataDir: config.dataDir, mail, users, publicUrl: config.publicUrl, smartctl: config.smartctl });
const revisarDiscos = () => saludDiscos.check(recursos.disks(library, config.dataDir)).catch((err) => console.error('[discos]', err.message));
const PUBLIC = path.join(__dirname, '..', 'public');
let ffmpegAvailable = false;

// ---------- Utilidades ----------
const STATIC_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.json': 'application/json; charset=utf-8',
};

// Para respuestas grandes que las apps piden seguido (la biblioteca entera): con ETag, si no cambió nada se contesta
// 304 sin volver a mandarla; y comprimida con gzip si el cliente lo acepta (todas las apps y navegadores lo hacen).
// Las últimas versiones comprimidas se guardan para no comprimirlas otra vez en cada pedido, y se comprime fuera
// del hilo principal: mientras tanto el servidor sigue atendiendo a los demás.
const gzCache = new Map(); // etag -> Promise<Buffer>
function gzipCached(etag, makeBuffer) {
  let gz = gzCache.get(etag);
  if (!gz) {
    gz = new Promise((resolve, reject) => zlib.gzip(makeBuffer(), { level: 5 }, (err, out) => (err ? reject(err) : resolve(out))));
    gz.catch(() => { if (gzCache.get(etag) === gz) gzCache.delete(etag); });
    gzCache.set(etag, gz);
    while (gzCache.size > 12) gzCache.delete(gzCache.keys().next().value);
  }
  return gz;
}
const acceptsGzip = (req) => encodingQuality(req && req.headers['accept-encoding'], 'gzip') > 0;
// body: un Buffer con el JSON ya armado, y su ETag.
async function sendBigBuffer(req, res, buf, etag, tail = null) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-cache', ETag: etag, Vary: 'Accept-Encoding, X-Tico-Catalog-Tag, X-Tico-Catalog-Delta' };
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); return res.end(); }
  const length = buf.length + (tail ? tail.length : 0);
  const makeBuffer = () => tail ? Buffer.concat([buf, tail], length) : buf;
  if (length > 4096 && acceptsGzip(req)) {
    let gz;
    try { gz = await gzipCached(etag, makeBuffer); } catch { /* si falla la compresión, mandamos el JSON original */ }
    if (res.destroyed) return;
    if (gz) {
      res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip', 'Content-Length': gz.length });
      return res.end(req.method === 'HEAD' ? undefined : gz);
    }
  }
  res.writeHead(200, { ...headers, 'Content-Length': length });
  if (req.method === 'HEAD') return res.end();
  if (tail) { res.write(buf); return res.end(tail); }
  res.end(buf);
}
const etagOf = (...parts) => { const h = crypto.createHash('sha1'); for (const x of parts) h.update(x); return `"${h.digest('base64url').slice(0, 22)}"`; };
function sendBigJSON(req, res, body) {
  const buf = Buffer.from(JSON.stringify(body));
  return sendBigBuffer(req, res, buf, etagOf(buf));
}

// Las respuestas medianas y grandes van comprimidas (fuera de casa, por Tailscale o Cloudflare, se nota).
function sendJSON(res, status, body) {
  const text = JSON.stringify(body);
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  if (text.length > 1400 && acceptsGzip(res.req)) {
    headers.Vary = 'Accept-Encoding';
    // Incluso las respuestas medianas se comprimen fuera del hilo de las conexiones.
    return zlib.gzip(text, { level: 4 }, (err, gz) => {
      if (res.headersSent || res.destroyed) return;
      if (err) { res.writeHead(status, headers); return res.end(text); }
      res.writeHead(status, { ...headers, 'Content-Encoding': 'gzip', 'Content-Length': gz.length });
      res.end(gz);
    });
  }
  res.writeHead(status, headers);
  res.end(text);
}

// ---------- Usuarios y sesiones ----------
const COOKIE = 'tv_session';

function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const v = part.slice(i + 1).trim();
    // Una cookie mal escrita (de otra página del mismo dominio, o a propósito) no debe dar error interno.
    try { out[part.slice(0, i).trim()] = decodeURIComponent(v); } catch { out[part.slice(0, i).trim()] = v; }
  }
  return out;
}

// Token de sesión: cookie (navegador), "Authorization: Bearer" (apps) o ?token= (video/imágenes).
function tokenOf(req, url) {
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) return header.slice(7).trim();
  return url.searchParams.get('token') || parseCookies(req)[COOKIE] || null;
}

function currentUser(req, url, publicMode = false) {
  const byToken = users.fromToken(tokenOf(req, url));
  if (byToken) return byToken;
  // Basic auth para clientes simples: usuario = nombre del perfil, contraseña = su PIN.
  // Cuenta para el bloqueo de PIN igual que /api/login, y por internet no sirve para perfiles sin PIN.
  const header = req.headers.authorization || '';
  if (header.startsWith('Basic ')) {
    const [name, ...rest] = Buffer.from(header.slice(6), 'base64').toString().split(':');
    const pass = rest.join(':');
    const who = clientKey(req, publicMode);
    const named = users.findByName(name);
    if (isLocked(who) || (named && isLocked(profileKey(named.id)))) return null;
    const user = users.checkCredentials(name, pass);
    // Con verificación en dos pasos, desde fuera de casa no se puede entrar solo con el PIN.
    if (user && dosPasos.required(user, isRemote(req, publicMode))) return null;
    if (user && !(publicMode && !user.hash)) { loginFails.delete(who); return user; }
    // Compatibilidad: la contraseña única de config.json entra como el primer administrador.
    if (config.password && pass.length === config.password.length &&
        crypto.timingSafeEqual(Buffer.from(pass), Buffer.from(config.password))) {
      return users.list().find((u) => u.admin) || null;
    }
    noteLoginFail(who);
    if (named && named.hash) noteLoginFail(profileKey(named.id), PROFILE_MAX_FAILS);
  }
  return null;
}

// Lo que una persona ve de sus amigos y de las solicitudes. De quien no es su amigo no sale ni el nombre,
// salvo de quien le mandó una solicitud (para que sepa a quién acepta).
function friendCard(u) {
  const pub = users.public(u);
  return { id: pub.id, name: pub.name, color: pub.color, avatar: pub.avatar };
}
function friendsOf(user) {
  const card = (id) => { const u = users.get(id); return u ? friendCard(u) : null; };
  return {
    friends: amigos.of(user.id).map(card).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name, 'es')),
    incoming: amigos.incoming(user.id).map((r) => ({ id: r.id, at: r.at, user: card(r.from) })).filter((r) => r.user),
    outgoing: amigos.outgoing(user.id).filter((r) => users.get(r.to)).map((r) => ({ id: r.id, at: r.at, email: r.email })),
  };
}
// Quién está dentro del círculo de una persona (ella y sus amigos): lo único de la casa que puede ver.
const circleOf = (userId) => amigos.circle(userId);

function sessionCookie(token, req) {
  const maxAge = token ? 180 * 86400 : 0;
  return `${COOKIE}=${token || ''}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
}

function loginResponse(res, req, user, token) {
  res.setHeader('Set-Cookie', sessionCookie(token, req));
  return sendJSON(res, 200, { token, user: users.private(user) });
}

// Bloqueo de PIN:
// - por conexión: 5 fallos seguidos desde la misma IP la bloquean 15 minutos;
// - por perfil: 10 fallos seguidos contra el mismo perfil (vengan de donde vengan) lo bloquean 15 minutos.
//   Las sesiones ya abiertas (tele, celular) siguen funcionando: solo se frena entrar de nuevo.
// La IP real de quien llega por Cloudflare viene en CF-Connecting-IP. Solo se le cree en el puerto público,
// que es el único que usa el túnel: en el puerto de la casa, Tailscale serve también llega como 127.0.0.1
// y desde ahí se podría inventar esa cabecera en cada intento para saltarse el bloqueo.
const loginFails = new Map();
const CONN_MAX_FAILS = 5;
const PROFILE_MAX_FAILS = 10;
function clientKey(req, publicMode = false) {
  const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
  const cf = publicMode && local && req.headers['cf-connecting-ip'];
  return cf ? `cf:${String(cf).slice(0, 64)}` : (req.socket.remoteAddress || '?');
}
function profileKey(id) { return `u:${id}`; }
// Nombre del aparato cuando la app no lo manda: se saca del navegador.
function deviceName(req) {
  const ua = String(req.headers['user-agent'] || '');
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  const app = /Electron/.test(ua) ? 'App de computadora' : /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '';
  return [app, os].filter(Boolean).join(' en ') || ua.slice(0, 40) || 'Aparato';
}
// Cómo se llama un título en el panel del administrador y en el historial.
function itemLabel(it) {
  if (it.showId) return `${it.showName || 'Serie'}${it.season != null && it.episode != null ? ` ${it.season}x${String(it.episode).padStart(2, '0')}` : ''}${it.title ? ` · ${it.title}` : ''}`;
  if (it.kind === 'audio') return `${it.title || 'Canción'}${it.artist ? ` · ${it.artist}` : ''}`;
  return `${it.title || it.id}${it.year ? ` (${it.year})` : ''}`;
}
function isLocked(key) {
  const f = loginFails.get(key);
  return !!f && f.until > Date.now();
}
function noteLoginFail(key, max = CONN_MAX_FAILS) {
  const f = loginFails.get(key) || { count: 0, until: 0 };
  f.count += 1;
  if (f.count >= max) { f.until = Date.now() + 15 * 60 * 1000; f.count = 0; }
  loginFails.set(key, f);
  if (loginFails.size > 5000) {
    // Limpiar sin soltar los bloqueos de perfil que siguen vigentes.
    for (const [k, v] of loginFails) if (!(k.startsWith('u:') && v.until > Date.now())) loginFails.delete(k);
  }
}

// Límite de pedidos de "olvidé mi contraseña" (por conexión y por persona), para no mandar correos sin fin.
const forgotHits = new Map();
function noteForgot(key, max, windowMs) {
  const now = Date.now();
  const hits = (forgotHits.get(key) || []).filter((t) => now - t < windowMs);
  if (hits.length >= max) { forgotHits.set(key, hits); return false; }
  hits.push(now);
  forgotHits.set(key, hits);
  if (forgotHits.size > 5000) forgotHits.clear();
  return true;
}
// Dirección para el link del correo. Nunca sale de la cabecera Host (alguien podría poner la suya y robar el link):
// la de internet (publicUrl) si existe; si no, la de la casa.
function resetBase() {
  if (config.publicUrl) return String(config.publicUrl).replace(/\/+$/, '');
  return lanUrls()[0] || `http://localhost:${config.port}`;
}
function escapeHtml(t) {
  return String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Direcciones de la casa (Wi-Fi/cable) de esta PC, para que las apps la encuentren aunque tengan
// guardada solo la de Tailscale o la de internet. config.lanUrl las reemplaza si hace falta.
function lanUrls() {
  if (config.lanUrl) return [].concat(config.lanUrl);
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    if (/vEthernet|WSL|Hyper-V|VirtualBox|VMware|docker|Tailscale|ZeroTier|Loopback/i.test(name)) continue;
    for (const a of list || []) {
      if (a.internal || (a.family !== 'IPv4' && a.family !== 4)) continue;
      const [x, y] = a.address.split('.').map(Number);
      const priv = x === 192 && y === 168 ? 0 : x === 10 ? 1 : x === 172 && y >= 16 && y <= 31 ? 2 : -1;
      if (priv >= 0) out.push({ priv, url: `http://${a.address}:${config.port}` });
    }
  }
  return out.sort((a, b) => a.priv - b.priv).map((o) => o.url).slice(0, 3);
}

// Rutas que funcionan sin haber entrado.
async function handlePublic(req, res, url, publicMode = false) {
  const p = url.pathname;
  if (p === '/api/setup' && req.method === 'GET') {
    // Las apps guardan estas direcciones y se cambian solas: casa -> Tailscale (todo) -> internet (solo música).
    const info = { needsSetup: users.needsSetup };
    // Ya no hay "¿Quién está viendo?" (ni en casa): cada quien entra con su correo y su PIN,
    // así nadie ve qué otros usuarios existen. loginEmail: las apps nuevas piden "Correo" en vez de "Usuario".
    info.loginForm = true;
    info.loginEmail = true;
    if (!config.radio) info.radio = false;
    if (!config.tv) info.tv = false;
    if (config.publicUrl) info.publicUrl = config.publicUrl;
    if (config.privateUrl) info.privateUrl = config.privateUrl;
    const lan = lanUrls();
    if (lan.length) info.lanUrls = lan;
    return sendJSON(res, 200, info), true;
  }
  if (p === '/api/setup' && req.method === 'POST') {
    if (!users.needsSetup) return sendJSON(res, 409, { error: 'Ya hay usuarios creados' }), true;
    const body = await readBody(req);
    try {
      const admin = users.create({ name: body.name, password: body.pin || body.password, admin: true, theme: body.theme });
      meta.migrateProgress(admin.id);
      return loginResponse(res, req, admin, users.login(admin.id, body.pin || body.password, body.device)), true;
    } catch (err) {
      return sendJSON(res, err.status || 500, { error: err.message }), true;
    }
  }
  // La lista de usuarios ya no se le muestra a nadie (el administrador usa /api/admin/users).
  if (p === '/api/users' && req.method === 'GET') {
    return sendJSON(res, 404, { error: 'Entra con tu correo y tu PIN', loginForm: true }), true;
  }
  // La foto de perfil: la propia, la de los amigos, o cualquiera si es el administrador. Siempre con sesión.
  const av = /^\/api\/users\/([a-f0-9]{12})\/avatar$/.exec(p);
  if (av && req.method === 'GET') {
    const viewer = users.fromToken(tokenOf(req, url));
    if (!viewer || !(viewer.id === av[1] || viewer.admin || amigos.areFriends(viewer.id, av[1]))) {
      return sendJSON(res, 404, { error: 'Sin foto' }), true;
    }
    const found = users.avatarFile(av[1]);
    if (!found) return sendJSON(res, 404, { error: 'Sin foto' }), true;
    const data = fs.readFileSync(found.file);
    res.writeHead(200, { 'Content-Type': found.mime, 'Content-Length': data.length, 'Cache-Control': 'private, max-age=604800' });
    return res.end(data), true;
  }
  if (p === '/api/login' && req.method === 'POST') {
    const who = clientKey(req, publicMode);
    if (isLocked(who)) return sendJSON(res, 429, { error: 'Demasiados intentos. Espera unos minutos.' }), true;
    const body = await readBody(req);
    // Se entra con el correo (o el nombre de usuario, mientras la persona no tenga correo puesto).
    // userId queda solo para apps viejas que todavía muestran la lista de perfiles.
    const user = body.userId ? users.get(body.userId) : users.findByLogin(body.email ?? body.name);
    if (user && isLocked(profileKey(user.id))) {
      return sendJSON(res, 429, { error: 'Este perfil tuvo demasiados intentos. Espera unos minutos.' }), true;
    }
    // Desde internet (Cloudflare) solo entran perfiles con PIN: sin esto, cualquiera que abra la dirección
    // podría entrar al perfil de un familiar y hasta ponerle un PIN propio (auditoría n.º 1, hallazgo 1).
    if (user && publicMode && !user.hash) {
      return sendJSON(res, 403, { error: 'Este perfil necesita contraseña para entrar desde fuera de casa. Póntela desde la casa o por Tailscale.', needsPin: true }), true;
    }
    const pin = body.pin ?? body.password ?? '';
    // Verificación en dos pasos: solo desde fuera de casa (internet o Tailscale) y solo si la persona la encendió.
    // Si el PIN está bien pero falta el código, se pide (needsCode) sin contar como intento fallido.
    if (user && users.checkPin(user, pin) && dosPasos.required(user, isRemote(req, publicMode))) {
      const code = String(body.code ?? body.codigo ?? '').trim();
      if (!code) return sendJSON(res, 401, { error: 'Escribe el código de 6 números de tu app autenticadora', needsCode: true }), true;
      const ok = dosPasos.verify(user, code);
      if (!ok) {
        noteLoginFail(who);
        noteLoginFail(profileKey(user.id), PROFILE_MAX_FAILS);
        control.note('código incorrecto', { userId: user.id, who: user.name, ip: who, detail: publicMode ? 'por internet' : 'por Tailscale' });
        await new Promise((r) => setTimeout(r, 400));
        return sendJSON(res, 401, { error: 'Ese código no es correcto. Escribe el que sale ahora en tu app.', needsCode: true }), true;
      }
      if (ok === 'respaldo') control.note('código de respaldo usado', { userId: user.id, who: user.name, ip: who });
    }
    const token = user && users.login(user.id, pin, body.device || deviceName(req));
    if (!token) {
      noteLoginFail(who);
      if (user) noteLoginFail(profileKey(user.id), PROFILE_MAX_FAILS);
      control.note(isLocked(who) || (user && isLocked(profileKey(user.id))) ? 'bloqueo' : 'entrada fallida',
        { userId: user ? user.id : null, who: user ? user.name : String(body.email ?? body.name ?? '').slice(0, 60), ip: who, detail: publicMode ? 'por internet' : '' });
      await new Promise((r) => setTimeout(r, 400)); // frena intentos repetidos
      // Desde internet no se dice si el usuario existe: el mismo mensaje para nombre o contraseña.
      // Nunca se dice si el correo existe: el mismo mensaje para correo o PIN.
      return sendJSON(res, 401, { error: 'Correo o PIN incorrectos' }), true;
    }
    loginFails.delete(who);
    loginFails.delete(profileKey(user.id));
    control.note('entrada', { userId: user.id, who: user.name, ip: who, detail: String(body.device || deviceName(req)).slice(0, 60) });
    return loginResponse(res, req, user, token), true;
  }
  // ----- Recuperar la contraseña por correo (Resend) -----
  if (p === '/api/password/forgot' && req.method === 'POST') {
    if (!mail.configured) {
      return sendJSON(res, 503, { error: 'Este servidor todavía no puede mandar correos. Pídele al administrador que te cambie la contraseña.' }), true;
    }
    const who = clientKey(req, publicMode);
    if (!noteForgot(`ip:${who}`, 5, 3600000)) return sendJSON(res, 429, { error: 'Demasiados pedidos. Espera un rato.' }), true;
    const body = await readBody(req);
    const user = users.findForReset(body.user ?? body.name ?? body.email);
    // Siempre la misma respuesta: así no se puede averiguar qué usuarios o correos existen.
    const answer = { ok: true, message: 'Si el usuario existe y tiene un correo puesto, te mandamos un link. Revisa tu correo (y la carpeta de spam).' };
    if (user && user.email && noteForgot(`u:${user.id}`, 1, 2 * 60000)) {
      const link = `${resetBase()}/#/recuperar/${users.createReset(user.id)}`;
      mail.send({
        to: user.email,
        subject: 'Recupera tu contraseña de TicoVibes',
        text: `Hola, ${user.name}:\n\nPara poner una contraseña nueva en TicoVibes, abre este link:\n${link}\n\n` +
          'El link sirve una sola vez y vence en 30 minutos. Si no lo pediste, ignora este correo: tu contraseña no cambia.\n\nTicoVibes',
        html: `<p>Hola, ${escapeHtml(user.name)}:</p><p>Para poner una contraseña nueva en TicoVibes, toca este botón:</p>` +
          `<p><a href="${escapeHtml(link)}" style="display:inline-block;padding:12px 20px;background:#ce1126;color:#fff;text-decoration:none;border-radius:6px">Poner contraseña nueva</a></p>` +
          `<p>O copia este link: ${escapeHtml(link)}</p><p>El link sirve una sola vez y vence en 30 minutos. Si no lo pediste, ignora este correo: tu contraseña no cambia.</p>`,
      }).catch((err) => console.error('[correo]', err.message));
    }
    return sendJSON(res, 200, answer), true;
  }
  if (p === '/api/password/reset') {
    const who = clientKey(req, publicMode);
    if (isLocked(who)) return sendJSON(res, 429, { error: 'Demasiados intentos. Espera unos minutos.' }), true;
    const body = req.method === 'POST' ? await readBody(req) : {};
    const token = req.method === 'POST' ? body.token : url.searchParams.get('token');
    const user = users.resetUser(token);
    if (!user) {
      noteLoginFail(who);
      return sendJSON(res, 400, { error: 'El link venció o ya se usó. Pide otro.' }), true;
    }
    if (req.method === 'GET') return sendJSON(res, 200, { name: user.name, isAdmin: !!user.admin }), true;
    try {
      users.useReset(token, body.pin ?? body.password ?? '');
      loginFails.delete(profileKey(user.id));
      return sendJSON(res, 200, { ok: true, name: user.name }), true;
    } catch (err) { return sendJSON(res, err.status || 500, { error: err.message }), true; }
  }
  // ----- Invitación por enlace: la página de bienvenida pregunta y crea la cuenta -----
  if (p === '/api/invitacion' && (req.method === 'GET' || req.method === 'POST')) {
    const who = clientKey(req, publicMode);
    if (isLocked(who)) return sendJSON(res, 429, { error: 'Demasiados intentos. Espera unos minutos.' }), true;
    const body = req.method === 'POST' ? await readBody(req) : {};
    const token = req.method === 'POST' ? body.token : url.searchParams.get('token');
    const inv = invitaciones.find(token);
    if (!inv) {
      noteLoginFail(who);
      return sendJSON(res, 404, { error: 'Esta invitación venció o ya se usó. Pídele otra a quien te invitó.' }), true;
    }
    if (req.method === 'GET') return sendJSON(res, 200, { kids: inv.kids || 0, theme: inv.theme || '', expires: inv.expires, note: inv.note || '' }), true;
    try {
      const pinv = String(body.pin ?? '');
      if (!/^\d+$/.test(pinv)) return sendJSON(res, 400, { error: 'El PIN es solo de números' }), true;
      if (!inv.kids && !String(body.email || '').trim()) return sendJSON(res, 400, { error: 'Escribe tu correo: con él entras a TicoVibes' }), true;
      const created = users.create({ name: body.name, password: pinv, theme: inv.theme || body.theme, email: body.email, kids: inv.kids || 0 });
      invitaciones.use(token, created);
      control.note('invitación usada', { userId: created.id, who: created.name, ip: who });
      for (const a of users.list().filter((u) => u.admin)) {
        avisos.notify(a.id, { kind: 'admin', title: 'TicoVibes', body: `${created.name} entró con tu invitación` }, { force: true });
      }
      return loginResponse(res, req, created, users.startSession(created.id, body.device || deviceName(req))), true;
    } catch (err) { return sendJSON(res, err.status || 500, { error: err.message }), true; }
  }
  // Datos para la guía de bienvenida: dónde bajar la app y las direcciones para entrar (sin datos de nadie).
  if (p === '/api/bienvenida' && req.method === 'GET') {
    return sendJSON(res, 200, { lanUrls: lanUrls(), privateUrl: config.privateUrl || null, publicUrl: config.publicUrl || null,
      android: !!androidApp() }), true;
  }
  // ----- Entrar con una llave de acceso (passkey) -----
  if (p === '/api/llaves/opciones' && req.method === 'POST') {
    if (isLocked(clientKey(req, publicMode))) return sendJSON(res, 429, { error: 'Demasiados intentos. Espera unos minutos.' }), true;
    return sendJSON(res, 200, dosPasos.loginOptions(hostOf(req))), true;
  }
  if (p === '/api/llaves/entrar' && req.method === 'POST') {
    const who = clientKey(req, publicMode);
    if (isLocked(who)) return sendJSON(res, 429, { error: 'Demasiados intentos. Espera unos minutos.' }), true;
    const body = await readBody(req);
    try {
      const user = dosPasos.login(body);
      if (isLocked(profileKey(user.id))) return sendJSON(res, 429, { error: 'Este perfil tuvo demasiados intentos. Espera unos minutos.' }), true;
      loginFails.delete(who);
      control.note('entrada con llave', { userId: user.id, who: user.name, ip: who, detail: String(body.device || deviceName(req)).slice(0, 60) });
      return loginResponse(res, req, user, users.startSession(user.id, body.device || deviceName(req))), true;
    } catch (err) {
      noteLoginFail(who);
      return sendJSON(res, err.status || 401, { error: err.message }), true;
    }
  }
  if (p === '/api/logout' && req.method === 'POST') {
    const token = tokenOf(req, url);
    if (token) users.logout(token);
    res.setHeader('Set-Cookie', sessionCookie(null, req));
    return sendJSON(res, 200, { ok: true }), true;
  }
  // Estado para la actualización nocturna: solo desde la misma PC.
  if (p === '/api/status' && req.method === 'GET') {
    if (!isLoopback(req)) return sendJSON(res, 403, { error: 'Solo desde el servidor' }), true;
    return sendJSON(res, 200, { watching: activity.open, idleSeconds: Math.round((Date.now() - activity.last) / 1000) }), true;
  }
  // Actualización sin cortar a nadie: actualizar.ps1 avisa aquí antes de reiniciar. Los reproductores preguntan
  // /api/ping cada pocos segundos mientras ven algo; si hay aviso, pausan y esperan a que el servidor vuelva.
  if (p === '/api/maintenance' && req.method === 'POST') {
    if (!isLoopback(req)) return sendJSON(res, 403, { error: 'Solo desde el servidor' }), true;
    const body = await readBody(req).catch(() => ({}));
    const secs = Math.max(0, Math.min(900, Number(body.seconds ?? 180) || 0));
    maintenance.until = secs ? Date.now() + secs * 1000 : 0;
    if (secs) console.log(`[actualización] ${new Date().toLocaleString('es-CR')} aviso de pausa a los reproductores (${activity.open} abiertas)`);
    return sendJSON(res, 200, { ok: true, maintenance: secs > 0, watching: activity.open }), true;
  }
  if (p === '/api/ping' && (req.method === 'GET' || req.method === 'HEAD')) {
    res.setHeader('Cache-Control', 'no-store');
    return sendJSON(res, 200, { ok: true, boot: BOOT_ID, maintenance: maintenance.until > Date.now() }), true;
  }
  // App de Android/Fire TV: la versión más nueva publicada en data/apps/android/ (el servidor la baja de GitHub cada minuto).
  if (p === '/api/app/android' && req.method === 'GET') {
    const info = androidApp();
    return info ? sendJSON(res, 200, info) : sendJSON(res, 404, { error: 'No hay versión publicada' }), true;
  }
  // ----- «Entrar en una tele» con un código: la tele lo pide y pregunta si ya lo aprobaron -----
  // Solo en la casa o por Tailscale (desde internet no hay video, así que tampoco teles).
  if (p === '/api/tele/codigo' && req.method === 'POST') {
    const body = await readBody(req).catch(() => ({}));
    const r = tvCodes.create({ device: body.device || deviceName(req), ip: clientKey(req, publicMode) });
    return sendJSON(res, r.error ? 429 : 200, r), true;
  }
  if (p === '/api/tele/codigo/estado' && req.method === 'POST') {
    const body = await readBody(req).catch(() => ({}));
    const r = tvCodes.status(body.secret);
    if (r.status !== 'aprobado') return sendJSON(res, 200, r), true;
    const user = users.get(r.userId);
    if (!user) return sendJSON(res, 200, { status: 'vencido' }), true;
    control.note('entrada', { userId: user.id, who: user.name, ip: clientKey(req, publicMode), detail: 'con código en una tele' });
    res.setHeader('Set-Cookie', sessionCookie(r.token, req));
    return sendJSON(res, 200, { status: 'aprobado', token: r.token, user: users.private(user) }), true;
  }
  // Página de descarga de las apps y atajo corto para escribir en el control del Fire TV (app Downloader).
  if ((p === '/apps' || p === '/apps/') && req.method === 'GET') return serveStatic('/apps.html', res), true;
  // /tv (lo que se escribe en Downloader) va directo a la versión más nueva publicada en GitHub, así nunca
  // entrega una copia vieja si la del servidor no se pudo actualizar o si algo en el camino la guardó.
  if (p === '/tv' && (req.method === 'GET' || req.method === 'HEAD')) {
    res.writeHead(302, { Location: LATEST_APK, 'Cache-Control': 'no-store' });
    return res.end(), true;
  }
  if (p === '/app/android.apk' && (req.method === 'GET' || req.method === 'HEAD')) {
    const info = androidApp();
    if (!info) return sendJSON(res, 404, { error: 'No hay versión publicada' }), true;
    res.setHeader('Content-Disposition', 'attachment; filename="TicoVibes.apk"');
    return streamFile({ file: path.join(ANDROID_DIR, 'TicoVibes.apk'), size: info.size, mime: 'application/vnd.android.package-archive' }, req, res), true;
  }
  // La página y sus archivos (html, css, js, íconos) son públicos; los datos no.
  if (p === '/tele' && req.method === 'GET') { res.writeHead(302, { Location: '/tele/' + url.search }); res.end(); return true; }
  if ((req.method === 'GET' || req.method === 'HEAD') && !p.startsWith('/api/') && !p.startsWith('/stream/') && !p.startsWith('/art/') && !p.startsWith('/hls/') && !p.startsWith('/download/') && !p.startsWith('/radio/') && !p.startsWith('/tv/') && !p.startsWith('/karaoke/') && !p.startsWith('/trickplay/') && !p.startsWith('/trailer/') && !p.startsWith('/escena/') && !p.startsWith('/foto/') && !p.startsWith('/locutor/')) {
    serveStatic(p, res);
    return true;
  }
  return false;
}

const LATEST_APK = 'https://github.com/elperezosodigital/Streaming/releases/latest/download/TicoVibes.apk';
const ANDROID_DIR = path.join(config.dataDir, 'apps', 'android');
const androidUpdates = new AndroidApp({ dir: ANDROID_DIR });
function androidApp() { return androidUpdates.current(); }

// Aviso de actualización (ver /api/maintenance). Se borra solo al vencer o al reiniciar el proceso.
const maintenance = { until: 0 };
const BOOT_ID = crypto.randomBytes(6).toString('hex');

// Cuántas reproducciones hay abiertas y cuándo fue la última petición de video/audio.
const activity = { open: 0, last: 0, transcoding: 0, videoLast: 0 };
// Un ffmpeg por núcleo como mucho (y al menos 4, para que cambiar de minuto no choque con el pedido anterior).
const MAX_LIVE_TRANSCODES = Math.max(4, os.cpus().length);
const playLogged = new Map(); // id -> última vez que se anotó en el registro
function trackActivity(p, res) {
  // Una descarga en curso también cuenta: la actualización nocturna no la corta.
  if (!p.startsWith('/stream/') && !p.startsWith('/hls/') && !p.startsWith('/download/')) return;
  activity.open++; activity.last = Date.now();
  if (p.startsWith('/hls/')) activity.videoLast = Date.now();
  else if (p.startsWith('/stream/')) {
    const v = library.items.get(p.split('/')[2]);
    if (v && v.kind === 'video') activity.videoLast = Date.now();
  }
  if (p.startsWith('/stream/') || p.endsWith('/index.m3u8')) {
    const id = p.split('/')[2];
    const it = library.items.get(id);
    // Un reproductor pide el mismo archivo por pedacitos, cientos de veces: se anota una vez cada 2 minutos
    // por título (antes, una línea por pedacito: el registro crecía sin parar).
    const now = Date.now();
    if (now - (playLogged.get(id) || 0) > 120000) {
      playLogged.set(id, now);
      if (playLogged.size > 500) for (const [k, at] of playLogged) if (now - at > 120000) playLogged.delete(k);
    console.log(`[reproducción] ${new Date().toLocaleString('es-CR')} ${it ? it.title : id} ${p.startsWith('/hls/') ? `HLS ${p.split('/')[3]}` : 'directo'}`);
    }
  }
  res.on('close', () => { activity.open--; activity.last = Date.now(); });
}
function isLoopback(req) {
  const a = req.socket.remoteAddress || '';
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
}

function needsAdmin(p, method) {
  if (p.startsWith('/api/admin/')) return true;
  if (p.startsWith('/api/libraries') || p === '/api/rescan' || p === '/api/fs') return true;
  if (p.startsWith('/api/metadata')) return true;
  // Radio: todos escuchan; solo el administrador agrega, cambia o busca emisoras.
  if (p.startsWith('/api/radio') && !/^\/api\/radio\/[a-f0-9]{12}\/(logo|now|video)$/.test(p) && method !== 'GET') return true;
  if (p === '/api/radio/search' || p === '/api/radio/catalog') return true;
  // TV en vivo: todos ven; solo el administrador agrega o cambia canales.
  if (p.startsWith('/api/tv') && method !== 'GET') return true;
  if (p === '/api/tv/admin' || p === '/api/tv/catalog') return true;
  if (p.startsWith('/api/optimize') && method !== 'GET') return true;
  // Canales propios 24/7: todos los ven; solo el administrador los arma.
  if (p.startsWith('/api/canales') && method !== 'GET') return true;
  if (p === '/api/canales/opciones') return true;
  return false;
}

// La página y sus archivos: guardados en memoria ya comprimidos, con ETag (ver src/estaticos.js).
const estaticos = createStatic({ root: PUBLIC, types: STATIC_TYPES });
function serveStatic(urlPath, res) {
  return estaticos.serve(urlPath, res.req, res, (status, error) => sendJSON(res, status, { error }));
}

function serveFile(file, req, res, extraHeaders = {}) {
  fs.stat(file, (err, st) => {
    if (err) return sendJSON(res, 404, { error: 'No encontrado' });
    const type = STATIC_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
    const etag = `"${st.size}-${Math.round(st.mtimeMs)}"`;
    if (req.headers['if-none-match'] === etag) { res.writeHead(304); return res.end(); }
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, ETag: etag, ...extraHeaders });
    pipeFile(file, res, undefined, st.size);
  });
}

function cleanPaths(paths) {
  return [...new Set((paths || []).map((x) => path.resolve(String(x).trim())).filter(Boolean))];
}

function validateLibrary(body) {
  if (!body || !body.name || !String(body.name).trim()) return 'Ponle un nombre a la biblioteca';
  if (!TYPE_LABELS[body.type]) return 'Tipo de biblioteca no válido';
  const paths = cleanPaths(body.paths);
  if (!paths.length) return 'Agrega al menos una carpeta';
  for (const dir of paths) {
    try {
      if (!fs.statSync(dir).isDirectory()) return `No es una carpeta: ${dir}`;
    } catch {
      return `No se encuentra la carpeta: ${dir}`;
    }
  }
  return null;
}

function saveLibraries(list) {
  libStore.set('list', list);
  libStore.saveNow();
  library.setLibraries(list);
  // Vigilar las carpetas nuevas o cambiadas de una vez (sin esperar la próxima revisión).
  if (vigilante.running) vigilante.sync().catch((err) => console.error('[vigilar]', err));
}

// "Cambiar ruta de un disco": estado del último cambio, para mostrarlo en la pantalla de Bibliotecas.
let relocation = null;

function startRelocation(body) {
  if (relocation && relocation.running) return { status: 409, error: 'Ya se está cambiando una ruta' };
  if (library.status.scanning) return { status: 409, error: 'Espera a que termine el escaneo' };
  const plan = planRelocation(libStore.get('list'), body.from, body.to);
  if (plan.error) return { status: 400, error: plan.error };
  for (const { newPath } of plan.pairs) {
    try {
      if (!fs.statSync(newPath).isDirectory()) return { status: 400, error: `No es una carpeta: ${newPath}` };
    } catch {
      return { status: 400, error: `No se encuentra la carpeta: ${newPath}` };
    }
  }
  if (!plan.alreadyChanged) saveLibraries(plan.libraries);
  const from = String(body.from).trim();
  const to = String(body.to).trim();
  relocation = { running: true, from, to, folders: plan.pairs.length, startedAt: Date.now() };
  console.log(`[cambiar ruta] ${from} -> ${to} (${plan.pairs.length} carpetas)`);
  library.scan(null, {
    beforeDone: (lib) => {
      try {
        const map = buildIdMap(lib, plan.pairs, idFor);
        const counts = migrateData(map, { meta, online, optimizer, downloads, dataDir: config.dataDir, idFor, audio: audioAnalysis });
        relocation = { ...relocation, ...counts, running: false, doneAt: Date.now() };
        console.log(`[cambiar ruta] Listo: ${counts.files} archivos, ${counts.matched} con datos guardados, ` +
          `${counts.progress} avances de usuarios pasados al id nuevo`);
      } catch (err) {
        console.error('[cambiar ruta]', err);
        relocation = { ...relocation, running: false, error: err.message };
      }
    },
  }).catch((err) => {
    relocation = { ...relocation, running: false, error: err.message };
  }).finally(() => {
    if (relocation.running) relocation = { ...relocation, running: false, error: 'No se terminó de escanear' };
  });
  return { status: 202, folders: plan.pairs.length, alreadyChanged: !!plan.alreadyChanged };
}

// ?background=1 responde enseguida y escanea en segundo plano (la pantalla consulta el avance).
async function runScan(libId, url, res) {
  const job = library.scan(libId);
  if (url.searchParams.get('background')) {
    job.catch((e) => console.error(e));
    return sendJSON(res, 202, { started: true });
  }
  await job;
  return sendJSON(res, 200, { ok: true, scannedAt: library.scannedAt, total: library.items.size });
}

async function listDirs(dir) {
  if (!dir) {
    // Raíz: en Windows, las unidades (C:, D:, discos SSD...); en Mac/Linux, "/" y la carpeta personal.
    const roots = [];
    if (process.platform === 'win32') {
      for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
        const drive = `${letter}:\\`;
        if (fs.existsSync(drive)) roots.push({ name: `${letter}:`, path: drive });
      }
    } else {
      roots.push({ name: 'Carpeta personal', path: os.homedir() }, { name: '/', path: '/' });
      for (const mnt of ['/Volumes', '/mnt', '/media']) if (fs.existsSync(mnt)) roots.push({ name: mnt, path: mnt });
    }
    return { path: null, parent: null, dirs: roots };
  }
  const full = path.resolve(dir);
  let entries = [];
  try {
    entries = await fs.promises.readdir(full, { withFileTypes: true });
  } catch (err) {
    return { path: full, parent: parentOf(full), dirs: [], error: `No se puede abrir: ${err.code || err.message}` };
  }
  // Los accesos directos de tipo enlace (symlink/junction, p. ej. un disco montado como carpeta) cuentan si apuntan a una carpeta.
  const isDir = async (e) => {
    if (e.isDirectory()) return true;
    if (!e.isSymbolicLink()) return false;
    try { return (await fs.promises.stat(path.join(full, e.name))).isDirectory(); } catch { return false; }
  };
  const visible = entries.filter((e) => !e.name.startsWith('.') && !e.name.startsWith('$') && e.name !== 'System Volume Information');
  const flags = await Promise.all(visible.map(isDir));
  const dirs = visible.filter((e, i) => flags[i])
    .map((e) => ({ name: e.name, path: path.join(full, e.name) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'es', { numeric: true, sensitivity: 'base' }));
  return { path: full, parent: parentOf(full), dirs };
}

function parentOf(full) {
  const up = path.dirname(full);
  return up === full ? '' : up; // '' = volver a la lista de unidades
}

// Cuerpo binario (fotos), con tope de tamaño.
function readRaw(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error('La foto es muy pesada (máximo 5 MB)'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// Guarda el cuerpo de la consulta en un archivo; corta si pasa de max bytes. Devuelve el tamaño.
function saveUpload(req, file, max) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const out = fs.createWriteStream(file);
    req.on('data', (c) => {
      size += c.length;
      if (size > max) { req.destroy(); out.destroy(); reject(Object.assign(new Error('La grabación es muy larga'), { status: 413 })); }
    });
    req.on('error', reject);
    out.on('error', reject);
    out.on('finish', () => resolve(size));
    req.pipe(out);
  });
}

// Lee el cuerpo JSON de un pedido (hasta 100 KB). Un JSON mal escrito cuenta como vacío, igual que siempre.
// Si el cuerpo es demasiado grande, o la persona deja de mandarlo a medias, se contesta de una vez (413 o 408)
// y el pedido se suelta: antes quedaba esperando para siempre, sin respuesta.
const BODY_MAX = 1e5;
const BODY_IDLE_MS = 20000;
function readBody(req) {
  return new Promise((resolve) => {
    const res = req.res;
    const chunks = [];
    let size = 0;
    let done = false;
    const stop = (status, error) => {
      if (done) return;
      done = true;
      clearTimeout(idle);
      if (res && !res.headersSent && !res.destroyed) {
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'close' });
        res.end(JSON.stringify({ error }), () => req.destroy());
      } else req.destroy();
      // No se resuelve: quien esperaba el cuerpo no sigue trabajando con un pedido que ya se contestó.
    };
    let idle = setTimeout(() => stop(408, 'El pedido llegó incompleto'), BODY_IDLE_MS);
    if (Number(req.headers['content-length']) > BODY_MAX) { req.resume(); return stop(413, 'El pedido es demasiado grande'); }
    req.on('data', (c) => {
      if (done) return;
      size += c.length;
      if (size > BODY_MAX) return stop(413, 'El pedido es demasiado grande');
      chunks.push(c);
      clearTimeout(idle);
      idle = setTimeout(() => stop(408, 'El pedido llegó incompleto'), BODY_IDLE_MS);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      clearTimeout(idle);
      try { const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); resolve(v && typeof v === 'object' ? v : {}); } catch { resolve({}); }
    });
    req.on('close', () => { clearTimeout(idle); });
  });
}

// Streaming con soporte de "Range": permite adelantar/retroceder sin descargar todo.
// Si el archivo ya no está donde la biblioteca lo vio (lo movieron, borraron o el disco no está),
// se responde 404 en vez de dejar que el error tumbe todo el servidor. Prueba también la ruta con
// la ñ/tildes en la otra forma Unicode (los nombres copiados desde un Mac vienen "descompuestos").
function existingPath(file) {
  for (const f of [file, file.normalize('NFC'), file.normalize('NFD')]) {
    try { if (fs.statSync(f).isFile()) return f; } catch {}
  }
  return null;
}
// Lo mismo sin frenar el servidor: si el disco está dormido o es de red, mirar el archivo puede tardar segundos,
// y mientras tanto los demás siguen siendo atendidos. Devuelve { file, size } o null.
async function findFile(file) {
  const seen = new Set();
  for (const f of [file, file.normalize('NFC'), file.normalize('NFD')]) {
    if (seen.has(f)) continue;
    seen.add(f);
    try { const st = await fs.promises.stat(f); if (st.isFile()) return { file: f, size: st.size }; } catch {}
  }
  return null;
}

// Los archivos grandes (películas) se leen de a 1 MB en vez de 64 KB: muchas menos idas al disco por segundo.
const BIG_FILE = 32 * 1024 * 1024;
// expected: cuántos bytes se prometieron. Si el archivo se acaba antes (lo recortaron o lo borraron a media
// reproducción), se corta la conexión: si no, el reproductor se queda esperando bytes que nunca van a llegar.
function pipeFile(file, res, opts, expected = null) {
  const stream = fs.createReadStream(file, opts);
  stream.on('error', (e) => {
    console.error(`No se pudo leer ${file}: ${e.message}`);
    if (!res.headersSent) sendJSON(res, 404, { error: 'El archivo ya no está en el disco' });
    else res.destroy();
  });
  stream.on('end', () => {
    if (expected !== null && stream.bytesRead < expected) {
      console.error(`${file} se acabó antes de tiempo (${stream.bytesRead} de ${expected} bytes): se corta esa reproducción.`);
      res.destroy();
    } else res.end();
  });
  stream.pipe(res, { end: false });
  return stream;
}

function streamFile(item, req, res) {
  findFile(item.file).then((found) => {
    if (res.destroyed) return;
    if (!found) {
      console.error(`Falta el archivo: ${item.file}`);
      return sendJSON(res, 404, { error: 'El archivo ya no está en el disco. Vuelve a escanear la biblioteca.' });
    }
    // El tamaño real de ahora (si reemplazaron el archivo después de escanear, el viejo cortaba la reproducción).
    sendRange({ ...item, file: found.file, size: found.size }, req, res);
  }).catch((err) => {
    console.error(`No se pudo leer ${item.file}: ${err.message}`);
    if (!res.headersSent) sendJSON(res, 500, { error: 'Error interno' }); else res.destroy();
  });
}

function sendRange(item, req, res) {
  const size = item.size;
  const range = req.headers.range;
  const headers = { 'Content-Type': item.mime, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
  const big = size > BIG_FILE ? { highWaterMark: 1024 * 1024 } : {};

  if (!range) {
    res.writeHead(200, { ...headers, 'Content-Length': size });
    if (req.method === 'HEAD' || size === 0) return res.end();
    const stream = pipeFile(item.file, res, big, size);
    res.once('close', () => stream.destroy());
    return;
  }

  const parsed = parseRange(range, size);
  if (!parsed) {
    res.writeHead(416, { 'Content-Range': `bytes */${size}` });
    return res.end();
  }
  const { start, end } = parsed;

  res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
  if (req.method === 'HEAD') return res.end();
  const stream = pipeFile(item.file, res, { start, end, ...(end - start > BIG_FILE ? big : {}) }, end - start + 1);
  res.once('close', () => stream.destroy());
}

// ---------- Rutas ----------
// ---------- Puerto público (Cloudflare): solo música ----------
// Lista cerrada de lo que se puede pedir desde internet. Todo lo demás responde 404,
// aunque quien pregunte sea el administrador.
function publicAllowed(req, p) {
  if (iaServ.publicAllowed(p, req.method)) return true; // locutor y asistente (solo música)
  const m = req.method;
  if (p.startsWith('/api/voice/') || p.startsWith('/s/')) return true; // traen su propio secreto
  // Lo nuevo de la música (fila en otro aparato, fijados, playlists inteligentes, fiesta…): ver rutas-musica.js.
  const pm = publicMusicAllowed(req, p);
  if (pm !== null) return pm;
  if (p === '/alexa') return m === 'POST'; // la skill de Alexa (Amazon firma cada pedido)
  // Página para bajar la app (teléfono y Fire TV): pública, para instalarla desde cualquier lado.
  if (p === '/api/ping') return m === 'GET' || m === 'HEAD'; // ¿el servidor se está actualizando?
  if (p === '/apps' || p === '/apps/' || p === '/tv' || p === '/app/android.apk' || p === '/api/app/android') return m === 'GET' || m === 'HEAD';
  if (p === '/api/setup') return m === 'GET'; // crear el primer administrador solo desde casa
  // La lista de perfiles no sale a internet (se entra con usuario y contraseña); la foto sí, pero solo con sesión.
  if (p === '/api/login' || p === '/api/logout') return true;
  if (p === '/api/invitacion') return m === 'GET' || m === 'POST'; // la página de bienvenida de una invitación
  if (p === '/api/bienvenida') return m === 'GET';
  if (p === '/api/llaves/opciones' || p === '/api/llaves/entrar') return m === 'POST'; // entrar con llave de acceso
  if (p === '/api/me/seguridad' || p.startsWith('/api/me/dospasos/') || p === '/api/me/llaves/opciones' || p === '/api/me/llaves' || /^\/api\/me\/llaves\/[\w-]{1,400}$/.test(p)) return true; // dos pasos y llaves
  if (p === '/api/password/forgot') return m === 'POST'; // recuperar la contraseña por correo
  if (p === '/api/password/reset') return m === 'GET' || m === 'POST';
  if (p === '/api/me' || p === '/api/me/alexa' || p === '/api/library' || p === '/api/progress' || p === '/api/remote/events') return true;
  if (p === '/api/requests' || /^\/api\/requests\/[\w-]+$/.test(p)) return true; // pedidos
  if (p === '/api/identify') return m === 'GET'; // buscar en internet para pedir (sin decir qué hay en la biblioteca)
  if (p === '/api/identify/capabilities' || p === '/api/identify/shazam-token') return m === 'GET';
  if (p === '/api/identify/audio') return m === 'POST';
  // Radio en vivo: escuchar sí; agregar o buscar emisoras solo desde casa.
  if (p === '/api/radio' || /^\/radio\/[a-f0-9]{12}$/.test(p) || /^\/api\/radio\/[a-f0-9]{12}\/(logo|now|video)$/.test(p)) return m === 'GET' || m === 'HEAD';
  if (p === '/api/radio/countries' || p === '/api/radio/featured' || p === '/api/radio/find' || /^\/api\/radio\/country\/[A-Za-z]{2}$/.test(p)) return m === 'GET';
  // TV en vivo: la lista y a dónde conectarse. Las apps abren la señal directo del canal (no pasa por
  // este servidor); la versión para la web (/tv/:id) sí es video del servidor: solo en casa/Tailscale.
  if (p === '/api/tv' || /^\/api\/tv\/[a-f0-9]{12}\/(logo|live)$/.test(p)) return m === 'GET';
  // La guía de programación es solo texto (qué pasa en cada canal).
  if (p === '/api/tv/guia' || p === '/api/tv/guia/grilla') return m === 'GET';
  // Lo de cada usuario: su música, sus emisoras y Explorar (que por internet solo trae música).
  // Su propia foto de perfil (cambiarla o quitarla); la de otros, solo el admin y desde casa.
  if (p === '/api/me/avatar') return m === 'PUT' || m === 'POST' || m === 'DELETE';
  if (p === '/api/me/playlists' || /^\/api\/me\/playlists\/[a-f0-9]{12}$/.test(p)) return true; // sus playlists
  if (p === '/api/me/playlists/import' || p === '/api/me/playlists/import/services') return m === 'POST' || m === 'GET'; // importar de otro servicio
  // Podcasts y audiolibros: solo audio, igual que la música.
  if (p === '/api/audiolibros' || /^\/api\/audiolibros\/[a-f0-9]{12}\/portada$/.test(p) || /^\/audiolibro\/[a-f0-9]{12}\/\d{1,4}$/.test(p)) return m === 'GET' || m === 'HEAD';
  if (p === '/api/podcasts/buscar' || /^\/podcast\/[a-f0-9]{12}\/[a-f0-9]{12}$/.test(p) || /^\/api\/podcasts\/[a-f0-9]{12}$/.test(p)) return m === 'GET' || m === 'HEAD';
  if (p === '/api/me/podcasts' || /^\/api\/me\/podcasts\/[a-f0-9]{12}$/.test(p) || p === '/api/me/escuchar') return true;
  if (p === '/api/me/completar') return m === 'POST'; // poner el correo que falta
  if (p === '/api/tele/aprobar') return m === 'POST'; // aprobar el código de una tele desde el celular
  if (p === '/api/me/mensaje') return m === 'GET'; // mensaje del administrador
  if (p === '/api/me/boletin') return m === 'PUT'; // apagar o encender el correo semanal
  if (p === '/api/me/sesiones' || /^\/api\/me\/sesiones\/[a-f0-9]{16}$/.test(p)) return m === 'GET' || m === 'DELETE'; // mis aparatos
  if (p === '/api/reportes') return m === 'GET' || m === 'POST'; // reportar un problema
  if (p === '/api/me/friends' || /^\/api\/me\/friends\/(requests\/[a-f0-9]{12}(\/accept)?|[a-f0-9]{12})$/.test(p)) return true; // amigos
  if (p === '/api/me/music' || p === '/api/me/radio' || p === '/api/me/radio/favorite' || p === '/api/me/radio/played' || p === '/api/explore') return true;
  if (/^\/api\/charts\/[\w-]{1,40}$/.test(p)) return m === 'GET'; // Top 100 (solo nombres y carátulas de internet)
  if (p === '/api/me/avisos' || p === '/api/me/avisos/device' || p === '/api/me/avisos/prueba') return true; // avisos al celular
  if (p === '/api/applog') return m === 'POST'; // registro de fallas de la app (para revisarlo desde ⚙)
  if (p === '/api/me/resumen') return m === 'GET'; // Tu año en TicoVibes (por internet, solo la música)
  if (p === '/api/me/mixes' || p === '/api/me/autoplay') return m === 'GET'; // mezclas «Para ti» y autoplay (solo música)
  // Canciones parecidas por sonido, radio de una canción, camino entre dos y playlists por descripción (solo música).
  if (/^\/api\/sonido\/(parecidas|radio)\/[a-f0-9]{16}$/.test(p) || p === '/api/sonido/camino') return m === 'GET';
  if (p === '/api/me/playlist-ia') return m === 'POST';
  if (p === '/api/jam' || /^\/api\/jam\/\d{4}(\/(join|leave|state|add|note))?$/.test(p)) return true; // Escuchar juntos
  // Mis aparatos, grupos de varios cuartos y la hora del server (solo música).
  if (p === '/api/hora' || p === '/api/aparatos' || p === '/api/aparatos/estado' || p === '/api/aparatos/pasar' || /^\/api\/aparatos\/[A-Za-z0-9_-]{6,40}\/(orden|retraso)$/.test(p)) return true;
  if (p === '/api/grupos' || /^\/api\/grupos\/[a-f0-9]{10}(\/orden)?$/.test(p)) return true;
  // Adivina la canción (solo música) y Last.fm / ListenBrainz de cada persona.
  if (p === '/api/adivina' || /^\/api\/adivina\/\d{4}(\/(unirse|empezar|responder|siguiente|salir|fragmento\/\d{1,2}))?$/.test(p)) return true;
  if (p === '/api/me/scrobble' || /^\/api\/me\/scrobble\/(lastfm|listenbrainz|lastfm\/conectar|lastfm\/listo)$/.test(p)) return true;
  const played = /^\/api\/played\/([a-f0-9]{16})$/.exec(p);
  if (played) { const it = library.items.get(played[1]); return !!it && it.kind === 'audio'; }
  // Traducción y pronunciación de la letra; calificar una canción (para las playlists inteligentes).
  const lt = /^\/api\/(?:lyrics\/([a-f0-9]{16})\/(?:traduccion|pronunciacion)|me\/ratings\/([a-f0-9]{16}))$/.exec(p);
  if (lt) { const it = library.items.get(lt[1] || lt[2]); return !!it && it.kind === 'audio' && (lt[1] ? m === 'GET' : m === 'PUT'); }
  const id = /^\/(?:stream|art|api\/info|api\/progress|api\/lyrics)\/([a-f0-9]{16})$/.exec(p);
  if (id) {
    const item = library.items.get(id[1]);
    return !!item && item.kind === 'audio';
  }
  if (/^\/api\/users\/[a-f0-9]{12}\/avatar$/.test(p)) return m === 'GET'; // foto propia o de un amigo (con sesión)
  // Karaoke de una canción: ver si está, pedir que se separe y tocar la música y la voz por separado.
  const kar = /^\/(?:api\/karaoke\/([a-f0-9]{16})|karaoke\/([a-f0-9]{16})\/(?:instrumental|voz)\.m4a)$/.exec(p);
  if (kar) {
    const item = library.items.get(kar[1] || kar[2]);
    return !!item && item.kind === 'audio' && (kar[1] ? (m === 'GET' || m === 'POST') : (m === 'GET' || m === 'HEAD'));
  }
  if (p.startsWith('/api/') || p.startsWith('/hls/') || p.startsWith('/stream/') || p.startsWith('/art/') || p.startsWith('/radio/') || p.startsWith('/karaoke/')) return false;
  if (p.startsWith('/download/') || p.startsWith('/app/') || p.startsWith('/trickplay/') || p.startsWith('/trailer/') || p.startsWith('/tv/') || p.startsWith('/escena/')) return false; // video: solo en casa/Tailscale
  return m === 'GET'; // la página web y sus archivos
}

let rutasMusica = null;
function musicRoutes() {
  if (!rutasMusica) rutasMusica = createRutasMusica({ library, personal, escuchas, musica, escuchar, lyrics, traducciones, fiestas, amigos,
    sendJSON, readBody, readRaw, deviceName, streamFile, config });
  return rutasMusica;
}

// Pedidos que llegan muy seguido mientras alguien ve o escucha algo (guardar el avance, sincronizar una sala,
// el control remoto): no cambian lo que se ve de la biblioteca, así que no botan las respuestas guardadas.
const TELEMETRY = /^\/api\/(?:progress\/|ping$|remote\/|jam\/|juntos\/|fiesta\/|maintenance$)/;
async function handle(req, res, { publicMode = false } = {}) {
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch { return sendJSON(res, 400, { error: 'Dirección mal escrita' }); }
  const p = url.pathname;
  if (!req.res) req.res = res; // readBody contesta solo si el cuerpo viene mal (demasiado grande o a medias)
  if (req.method !== 'GET' && req.method !== 'HEAD' && !TELEMETRY.test(p)) {
    // Lo guardado (biblioteca, Explorar) se vuelve a armar después de cualquier cambio: al empezar y al terminar.
    noteChange();
    res.once('close', noteChange);
  }
  if (publicMode && !publicAllowed(req, p)) return sendJSON(res, 404, { error: 'No disponible desde internet', publicMode: true });
  if (!config.radio && (p.startsWith('/api/radio') || p.startsWith('/radio/') || p.startsWith('/api/me/radio'))) {
    return sendJSON(res, 404, { error: 'La radio está apagada en este servidor' });
  }
  if (!config.tv && (p.startsWith('/api/tv') || p.startsWith('/tv/'))) {
    return sendJSON(res, 404, { error: 'La TV en vivo está apagada en este servidor' });
  }
  // La skill de Alexa vive aquí (antes en Alexa-hosted). Amazon firma cada pedido.
  if (p === '/alexa' && req.method === 'POST') return alexaEndpoint(req, res);
  // La voz usa su propio token y los enlaces firmados no llevan contraseña.
  if (await voice.route(req, res, url, { publicMode })) return;
  trackActivity(p, res);
  // Invitados de la fiesta (sin cuenta): su página y lo poquito que pueden hacer, con la llave del QR.
  if (await musicRoutes().guest(req, res, url)) return;
  if (await handlePublic(req, res, url, publicMode)) return;
  const user = currentUser(req, url, publicMode);
  if (!user) return sendJSON(res, 401, { error: 'Entra con tu correo y tu PIN', needsLogin: true, needsSetup: users.needsSetup });
  // Permisos por biblioteca (src/permisos.js): null = ve todas.
  const libsOk = permisos.allowedLibs(user);
  if (publicMode && p === '/api/library' && (req.method === 'GET' || req.method === 'HEAD')) {
    // Desde internet solo se ve la música (y solo la de sus bibliotecas).
    const heavy = libraryMemo.get(`pub|${user.id}`, libSig(libsOk), () => {
      const all = libraryBase();
      return heavyPart({ scannedAt: all.scannedAt, items: all.items.filter((i) => i.kind === 'audio' && permisos.canSeeItem(i, libsOk)), shows: [] });
    });
    return sendLibrary(req, res, heavy, {
      ffmpeg: ffmpegAvailable, publicMode: true, onlineStatus: online.status, tagStatus: meta.status,
      libraryCount: library.libraries.length, me: { ...users.public(user), isAdmin: false, needsEmail: users.private(user).needsEmail, needsPin: users.private(user).needsPin } }, catalogScope(user, libsOk, null, true));
  }
  if (publicMode && p === '/api/progress' && req.method === 'GET') {
    const mine = meta.progressFor(user.id);
    return sendJSON(res, 200, Object.fromEntries(Object.entries(mine).filter(([id]) => {
      const it = library.items.get(id);
      return it && it.kind === 'audio';
    })));
  }
  if (needsAdmin(p, req.method) && !user.admin) return sendJSON(res, 403, { error: 'Solo el administrador puede hacer esto' });
  // Bibliotecas que no le tocan: no existen para esa persona (igual que el perfil infantil).
  if (libsOk) {
    const lm = /^\/(?:stream|hls|download|art|trailer|trickplay|api\/info|api\/subs|api\/download|api\/trickplay|api\/me\/ratings|api\/lyrics|api\/karaoke|karaoke|api\/played|api\/progress|api\/reportes)\/([a-f0-9]{16})(?:\/|$)/.exec(p);
    if (lm) {
      const it = library.items.get(lm[1]);
      const ok = it ? permisos.canSeeItem(it, libsOk) : permisos.canSeeShow(library.shows.get(lm[1]), libsOk);
      if (!ok) return sendJSON(res, 404, { error: 'No existe' });
    }
    const bm = /^\/(?:api\/audiolibros|audiolibro)\/([a-f0-9]{12})(?:\/|$)/.exec(p);
    if (bm) { const b = escuchar.books.get(bm[1]); if (b && !libsOk.has(b.libraryId)) return sendJSON(res, 404, { error: 'No existe' }); }
  }
  if (await musicRoutes().handle(req, res, url, user)) return;
  // Perfil infantil: lo que no le toca no existe (ni la portada, ni el video, ni la descarga).
  const kidAge = ninos.kidAge(user);
  if (kidAge) {
    const km = /^\/(?:stream|hls|download|art|trailer|trickplay|api\/info|api\/subs|api\/download|api\/trickplay|api\/me\/ratings)\/([a-f0-9]{16})(?:\/|$)/.exec(p);
    if (km) {
      const it = library.items.get(km[1]);
      const ok = it ? ninos.allowedItem(it, (id) => library.get(id), kidAge) : ninos.allowedTitle(library.shows.get(km[1]), kidAge);
      if (!ok) return sendJSON(res, 404, { error: 'No existe' });
    }
    // La TV en vivo no trae clasificación por edad: los perfiles infantiles no la ven.
    if (p === '/api/tv' && req.method === 'GET') return sendJSON(res, 200, { channels: [] });
    if (p.startsWith('/api/tv/') || p.startsWith('/tv/')) return sendJSON(res, 404, { error: 'No existe' });
    // Grabar TV tampoco (es TV en vivo).
    if (p.startsWith('/api/grabaciones')) return sendJSON(res, 404, { error: 'No existe' });
  }

  // ----- Reproducciones: quién ve qué, límites por persona y «Detener» del administrador -----
  const remote = isRemote(req, publicMode);
  const sm = /^\/(stream|hls)\/([a-f0-9]{16})(?:\/(\w+)\/)?/.exec(p);
  if (sm && library.items.get(sm[2])) {
    const it = library.items.get(sm[2]);
    const cap = it.kind === 'video' ? control.capFor(user.id, remote) : '';
    const isHls = sm[1] === 'hls';
    const askedQ = isHls ? (QUALITIES[sm[3]] ? sm[3] : '1080') : (QUALITIES[url.searchParams.get('q')] ? url.searchParams.get('q') : 'original');
    const liviana = !isHls && url.searchParams.get('v') === 'liviana';
    if (cap && !isHls && (liviana ? cap !== '1080' && cap !== '2160' : askedQ === 'original' && control.overCap(it, cap))) {
      return sendJSON(res, 403, { error: `Fuera de casa tu calidad máxima es ${cap}p. Elige esa calidad para ver este video.`, calidadMaxima: cap });
    }
    const quality = liviana ? '1080' : capQuality(askedQ, cap && askedQ !== 'original' ? cap : '');
    if (!isHls && quality !== askedQ) url.searchParams.set('q', quality);
    req.tvQuality = quality;
    const voz = it.kind === 'video' && url.searchParams.get('voz') === '1';
    const converts = isHls || quality !== 'original' || (it.needsTranscode && !url.searchParams.get('direct')) || Number(url.searchParams.get('a')) > 0 || voz;
    const reason = !converts || liviana ? '' : quality !== 'original' ? `calidad ${quality}p${quality !== askedQ ? ' (tope fuera de casa)' : ''}`
      : Number(url.searchParams.get('a')) > 0 ? 'otro idioma de audio' : voz ? 'realce de diálogos' : 'el formato no se reproduce directo';
    const sess = users.sessions.get(tokenOf(req, url) || '') || {};
    const ok = control.touch({ user, item: it, title: itemLabel(it), mode: liviana ? 'versión liviana' : converts ? 'convertido' : 'directo',
      quality, reason, remote, device: sess.device || deviceName(req), res });
    if (ok.error) return sendJSON(res, ok.status, { error: ok.error, detenido: ok.status === 403 });
  }

  // ----- Inteligencia artificial (src/ia-rutas.js) -----
  if (await iaServ.rutas(req, res, url, user, { publicMode, kidAge })) return;

  // ----- Mi usuario -----
  const meInfo = () => ({ ...users.private(user), calidadMaxima: control.capFor(user.id, remote) || null, boletin: !boletin.isOff(user.id) });
  if (p === '/api/me' && req.method === 'GET') return sendJSON(res, 200, meInfo());
  // Mensaje del administrador (por ejemplo al detener una reproducción): se entrega una vez.
  if (p === '/api/me/mensaje' && req.method === 'GET') return sendJSON(res, 200, control.takeMessage(user.id) || {});
  if (p === '/api/me/boletin' && req.method === 'PUT') {
    const body = await readBody(req).catch(() => ({}));
    boletin.setOff(user.id, body.on === false);
    return sendJSON(res, 200, { boletin: !boletin.isOff(user.id) });
  }
  // Mis aparatos: dónde tengo la sesión abierta, y cerrarla a distancia.
  // Aprobar desde el celular el código que muestra una tele: la tele queda con la sesión de esta persona.
  if (p === '/api/tele/aprobar' && req.method === 'POST') {
    const body = await readBody(req).catch(() => ({}));
    const r = tvCodes.approve(body.code, user, (id, device) => users.startSession(id, device));
    if (r.error) return sendJSON(res, 404, { error: r.error });
    control.note('tele aprobada', { userId: user.id, who: user.name, ip: clientKey(req, publicMode), detail: r.device });
    return sendJSON(res, 200, r);
  }
  if (p === '/api/me/sesiones' && req.method === 'GET') return sendJSON(res, 200, { sessions: users.sessionsOf(user.id, tokenOf(req, url)) });
  let sx = /^\/api\/me\/sesiones\/([a-f0-9]{16})$/.exec(p);
  if (sx && req.method === 'DELETE') {
    const gone = users.revokeSession(sx[1], user.id);
    if (gone) control.note('sesión cerrada', { userId: user.id, who: user.name, detail: gone.device || '' });
    return sendJSON(res, gone ? 200 : 404, gone ? { ok: true } : { error: 'Esa sesión ya no existe' });
  }
  // ----- Seguridad de mi cuenta: verificación en dos pasos y llaves de acceso -----
  if (p === '/api/me/seguridad' && req.method === 'GET') return sendJSON(res, 200, { ...dosPasos.info(user), hasPin: !!user.hash, host: hostOf(req) });
  const needPin = async (body) => {
    if (isLocked(profileKey(user.id))) { sendJSON(res, 429, { error: 'Demasiados intentos. Espera unos minutos.' }); return false; }
    if (user.hash && !users.checkPin(user, String(body.pin ?? ''))) {
      noteLoginFail(profileKey(user.id), PROFILE_MAX_FAILS);
      sendJSON(res, 403, { error: 'El PIN no es correcto' });
      return false;
    }
    return true;
  };
  if (p.startsWith('/api/me/dospasos/') && req.method === 'POST') {
    const body = await readBody(req).catch(() => ({}));
    const action = p.slice('/api/me/dospasos/'.length);
    try {
      if (action === 'empezar') { if (!(await needPin(body))) return; return sendJSON(res, 200, dosPasos.begin(user)); }
      if (action === 'activar') {
        const codes = dosPasos.activate(user, body.code);
        control.note('dos pasos encendidos', { userId: user.id, who: user.name });
        return sendJSON(res, 200, { ok: true, codes });
      }
      if (action === 'apagar') {
        if (!(await needPin(body))) return;
        dosPasos.disable(user);
        control.note('dos pasos apagados', { userId: user.id, who: user.name });
        return sendJSON(res, 200, dosPasos.info(users.get(user.id)));
      }
      if (action === 'respaldo') {
        if (!(await needPin(body))) return;
        if (!dosPasos.enabled(user)) return sendJSON(res, 400, { error: 'Primero enciende la verificación en dos pasos' });
        return sendJSON(res, 200, { codes: dosPasos.newBackup(user) });
      }
    } catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
    return sendJSON(res, 404, { error: 'No encontrado' });
  }
  if (p === '/api/me/llaves/opciones' && req.method === 'POST') {
    const body = await readBody(req).catch(() => ({}));
    if (!(await needPin(body))) return;
    return sendJSON(res, 200, dosPasos.registerOptions(users.get(user.id), hostOf(req)));
  }
  if (p === '/api/me/llaves' && req.method === 'POST') {
    try {
      const key = dosPasos.register(user, await readBody(req));
      control.note('llave de acceso nueva', { userId: user.id, who: user.name, detail: key.name });
      return sendJSON(res, 201, dosPasos.info(users.get(user.id)));
    } catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
  }
  sx = /^\/api\/me\/llaves\/([\w-]{1,400})$/.exec(p);
  if (sx && req.method === 'DELETE') {
    if (!dosPasos.removeKey(user, sx[1])) return sendJSON(res, 404, { error: 'Esa llave ya no está' });
    control.note('llave de acceso borrada', { userId: user.id, who: user.name });
    return sendJSON(res, 200, dosPasos.info(users.get(user.id)));
  }
  // Reportar un problema con un título (subtítulos, audio, información…): le llega al administrador.
  if (p === '/api/reportes' && req.method === 'GET') return sendJSON(res, 200, { reports: control.reportList({ userId: user.id }), kinds: REPORT_KINDS });
  if (p === '/api/reportes' && req.method === 'POST') {
    const body = await readBody(req).catch(() => ({}));
    const it = library.items.get(String(body.itemId || '')) || library.shows.get(String(body.itemId || ''));
    if (!it) return sendJSON(res, 404, { error: 'Ese título ya no está en la biblioteca' });
    try {
      const title = it.file ? itemLabel(it) : (it.name || it.title || '');
      const r = control.addReport({ user, item: it, kind: String(body.kind || ''), note: body.note, title });
      for (const a of users.list().filter((u) => u.admin && u.id !== user.id)) {
        avisos.notify(a.id, { kind: 'reporte', title: 'Reporte de un problema', body: `${user.name}: ${REPORT_KINDS[r.kind]} en ${title}` }, { force: true });
      }
      return sendJSON(res, 201, r);
    } catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
  }
  // ----- Panel del administrador -----
  if (p === '/api/admin/ahora' && req.method === 'GET') {
    const name = (id) => (users.get(id) || {}).name || 'Alguien';
    return sendJSON(res, 200, { now: control.active().map((s) => ({ ...s, user: name(s.userId), limits: control.limitsOf(s.userId) })),
      converting: activity.transcoding + hls.jobs.size, encoder: caps.encoderLabel || '' });
  }
  if (p === '/api/admin/ahora/detener' && req.method === 'POST') {
    const body = await readBody(req).catch(() => ({}));
    const s = control.stop(String(body.key || ''), body.message);
    if (!s) return sendJSON(res, 404, { error: 'Esa reproducción ya terminó' });
    const text = String(body.message || '').trim().slice(0, 200);
    avisos.notify(s.userId, { kind: 'admin', title: 'TicoVibes', body: text || `El administrador detuvo «${s.title}».` }, { force: true });
    control.note('reproducción detenida', { userId: user.id, who: user.name, detail: `${(users.get(s.userId) || {}).name || ''}: ${s.title}` });
    return sendJSON(res, 200, { ok: true });
  }
  if (p === '/api/admin/historial' && req.method === 'GET') {
    const rep = control.historyReport();
    const name = (id) => (users.get(id) || {}).name || 'Usuario borrado';
    return sendJSON(res, 200, { ...rep, recent: rep.recent.map((h) => ({ ...h, user: name(h.u) })), users: rep.users.map((u) => ({ ...u, user: name(u.userId) })) });
  }
  if (p === '/api/admin/bitacora' && req.method === 'GET') return sendJSON(res, 200, { log: control.logList() });
  if (p === '/api/admin/limites' && req.method === 'GET') {
    return sendJSON(res, 200, { users: users.list().map((u) => ({ id: u.id, name: u.name, ...control.limitsOf(u.id) })) });
  }
  sx = /^\/api\/admin\/limites\/([a-f0-9]{12})$/.exec(p);
  if (sx && req.method === 'PUT') {
    const target = users.get(sx[1]);
    if (!target) return sendJSON(res, 404, { error: 'No existe ese usuario' });
    try {
      const l = control.setLimits(target.id, await readBody(req));
      control.note('límites', { userId: user.id, who: user.name, detail: `${target.name}: ${l.videos || 'sin límite de'} videos, fuera de casa ${l.remoteQ ? `${l.remoteQ}p` : 'sin tope'}` });
      return sendJSON(res, 200, l);
    } catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
  }
  if (p === '/api/admin/sesiones' && req.method === 'GET') {
    return sendJSON(res, 200, { users: users.list().map((u) => ({ id: u.id, name: u.name, sessions: users.sessionsOf(u.id, tokenOf(req, url)) })) });
  }
  sx = /^\/api\/admin\/sesiones\/([a-f0-9]{16})$/.exec(p);
  if (sx && req.method === 'DELETE') {
    const gone = users.revokeSession(sx[1]);
    if (gone) control.note('sesión cerrada', { userId: user.id, who: user.name, detail: `${(users.get(gone.userId) || {}).name || ''}: ${gone.device || ''}` });
    return sendJSON(res, gone ? 200 : 404, gone ? { ok: true } : { error: 'Esa sesión ya no existe' });
  }
  if (p === '/api/admin/reportes' && req.method === 'GET') {
    const name = (id) => (users.get(id) || {}).name || 'Usuario borrado';
    return sendJSON(res, 200, { reports: control.reportList().map((r) => ({ ...r, user: name(r.userId) })), kinds: REPORT_KINDS });
  }
  sx = /^\/api\/admin\/reportes\/([a-f0-9]{12})$/.exec(p);
  if (sx && req.method === 'PUT') {
    try {
      const body = await readBody(req);
      const r = control.setReport(sx[1], body);
      if (!r) return sendJSON(res, 404, { error: 'Ese reporte ya no existe' });
      if (body.status === 'resuelto' && r.userId !== user.id) {
        avisos.notify(r.userId, { kind: 'reporte', title: 'Problema resuelto', body: `${r.title}: ${r.answer || 'ya quedó arreglado. ¡Gracias por avisar!'}` }, { force: true });
      }
      return sendJSON(res, 200, r);
    } catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
  }
  if (sx && req.method === 'DELETE') return sendJSON(res, control.removeReport(sx[1]) ? 200 : 404, { ok: true });
  if (p === '/api/admin/boletin' && req.method === 'GET') {
    return sendJSON(res, 200, { ...boletin.status(users.list()), preview: boletin.news(library) });
  }
  if (p === '/api/admin/boletin' && req.method === 'PUT') {
    boletin.saveSettings(await readBody(req).catch(() => ({})));
    return sendJSON(res, 200, boletin.status(users.list()));
  }
  if (p === '/api/admin/boletin/prueba' && req.method === 'POST') {
    if (!user.email) return sendJSON(res, 400, { error: 'Primero pon tu correo en tu perfil' });
    try { return sendJSON(res, 200, { ...(await boletin.send({ library, users: users.list(), url: resetBase(), only: user, force: true })), to: user.email }); }
    catch (err) { return sendJSON(res, err.status || 502, { error: err.message }); }
  }
  // ----- Invitaciones por enlace -----
  if (p === '/api/admin/invitaciones' && req.method === 'GET') {
    return sendJSON(res, 200, { invitaciones: invitaciones.list().map((i) => invitaciones.public(i)).reverse(), mailReady: mail.configured, themes: THEMES });
  }
  if (p === '/api/admin/invitaciones' && req.method === 'POST') {
    const body = await readBody(req).catch(() => ({}));
    try {
      const inv = invitaciones.create({ days: body.days, uses: body.uses, kids: body.kids, theme: body.theme, note: body.note, by: user.name,
        kidAges: ninos.KID_AGES, themes: THEMES });
      const link = `${resetBase()}/#/invitacion/${inv.token}`;
      let sent = null;
      const to = String(body.email || '').trim().toLowerCase();
      if (to) {
        if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(to)) sent = { error: 'Ese correo no parece válido; copia el enlace y mándalo tú.' };
        else if (!mail.configured) sent = { error: 'Falta configurar el correo (Resend). Copia el enlace y mándalo tú.' };
        else {
          try {
            await mail.send({ to, subject: `${user.name} te invita a TicoVibes`,
              text: `¡Hola!\n\n${user.name} te invitó a TicoVibes, el cine y la música de la familia.\n\nPara hacer tu cuenta abre este enlace:\n${link}\n\n` +
                `El enlace vence el ${new Date(inv.expires).toLocaleDateString('es-CR')}.\n\nTicoVibes`,
              html: `<p>¡Hola!</p><p>${escapeHtml(user.name)} te invitó a TicoVibes, el cine y la música de la familia.</p>` +
                `<p><a href="${escapeHtml(link)}" style="display:inline-block;padding:12px 20px;background:#ce1126;color:#fff;text-decoration:none;border-radius:6px">Hacer mi cuenta</a></p>` +
                `<p>O copia este enlace: ${escapeHtml(link)}</p><p>El enlace vence el ${new Date(inv.expires).toLocaleDateString('es-CR')}.</p>` });
            invitaciones.markSent(inv.id, to);
            sent = { ok: true, to };
          } catch (err) { sent = { error: `No se pudo mandar el correo: ${err.message}` }; }
        }
      }
      control.note('invitación creada', { userId: user.id, who: user.name, detail: `${inv.note || 'sin nota'} · vence ${new Date(inv.expires).toLocaleDateString('es-CR')}` });
      return sendJSON(res, 201, { ...inv, link, sent });
    } catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
  }
  sx = /^\/api\/admin\/invitaciones\/([a-f0-9]{12})(\/anular)?$/.exec(p);
  if (sx && sx[2] && req.method === 'POST') return sendJSON(res, invitaciones.revoke(sx[1]) ? 200 : 404, { ok: true });
  if (sx && !sx[2] && req.method === 'DELETE') return sendJSON(res, invitaciones.remove(sx[1]) ? 200 : 404, { ok: true });

  // ----- Duplicados (solo informa; nunca borra) -----
  if (p === '/api/admin/duplicados' && req.method === 'GET') {
    return sendJSON(res, 200, findDuplicates(library, { fingerprintOf: (it) => {
      const r = audioAnalysis.result(it);
      return r && r.acoustid && r.acoustid.recordingId && ['ok', 'envivo', 'otra'].includes(r.acoustid.status) ? r.acoustid.recordingId : null;
    } }));
  }

  // ----- Señales para la casa inteligente -----
  if (p === '/api/admin/casa' && req.method === 'GET') {
    return sendJSON(res, 200, { hooks: casa.publicHooks(), users: users.list().map((u) => ({ id: u.id, name: u.name })) });
  }
  if (p === '/api/admin/casa' && req.method === 'POST') {
    try {
      const h = casa.add(await readBody(req));
      control.note('señal para la casa', { userId: user.id, who: user.name, detail: `nueva: ${h.name}` });
      return sendJSON(res, 201, h);
    } catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
  }
  sx = /^\/api\/admin\/casa\/([a-f0-9]{12})(\/prueba)?$/.exec(p);
  if (sx && sx[2] && req.method === 'POST') {
    const r = await casa.test(sx[1], user);
    return r ? sendJSON(res, 200, r) : sendJSON(res, 404, { error: 'Esa señal ya no existe' });
  }
  if (sx && !sx[2] && req.method === 'PUT') {
    try {
      const h = casa.update(sx[1], await readBody(req));
      return h ? sendJSON(res, 200, h) : sendJSON(res, 404, { error: 'Esa señal ya no existe' });
    } catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
  }
  if (sx && !sx[2] && req.method === 'DELETE') return sendJSON(res, casa.remove(sx[1]) ? 200 : 404, { ok: true });

  // ----- Sugerencias de limpieza y «Se va pronto» (nunca borra) -----
  if (p === '/api/admin/limpieza' && req.method === 'GET') return sendJSON(res, 200, limpieza.report(library, limpiezaCtx()));
  if (p === '/api/admin/limpieza' && req.method === 'PUT') {
    try { limpieza.saveRules(await readBody(req)); return sendJSON(res, 200, limpieza.report(library, limpiezaCtx())); }
    catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
  }
  if (p === '/api/admin/limpieza/marcar' && req.method === 'POST') {
    const body = await readBody(req).catch(() => ({}));
    const n = limpieza.mark(Array.isArray(body.ids) ? body.ids.slice(0, 500) : [], library, limpiezaCtx(), user.name);
    if (n) control.note('se va pronto', { userId: user.id, who: user.name, detail: `${n} título(s) marcados` });
    return sendJSON(res, 200, { ...limpieza.report(library, limpiezaCtx()), count: n });
  }
  if (p === '/api/admin/limpieza/quitar' && req.method === 'POST') {
    const body = await readBody(req).catch(() => ({}));
    const id = String(body.id || '');
    const t = library.items.get(id) || library.shows.get(id);
    limpieza.unmark(id, { keep: !!body.keep, title: t ? (t.name || t.title || '') : '' });
    return sendJSON(res, 200, limpieza.report(library, limpiezaCtx()));
  }
  sx = /^\/api\/admin\/limpieza\/guardadas\/([a-f0-9]{12,16})$/.exec(p);
  if (sx && req.method === 'DELETE') { limpieza.unkeep(sx[1]); return sendJSON(res, 200, limpieza.report(library, limpiezaCtx())); }

  // ----- Revisión nocturna de archivos dañados -----
  if (p === '/api/admin/revision' && req.method === 'GET') return sendJSON(res, 200, revision.report(library));
  if (p === '/api/admin/revision' && req.method === 'PUT') {
    try { revision.saveSettings(await readBody(req)); return sendJSON(res, 200, revision.report(library)); }
    catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
  }
  if (p === '/api/admin/revision/ahora' && req.method === 'POST') {
    if (!ffmpegAvailable) return sendJSON(res, 415, { error: 'Esto necesita ffmpeg instalado en el servidor' });
    if (!revision.status.running) revision.run(library, { force: true }).catch((err) => console.error('[revisión]', err.message));
    return sendJSON(res, 202, revision.report(library));
  }
  sx = /^\/api\/admin\/revision\/([a-f0-9]{16})\/otra-vez$/.exec(p);
  if (sx && req.method === 'POST') { revision.forget(sx[1]); return sendJSON(res, 200, revision.report(library)); }

  // ----- Permisos por biblioteca -----
  if (p === '/api/admin/permisos' && req.method === 'GET') {
    return sendJSON(res, 200, { libraries: libStore.get('list').map((l) => ({ id: l.id, name: l.name, type: l.type, typeLabel: TYPE_LABELS[l.type] || l.type })),
      users: users.list().map((u) => ({ id: u.id, name: u.name, isAdmin: !!u.admin, kids: u.kids || 0, libs: Array.isArray(u.libs) ? u.libs : null })) });
  }
  sx = /^\/api\/admin\/permisos\/([a-f0-9]{12})$/.exec(p);
  if (sx && req.method === 'PUT') {
    const target = users.get(sx[1]);
    if (!target) return sendJSON(res, 404, { error: 'No existe ese usuario' });
    if (target.admin) return sendJSON(res, 400, { error: 'El administrador siempre ve todas las bibliotecas' });
    try {
      const body = await readBody(req);
      const libs = permisos.cleanLibs(body.libs, libStore.get('list'));
      const u = users.update(target.id, { libs });
      const names = libs ? libStore.get('list').filter((l) => libs.includes(l.id)).map((l) => l.name).join(', ') || 'ninguna' : 'todas';
      control.note('permisos', { userId: user.id, who: user.name, detail: `${target.name}: ${names}` });
      return sendJSON(res, 200, { id: u.id, libs: Array.isArray(u.libs) ? u.libs : null });
    } catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
  }
  // Quitarle a alguien la verificación en dos pasos y sus llaves (por ejemplo, si perdió el celular).
  sx = /^\/api\/admin\/users\/([a-f0-9]{12})\/seguridad$/.exec(p);
  if (sx && req.method === 'DELETE') {
    const target = users.get(sx[1]);
    if (!target) return sendJSON(res, 404, { error: 'No existe ese usuario' });
    dosPasos.disable(target);
    dosPasos.save(users.get(target.id), { passkeys: undefined });
    control.note('dos pasos quitados', { userId: user.id, who: user.name, detail: target.name });
    return sendJSON(res, 200, users.private(users.get(target.id)));
  }
  if (p === '/api/me/alexa') {
    if (req.method === 'POST') return sendJSON(res, 200, { code: newAlexaCode(user.id), expiresIn: 600, linked: alexaLinksOf(user.id).length });
    if (req.method === 'DELETE') { for (const k of alexaLinksOf(user.id)) alexaLinks.delete(k); return sendJSON(res, 200, { linked: 0 }); }
    if (req.method === 'GET') return sendJSON(res, 200, { linked: alexaLinksOf(user.id).length, enabled: !!config.voiceToken });
  }
  // Completar la cuenta (la ventana que sale al entrar): poner el correo que falta y, si no tiene, un PIN.
  // Solo sirve mientras falte algo: para cambiar un correo o un PIN que ya existen se usa PUT /api/me.
  if (p === '/api/me/completar' && req.method === 'POST') {
    const body = await readBody(req).catch(() => ({}));
    const info = users.private(user);
    if (!info.needsEmail && !info.needsPin) return sendJSON(res, 200, info);
    const changes = {};
    if (info.needsEmail) {
      const v = users.validateEmail(body.email, user.id);
      if (v.error || !v.email) return sendJSON(res, 400, { error: v.error || 'Escribe tu correo electrónico' });
      changes.email = v.email;
    }
    if (info.needsPin) {
      // Por internet no se entra sin PIN, así que esto solo pasa en casa o por Tailscale.
      if (publicMode) return sendJSON(res, 403, { error: 'Para ponerle PIN a tu perfil, entra desde la casa o por Tailscale' });
      const pin = String(body.pin ?? '');
      if (!/^\d+$/.test(pin)) return sendJSON(res, 400, { error: 'Escribe un PIN (solo números)' });
      changes.password = pin;
      changes.keepToken = tokenOf(req, url);
    }
    try { return sendJSON(res, 200, users.private(users.update(user.id, changes))); }
    catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
  }
  if (p === '/api/me' && req.method === 'PUT') {
    const body = await readBody(req);
    const changes = {};
    if (body.theme != null) changes.theme = body.theme;
    if (body.video && typeof body.video === 'object') changes.video = body.video;
    // El correo sirve para recuperar la contraseña: cambiarlo pide lo mismo que cambiar el PIN.
    const emailChanged = body.email !== undefined &&
      (users.validateEmail(body.email, user.id).email ?? String(body.email)) !== (user.email || '');
    if (emailChanged) {
      if (publicMode && !user.hash) {
        return sendJSON(res, 403, { error: 'Para poner tu correo, entra desde la casa o por Tailscale' });
      }
      if (user.hash && body.pin === undefined && body.password === undefined &&
          !users.checkCredentials(user.name, body.currentPin ?? body.currentPassword ?? '')) {
        return sendJSON(res, 403, { error: 'Para cambiar el correo escribe tu contraseña actual' });
      }
      changes.email = body.email;
    }
    if (body.pin !== undefined || body.password !== undefined) {
      // Un perfil sin PIN no puede ponerse uno desde internet: así nadie de afuera deja a su dueño sin entrar.
      if (publicMode && !user.hash) {
        return sendJSON(res, 403, { error: 'Para ponerle PIN a tu perfil, entra desde la casa o por Tailscale' });
      }
      // Cambiar el propio PIN pide el actual (si tiene).
      if (user.hash && !users.checkCredentials(user.name, body.currentPin ?? body.currentPassword ?? '')) {
        return sendJSON(res, 403, { error: 'El PIN actual no es correcto' });
      }
      changes.password = body.pin ?? body.password;
      changes.keepToken = tokenOf(req, url);
    }
    try { return sendJSON(res, 200, users.private(users.update(user.id, changes))); }
    catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
  }

  // ----- Amigos -----
  // Cada quien solo ve lo de sus amigos. Se agrega por correo; la otra persona acepta o rechaza.
  if (p === '/api/me/friends' && req.method === 'GET') return sendJSON(res, 200, friendsOf(user));
  if (p === '/api/me/friends' && req.method === 'POST') {
    const body = await readBody(req).catch(() => ({}));
    const v = users.validateEmail(body.email, user.id);
    const email = String(body.email || '').trim().toLowerCase();
    if (!email || (v.error && !users.findByEmail(email))) return sendJSON(res, 400, { error: v.error || 'Escribe el correo de tu amigo' });
    if (email === user.email) return sendJSON(res, 400, { error: 'Ese es tu propio correo' });
    if (!noteForgot(`amigo:${user.id}`, 20, 3600000)) return sendJSON(res, 429, { error: 'Demasiadas solicitudes. Espera un rato.' });
    const other = users.findByEmail(email);
    let result = 'enviada';
    // Si el correo no es de nadie se responde igual: así no se puede averiguar quién usa TicoVibes.
    if (other && other.id !== user.id) {
      try { result = amigos.request(user.id, other.id, email); } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
      if (result === 'enviada' && mail.configured) {
        mail.send({
          to: other.email,
          subject: `${user.name} quiere ser tu amigo en TicoVibes`,
          text: `Hola, ${other.name}:\n\n${user.name} te mandó una solicitud de amistad en TicoVibes. Si la aceptas, cada uno podrá ver ` +
            'las playlists compartidas, lo que escucha y lo que ve el otro.\n\nPara responder, abre TicoVibes y ve a Perfil → Amigos.\n\nTicoVibes',
        }).catch((err) => console.error('[correo]', err.message));
      }
    }
    return sendJSON(res, 200, { ...friendsOf(user), result: result === 'amigos' ? 'amigos' : 'enviada',
      message: result === 'amigos' ? 'Ya son amigos.' : 'Si ese correo es de alguien en TicoVibes, le llegó tu solicitud.' });
  }
  let fm = /^\/api\/me\/friends\/requests\/([a-f0-9]{12})(\/accept)?$/.exec(p);
  if (fm && req.method === 'POST' && fm[2]) {
    try { amigos.accept(user.id, fm[1]); return sendJSON(res, 200, friendsOf(user)); } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
  }
  if (fm && req.method === 'DELETE' && !fm[2]) {
    try { amigos.dropRequest(user.id, fm[1]); return sendJSON(res, 200, friendsOf(user)); } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
  }
  fm = /^\/api\/me\/friends\/([a-f0-9]{12})$/.exec(p);
  if (fm && req.method === 'DELETE') {
    try { amigos.unfriend(user.id, fm[1]); return sendJSON(res, 200, friendsOf(user)); } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
  }

  // ----- Administración de usuarios -----
  if (p === '/api/admin/voz' && req.method === 'GET') return sendJSON(res, 200, voiceLog.slice(-100).reverse());
  if (p === '/api/admin/alexa-modelo' && req.method === 'GET') {
    const idioma = /^es-(US|MX|ES)$/.test(url.searchParams.get('idioma') || '') ? url.searchParams.get('idioma') : 'es-US';
    let model;
    try { model = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'alexa', 'modelos', `${idioma}.json`), 'utf8')); } catch {
      return sendJSON(res, 404, { error: 'No encontré alexa/modelos en la instalación' });
    }
    const out = alexaModel(model, library.items.values());
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="tico-vibes-${idioma}.json"` });
    return res.end(JSON.stringify(out, null, 2));
  }
  if (p === '/api/admin/users' && req.method === 'GET') return sendJSON(res, 200, users.list().map((u) => users.private(u)));
  if (p === '/api/admin/users' && req.method === 'POST') {
    const body = await readBody(req);
    try {
      const created = users.create({ name: body.name, password: body.pin || body.password, admin: !!body.isAdmin, theme: body.theme, email: body.email, kids: body.kids });
      control.note('usuario creado', { userId: user.id, who: user.name, detail: created.name });
      return sendJSON(res, 201, users.private(created));
    } catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
  }
  // ----- Foto de perfil: la propia, o la de cualquiera si eres administrador -----
  const pa = p === '/api/me/avatar' ? user.id : (/^\/api\/admin\/users\/([a-f0-9]{12})\/avatar$/.exec(p) || [])[1];
  if (pa && (req.method === 'PUT' || req.method === 'POST')) {
    try { return sendJSON(res, 200, users.public(users.setAvatar(pa, await readRaw(req, 5 * 1024 * 1024)))); } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
  }
  if (pa && req.method === 'DELETE') {
    try { return sendJSON(res, 200, users.public(users.removeAvatar(pa))); } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
  }
  let mu = /^\/api\/admin\/users\/([a-f0-9]{12})$/.exec(p);
  if (mu && req.method === 'PUT') {
    const body = await readBody(req);
    const changes = {};
    if (body.name != null) changes.name = body.name;
    if (body.theme != null) changes.theme = body.theme;
    if (body.isAdmin != null) changes.admin = body.isAdmin;
    if (body.pin !== undefined) changes.password = body.pin;
    if (body.email !== undefined) changes.email = body.email;
    if (body.kids !== undefined) changes.kids = body.kids;
    try { return sendJSON(res, 200, users.private(users.update(mu[1], changes))); }
    catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
  }
  if (mu && req.method === 'DELETE') {
    if (mu[1] === user.id) return sendJSON(res, 400, { error: 'No puedes borrar tu propio usuario' });
    try { users.remove(mu[1]); meta.progress.delete(`u:${mu[1]}`); escuchas.forget(mu[1]); musica.forget(mu[1]); casa.forgetUser(mu[1]); requests.removeUser(mu[1]); avisos.forgetUser(mu[1]); amigos.forgetUser(mu[1]); control.forgetUser(mu[1]); boletin.setOff(mu[1], false);
      control.note('usuario borrado', { userId: user.id, who: user.name, detail: mu[1] }); return sendJSON(res, 200, { ok: true }); }
    catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
  }

  // Reproductores (web, Fire TV, Android) escuchan aquí las órdenes de Siri y Alexa.
  // Con ?aparato=<id> también recibe las órdenes de «Mis aparatos» (otro celular, la compu) y de los grupos.
  // Sin ?device (sin nombre para Siri) el aparato no aparece en la lista de Siri y Alexa.
  if (p === '/api/remote/events' && req.method === 'GET') {
    const ap = url.searchParams.get('aparato');
    const opts = { name: url.searchParams.get('nombre') || url.searchParams.get('device') || '', kind: url.searchParams.get('tipo') || '' };
    if (ap && !url.searchParams.get('device')) { if (aparatos.attach(user, ap, res, req, { ...opts, own: true })) return; }
    voice.events(req, res, url, user);
    if (ap) aparatos.attach(user, ap, res, req, opts);
    return;
  }
  if (await aparatos.route(req, res, url, user, { sendJSON, readBody })) return;
  if (await scrobble.route(req, res, url, user, { sendJSON, readBody })) return;
  if (await adivina.route(req, res, url, user, {
    sendJSON, readBody,
    itemOf: (id) => library.items.get(id),
    // La música de la familia (toda la de la casa) o solo la de su biblioteca. Los perfiles infantiles, lo que les toca.
    songsFor: (u, de) => {
      let songs = [...library.items.values()].filter((i) => i.kind === 'audio');
      if (de === 'mia') { const mine = new Set(personal.of(u.id).songs || []); const only = songs.filter((i) => mine.has(i.id)); if (only.length >= 4) songs = only; }
      const age = ninos.kidAge(u);
      return age ? songs.filter((i) => ninos.allowedItem(i, (id) => library.shows.get(id), age)) : songs;
    },
    sendClip: (item, start, seconds, rq, rs) => sendClip(item, start, seconds, rq, rs),
  })) return;
  if (p === '/api/admin/letras' && req.method === 'GET') return sendJSON(res, 200, palabras.info());

  if (p === '/api/library' && (req.method === 'GET' || req.method === 'HEAD')) {
    // Lo pesado (títulos, series y «Se va pronto») se arma una vez por persona y se guarda mientras nada cambie
    // (src/memo.js); lo liviano (estado de los trabajos, datos de la persona) se arma en cada pedido.
    const heavy = libraryMemo.get(`${user.id}|${kidAge || ''}`, libSig(libsOk), () => {
      const all = withFamilyRatings(libraryBase(), user);
      const mineLibs = permisos.filterLibrary(all, libsOk);
      const seen = kidAge ? ninos.filterLibrary(mineLibs, kidAge) : mineLibs;
      // «Se va pronto»: lo que el administrador marcó en la limpieza, solo lo que esta persona puede ver.
      const visible = new Set([...seen.items.map((i) => i.id), ...seen.shows.map((x) => x.id)]);
      return heavyPart({ scannedAt: all.scannedAt, items: seen.items, shows: seen.shows, seVaPronto: limpieza.leaving((id) => visible.has(id)) });
    });
    return sendLibrary(req, res, heavy, { ffmpeg: ffmpegAvailable, encoder: caps.encoderLabel,
      optimized: optimizer.all(), onlineStatus: online.status, scanStatus: library.status,
      tagStatus: meta.status, libraryCount: library.libraries.length, me: { ...users.public(user), calidadMaxima: control.capFor(user.id, remote) || null, video: users.private(user).video, needsEmail: users.private(user).needsEmail, needsPin: users.private(user).needsPin },
      requestsPending: user.admin ? requests.pendingCount() : undefined }, catalogScope(user, libsOk, kidAge, false));
  }
  if (p === '/api/rescan' && req.method === 'POST') {
    return runScan(null, url, res);
  }
  // Actualizar un solo álbum (solo admin): vuelve a leer su carpeta, sus etiquetas y su portada,
  // y busca otra vez sus datos en internet, sin escanear toda la biblioteca.
  if (p === '/api/admin/music/refresh' && req.method === 'POST') {
    const body = await readBody(req);
    const ids = Array.isArray(body.ids) ? body.ids.filter((x) => typeof x === 'string').slice(0, 2000) : [];
    const old = ids.map((id) => library.items.get(id)).filter((it) => it && it.kind === 'audio');
    if (!old.length) return sendJSON(res, 404, { error: 'No encontré ese álbum. Vuelve a escanear la biblioteca.' });
    meta.forget(old);
    const r = await library.refreshMusicFolders(old.map((it) => it.id));
    if (!r) return sendJSON(res, 404, { error: 'No encontré ese álbum. Vuelve a escanear la biblioteca.' });
    await meta.enrichItems(r.items).catch((err) => console.error('[etiquetas]', err));
    audioAnalysis.forget(old.map((it) => it.id));
    audioAnalysis.start(library);
    meta.forget(r.items, { tags: false }); // carátula guardada con el nombre de álbum nuevo, si cambió
    const net = await online.refreshAlbums(library, r.items, old).catch((err) => ({ cover: null, error: err.message }));
    console.log(`[biblioteca] Álbum actualizado: ${r.items.length} canciones (${r.added} nuevas, ${r.gone} quitadas)`);
    return sendJSON(res, 200, { ok: true, ids: r.items.map((it) => it.id), songs: r.items.length, added: r.added,
      removed: r.gone, cover: net.cover, onlineError: net.error });
  }

  // ----- Análisis del audio y estadísticas de la música (solo admin) -----
  if (p === '/api/admin/audio' && req.method === 'GET') {
    return sendJSON(res, 200, { ffmpeg: ffmpegAvailable, status: audioAnalysis.publicStatus(), report: audioAnalysis.report(library),
      acoustid: acoustid.publicSettings() });
  }
  if (p === '/api/admin/audio/pause' && req.method === 'POST') {
    const body = await readBody(req);
    audioAnalysis.setPaused(!!body.paused);
    return sendJSON(res, 200, audioAnalysis.publicStatus());
  }
  if (p === '/api/admin/audio/reanalyze' && req.method === 'POST') {
    const body = await readBody(req);
    const ids = Array.isArray(body.ids) ? body.ids.filter((x) => typeof x === 'string').slice(0, 5000) : null;
    if (!ids && !body.all) return sendJSON(res, 400, { error: 'Di qué canciones volver a analizar' });
    audioAnalysis.forget(ids);
    audioAnalysis.start(library);
    return sendJSON(res, 200, audioAnalysis.publicStatus());
  }
  if (p === '/api/admin/audio/acoustid' && req.method === 'PUT') {
    acoustid.saveSettings(await readBody(req));
    audioAnalysis.status.acoustidError = null;
    await acoustid.detect();
    audioAnalysis.start(library);
    return sendJSON(res, 200, acoustid.publicSettings());
  }
  const ma = /^\/api\/admin\/audio\/([a-f0-9]{16})$/.exec(p);
  if (ma && req.method === 'GET') {
    const it = library.items.get(ma[1]);
    if (!it || it.kind !== 'audio') return sendJSON(res, 404, { error: 'No existe esa canción' });
    return sendJSON(res, 200, audioAnalysis.result(it) || { pending: true });
  }
  if (p === '/api/admin/music/stats' && req.method === 'GET') {
    return sendJSON(res, 200, { ...musicStats(library, audioAnalysis), space: await spaceReport(library, diskHistory) });
  }
  // Top 100: estado, ajustes y "revisar ahora".
  // Registro de fallas que manda cada app (Fire TV, celular): se guarda el último por aparato y usuario.
  if (p === '/api/applog' && req.method === 'POST') {
    const body = await readBody(req);
    const device = String(body.device || 'aparato').replace(/[^\w .-]/g, '').slice(0, 40) || 'aparato';
    const text = String(body.text || '').slice(-200_000);
    const dir = path.join(config.dataDir, 'applogs');
    fs.mkdirSync(dir, { recursive: true });
    const file = `${device}-${String(user.id || user.name || 'x').replace(/[^\w-]/g, '').slice(0, 30)}.txt`;
    fs.writeFileSync(path.join(dir, file), `${user.name || ''} · ${device} · ${body.version || ''}\n${text}`);
    return sendJSON(res, 200, { ok: true });
  }
  if (p === '/api/admin/applogs' && req.method === 'GET') {
    const dir = path.join(config.dataDir, 'applogs');
    const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.txt')) : [];
    const logs = files.map((f) => { const full = path.join(dir, f); return { name: f.replace(/\.txt$/, ''), at: fs.statSync(full).mtimeMs, text: fs.readFileSync(full, 'utf8') }; })
      .sort((a, b) => b.at - a.at);
    return sendJSON(res, 200, { logs });
  }
  if (p === '/api/admin/charts' && req.method === 'GET') return sendJSON(res, 200, charts.status());
  if (p === '/api/admin/charts' && req.method === 'PUT') return sendJSON(res, 200, charts.saveSettings(await readBody(req)));
  if (p === '/api/admin/charts/refresh' && req.method === 'POST') {
    charts.refresh().catch((e) => console.error('[top100]', e.message));
    return sendJSON(res, 202, { ...charts.status(), running: true });
  }
  // Estadísticas de TicoVibes Listas (cuánto de cada lista ya está, qué red trae más canciones), si está en este server.
  if (p === '/api/admin/listas/stats' && req.method === 'GET') {
    if (!listas.activo) return sendJSON(res, 404, { error: 'TicoVibes Listas está apagado en config.json' });
    try {
      const r = await fetch(`${config.listasUrl.replace(/\/+$/, '')}/api/estadisticas`, { signal: AbortSignal.timeout(15000) });
      if (!r.ok) return sendJSON(res, 502, { error: r.status === 404 ? 'TicoVibes Listas necesita actualizarse para dar estadísticas' : `TicoVibes Listas respondió ${r.status}` });
      return sendJSON(res, 200, await r.json());
    } catch { return sendJSON(res, 502, { error: 'TicoVibes Listas no responde' }); }
  }

  // ----- Bibliotecas (pantalla de administración) -----
  if (p === '/api/libraries' && req.method === 'GET') {
    return sendJSON(res, 200, { libraries: library.summary().map((l) => (l.type === 'audiobooks' ? { ...l, count: escuchar.bookList().filter((b) => escuchar.books.get(b.id).libraryId === l.id).length } : l)), status: library.status, tagStatus: meta.status, relocation,
      vigilar: vigilante.publicStatus(),
      metadata: { ...online.publicSettings(), status: online.status }, mail: mail.publicSettings(), types: TYPE_LABELS });
  }
  if (p === '/api/libraries' && req.method === 'POST') {
    const body = await readBody(req);
    const err = validateLibrary(body);
    if (err) return sendJSON(res, 400, { error: err });
    const lib = { id: crypto.randomBytes(6).toString('hex'), name: body.name.trim(), type: body.type, paths: cleanPaths(body.paths) };
    saveLibraries([...libStore.get('list'), lib]);
    library.scan(lib.id).catch((e) => console.error(e)); // se escanea sola al crearla
    return sendJSON(res, 201, lib);
  }
  if (p === '/api/libraries/relocate' && req.method === 'POST') {
    const out = startRelocation(await readBody(req));
    if (out.error) return sendJSON(res, out.status, { error: out.error });
    return sendJSON(res, 202, { started: true, folders: out.folders, alreadyChanged: out.alreadyChanged });
  }
  let m = /^\/api\/libraries\/([a-f0-9]{12})(\/scan)?$/.exec(p);
  if (m) {
    const list = libStore.get('list');
    const lib = list.find((l) => l.id === m[1]);
    if (!lib) return sendJSON(res, 404, { error: 'No existe esa biblioteca' });
    if (m[2] && req.method === 'POST') return runScan(lib.id, url, res);
    if (req.method === 'PUT') {
      const body = await readBody(req);
      const err = validateLibrary(body);
      if (err) return sendJSON(res, 400, { error: err });
      const updated = { ...lib, name: body.name.trim(), type: body.type, paths: cleanPaths(body.paths) };
      saveLibraries(list.map((l) => (l.id === lib.id ? updated : l)));
      library.scan(lib.id).catch((e) => console.error(e));
      return sendJSON(res, 200, updated);
    }
    if (req.method === 'DELETE') {
      saveLibraries(list.filter((l) => l.id !== lib.id));
      return sendJSON(res, 200, { ok: true });
    }
  }

  // ----- Metadatos de internet (TMDB y MusicBrainz) -----
  // Correo (Resend) para recuperar contraseñas: solo el administrador.
  // ----- Avisos al celular -----
  if (p === '/api/admin/apns' && req.method === 'GET') return sendJSON(res, 200, avisos.apnsSettings());
  if (p === '/api/admin/apns' && req.method === 'PUT') {
    try { return sendJSON(res, 200, avisos.saveApns(await readBody(req))); }
    catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
  }
  if (p === '/api/admin/mail' && req.method === 'PUT') {
    try { return sendJSON(res, 200, mail.saveSettings(await readBody(req))); }
    catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
  }
  if (p === '/api/admin/mail/test' && req.method === 'POST') {
    if (!user.email) return sendJSON(res, 400, { error: 'Primero pon tu correo en tu perfil' });
    try {
      await mail.send({ to: user.email, subject: 'Prueba de TicoVibes', text: '¡Pura vida! Si te llegó este correo, TicoVibes ya puede mandar links para recuperar la contraseña.' });
      return sendJSON(res, 200, { ok: true, to: user.email });
    } catch (err) { return sendJSON(res, 502, { error: err.message }); }
  }
  if (p === '/api/metadata' && req.method === 'GET') {
    return sendJSON(res, 200, { ...online.publicSettings(), status: online.status });
  }
  if (p === '/api/metadata' && req.method === 'PUT') {
    const body = await readBody(req);
    online.saveSettings(body);
    // Clave de DeepL nueva: se prueba al guardar para que la página diga si funciona.
    const deeplTest = typeof body.deeplKey === 'string' && body.deeplKey.trim() ? await online.testDeepl() : undefined;
    return sendJSON(res, 200, { ...online.publicSettings(), deeplTest });
  }
  if (p === '/api/metadata/deepl-test' && req.method === 'POST') return sendJSON(res, 200, await online.testDeepl());
  if (p === '/api/metadata/refresh' && req.method === 'POST') {
    const body = await readBody(req);
    if (online.status.running) return sendJSON(res, 409, { error: 'Ya se están descargando metadatos' });
    online.fetchAll(library, { libraryId: body.libraryId || null, force: !!body.force })
      .catch((err) => console.error('[internet]', err));
    return sendJSON(res, 202, { started: true });
  }

  // ----- Versiones livianas preparadas por adelantado -----
  if (p === '/api/optimize' && req.method === 'POST') {
    if (!ffmpegAvailable) return sendJSON(res, 415, { error: 'Necesita ffmpeg instalado en el servidor' });
    const body = await readBody(req);
    // Acepta ids de películas, episodios o series completas (opcionalmente una temporada).
    const ids = [];
    for (const id of body.ids || []) {
      if (library.shows.has(id)) {
        for (const ep of library.items.values()) {
          if (ep.showId === id && (body.season == null || ep.season === Number(body.season))) ids.push(ep.id);
        }
      } else if (library.items.has(id) && library.items.get(id).kind === 'video') {
        ids.push(id);
      }
    }
    return sendJSON(res, 200, { added: optimizer.add(ids) });
  }
  m = /^\/api\/optimize\/([a-f0-9]{16})$/.exec(p);
  if (m && req.method === 'DELETE') {
    const ids = library.shows.has(m[1])
      ? [...library.items.values()].filter((i) => i.showId === m[1]).map((i) => i.id) : [m[1]];
    ids.forEach((id) => optimizer.remove(id));
    return sendJSON(res, 200, { ok: true });
  }

  // Explorador de carpetas del servidor, para elegir dónde están las películas.
  if (p === '/api/fs' && req.method === 'GET') {
    return sendJSON(res, 200, await listDirs(url.searchParams.get('path')));
  }

  m = /^\/api\/info\/([a-f0-9]{16})$/.exec(p);
  if (m) {
    const item = library.items.get(m[1]);
    if (!item) return sendJSON(res, 404, { error: 'No existe' });
    if (item.duration) return sendJSON(res, 200, { duration: item.duration });
    const info = ffmpegAvailable ? await probe(item.file) : null;
    return sendJSON(res, 200, { duration: info ? info.duration : null });
  }

  // Carátula, póster o miniatura. Para una serie, ?season=N da el póster de la temporada.
  m = /^\/art\/([a-f0-9]{16})$/.exec(p);
  if (m) {
    const target = library.get(m[1]);
    if (!target) return sendJSON(res, 404, { error: 'No existe' });
    let file = null;
    if (url.searchParams.get('type') === 'backdrop') {
      file = target.backdropFile || null;
    } else if (target.seasonImages) {
      const season = url.searchParams.get('season');
      if (season != null) file = target.seasonImages[Number(season)] || (target.onlineSeasonImages || {})[Number(season)] || null;
      if (!file) file = target.imageFile || target.onlineImage || target.iaImage || null;
      if (!file) {
        // Sin póster: usamos la imagen del primer episodio.
        const first = [...library.items.values()]
          .filter((i) => i.showId === target.id && (season == null || i.season === Number(season)))
          .sort((a, b) => (a.season - b.season) || ((a.episode || 0) - (b.episode || 0)))[0];
        if (first) file = await meta.art(first);
      }
    } else {
      // Primero lo local (poster.jpg, cover.jpg), luego lo descargado de internet, luego una miniatura.
      // Lo creado con IA (src/ia-imagenes.js) solo llena el hueco de los que no tienen nada.
      file = target.imageFile || target.onlineImage || target.iaImage || await meta.art(target);
      if (!file && target.kind === 'audio') {
        // Esta canción no trae carátula: probamos con otra del mismo álbum.
        const key = meta.artKey(target);
        for (const other of library.items.values()) {
          if (other === target || other.kind !== 'audio' || meta.artKey(other) !== key) continue;
          file = await meta.art(other);
          if (file) break;
        }
      }
    }
    if (!file) return sendJSON(res, 404, { error: 'Sin imagen' });
    return serveFile(file, req, res, { 'Cache-Control': 'private, max-age=86400' });
  }

  // Miniaturas al adelantar: /api/trickplay/:id dice cómo recortarlas (o las pide si no están),
  // /trickplay/:id/:n.jpg es cada hoja de 10 x 10 fotos.
  m = /^\/api\/trickplay\/([a-f0-9]{16})$/.exec(p);
  if (m && req.method === 'GET') {
    const item = library.items.get(m[1]);
    if (!item || item.kind !== 'video') return sendJSON(res, 404, { error: 'No existe' });
    const info = trickplay.info(item);
    if (!info) trickplay.request(item);
    return sendJSON(res, 200, info ? { ready: true, ...info } : { ready: false });
  }
  m = /^\/trickplay\/([a-f0-9]{16})\/(\d+)\.jpg$/.exec(p);
  if (m) {
    const item = library.items.get(m[1]);
    const file = item && trickplay.sheet(item, m[2]);
    if (!file) return sendJSON(res, 404, { error: 'No existe' });
    return serveFile(file, req, res, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=604800' });
  }

  m = /^\/api\/subs\/([a-f0-9]{16})\/(\d+)$/.exec(p);
  if (m) {
    const item = library.items.get(m[1]);
    if (!item) return sendJSON(res, 404, { error: 'No existe' });
    // offset: segundos que ya pasaron en un video convertido a mitad. retraso: el ajuste de la persona
    // (+ = los subtítulos salen después). dialogos=1/0 manda sobre la preferencia «solo diálogos» del perfil.
    const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
    const retraso = Math.max(-600, Math.min(600, Number(url.searchParams.get('retraso')) || 0));
    const d = url.searchParams.get('dialogos');
    const soloDialogos = d != null ? d === '1' : !!users.private(user).video.soloDialogos;
    const vtt = meta.subtitle(item, Number(m[2]), offset - retraso, { soloDialogos });
    if (vtt == null) return sendJSON(res, 404, { error: 'No existe' });
    res.writeHead(200, { 'Content-Type': 'text/vtt; charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' });
    return res.end(vtt);
  }

  // ----- Inteligencia artificial (docs/inteligencia-artificial.md) -----
  const showOf = (id) => library.shows.get(id);
  const canSee = (it) => !kidAge || ninos.allowedItem(it, showOf, kidAge);
  // Ajustar los subtítulos automáticamente: pedir (POST), ver cómo va (GET) o deshacer (DELETE).
  m = /^\/api\/subs\/([a-f0-9]{16})\/(\d+)\/ajustar$/.exec(p);
  if (m) {
    const item = library.items.get(m[1]);
    if (!item || item.kind !== 'video' || !(item.subFiles || [])[Number(m[2])]) return sendJSON(res, 404, { error: 'Ese video no tiene esos subtítulos' });
    if (req.method === 'POST') {
      if (!ffmpegAvailable) return sendJSON(res, 409, { error: 'Falta ffmpeg en el server para escuchar el audio' });
      try { return sendJSON(res, 200, sincronizar.request(item, Number(m[2]))[0]); } catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
    }
    if (req.method === 'DELETE') { sincronizar.reset(item, Number(m[2])); return sendJSON(res, 200, { state: 'nada' }); }
    return sendJSON(res, 200, sincronizar.info(item, Number(m[2])));
  }
  // Buscar por frase de diálogo: película o episodio, la línea y el minuto.
  if (p === '/api/frases' && req.method === 'GET') {
    const q = String(url.searchParams.get('q') || '').slice(0, 200);
    return sendJSON(res, 200, { results: frases.search(q, { allowed: canSee }), status: frases.status() });
  }
  // Buscar por significado («la del robot que se enamora»).
  if (p === '/api/significado' && req.method === 'GET') {
    const q = String(url.searchParams.get('q') || '').slice(0, 300);
    const r = await significado.search(q, { allowed: (t) => !kidAge || ninos.allowedTitle(t.ref, kidAge) });
    return sendJSON(res, 200, { ...r, ia: ia.embedReady });
  }
  // «Más como esto» de una película o una serie (o de la serie de un episodio).
  m = /^\/api\/parecidos\/([a-f0-9]{12,16})$/.exec(p);
  if (m && req.method === 'GET') {
    const ep = library.items.get(m[1]);
    const id = ep && ep.showId ? ep.showId : m[1];
    const t = library.shows.get(id) || library.items.get(id);
    if (!t || (kidAge && !ninos.allowedTitle(t, kidAge))) return sendJSON(res, 404, { error: 'No existe' });
    const r = significado.similar(id, { allowed: (x) => !kidAge || ninos.allowedTitle(x.ref, kidAge) });
    return r ? sendJSON(res, 200, r) : sendJSON(res, 404, { error: 'No existe' });
  }
  // «Lo que pasó antes»: sinopsis de los episodios anteriores.
  m = /^\/api\/antes\/([a-f0-9]{16})$/.exec(p);
  if (m && req.method === 'GET') {
    const item = library.items.get(m[1]);
    if (!item || !item.showId || !canSee(item)) return sendJSON(res, 404, { error: 'No es un episodio' });
    return sendJSON(res, 200, previously(library, item));
  }
  // Reparto al pausar, con foto.
  m = /^\/api\/reparto\/foto\/(p[a-f0-9]{16})$/.exec(p);
  if (m && req.method === 'GET') {
    const file = reparto.photoFile(m[1]);
    if (!file) return sendJSON(res, 404, { error: 'Sin foto' });
    return serveFile(file, req, res, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=2592000' });
  }
  m = /^\/api\/reparto\/([a-f0-9]{16})$/.exec(p);
  if (m && req.method === 'GET') {
    const item = library.items.get(m[1]);
    if (!item || item.kind !== 'video' || !canSee(item)) return sendJSON(res, 404, { error: 'No existe' });
    const r = await reparto.of(item, item.showId ? showOf(item.showId) : null);
    return sendJSON(res, 200, { cast: r.cast.map((c) => ({ ...c, photo: c.photo ? `/api/reparto/foto/${c.photo}` : null })), source: r.source });
  }
  // Canciones parecidas por sonido, radio de una canción y camino entre dos.
  m = /^\/api\/sonido\/(parecidas|radio)\/([a-f0-9]{16})$/.exec(p);
  if (m && req.method === 'GET') {
    sonido.ensure(library);
    const size = Math.min(100, Math.max(5, Number(url.searchParams.get('size')) || (m[1] === 'radio' ? 50 : 25)));
    const r = m[1] === 'radio' ? await sonido.radio(m[2], { size, allowed: canSee }) : await sonido.similar(m[2], { size, allowed: canSee });
    return r ? sendJSON(res, 200, r) : sendJSON(res, 404, { error: 'No es una canción' });
  }
  if (p === '/api/sonido/camino' && req.method === 'GET') {
    sonido.ensure(library);
    const r = await sonido.path(String(url.searchParams.get('de') || ''), String(url.searchParams.get('a') || ''),
      { steps: Number(url.searchParams.get('n')) || 12, allowed: canSee });
    return r ? sendJSON(res, 200, r) : sendJSON(res, 404, { error: 'Elige dos canciones' });
  }
  // Playlist por descripción, con una razón por canción. save: true la guarda en sus playlists.
  if (p === '/api/me/playlist-ia' && req.method === 'POST') {
    const body = await readBody(req).catch(() => ({}));
    try {
      const songs = [...library.items.values()].filter((i) => i.kind === 'audio' && canSee(i));
      const r = await describir.make(body.text, songs, { size: body.size });
      if (body.save) {
        const pl = personal.createPlaylist(user.id, { name: r.name, songs: r.songs.map((x) => x.id) }, crypto.randomBytes(6).toString('hex'));
        r.playlistId = pl.id;
      }
      return sendJSON(res, 200, r);
    } catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
  }
  // Qué hay de IA (para que las apps muestren o escondan botones).
  if (p === '/api/ia' && req.method === 'GET') {
    return sendJSON(res, 200, { frases: frases.status().indexed > 0, significado: significado.useIa ? 'ia' : 'palabras', chat: ia.chatReady,
      ajustar: ffmpegAvailable, sonido: sonido.vecs.size > 0 || !!ia.audiomuseUrl });
  }
  // ----- Administrador: ⚙ Inteligencia artificial -----
  if (p === '/api/admin/ia' && req.method === 'GET') {
    await dialogo.ensure().catch(() => {});
    return sendJSON(res, 200, { settings: ia.publicSettings(), subgen: subgen.status(), frases: frases.status(), significado: significado.status(),
      sonido: sonido.status(library), ffmpeg: ffmpegAvailable, ajustes: Object.keys(sincronizar.store.all()).filter((k) => !k.startsWith('voz:')).length });
  }
  if (p === '/api/admin/ia' && req.method === 'PUT') {
    const body = await readBody(req).catch(() => ({}));
    try {
      const settings = ia.saveSettings(body);
      if (body.subgen) subgen.saveSettings(body.subgen);
      significado.loadVecs(); significado.start(library);
      control.note('ajustes', { userId: user.id, who: user.name, detail: 'Inteligencia artificial' });
      return sendJSON(res, 200, { settings, subgen: subgen.status() });
    } catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
  }
  if (p === '/api/admin/ia/probar' && req.method === 'POST') {
    const body = await readBody(req).catch(() => ({}));
    return sendJSON(res, 200, await ia.test(body.which === 'chat' ? 'chat' : 'embed'));
  }
  m = /^\/api\/admin\/subs-ia\/([a-f0-9]{16})$/.exec(p);
  if (m && (req.method === 'POST' || req.method === 'DELETE')) {
    const item = library.items.get(m[1]);
    if (!item || item.kind !== 'video') return sendJSON(res, 404, { error: 'No existe' });
    if (req.method === 'DELETE') { subgen.remove(item); frases.start(library); return sendJSON(res, 200, { ok: true }); }
    try { return sendJSON(res, 200, subgen.request(item)); } catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
  }
  // Desde un reporte de subtítulos: ajustar todas las pistas de ese video.
  m = /^\/api\/admin\/reportes\/([a-f0-9]{12})\/ajustar$/.exec(p);
  if (m && req.method === 'POST') {
    const r = control.reportList().find((x) => x.id === m[1]);
    const item = r && library.items.get(r.itemId);
    if (!item || item.kind !== 'video') return sendJSON(res, 404, { error: 'Ese reporte no es de un video que exista' });
    if (!ffmpegAvailable) return sendJSON(res, 409, { error: 'Falta ffmpeg en el server para escuchar el audio' });
    try { return sendJSON(res, 200, { tracks: sincronizar.request(item, 'all'), labels: (item.subtitles || []).map((x) => x.label) }); }
    catch (err) { return sendJSON(res, err.status || 500, { error: err.message }); }
  }
  // Minuto donde quedaste, guardado en el servidor para seguir en otro dispositivo.
  // ----- Descargas para ver sin conexión -----
  // Las películas pesan mucho: solo se descargan en la casa o por Tailscale, no por Cloudflare.
  if ((p.startsWith('/api/download/') || p.startsWith('/download/')) && req.headers['cf-connecting-ip']) {
    return sendJSON(res, 403, { error: 'Las películas solo se descargan en la casa o por Tailscale' });
  }
  m = /^\/(?:api\/)?download\/([a-f0-9]{16})(\/status)?$/.exec(p);
  if (m) {
    const item = library.items.get(m[1]);
    if (!item) return sendJSON(res, 404, { error: 'No existe' });
    if (item.kind !== 'video') return sendJSON(res, 400, { error: 'La música se descarga desde /stream' });
    const q = url.searchParams.get('q') || 'original';
    if (!DOWNLOAD_QUALITIES.includes(q)) return sendJSON(res, 400, { error: 'Calidad no válida' });
    const isApi = p.startsWith('/api/');
    if (isApi && m[2] && req.method === 'GET') return sendJSON(res, 200, downloads.status(item, q));
    if (isApi && !m[2] && req.method === 'POST') {
      const ready = downloads.readyFile(item, q);
      if (!ready && !ffmpegAvailable) return sendJSON(res, 415, { error: 'Esto necesita ffmpeg instalado en el servidor' });
      return sendJSON(res, 200, downloads.request(item, q, user && user.id));
    }
    if (isApi && !m[2] && req.method === 'DELETE') return sendJSON(res, 200, downloads.cancel(item, q, user && user.id));
    if (!isApi && !m[2] && (req.method === 'GET' || req.method === 'HEAD')) {
      const ready = downloads.readyFile(item, q);
      if (!ready) return sendJSON(res, 409, { error: 'Todavía se está preparando', ...downloads.status(item, q) });
      downloads.touch(item, q);
      const name = `${item.showId ? `${item.showName} S${String(item.season).padStart(2, '0')}E${String(item.episode ?? 0).padStart(2, '0')} ` : ''}${item.title}${item.year && !item.showId ? ` (${item.year})` : ''}${q === 'original' ? '' : ` ${q}p`}.mp4`
        .replace(/[\\/:*?"<>|]/g, '');
      res.setHeader('Content-Disposition', `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`);
      return streamFile({ file: ready.file, size: ready.size, mime: 'video/mp4' }, req, res);
    }
    return sendJSON(res, 405, { error: 'Método no permitido' });
  }

  // ----- Identificar (buscar en internet para pedir) -----
  if (p === '/api/identify' && req.method === 'GET') {
    try {
      const type = url.searchParams.get('type');
      const results = await identify.search(type, url.searchParams.get('q'), { withLibrary: !publicMode });
      const related = type === 'cancion' ? await identify.related(results, { withLibrary: !publicMode }).catch(() => []) : [];
      return sendJSON(res, 200, { results, related });
    } catch (e) { return sendJSON(res, e.status || 502, { error: e.status ? e.message : `No se pudo buscar en internet (${e.message})` }); }
  }

  // ----- Identificar por audio -----
  if (p === '/api/identify/capabilities' && req.method === 'GET') {
    return sendJSON(res, 200, { dialogue: (await dialogo.ensure()).ready, shazamAndroid: shazam.publicSettings().configured });
  }
  if (p === '/api/identify/shazam-token' && req.method === 'GET') {
    try { return sendJSON(res, 200, shazam.token()); } catch (e) { return sendJSON(res, e.status || 500, { error: e.message }); }
  }
  if (p === '/api/identify/audio' && req.method === 'POST') {
    // Unos segundos de audio (m4a, aac, wav, webm…), como mucho 4 MB.
    const tmp = path.join(os.tmpdir(), `tv-audio-${crypto.randomBytes(6).toString('hex')}`);
    try {
      const size = await saveUpload(req, tmp, 4 * 1024 * 1024);
      if (size < 2000) return sendJSON(res, 400, { error: 'La grabación salió vacía' });
      const out = await dialogo.identifyFile(tmp, url.searchParams.get('type') || 'video', { withLibrary: !publicMode });
      return sendJSON(res, 200, out);
    } catch (e) { return sendJSON(res, e.status || 500, { error: e.message }); }
    finally { fs.rm(tmp, { force: true }, () => {}); }
  }
  if (p === '/api/admin/identify' && req.method === 'GET') {
    return sendJSON(res, 200, { dialogue: await dialogo.detect(), shazam: shazam.publicSettings() });
  }
  if (p === '/api/admin/identify/shazam' && req.method === 'PUT') {
    try { return sendJSON(res, 200, shazam.saveSettings(await readBody(req))); } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
  }

  // ----- Avisos al celular (cada quien los suyos) -----
  if (p === '/api/me/avisos' && req.method === 'GET') {
    const since = Number(url.searchParams.get('since')) || 0;
    return sendJSON(res, 200, { avisos: avisos.inbox(user.id, since), now: Date.now(), prefs: avisos.prefs(user.id), iphone: avisos.apnsConfigured });
  }
  if (p === '/api/me/avisos' && req.method === 'PUT') return sendJSON(res, 200, { prefs: avisos.setPrefs(user.id, await readBody(req).catch(() => ({}))) });
  if (p === '/api/me/avisos/device' && req.method === 'POST') {
    try { return sendJSON(res, 200, avisos.register(user.id, await readBody(req))); }
    catch (err) { return sendJSON(res, err.status || 400, { error: err.message }); }
  }
  if (p === '/api/me/avisos/device' && req.method === 'DELETE') {
    const body = await readBody(req).catch(() => ({}));
    if (body.token && avisos.ownerOf(String(body.token)) === user.id) avisos.unregister(String(body.token));
    return sendJSON(res, 200, { ok: true });
  }
  if (p === '/api/me/avisos/prueba' && req.method === 'POST') {
    const a = avisos.notify(user.id, { kind: 'prueba', title: 'TicoVibes', body: '¡Pura vida! Así se ven los avisos en este aparato.' }, { force: true });
    return sendJSON(res, 200, { ok: true, aviso: a, iphone: avisos.apnsConfigured });
  }

  // ----- Pedidos -----
  if (p === '/api/requests' && req.method === 'GET') return sendJSON(res, 200, requests.visibleTo(user));
  if (p === '/api/requests' && req.method === 'POST') {
    try { const r = requests.create(user, await readBody(req)); listas.sincronizar(); return sendJSON(res, 201, r); } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
  }
  m = /^\/api\/requests\/([a-f0-9]{12})$/.exec(p);
  if (m && req.method === 'PUT') {
    try {
      const body = await readBody(req);
      let r = null;
      if (body.artist !== undefined || body.title !== undefined || body.year !== undefined) {
        const { before, after } = requests.edit(user, m[1], body);
        r = after;
        // Nombre nuevo en la lista de Listas: se quita el viejo y se agrega el corregido.
        if (before.listed && (before.title !== after.title || before.artist !== after.artist)) {
          listas.quitar(before);
          requests.markListed(after.id, false);
          listas.sincronizar();
        }
      }
      const wasAdded = (requests.list().find((x) => x.id === m[1]) || {}).status === 'agregado';
      if (body.status !== undefined || body.adminNote !== undefined) r = requests.update(user, m[1], body);
      // El administrador lo marcó como agregado a mano: aviso a quien lo pidió (si no fue él mismo).
      if (r && r.status === 'agregado' && !wasAdded && r.userId !== user.id) avisos.requestsArrived([r]);
      if (!r) throw new Error('Nada que cambiar');
      // Con el nombre corregido puede que ya coincida con algo de la biblioteca.
      if (r.status === 'pendiente') arrived(library);
      return sendJSON(res, 200, requests.list().find((x) => x.id === r.id));
    } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
  }
  if (m && req.method === 'DELETE') {
    try { requests.remove(user, m[1]); return sendJSON(res, 200, { ok: true }); } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
  }

  // ----- Lo de cada usuario: su música, sus emisoras, lo que escucha y Explorar -----
  if (p === '/api/me/music' && req.method === 'GET') return sendJSON(res, 200, { songs: personal.songs(user.id) });
  if (p === '/api/me/music' && req.method === 'POST') {
    const body = await readBody(req);
    return sendJSON(res, 200, { songs: personal.changeSongs(user.id, { add: body.add || [], remove: body.remove || [] }) });
  }
  // Playlists de cada usuario. Lo que se agrega a una playlist también entra a su biblioteca (como Apple Music).
  const audioIds = (list) => [].concat(list || []).filter((id) => { const it = library.items.get(id); return it && it.kind === 'audio'; });
  // Las suyas y las que otras personas de la casa compartieron (cualquiera les agrega canciones).
  // Nombres solo de la persona y sus amigos: en una playlist de un amigo, quien no es su amigo sale como «otra persona».
  const myCircle = circleOf(user.id);
  const nameOf = (id) => { const u = users.get(id); return u && myCircle.has(u.id) ? u.name : (u ? 'otra persona' : ''); };
  const names = (pl) => (pl.addedBy ? { ...pl, addedByName: Object.fromEntries(Object.entries(pl.addedBy).map(([k, v]) => [k, nameOf(v)])) } : pl);
  const withOwner = (pl) => names({ ...pl, ownerName: nameOf(pl.owner) });
  if (p === '/api/me/playlists' && req.method === 'GET') {
    const circle = circleOf(user.id);
    return sendJSON(res, 200, { playlists: personal.playlists(user.id).map(names),
      shared: personal.sharedPlaylists(user.id).filter((pl) => circle.has(pl.owner)).map(withOwner) });
  }
  if (p === '/api/me/playlists' && req.method === 'POST') {
    const body = await readBody(req).catch(() => ({}));
    try {
      const songs = audioIds(body.songs);
      const pl = personal.createPlaylist(user.id, { name: body.name, songs, shared: !!body.shared }, crypto.randomBytes(6).toString('hex'));
      if (songs.length) personal.changeSongs(user.id, { add: songs });
      return sendJSON(res, 200, pl);
    } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
  }
  // ---------- Podcasts y audiolibros ----------
  if (p === '/api/audiolibros' && req.method === 'GET') {
    return sendJSON(res, 200, { books: escuchar.bookList().filter((b) => !libsOk || libsOk.has((escuchar.books.get(b.id) || {}).libraryId)) });
  }
  m = /^\/api\/audiolibros\/([a-f0-9]{12})\/portada$/.exec(p);
  if (m && req.method === 'GET') {
    const f = escuchar.bookCover(m[1]);
    return f ? serveFile(f, req, res, { 'Cache-Control': 'max-age=86400' }) : sendJSON(res, 404, { error: 'Sin portada' });
  }
  m = /^\/audiolibro\/([a-f0-9]{12})\/(\d{1,4})$/.exec(p);
  if (m && (req.method === 'GET' || req.method === 'HEAD')) {
    const t = escuchar.bookTrack(m[1], m[2]);
    return t ? streamFile(t, req, res) : sendJSON(res, 404, { error: 'No existe ese capítulo' });
  }
  if (p === '/api/podcasts/buscar' && req.method === 'GET') {
    try { return sendJSON(res, 200, { results: await escuchar.search(url.searchParams.get('q')) }); } catch (e) { return sendJSON(res, e.status || 502, { error: e.message }); }
  }
  m = /^\/api\/podcasts\/([a-f0-9]{12})$/.exec(p);
  if (m && req.method === 'GET') {
    const f = await escuchar.refresh(m[1]);
    return f ? sendJSON(res, 200, escuchar.publicFeed(f)) : sendJSON(res, 404, { error: 'No existe ese podcast' });
  }
  m = /^\/podcast\/([a-f0-9]{12})\/([a-f0-9]{12})$/.exec(p);
  if (m && (req.method === 'GET' || req.method === 'HEAD')) {
    // Ya bajado en el server (descarga automática del último episodio): sale del disco, sin esperar al sitio del podcast.
    const local = escuchar.localEpisode(m[1], m[2]);
    return local ? streamFile(local, req, res) : escuchar.proxy(m[1], m[2], req, res);
  }
  if (p === '/api/me/podcasts' && req.method === 'GET') return sendJSON(res, 200, { podcasts: await escuchar.mine(user.id) });
  if (p === '/api/me/podcasts' && req.method === 'POST') {
    const body = await readBody(req).catch(() => ({}));
    try {
      const f = await escuchar.subscribe(user.id, body.feedUrl);
      escuchar.autoDownload().catch(() => {}); // el episodio más nuevo queda bajado en el server
      return sendJSON(res, 200, f);
    } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
  }
  m = /^\/api\/me\/podcasts\/([a-f0-9]{12})$/.exec(p);
  if (m && req.method === 'DELETE') { escuchar.unsubscribe(user.id, m[1]); return sendJSON(res, 200, { ok: true }); }
  if (p === '/api/me/escuchar' && req.method === 'GET') return sendJSON(res, 200, escuchar.progress(user.id));
  if (p === '/api/me/escuchar' && (req.method === 'PUT' || req.method === 'POST')) return sendJSON(res, 200, escuchar.saveProgress(user.id, await readBody(req).catch(() => ({}))));

  // Importar una playlist de otro servicio: { url } o { text }, { name }, { pedir }.
  if (p === '/api/me/playlists/import/services' && req.method === 'GET') {
    return sendJSON(res, 200, { services: require('./importar').SERVICES.map((x) => ({ id: x.id, name: x.name })) });
  }
  if (p === '/api/me/playlists/import' && req.method === 'POST') {
    // Hasta 2 MB: un CSV exportado de una playlist larga pasa de los 100 KB normales.
    let body = {};
    try { body = JSON.parse((await readRaw(req, 2 * 1024 * 1024)).toString('utf8') || '{}'); } catch (e) {
      return sendJSON(res, e.status || 400, { error: e.status === 413 ? 'La lista es muy larga (máximo 2 MB)' : 'No pude leer la lista' });
    }
    try { return sendJSON(res, 200, await importer.run(user, body)); } catch (e) {
      if (!e.status) console.error('[importar]', e);
      return sendJSON(res, e.status && e.status < 600 ? e.status : 502, { error: e.status ? e.message : 'No pude leer ese enlace. Revisa que la playlist sea pública o pega la lista de canciones.' });
    }
  }
  m = /^\/api\/me\/playlists\/([a-f0-9]{12})$/.exec(p);
  const sharedOther = m && !personal.playlists(user.id).some((x) => x.id === m[1]) ? personal.findPlaylist(m[1]) : null;
  // Una playlist compartida solo la ven (y le agregan) los amigos de quien la creó.
  if (sharedOther && sharedOther.pl.shared && sharedOther.ownerId !== user.id && amigos.areFriends(user.id, sharedOther.ownerId)) {
    if (req.method === 'GET') return sendJSON(res, 200, withOwner({ ...sharedOther.pl, owner: sharedOther.ownerId }));
    if (req.method === 'PUT' || req.method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      try {
        const add = audioIds(body.add);
        return sendJSON(res, 200, withOwner(personal.changeShared(user.id, m[1], { add, remove: body.remove || [], songs: body.songs })));
      } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
    }
    if (req.method === 'DELETE') return sendJSON(res, 403, { error: 'Solo quien la creó puede borrarla' });
  }
  if (m && req.method === 'GET') {
    try { return sendJSON(res, 200, personal.playlist(user.id, m[1])); } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
  }
  if (m && (req.method === 'PUT' || req.method === 'POST')) {
    const body = await readBody(req).catch(() => ({}));
    try {
      const add = audioIds(body.add);
      const pl = personal.changePlaylist(user.id, m[1], { name: body.name, add, remove: body.remove || [], songs: body.songs,
        shared: body.shared === undefined ? undefined : !!body.shared });
      if (add.length) personal.changeSongs(user.id, { add });
      return sendJSON(res, 200, pl);
    } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
  }
  if (m && req.method === 'DELETE') {
    try { personal.deletePlaylist(user.id, m[1]); return sendJSON(res, 200, { ok: true }); } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
  }
  if (p === '/api/me/radio' && req.method === 'GET') {
    const r = personal.radio(user.id);
    return sendJSON(res, 200, { favorites: radio.pick(r.favorites), recent: radio.pick(r.recent) });
  }
  if ((p === '/api/me/radio/favorite' || p === '/api/me/radio/played') && req.method === 'POST') {
    const body = await readBody(req);
    if (!radio.get(String(body.id || ''))) return sendJSON(res, 404, { error: 'No existe esa emisora' });
    const r = p.endsWith('/favorite') ? personal.favorite(user.id, body.id, body.on !== false) : personal.listened(user.id, body.id);
    if (!p.endsWith('/favorite')) escuchas.station(user.id, body.id);
    return sendJSON(res, 200, { favorites: radio.pick(r.favorites), recent: radio.pick(r.recent) });
  }
  // Letra de una canción (.lrc junto al archivo o LRCLIB), para el karaoke del reproductor.
  m = /^\/api\/lyrics\/([a-f0-9]{16})$/.exec(p);
  if (m && req.method === 'GET') {
    const item = library.items.get(m[1]);
    if (!item || item.kind !== 'audio') return sendJSON(res, 404, { error: 'No existe' });
    const l = palabras.enhance(item, await lyrics.get(item).catch(() => null));
    // canTranslate: si hay un traductor configurado (para mostrar el botón «Traducir»).
    const canTranslate = online.lyricsTranslator !== 'off';
    return sendJSON(res, 200, l ? { found: true, ...l, canTranslate } : { found: false, synced: [], plain: null, canTranslate });
  }
  // Karaoke: GET dice si la canción ya tiene la voz separada (o cuánto falta); POST pide separarla ya.
  m = /^\/api\/karaoke\/([a-f0-9]{16})$/.exec(p);
  if (m && (req.method === 'GET' || req.method === 'POST')) {
    const item = library.items.get(m[1]);
    if (!item || item.kind !== 'audio') return sendJSON(res, 404, { error: 'No existe' });
    if (req.method === 'POST' && !karaoke.available) return sendJSON(res, 503, { error: 'El karaoke no está instalado en el server', available: false, state: 'none' });
    return sendJSON(res, 200, req.method === 'POST' ? karaoke.request(item) : karaoke.status(item));
  }
  m = /^\/karaoke\/([a-f0-9]{16})\/(instrumental|voz)\.m4a$/.exec(p);
  if (m && (req.method === 'GET' || req.method === 'HEAD')) {
    const item = library.items.get(m[1]);
    if (!item || item.kind !== 'audio' || karaoke.status(item).state !== 'ready') return sendJSON(res, 404, { error: 'Esta canción todavía no tiene karaoke' });
    const file = karaoke.file(item.id, m[2]);
    let size;
    try { size = fs.statSync(file).size; } catch { return sendJSON(res, 404, { error: 'No encontrado' }); }
    return streamFile({ file, size, mime: 'audio/mp4' }, req, res);
  }
  // Administrador: cuántas canciones tienen karaoke y cuánto ocupan.
  if (p === '/api/admin/karaoke' && req.method === 'GET') return sendJSON(res, 200, karaoke.summary(library));
  // Recursos: procesador, memoria, discos y lo que TicoVibes hace de fondo; con un botón para pausar lo de fondo.
  if (p === '/api/admin/recursos' && req.method === 'GET') {
    const k = karaoke.summary(library);
    if (!saludDiscos.last && !saludDiscos.checking) revisarDiscos();
    return sendJSON(res, 200, {
      cpu: { ...cpu.read(), threads: os.cpus().length, model: (os.cpus()[0] || {}).model || '' },
      memory: recursos.memory(), disks: recursos.disks(library, config.dataDir), uptime: Math.round(process.uptime()),
      fondo: fondo.status(), salud: saludDiscos.status(), transcodeLimits: workStatus(), http: httpMetrics.snapshot(),
      now: {
        watching: Date.now() - activity.videoLast < 90000, streams: activity.open,
        converting: hls.jobs.size + activity.transcoding, encoder: caps.encoderLabel || null,
      },
      jobs: [
        { key: 'audio', name: 'Análisis de la música', pending: Math.max(0, audioAnalysis.status.total - audioAnalysis.status.done), current: audioAnalysis.status.current },
        { key: 'marcas', name: 'Intro y créditos de las series', pending: Math.max(0, marcas.status.total - marcas.status.done), current: marcas.status.running ? 'revisando' : null },
        { key: 'miniaturas', name: 'Miniaturas al adelantar', ...trickplay.status() },
        { key: 'subtitulos', name: 'Subtítulos internos', ...embeddedSubs.status() },
        { key: 'subtitulos-ia', name: 'Subtítulos generados por IA (de noche)', pending: subgen.lib ? subgen.pendingList().length : 0,
          current: subgen.current ? `${subgen.current.title} (${subgen.current.done}/${subgen.current.total})` : null },
        { key: 'significado', name: 'Búsqueda por significado (IA)', pending: Math.max(0, significado.status_.total - significado.status_.done), current: significado.status_.running ? 'calculando' : null },
        { key: 'karaoke', name: 'Karaoke (pedido con el micrófono)', pending: k.queue, current: k.current ? k.current.title : null, urgent: true },
        { key: 'livianas', name: 'Versiones livianas', pending: Object.values(optimizer.all()).filter((j) => j.status === 'queued').length, current: optimizer.current ? (library.items.get(optimizer.current.id) || {}).title || null : null, urgent: true },
        { key: 'descargas', name: 'Descargas para ver sin internet', pending: Object.values(downloads.jobs.all()).filter((j) => j.status === 'queued').length, current: downloads.current ? 'preparando' : null, urgent: true },
        ...iaServ.jobs().map((j) => ({ key: j.key, name: `${j.name} (IA, de noche)`, pending: j.pending, current: j.current })),
      ],
    });
  }
  // Revisar los discos ahora (espacio y salud), sin esperar la revisión de cada hora.
  if (p === '/api/admin/discos/revisar' && req.method === 'POST') {
    await saludDiscos.check(recursos.disks(library, config.dataDir));
    return sendJSON(res, 200, saludDiscos.status());
  }
  if (p === '/api/admin/recursos' && req.method === 'POST') {
    const body = await readBody(req);
    if (typeof body.paused === 'boolean') {
      fondo.setPaused(body.paused);
      console.log(`[recursos] Trabajos de fondo ${body.paused ? 'en pausa' : 'reanudados'}`);
    }
    return sendJSON(res, 200, { ok: true, fondo: fondo.status() });
  }
  // Respaldos: estado, ajustes, «Respaldar ahora» y bajar uno.
  if (p === '/api/admin/respaldos' && req.method === 'GET') return sendJSON(res, 200, respaldo.status());
  if (p === '/api/admin/respaldos' && req.method === 'POST') {
    const body = await readBody(req).catch(() => ({}));
    try { respaldo.setSettings(body); } catch (err) { return sendJSON(res, 400, { error: err.message }); }
    return sendJSON(res, 200, respaldo.status());
  }
  if (p === '/api/admin/respaldos/ahora' && req.method === 'POST') {
    const last = await respaldo.run('a mano');
    return sendJSON(res, last.ok ? 200 : 500, { ...respaldo.status(), error: last.ok ? undefined : last.error });
  }
  m = /^\/api\/admin\/respaldos\/(TicoVibes-respaldo-\d{4}-\d{2}-\d{2}\.zip)$/.exec(p);
  if (m && (req.method === 'GET' || req.method === 'HEAD')) {
    const file = path.join(respaldo.settings().folder, m[1]);
    let st;
    try { st = fs.statSync(file); } catch { return sendJSON(res, 404, { error: 'Ese respaldo ya no está' }); }
    res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': st.size, 'Content-Disposition': `attachment; filename="${m[1]}"` });
    if (req.method === 'HEAD') return res.end();
    return fs.createReadStream(file).pipe(res);
  }
  m = /^\/api\/played\/([a-f0-9]{16})$/.exec(p);
  if (m && req.method === 'POST') {
    if (!library.items.has(m[1])) return sendJSON(res, 404, { error: 'No existe' });
    const body = await readBody(req).catch(() => ({}));
    const item = library.items.get(m[1]);
    escuchas.seed(user.id, personal.of(user.id).plays, library.items); // lo de antes, una sola vez y antes de sumar esta
    personal.played(user.id, m[1]);
    if (item.kind === 'audio') escuchas.song(user.id, item, { seconds: body && body.seconds });
    if (item.kind === 'audio') scrobble.started(user.id, item); // Last.fm / ListenBrainz, si la persona los conectó
    return sendJSON(res, 200, { ok: true });
  }
  // Tu año en TicoVibes: el resumen de lo que escuchó (y vio, si está en casa) en un año.
  if (p === '/api/me/resumen' && req.method === 'GET') {
    escuchas.seed(user.id, personal.of(user.id).plays, library.items);
    const years = escuchas.years(user.id);
    const now = new Date().getFullYear();
    if (!years.includes(now)) years.unshift(now);
    const year = Number(url.searchParams.get('year')) || now;
    if (year < 2000 || year > now) return sendJSON(res, 400, { error: 'Año no válido' });
    const out = summary({ escuchas, userId: user.id, year, items: library.items, radio, circle: circleOf(user.id),
      progress: publicMode ? null : meta.progressFor(user.id) });
    return sendJSON(res, 200, { ...out, years });
  }
  // ----- Escuchar juntos (Jam) -----
  if (p === '/api/jam' && req.method === 'GET') {
    const mine = jams.of(user.id);
    // Solo se ven las sesiones abiertas por amigos.
    return sendJSON(res, 200, { mine: mine ? jams.view(mine) : null,
      open: jams.list().filter((j) => (!mine || j.code !== mine.code) && amigos.areFriends(user.id, j.hostId)) });
  }
  if (p === '/api/jam' && req.method === 'POST') {
    const body = await readBody(req).catch(() => ({}));
    return sendJSON(res, 200, jams.start(user, body));
  }
  m = /^\/api\/jam\/(\d{4})(?:\/(join|leave|state|add|note))?$/.exec(p);
  if (m) {
    // Una sesión ajena solo la ve o la une un amigo de quien la abrió (el código solo no basta).
    const js = jams.sessions.get(m[1]);
    if (js && js.hostId !== user.id && !js.members.some((x) => x.userId === user.id) && !amigos.areFriends(user.id, js.hostId)) {
      return sendJSON(res, m[2] === 'join' ? 403 : 404, m[2] === 'join'
        ? { error: 'Solo los amigos de quien abrió la sesión pueden unirse. Pídele que te agregue en Perfil → Amigos.' }
        : { code: m[1], ended: true });
    }
    try {
      if (!m[2] && req.method === 'GET') {
        const v = url.searchParams.get('v');
        const s = jams.sessions.get(m[1]);
        if (!s) return sendJSON(res, 200, { code: m[1], ended: true });
        if (v == null) return sendJSON(res, 200, jams.view(s));
        let closed = false;
        req.on('close', () => { closed = true; });
        const out = await jams.wait(m[1], v);
        if (!closed) sendJSON(res, 200, out);
        return;
      }
      if (req.method === 'POST') {
        const body = await readBody(req).catch(() => ({}));
        if (m[2] === 'join') return sendJSON(res, 200, jams.join(user, m[1]));
        if (m[2] === 'leave') return sendJSON(res, 200, jams.leave(user, m[1], { all: body.all === true }));
        if (m[2] === 'add') return sendJSON(res, 200, jams.add(user, m[1], body.ids || body.id));
        if (m[2] === 'state') return sendJSON(res, 200, jams.update(user, m[1], body));
        if (m[2] === 'note') return sendJSON(res, 200, jams.note(user, m[1], body.text));
      }
    } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
  }
  // ----- Me gusta / No me gusta y recomendaciones de películas y series (como Netflix) -----
  if (p === '/api/me/ratings' && req.method === 'GET') return sendJSON(res, 200, personal.ratings(user.id));
  const rm = /^\/api\/me\/ratings\/([a-f0-9]{16})$/.exec(p);
  if (rm && (req.method === 'PUT' || req.method === 'DELETE')) {
    const it = library.items.get(rm[1]);
    // Películas, series y canciones (las canciones: para «me gusta» y las playlists inteligentes).
    const title = library.shows.get(rm[1]) || (it && ((it.kind === 'video' && it.category === 'movie') || it.kind === 'audio') ? it : null);
    if (!title) return sendJSON(res, 404, { error: 'Solo se califican películas, series y canciones' });
    const body = req.method === 'PUT' ? await readBody(req) : {};
    try { return sendJSON(res, 200, personal.rate(user.id, rm[1], req.method === 'PUT' ? body.value : 0)); }
    catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
  }
  if (p === '/api/me/recommendations' && req.method === 'GET') {
    let { items, shows } = permisos.filterLibrary({ items: [...library.items.values()].filter(Library.isMain), shows: [...library.shows.values()] }, libsOk);
    if (kidAge) ({ items, shows } = ninos.filterLibrary({ items, shows }, kidAge));
    return sendJSON(res, 200, { rows: recommend({ items, shows, progress: progressView(user.id), ratings: personal.ratings(user.id) }) });
  }
  // Tráiler propio de una película (archivo «-trailer» junto a ella o en su carpeta «trailers»).
  const tm = /^\/trailer\/([a-f0-9]{16})$/.exec(p);
  if (tm && (req.method === 'GET' || req.method === 'HEAD')) {
    const it = library.items.get(tm[1]);
    if (!it || !it.trailerFile) return sendJSON(res, 404, { error: 'Sin tráiler' });
    let st;
    try { st = fs.statSync(it.trailerFile); } catch { return sendJSON(res, 404, { error: 'Sin tráiler' }); }
    const mime = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska' }[it.trailerExt] || 'application/octet-stream';
    return streamFile({ file: it.trailerFile, size: st.size, mime }, req, res);
  }
  // Mezclas «Para ti» (diarias, Descubrimiento semanal, En repetición, Favoritas olvidadas, Nuevo para ti).
  if (p === '/api/me/mixes' && req.method === 'GET') {
    const snoozed = musica.snoozed(user.id); // «Posponer»: no sale en mezclas ni en el autoplay por 30 días
    const audio = [...library.items.values()].filter((i) => i.kind === 'audio' && !snoozed.has(i.id) && permisos.canSeeItem(i, libsOk));
    const circle = circleOf(user.id);
    return sendJSON(res, 200, { mixes: mixes.forYou({ userId: user.id, audio, mine: personal.of(user.id),
      all: personal.everyone().filter((u) => circle.has(u.userId)) }) });
  }
  // Autoplay: canciones parecidas a las últimas que sonaron, para seguir cuando se acaba la fila.
  if (p === '/api/me/autoplay' && req.method === 'GET') {
    const ids = (k, n) => String(url.searchParams.get(k) || '').split(',').filter((x) => /^[a-f0-9]{16}$/.test(x)).slice(0, n);
    const snoozed = musica.snoozed(user.id);
    const audio = [...library.items.values()].filter((i) => i.kind === 'audio' && !snoozed.has(i.id) && permisos.canSeeItem(i, libsOk));
    const size = Math.min(50, Math.max(1, Number(url.searchParams.get('size')) || 25));
    let songs = mixes.autoplay({ seeds: ids('seed', 5), exclude: ids('exclude', 300), audio, mine: personal.of(user.id), size });
    // Modo DJ: en orden de tono y tempo compatibles, con el cruce de cada paso (segundos y dónde empieza).
    if (url.searchParams.get('dj') === '1') {
      const from = library.items.get(ids('seed', 1)[0]);
      const items = dj.djOrder(from, songs.map((id) => library.items.get(id)).filter(Boolean));
      songs = items.map((i) => i.id);
      const mix = [from, ...items].slice(0, -1).map((a, i) => ({ from: a ? a.id : null, to: items[i].id, ...dj.transition(a, items[i]) }));
      return sendJSON(res, 200, { songs, mix });
    }
    return sendJSON(res, 200, { songs });
  }
  if (p === '/api/explore' && req.method === 'GET') {
    // Recorre y ordena toda la biblioteca: se guarda por persona un momento (20 s) mientras nada cambie.
    const out = exploreMemo.get(`${user.id}|${kidAge || ''}|${publicMode ? 1 : 0}`, libSig(libsOk), () => {
      let items = [...library.items.values()].filter((i) => Library.isMain(i) && permisos.canSeeItem(i, libsOk));
      if (publicMode) items = items.filter((i) => i.kind === 'audio');
      if (kidAge) items = items.filter((i) => ninos.allowedItem(i, (id) => library.get(id), kidAge));
      // Explorar solo mezcla lo de la persona y sus amigos (lo más escuchado, lo que ven, sus bibliotecas).
      const circle = circleOf(user.id);
      const list = users.list().filter((u) => circle.has(u.id)).map((u) => ({ id: u.id, name: u.name }));
      const r = explore({ userId: user.id, items, personal, progressOf: (id) => meta.progressFor(id), userList: list,
        only: circle });
      if (publicMode) { r.topVideo = []; r.watching = []; }
      r.charts = charts.summary();
      return r;
    });
    return sendJSON(res, 200, out);
  }
  // Top 100 de Apple Music y Spotify: la lista completa, con qué canciones ya están en la biblioteca.
  m = /^\/api\/charts\/([\w-]{1,40})$/.exec(p);
  if (m && req.method === 'GET') {
    const l = charts.list(m[1]);
    return l ? sendJSON(res, 200, l) : sendJSON(res, 404, { error: 'No existe esa lista' });
  }

  // ----- Radio en vivo -----
  if (p === '/api/radio/countries' && req.method === 'GET') return sendJSON(res, 200, { countries: radio.countries() });
  if (p === '/api/radio/featured' && req.method === 'GET') return sendJSON(res, 200, { stations: radio.featured() });
  if (p === '/api/radio/find' && req.method === 'GET') return sendJSON(res, 200, { stations: await radio.find(url.searchParams.get('q') || '') });
  m = /^\/api\/radio\/country\/([A-Za-z]{2})$/.exec(p);
  if (m && req.method === 'GET') {
    try { return sendJSON(res, 200, { stations: await radio.byCountry(m[1]) }); } catch (e) { return sendJSON(res, e.status || 502, { error: e.message }); }
  }
  // ---------- TV en vivo ----------
  if (p === '/api/tv' && req.method === 'GET') {
    // Con guía: cada canal trae lo que pasa ahora y lo que sigue. Sin guía, la lista queda como siempre.
    return sendJSON(res, 200, { channels: tv.publicList().map((c) => ({ ...c, ...(guia.nowNext(c.id) || {}) })), guide: guia.programs.size > 0 });
  }
  if (await videoBRoutes(req, res, url, p, user, kidAge, publicMode)) return;
  if (p === '/api/tv/admin' && req.method === 'GET') return sendJSON(res, 200, { channels: tv.adminList() });
  if (p === '/api/tv/catalog' && req.method === 'GET') return sendJSON(res, 200, { channels: tv.catalog() });
  if (p === '/api/tv' && req.method === 'POST') {
    try { return sendJSON(res, 201, tv.admin(tv.add(await readBody(req)))); } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
  }
  if (p === '/api/tv/order' && req.method === 'PUT') {
    tv.reorder((await readBody(req)).ids);
    return sendJSON(res, 200, { channels: tv.adminList() });
  }
  m = /^\/api\/tv\/([a-f0-9]{12})(?:\/(logo|live))?$/.exec(p);
  if (m && m[2] === 'logo' && req.method === 'GET') {
    const file = await tv.logo(m[1]);
    if (!file) return sendJSON(res, 404, { error: 'Sin logo' });
    return serveFile(file, req, res, { 'Content-Type': tv.logoType(file), 'Cache-Control': 'max-age=86400' });
  }
  if (m && m[2] === 'live' && req.method === 'GET') {
    try { return sendJSON(res, 200, await tv.live(m[1])); } catch (e) { return sendJSON(res, e.status || 500, { error: e.message }); }
  }
  if (m && !m[2] && req.method === 'PUT') {
    try { return sendJSON(res, 200, tv.admin(tv.update(m[1], await readBody(req)))); } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
  }
  if (m && !m[2] && req.method === 'DELETE') {
    try { tv.remove(m[1]); return sendJSON(res, 200, { ok: true }); } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
  }
  m = /^\/tv\/([a-f0-9]{12})$/.exec(p);
  if (m && (req.method === 'GET' || req.method === 'HEAD')) {
    if (!ffmpegAvailable) return sendJSON(res, 503, { error: 'Hace falta ffmpeg para ver la TV en la web' });
    return tv.stream(m[1], req, res);
  }
  if (p === '/api/radio' && req.method === 'GET') return sendJSON(res, 200, { stations: radio.publicList() });
  if (p === '/api/radio' && req.method === 'POST') {
    try { return sendJSON(res, 201, radio.public(radio.add(await readBody(req)))); } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
  }
  if (p === '/api/radio/order' && req.method === 'PUT') {
    radio.reorder((await readBody(req)).ids);
    return sendJSON(res, 200, { stations: radio.publicList() });
  }
  if (p === '/api/radio/catalog' && req.method === 'GET') return sendJSON(res, 200, { stations: radio.catalog() });
  if (p === '/api/radio/search' && req.method === 'GET') {
    try {
      return sendJSON(res, 200, { results: await radio.search({ q: url.searchParams.get('q') || '', country: url.searchParams.get('country') || '' }) });
    } catch (e) { return sendJSON(res, e.status || 502, { error: e.message }); }
  }
  m = /^\/api\/radio\/([a-f0-9]{12})(?:\/(logo|now|video))?$/.exec(p);
  // /logo, /now y /video solo se leen (antes un PUT a /now llegaba a "cambiar emisora" sin ser administrador).
  if (m && m[2] && req.method !== 'GET' && req.method !== 'HEAD') return sendJSON(res, 405, { error: 'Método no permitido' });
  if (m && m[2] === 'logo') {
    const file = await radio.logo(m[1]);
    if (!file) return sendJSON(res, 404, { error: 'Sin logo' });
    return serveFile(file, req, res, { 'Content-Type': radio.logoType(file), 'Cache-Control': 'max-age=86400' });
  }
  if (m && m[2] === 'now') {
    try { return sendJSON(res, 200, await radio.nowPlaying(m[1])); } catch (e) { return sendJSON(res, e.status || 500, { error: e.message }); }
  }
  if (m && m[2] === 'video') {
    try { return sendJSON(res, 200, await radio.video(m[1])); } catch (e) { return sendJSON(res, e.status || 500, { error: e.message }); }
  }
  if (m && req.method === 'PUT') {
    try { return sendJSON(res, 200, radio.public(radio.update(m[1], await readBody(req)))); } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
  }
  if (m && req.method === 'DELETE') {
    try { radio.remove(m[1]); return sendJSON(res, 200, { ok: true }); } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }); }
  }
  m = /^\/radio\/([a-f0-9]{12})$/.exec(p);
  if (m) return radio.stream(m[1], req, res);

  if (p === '/api/progress' && req.method === 'GET') return sendJSON(res, 200, progressView(user.id));
  m = /^\/api\/progress\/([a-f0-9]{16})$/.exec(p);
  if (m && req.method === 'POST') {
    if (!library.items.has(m[1])) return sendJSON(res, 404, { error: 'No existe' });
    const body = await readBody(req);
    const before = meta.progressFor(user.id)[m[1]];
    // Las versiones de un título (4K, 1080p, doblada) comparten un solo progreso.
    const ids = library.versionsOf(m[1]).map((i) => i.id);
    if (body.reset) meta.resetProgress(user.id, ids);
    // «Quitar de Continuar viendo»: se esconde, pero el minuto se guarda.
    else if (body.hide) meta.hideProgress(user.id, ids);
    else meta.saveProgress(user.id, m[1], Number(body.t), Number(body.duration), Number(body.updatedAt) || null);
    // Señales para la casa (pausa, seguir y créditos). Lo guardado sin conexión y mandado después no cuenta.
    if (!body.reset && !(Number(body.updatedAt) > 0 && Date.now() - Number(body.updatedAt) > 60000)) {
      const it = library.items.get(m[1]);
      const sess = control.sessions.get(`${user.id}:${it.id}`);
      const paused = body.paused === true || body.estado === 'pausa' ? true : body.paused === false || body.estado === 'viendo' ? false : undefined;
      try {
        casa.progress({ user, item: it, label: itemLabel(it), device: sess ? sess.device : '', remote: sess ? sess.remote : remote,
          show: it.showId ? library.shows.get(it.showId) : null }, Number(body.t) || 0, Number(body.duration) || 0, paused);
      } catch (err) { console.error('[casa]', err.message); }
    }
    // Terminó de ver una película o un episodio: se marca en Trakt (si la persona conectó su cuenta).
    const after = meta.progressFor(user.id)[m[1]];
    const it = library.items.get(m[1]);
    if (it && it.kind === 'video' && after && after.finished && !(before && before.finished)) {
      Promise.resolve(trakt.watched(user.id, it, it.showId ? library.shows.get(it.showId) : null)).catch(() => {});
    }
    return sendJSON(res, 200, { ok: true });
  }

  // ----- Sagas (colecciones de TMDB) y las películas que faltan -----
  if (p === '/api/sagas' && req.method === 'GET') {
    const visible = (it) => !kidAge || ninos.allowedItem(it, (id) => library.get(id), kidAge);
    const mine = requests.visibleTo(user);
    const sagas = online.sagas(library, visible).map((sg) => ({
      ...sg,
      // Los perfiles infantiles no ven ni piden lo que falta (no se sabe la edad de esas películas).
      missing: kidAge ? [] : sg.missing.map((x) => {
        const r = mine.find((q) => q.extId === `tmdb:movie:${x.tmdbId}`);
        return r ? { ...x, request: { id: r.id, status: r.status } } : x;
      }),
    }));
    return sendJSON(res, 200, { sagas });
  }
  m = /^\/api\/sagas\/(\d{1,10})\/poster$/.exec(p);
  if (m && (req.method === 'GET' || req.method === 'HEAD')) {
    const file = online.sagaImage(Number(m[1]), url.searchParams.get('type'));
    if (!file || !fs.existsSync(file)) return sendJSON(res, 404, { error: 'Sin imagen' });
    return serveFile(file, req, res, { 'Cache-Control': 'private, max-age=86400' });
  }

  // HLS para la app de iPhone: /hls/:id/:calidad/index.m3u8 y /hls/:id/:calidad/seg-N.ts
  m = /^\/hls\/([a-f0-9]{16})\/(\w+)\/(index\.m3u8|seg-(\d+)\.ts)$/.exec(p);
  if (m) {
    const item = library.items.get(m[1]);
    if (!item) return sendJSON(res, 404, { error: 'No existe' });
    if (!ffmpegAvailable) return sendJSON(res, 415, { error: 'Esto necesita ffmpeg instalado en el servidor' });
    const quality = req.tvQuality || (QUALITIES[m[2]] ? m[2] : '1080'); // ya con el tope de fuera de casa
    const audioTrack = Math.max(0, Math.floor(Number(url.searchParams.get('a')) || 0)); // idioma del audio
    const voz = item.kind === 'video' && url.searchParams.get('voz') === '1'; // realce de diálogos y volumen parejo
    if (m[3] === 'index.m3u8') {
      const duration = await hls.duration(item);
      if (!duration) return sendJSON(res, 500, { error: 'No se pudo leer la duración' });
      // El token viaja en cada trozo porque el reproductor no siempre manda la cabecera.
      const token = url.searchParams.get('token');
      const qs = new URLSearchParams();
      if (token) qs.set('token', token);
      if (audioTrack > 0) qs.set('a', String(audioTrack));
      if (voz) qs.set('voz', '1');
      const query = qs.toString() ? `?${qs}` : '';
      if (item.kind === 'video') { trickplay.request(item); embeddedSubs.request(item); }
      // CORS: el Chromecast pide la lista y los trozos desde su propia página (llevan el token).
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' });
      return res.end(playlist(duration, query));
    }
    const file = await hls.segment(item, quality, Number(m[4]), audioTrack, voz);
    if (!file) return sendJSON(res, 503, { error: 'No se pudo convertir este trozo' });
    return serveFile(file, req, res, { 'Content-Type': 'video/mp2t', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' });
  }

  m = /^\/stream\/([a-f0-9]{16})$/.exec(p);
  if (m) {
    const item = library.items.get(m[1]);
    if (!item) return sendJSON(res, 404, { error: 'No existe' });
    return streamItem(item, req, res, url);
  }

  sendJSON(res, 404, { error: 'No encontrado' });
}

// Progreso de una persona como lo ven las apps: un solo progreso por título aunque haya varias versiones.
// Los grupos de versiones solo cambian al escanear: se guardan en vez de recorrer toda la biblioteca cada vez.
const groupsMemo = new Memo({ max: 1, ttl: 60000 });
function progressView(userId) {
  const groups = groupsMemo.get('g', `${library.scannedAt}|${library.items.size}`, () => {
    const out = [];
    for (const it of library.items.values()) if (it.versionIds) out.push(it.versionIds);
    return out;
  });
  return meta.progressView(userId, groups);
}

// ---------- La biblioteca ya armada (src/memo.js) ----------
// La biblioteca «pública» de todos (sin filtros por persona) se arma una vez y sirve para todas las personas.
const baseMemo = new Memo({ max: 1, ttl: 30000 });
const exploreMemo = new Memo({ max: 12, ttl: 20000, counter: 'all' });
const libraryMemo = new Memo({ max: 6, ttl: 30000 });
const catalogHistory = new CatalogHistory();
const catalogScope = (user, libs, age, publicMode) => JSON.stringify([user.id, !!publicMode, age || null, libs ? [...libs].sort() : null]);
const statusSig = () => `${library.scannedAt}|${library.items.size}|${library.shows.size}|${JSON.stringify(library.status)}|${JSON.stringify(meta.status)}|${JSON.stringify(online.status)}`;
const libSig = (libsOk) => `${statusSig()}|${libsOk ? [...libsOk].join(',') : '*'}`;
function libraryBase() { return baseMemo.get('base', statusSig(), () => library.toJSON()); }
// Lo pesado, ya como texto JSON (sin la llave que cierra, para pegarle después lo liviano) y con su huella.
function sendLibrary(req, res, heavy, light, scope) {
  const url = new URL(req.url, 'http://localhost');
  const page = pageSpec(url);
  res.setHeader('X-Tico-Catalog-Tag', heavy.tag);
  if (page === false) return sendJSON(res, 400, { error: 'Paginación inválida (limit: 1–2000, offset: entero positivo o cero)' });
  // La huella cubre el catálogo autorizado de esta petición, nunca el de otro usuario o perfil.
  if (page) {
    if (!pageMatches(url, heavy.tag)) return sendJSON(res, 409, { error: 'El catálogo cambió; reinicia la paginación' });
    const out = pageOf(heavy, light, page);
    return sendBigJSON(req, res, out);
  }
  const tail = Buffer.from(`,${JSON.stringify(light).slice(1)}`);
  const etag = etagOf(heavy.hash, tail);
  const wantsDelta = req.method === 'GET' && req.headers['x-tico-catalog-delta'] === '1';
  let patch = null;
  if (wantsDelta) {
    patch = catalogHistory.delta(scope, req.headers['x-tico-catalog-tag'], heavy);
    catalogHistory.remember(scope, heavy);
  }
  if (req.headers['if-none-match'] === etag) return sendBigBuffer(req, res, tail, etag);
  // Si solo cambió el estado liviano, no vuelvas a transferir decenas de miles de títulos.
  // Solo se usa por clientes que mandan la huella explícitamente; las apps antiguas reciben todo.
  if (req.method === 'GET' && unchanged(heavy, req.headers['x-tico-catalog-tag'])) {
    res.setHeader('X-Tico-Full-ETag', etag);
    return sendJSON(res, 200, { ...light, catalogUnchanged: true });
  }
  if (patch) {
    res.setHeader('X-Tico-Full-ETag', etag);
    return sendJSON(res, 200, { ...patch, ...light });
  }
  return sendBigBuffer(req, res, heavy.buf, etag, tail);
}

// Dos calificaciones a la vez: la de TMDB (rating) y la de la familia (familia: { pct, n }), que sale de los
// 👍/👎 de la persona y de sus amigos (nunca de quien no es su amigo, y sin decir quién votó qué).
function withFamilyRatings(all, user) {
  const circle = circleOf(user.id);
  const votes = new Map(); // id -> [a favor, total]
  for (const u of personal.everyone()) {
    if (!circle.has(u.userId)) continue;
    for (const [id, v] of Object.entries(u.ratings || {})) {
      const c = votes.get(id) || [0, 0];
      c[1]++; if (v > 0) c[0]++;
      votes.set(id, c);
    }
  }
  if (!votes.size) return all;
  const add = (x) => { const c = votes.get(x.id); return c ? { ...x, familia: { pct: Math.round((c[0] / c[1]) * 100), n: c[1] } } : x; };
  return { ...all, items: all.items.map((it) => (it.kind === 'video' ? add(it) : it)), shows: all.shows.map(add) };
}

// ---------- Video y TV en vivo (ideas 8 a 19) ----------
// Guía de programación, canales propios 24/7, filas de Inicio, escenas, clips, modo cine, trivia, grabaciones,
// Trakt/Letterboxd y fondos para el protector de pantalla. Devuelve true si atendió el pedido.
const wantsJson = (res, status, body) => (sendJSON(res, status, body), true);
const sendErr = (res, e) => wantsJson(res, e.status || 400, { error: e.message });
// Cómo se llama un título en las escenas y clips.
function titleLabel(id) {
  const it = library.items.get(id);
  if (!it) return null;
  if (it.showId) return { title: it.showName || 'Serie', sub: `T${it.season} E${it.episode}${it.title ? ` · ${it.title}` : ''}` };
  return { title: it.title, sub: it.year ? String(it.year) : null };
}
escenas.itemOf = (id) => { const it = library.items.get(id); if (!it) return null; const file = existingPath(it.file); return file ? { ...it, file } : null; };
// Cuando termina una grabación: la carpeta entra como biblioteca «Grabaciones de TV» (si no estaba) y se escanea.
grabador.onDone = () => {
  const dir = path.resolve(grabador.folder());
  const list = libStore.get('list');
  let lib = list.find((l) => l.paths.some((x) => path.resolve(x) === dir));
  if (!lib) {
    lib = { id: crypto.randomBytes(6).toString('hex'), name: 'Grabaciones de TV', type: 'movies', paths: [dir] };
    saveLibraries([...list, lib]);
  }
  library.scan(lib.id).catch((e) => console.error('[grabar]', e.message));
};

async function videoBRoutes(req, res, url, p, user, kidAge, publicMode) {
  const method = req.method;
  const showOf = (id) => library.shows.get(id);
  const canSee = (it) => !!it && (!kidAge || ninos.allowedItem(it, showOf, kidAge));
  const mine = () => {
    const all = { items: [...library.items.values()], shows: [...library.shows.values()] };
    return kidAge ? ninos.filterLibrary(all, kidAge) : all;
  };
  let m;

  // ----- Guía de programación (XMLTV) -----
  if (p === '/api/tv/guia' && method === 'GET') {
    return wantsJson(res, 200, { channels: guia.nowAll(tv.list().map((c) => c.id)), configured: guia.configured() });
  }
  if (p === '/api/tv/guia/grilla' && method === 'GET') {
    const hours = Number(url.searchParams.get('horas')) || 6;
    const grid = guia.grid(tv.list().map((c) => c.id), hours);
    // Los canales propios 24/7 también salen en la grilla (su horario se calcula).
    if (!publicMode) {
      grid.propios = canales.list().map((c) => {
        const items = canales.itemsOf(c, library).filter(canSee);
        const sched = canales.schedule(c, items, 40, grid.from).filter((x) => x.startsAt < grid.to);
        return { id: c.id, name: c.name, programs: sched.map((x) => ({ title: progTitle(x.item), itemId: x.item.id, start: x.startsAt, stop: x.endsAt })) };
      }).filter((c) => c.programs.length);
    }
    return wantsJson(res, 200, grid);
  }
  if (p === '/api/admin/guia' && method === 'GET') return wantsJson(res, 200, guia.adminView());
  if (p === '/api/admin/guia' && method === 'PUT') {
    try { const out = guia.saveSettings(await readBody(req)); if (guia.configured()) guia.refresh().catch(() => {}); return wantsJson(res, 200, out); } catch (e) { return sendErr(res, e); }
  }
  if (p === '/api/admin/guia/actualizar' && method === 'POST') {
    if (!guia.configured()) return wantsJson(res, 409, { error: 'Primero ponga la dirección de la guía (XMLTV)' });
    await guia.refresh();
    return wantsJson(res, 200, guia.adminView());
  }

  // ----- Canales propios 24/7 -----
  if (p === '/api/canales' && method === 'GET') {
    const list = canales.list().map((c) => {
      const all = canales.itemsOf(c, library);
      const items = all.filter(canSee);
      // Un perfil infantil solo ve los canales donde todo le toca.
      return items.length && items.length === all.length ? (user.admin ? canales.admin(c, items) : canales.view(c, items)) : null;
    }).filter(Boolean);
    return wantsJson(res, 200, { channels: list });
  }
  if (p === '/api/canales' && method === 'POST') {
    try { const c = canales.add(await readBody(req)); return wantsJson(res, 201, canales.admin(c, canales.itemsOf(c, library))); } catch (e) { return sendErr(res, e); }
  }
  if (p === '/api/canales/opciones' && method === 'GET') return wantsJson(res, 200, canalChoices(library));
  m = /^\/api\/canales\/([a-f0-9]{12})(\/ahora)?$/.exec(p);
  if (m) {
    const c = canales.get(m[1]);
    if (!c) return wantsJson(res, 404, { error: 'No existe ese canal' });
    if (m[2] && method === 'GET') {
      const items = canales.itemsOf(c, library).filter(canSee);
      const sched = canales.schedule(c, items, 3);
      if (!sched.length) return wantsJson(res, 404, { error: 'Este canal no tiene nada que pasar' });
      const cur = sched[0];
      const it = cur.item;
      return wantsJson(res, 200, { channel: { id: c.id, name: c.name }, itemId: it.id, title: progTitle(it), offset: cur.offset,
        startsAt: cur.startsAt, endsAt: cur.endsAt, serverTime: Date.now(), item: publicItem(it),
        next: sched.slice(1).map((x) => ({ itemId: x.item.id, title: progTitle(x.item), start: x.startsAt, stop: x.endsAt })) });
    }
    if (!m[2] && method === 'PUT') { try { const u = canales.update(c.id, await readBody(req)); return wantsJson(res, 200, canales.admin(u, canales.itemsOf(u, library))); } catch (e) { return sendErr(res, e); } }
    if (!m[2] && method === 'DELETE') { try { canales.remove(c.id); return wantsJson(res, 200, { ok: true }); } catch (e) { return sendErr(res, e); } }
  }

  // ----- Filas de Inicio (temporada y las que arma el administrador) -----
  if (p === '/api/inicio' && method === 'GET') {
    const lib = mine();
    const at = user.admin && url.searchParams.get('fecha') ? Date.parse(`${url.searchParams.get('fecha')}T12:00:00-06:00`) || Date.now() : Date.now();
    return wantsJson(res, 200, { rows: filas.home(lib, at) });
  }
  if (p === '/api/admin/inicio' && method === 'GET') return wantsJson(res, 200, filas.adminView(mine()));
  if (p === '/api/admin/inicio' && method === 'PUT') {
    try { filas.save(await readBody(req)); return wantsJson(res, 200, filas.adminView(mine())); } catch (e) { return sendErr(res, e); }
  }

  // ----- Escenas compartidas (solo en casa o por Tailscale) -----
  const isFriend = (id) => amigos.areFriends(user.id, id);
  const sceneCtx = { areFriends: (a, b) => amigos.areFriends(a, b), label: titleLabel,
    name: (id) => { const u = users.get(id); return u ? u.name : 'Alguien'; }, visible: (id) => canSee(library.items.get(id)) };
  if (p === '/api/escenas' && method === 'GET') return wantsJson(res, 200, escenas.forUser(user.id, sceneCtx));
  if (p === '/api/escenas' && method === 'POST') {
    const body = await readBody(req);
    const it = library.items.get(body.itemId);
    if (!canSee(it)) return wantsJson(res, 404, { error: 'No existe' });
    try {
      const sc = escenas.create({ userId: user.id, item: it, start: body.start, end: body.end, note: body.note, to: body.to, isFriend });
      return wantsJson(res, 201, escenas.view(sc, { ...sceneCtx, me: user.id }));
    } catch (e) { return sendErr(res, e); }
  }
  m = /^\/api\/escenas\/([a-f0-9]{12})$/.exec(p);
  if (m && method === 'PUT') {
    try { const sc = escenas.share(user.id, m[1], (await readBody(req)).to, isFriend); return wantsJson(res, 200, escenas.view(sc, { ...sceneCtx, me: user.id })); } catch (e) { return sendErr(res, e); }
  }
  if (m && method === 'DELETE') { try { escenas.remove(user.id, m[1], user.admin); return wantsJson(res, 200, { ok: true }); } catch (e) { return sendErr(res, e); } }
  m = /^\/escena\/([a-f0-9]{12})\.mp4$/.exec(p);
  if (m && (method === 'GET' || method === 'HEAD')) {
    const sc = escenas.get(m[1]);
    if (!sc || sc.status !== 'lista' || !escenas.canSee(sc, user.id, sceneCtx.areFriends) || !canSee(library.items.get(sc.itemId))) return wantsJson(res, 404, { error: 'No existe' });
    let st;
    try { st = fs.statSync(escenas.file(sc)); } catch { return wantsJson(res, 404, { error: 'No existe' }); }
    streamFile({ file: escenas.file(sc), size: st.size, mime: 'video/mp4' }, req, res);
    return true;
  }

  // ----- Feed vertical de clips (pestaña opcional del celular) -----
  if (p === '/api/clips' && method === 'GET') {
    const { shared, mine: own } = escenas.forUser(user.id, sceneCtx);
    const lib = mine();
    const trailers = lib.items.filter((i) => i.kind === 'video' && i.category === 'movie' && i.trailerFile);
    return wantsJson(res, 200, { clips: clipsFeed({ scenes: [...shared, ...own.filter((x) => x.url)], trailers }) });
  }

  // ----- Modo cine: tráilers antes de la película -----
  m = /^\/api\/cine\/([a-f0-9]{16})$/.exec(p);
  if (m && method === 'GET') {
    const it = library.items.get(m[1]);
    if (!canSee(it)) return wantsJson(res, 404, { error: 'No existe' });
    const prefs = users.private(user).video || {};
    const count = Number(url.searchParams.get('n')) || prefs.cinemaCount || 2;
    return wantsJson(res, 200, { on: !!prefs.cinema, trailers: cinemaTrailers({ movie: it, movies: mine().items, progress: meta.progressFor(user.id), count }) });
  }

  // ----- Trivia -----
  if (p === '/api/trivia' && method === 'POST') {
    const body = await readBody(req);
    const lib = mine();
    const titles = [...lib.items.filter((i) => i.kind === 'video' && i.category === 'movie'), ...lib.shows.map((s) => ({ ...s, title: s.name }))];
    try { return wantsJson(res, 201, trivia.create(user, titles, { count: body.count })); } catch (e) { return sendErr(res, e); }
  }
  m = /^\/api\/trivia\/(\d{4})(?:\/(unirse|salir|responder|empezar|siguiente|otra))?$/.exec(p);
  if (m) {
    try {
      if (!m[2] && method === 'GET') return wantsJson(res, 200, trivia.view(trivia.get(m[1]), user.id));
      if (m[2] === 'unirse' && method === 'POST') return wantsJson(res, 200, trivia.join(user, m[1]));
      if (m[2] === 'salir' && method === 'POST') { trivia.leave(user, m[1]); return wantsJson(res, 200, { ok: true }); }
      if (m[2] === 'responder' && method === 'POST') return wantsJson(res, 200, trivia.answer(user, m[1], await readBody(req)));
      if (['empezar', 'siguiente', 'otra'].includes(m[2]) && method === 'POST') return wantsJson(res, 200, trivia.control(user, m[1], m[2]));
    } catch (e) { return sendErr(res, e); }
  }

  // ----- Grabar TV en vivo -----
  if (p === '/api/grabaciones' && method === 'GET') {
    return wantsJson(res, 200, { recordings: grabador.forUser(user), channels: tv.publicList().filter((c) => c.grabable).map((c) => ({ id: c.id, name: c.name })),
      ffmpeg: ffmpegAvailable });
  }
  if (p === '/api/grabaciones' && method === 'POST') {
    if (!ffmpegAvailable) return wantsJson(res, 503, { error: 'Hace falta ffmpeg en el server para grabar' });
    try { return wantsJson(res, 201, grabador.view(grabador.schedule(user, await readBody(req)))); } catch (e) { return sendErr(res, e); }
  }
  m = /^\/api\/grabaciones\/([a-f0-9]{12})$/.exec(p);
  if (m && method === 'DELETE') { try { const r = grabador.cancel(user, m[1]); return wantsJson(res, 200, r ? grabador.view(r) : { ok: true }); } catch (e) { return sendErr(res, e); } }
  if (p === '/api/admin/grabaciones' && method === 'GET') return wantsJson(res, 200, { folder: grabador.folder() });
  if (p === '/api/admin/grabaciones' && method === 'PUT') { try { return wantsJson(res, 200, { folder: grabador.setFolder((await readBody(req)).folder) }); } catch (e) { return sendErr(res, e); } }

  // ----- Trakt y Letterboxd -----
  if (p === '/api/me/trakt' && method === 'GET') {
    const st = trakt.status(user.id);
    if (st.pending) { try { return wantsJson(res, 200, await trakt.poll(user.id)); } catch { /* sin internet */ } }
    return wantsJson(res, 200, st);
  }
  if (p === '/api/me/trakt' && method === 'POST') { try { return wantsJson(res, 200, await trakt.connect(user.id)); } catch (e) { return sendErr(res, e); } }
  if (p === '/api/me/trakt' && method === 'DELETE') { trakt.disconnect(user.id); return wantsJson(res, 200, trakt.status(user.id)); }
  if (p === '/api/me/trakt/sincronizar' && method === 'POST') {
    const done = Object.entries(meta.progressFor(user.id)).filter(([, v]) => v.finished)
      .map(([id, v]) => ({ item: library.items.get(id), at: v.updatedAt })).filter((e) => e.item && e.item.kind === 'video')
      .map((e) => ({ ...e, show: e.item.showId ? library.shows.get(e.item.showId) : null }));
    try { return wantsJson(res, 200, await trakt.syncAll(user.id, done)); } catch (e) { return sendErr(res, e); }
  }
  if (p === '/api/me/letterboxd.csv' && method === 'GET') {
    const ratings = personal.ratings(user.id);
    const rows = Object.entries(meta.progressFor(user.id)).filter(([, v]) => v.finished)
      .map(([id, v]) => ({ item: library.items.get(id), at: v.updatedAt || Date.now(), rating: ratings[id] }))
      .filter((e) => e.item && e.item.category === 'movie').sort((a, b) => a.at - b.at);
    const csv = letterboxdCsv(rows);
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="ticovibes-letterboxd.csv"', 'Cache-Control': 'no-store' });
    res.end(csv);
    return true;
  }
  if (p === '/api/admin/trakt' && method === 'GET') return wantsJson(res, 200, trakt.adminSettings());
  if (p === '/api/admin/trakt' && method === 'PUT') return wantsJson(res, 200, trakt.saveSettings(await readBody(req)));

  // ----- Fondos para el protector de pantalla (Fire TV y web) -----
  if (p === '/api/fondos' && method === 'GET') {
    const lib = mine();
    const pick = [...lib.items.filter((i) => i.kind === 'video' && i.category === 'movie' && i.backdropFile), ...lib.shows.filter((s) => s.backdropFile)];
    for (let i = pick.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [pick[i], pick[j]] = [pick[j], pick[i]]; }
    return wantsJson(res, 200, { fondos: pick.slice(0, 40).map((t) => ({ id: t.id, title: t.title || t.name, year: t.year || null,
      tagline: t.tagline || null, image: `/art/${t.id}?type=backdrop`, kind: t.category === 'movie' ? 'movie' : 'show' })) });
  }
  return false;
}
// Lo mismo que /api/library dice de un video (sin rutas del disco).
function publicItem(it) {
  const out = {};
  for (const [k, v] of Object.entries(it)) if (!['file', 'dir', 'imageFile', 'subFiles', 'trailerFile', 'backdropFile', 'tmdbRecs', 'onlineImage', 'iaImage'].includes(k)) out[k] = v;
  return out;
}
// Pedacito de una canción en MP3 (Adivina la canción): sin el nombre del archivo ni el id, para no soplar la respuesta.
function sendClip(item, start, seconds, req, res) {
  if (!ffmpegAvailable) return sendJSON(res, 503, { error: 'Falta ffmpeg en el server' });
  res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-store' });
  if (req.method === 'HEAD') return res.end();
  const fadeOut = Math.max(0, seconds - 0.8);
  const child = require('child_process').spawn(process.env.FFMPEG_PATH || 'ffmpeg', ['-hide_banner', '-loglevel', 'error',
    '-ss', String(start), '-t', String(seconds), '-i', item.file, '-vn', '-ac', '2',
    '-af', `afade=t=in:d=0.4,afade=t=out:st=${fadeOut}:d=0.8`, '-c:a', 'libmp3lame', '-b:a', '160k', '-f', 'mp3', 'pipe:1'],
  { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  child.stdout.pipe(res);
  child.on('error', () => res.end());
  res.on('close', () => child.kill('SIGKILL'));
}

async function streamItem(item, req, res, url) {
  // ?q=1080|720|480 pide una versión más liviana, convertida al vuelo.
  // ?direct=1 manda el archivo original con Range aunque sea mkv/avi (apps con reproductor
  // propio, como ExoPlayer en Android/Fire TV, lo leen sin convertir).
  // ?voz=1: realce de diálogos y volumen parejo (hay que rearmar el audio; el video se copia si se puede).
  const voz = item.kind === 'video' && url.searchParams.get('voz') === '1';
  if (url.searchParams.get('direct') && !voz) return streamFile(item, req, res);
  // ?stereo=1 (solo música): copia AAC estéreo para navegadores que no reproducen Dolby Atmos/E-AC-3/TrueHD.
  // Las apps y Safari piden el archivo normal, que va tal cual (con su Atmos intacto).
  if (url.searchParams.get('stereo') && item.kind === 'audio') {
    if (!ffmpegAvailable) return sendJSON(res, 415, { error: 'Esto necesita ffmpeg instalado en el servidor' });
    const source = existingPath(item.file);
    if (!source) {
      console.error(`Falta el archivo: ${item.file}`);
      return sendJSON(res, 404, { error: 'El archivo ya no está en el disco. Vuelve a escanear la biblioteca.' });
    }
    item = { ...item, file: source };
    const out = path.join(config.dataDir, 'stereo', `${item.id}.m4a`);
    let fresh = false;
    try { fresh = fs.statSync(out).mtimeMs >= item.mtime; } catch {}
    if ((!fresh || url.searchParams.get('live')) && url.searchParams.get('alexa')) {
      // Alexa: suena ya en MP3 en vivo; la copia AAC queda lista para la próxima vez.
      // &t=segundos empieza más adelante (para "Alexa, continúa" mientras la copia no está).
      if (!fresh) makeStereo(item.file, out).catch((e) => console.error('Copia estéreo:', e.message));
      return streamLiveMp3(item.file, req, res, Math.max(0, Number(url.searchParams.get('t')) || 0));
    }
    if (!fresh) {
      try { await makeStereo(item.file, out); } catch (e) {
        console.error(`No se pudo convertir ${item.file}: ${e.message}`);
        return sendJSON(res, 500, { error: `No se pudo convertir: ${e.message}` });
      }
    }
    return streamFile({ file: out, size: fs.statSync(out).size, mime: 'audio/mp4' }, req, res);
  }
  // ?v=liviana usa la versión 1080p preparada por adelantado (MP4 normal, se adelanta sin convertir).
  if (url.searchParams.get('v') === 'liviana' && !voz) {
    const file = optimizer.ready(item.id);
    if (!file) return sendJSON(res, 404, { error: 'La versión liviana no está lista' });
    return streamFile({ file, size: fs.statSync(file).size, mime: 'video/mp4' }, req, res);
  }
  // ?v=mejorada: la versión con la imagen mejorada que se preparó de noche (src/ia-mejorar.js).
  if (url.searchParams.get('v') === 'mejorada') {
    const f = iaServ.stream(item);
    if (!f) return sendJSON(res, 404, { error: 'La versión mejorada no está lista' });
    return streamFile(f, req, res);
  }
  const q = url.searchParams.get('q');
  const quality = item.kind === 'video' && QUALITIES[q] ? q : 'original';
  // ?a=N: otra pista de audio (otro idioma). El archivo trae la primera, así que hay que armar el video.
  const audioTrack = item.kind === 'video' ? Math.max(0, Math.floor(Number(url.searchParams.get('a')) || 0)) : 0;
  if (item.kind === 'video' && !url.searchParams.get('t')) { trickplay.request(item); embeddedSubs.request(item); }
  if (item.needsTranscode || quality !== 'original' || audioTrack > 0 || voz) {
    if (!ffmpegAvailable) return sendJSON(res, 415, { error: 'Esto necesita ffmpeg instalado en el servidor' });
    const t = Math.max(0, Number(url.searchParams.get('t')) || 0);
    // Tope de conversiones de video en vivo a la vez: sin esto, una docena de pedidos juntos abría una docena
    // de ffmpeg y el servidor quedaba sin procesador para todos (incluso para quien ya estaba viendo).
    if (item.kind === 'video' && activity.transcoding >= MAX_LIVE_TRANSCODES) {
      res.setHeader('Retry-After', '5');
      return sendJSON(res, 503, { error: 'El servidor ya está convirtiendo varios videos a la vez. Prueba de nuevo en un momento o elige la calidad «Original».', ocupado: true });
    }
    if (item.kind === 'video') { activity.transcoding++; res.on('close', () => { activity.transcoding--; }); }
    return streamTranscoded(item, t, req, res, quality, audioTrack, voz);
  }
  return streamFile(item, req, res);
}

// Alexa por usuario: cada Echo (usuario de Alexa) se une a un perfil con un código de 4 números
// que la persona saca en su perfil y le dice a Alexa. Así su "continuar viendo" es el suyo.
const alexaLinks = new JsonStore(path.join(config.dataDir, 'alexa.json')); // usuario de Alexa -> { userId, at }
const alexaCodes = new Map(); // código -> { userId, exp }
function newAlexaCode(userId) {
  const now = Date.now();
  for (const [c, v] of alexaCodes) if (v.exp < now || v.userId === userId) alexaCodes.delete(c);
  let code;
  do { code = String(crypto.randomInt(0, 10000)).padStart(4, '0'); } while (alexaCodes.has(code));
  alexaCodes.set(code, { userId, exp: now + 10 * 60 * 1000 });
  return code;
}
function alexaLinksOf(userId) {
  return Object.entries(alexaLinks.all()).filter(([, v]) => v.userId === userId).map(([k]) => k);
}

// Copia AAC lista para Alexa (FLAC, OGG, Atmos): así el Echo puede pausar y adelantar sin fallar.
function stereoOut(item) { return path.join(config.dataDir, 'stereo', `${item.id}.m4a`); }
function stereoReady(item) {
  try { return fs.statSync(stereoOut(item)).mtimeMs >= item.mtime; } catch { return false; }
}
function prepareStereo(item) {
  const source = ffmpegAvailable && existingPath(item.file);
  if (!source) return Promise.resolve();
  return makeStereo(source, stereoOut(item)).catch((e) => console.error('Copia estéreo:', e.message));
}

// Historial de voz: qué oyó Alexa y qué hizo TicoVibes (las últimas 200), para ver qué falla.
const voiceLogFile = path.join(config.dataDir, 'voz-historial.json');
let voiceLog = [];
try { voiceLog = JSON.parse(fs.readFileSync(voiceLogFile, 'utf8')); } catch {}
let voiceLogTimer = null;
function logVoice(entry) {
  voiceLog.push({ at: new Date().toISOString(), ...entry });
  if (voiceLog.length > 200) voiceLog = voiceLog.slice(-200);
  console.log(`[voz] ${entry.event || ''} "${entry.heard || ''}" -> ${entry.result || entry.error || ''}`);
  clearTimeout(voiceLogTimer);
  voiceLogTimer = setTimeout(() => {
    fs.promises.writeFile(voiceLogFile, JSON.stringify(voiceLog)).catch(() => {});
  }, 2000);
}

const voice = createVoice({
  library,
  stereoReady,
  prepareStereo,
  log: logVoice,
  token: config.voiceToken,
  secret: config.voiceToken ? crypto.createHash('sha256').update('firma:' + config.voiceToken).digest('hex') : '',
  publicUrl: config.publicUrl,
  privateUrl: config.privateUrl,
  streamItem,
  progressOf: (id, userId) => (userId ? meta.progressFor(userId)[id] : null),
  alexaUser: (alexaId) => {
    const link = alexaId && alexaLinks.get(alexaId);
    return link && users.get(link.userId) ? link.userId : null;
  },
  linkAlexa: (code, alexaId) => {
    const c = alexaCodes.get(code);
    if (!c || c.exp < Date.now()) return null;
    const user = users.get(c.userId);
    if (!user) return null;
    alexaCodes.delete(code);
    alexaLinks.set(alexaId, { userId: user.id, at: Date.now() });
    return user;
  },
  defaultUser: () => {
    const list = users.list();
    const want = config.voiceUser.toLowerCase();
    const u = (want && list.find((x) => x.name.toLowerCase() === want || x.id === config.voiceUser)) || list.find((x) => x.admin);
    return u ? u.id : null;
  },
});


// La skill le habla a este mismo servidor por dentro (127.0.0.1), con el token de voz.
const alexaEndpoint = createAlexaEndpoint({
  handler: createAlexaSkill({
    serverUrl: `http://${['0.0.0.0', '::', ''].includes(config.host) ? '127.0.0.1' : config.host}:${config.port}`,
    token: config.voiceToken,
    skillId: '',
  }),
  skillIds: config.alexaSkillIds,
  log: logVoice,
});

async function main() {
  ffmpegAvailable = await hasFfmpeg();
  meta.ffmpeg = ffmpegAvailable;
  if (ffmpegAvailable) {
    await detectCapabilities(config.hwaccel);
    optimizer.enabled = true;
    downloads.enabled = true;
    radio.ffmpeg = true;
    downloads.next();
    console.log(`ffmpeg encontrado. Conversión con: ${caps.encoderLabel}${caps.decoder ? `, decodifica en la GPU (${caps.decoder})` : caps.hwaccel ? ', decodifica con el procesador' : ''}${caps.tonemap ? ', HDR a SDR disponible' : ''}${caps.qsvFull ? `, Quick Sync de punta a punta${caps.qsvTonemap ? ' (HDR en la GPU)' : ''}` : ''}.`);
    for (const e of caps.qsvErrors) console.log(`[quick sync] No funcionó ${e}`);
  } else {
    console.log('ffmpeg no encontrado: solo se reproducirán formatos nativos (mp4, webm, mp3...) y sin elegir calidad.');
  }
  audioAnalysis.enabled = ffmpegAvailable;
  marcas.enabled = trickplay.enabled = embeddedSubs.enabled = ffmpegAvailable;
  iaServ.setFfmpeg(ffmpegAvailable);
  if (ffmpegAvailable) {
    const tool = await acoustid.detect();
    console.log(`Huellas de AcoustID: ${tool ? `con ${tool.kind === 'fpcalc' ? tool.path : 'ffmpeg (chromaprint)'}` : 'no hay fpcalc (se puede poner en data\\bin)'}.`);
  }
  // Foto diaria del espacio en los discos, para calcular a qué ritmo se llenan.
  const snapshotDisks = () => spaceReport(library, diskHistory).catch((err) => console.error('[discos]', err.message));
  setInterval(snapshotDisks, 6 * 3600 * 1000).unref();
  if (listas.activo) { console.log(`Pedidos de música -> TicoVibes Listas en ${config.listasUrl} (solo agrega a las listas).`); listas.start(); }
  if (!library.libraries.length) console.log('Aún no hay bibliotecas: créalas desde la pantalla "Bibliotecas" en el navegador.');
  await library.scan();
  if (config.vigilar) {
    vigilante.start()
      .then(() => console.log(`Bibliotecas: lo nuevo entra solo (revisa al momento y cada ${config.vigilarMinutos} min; escanea tras 2 min sin cambios).`))
      .catch((err) => console.error('[vigilar]', err));
  }
  karaoke.start(library); // separa solo lo que alguien pide con el micrófono
  console.log(`Karaoke: ${karaoke.available ? 'Demucs listo' : 'no instalado (scripts\\windows\\instalar-karaoke.ps1)'}.`);
  snapshotDisks();
  // Discos: primera revisión al minuto de arrancar y después cada hora.
  setTimeout(revisarDiscos, 60000).unref();
  setInterval(revisarDiscos, 3600 * 1000).unref();
  androidUpdates.start(); // App de Android: revisa GitHub cada minuto y baja la versión nueva
  respaldo.start(); // respaldo de la configuración una vez al día (3 a. m. por defecto)
  if ((scrobble.store.get('queue') || []).length) scrobble.scheduleRetry(60000); // Last.fm: lo que quedó sin enviar
  charts.start(); // Top 100: revisa una vez al día, después de las 6 a. m. (hora de Costa Rica)
  boletin.start(() => ({ library, users: users.list(), url: resetBase() })); // correo semanal con lo nuevo (domingos)
  revision.start(() => library); // revisión de archivos dañados, de madrugada
  // Cierra solas las reproducciones que ya terminaron (para la señal «terminar» de la casa y el historial).
  setInterval(() => control.purge(), 30000).unref();
  guia.start(); // guía de la TV en vivo (si el admin puso una fuente XMLTV): cada 6 horas
  trakt.resume(); // códigos de Trakt que estaban esperando aprobación
  escenas.enabled = ffmpegAvailable;
  escenas.next();
  if (ffmpegAvailable && config.tv) grabador.start(); // grabaciones de TV programadas
  // Podcasts: el episodio más nuevo de cada podcast que alguien sigue se baja solo al server (cada hora).
  const bajarPodcasts = () => escuchar.autoDownload().catch((err) => console.error('[podcasts]', err.message));
  setTimeout(bajarPodcasts, 2 * 60000).unref();
  setInterval(bajarPodcasts, 3600 * 1000).unref();

  // Un servidor por puerto. Las conexiones quedan abiertas un minuto entre pedidos: las apps las reutilizan
  // en vez de abrir una nueva cada vez (fuera de casa, cada conexión nueva cuesta varios viajes de ida y vuelta).
  const listen = (port, host, opts, onReady) => {
    const srv = http.createServer((req, res) => {
      const done = httpMetrics.start();
      res.once('finish', () => done(res.statusCode));
      res.once('close', () => done(res.statusCode, !res.writableFinished));
      handle(req, res, opts).catch((err) => {
        console.error(err);
        if (!res.headersSent) sendJSON(res, 500, { error: 'Error interno' });
        else res.end();
      });
    });
    srv.keepAliveTimeout = 65000;
    srv.headersTimeout = 70000;
    // Una conexión que manda basura en vez de HTTP: se le contesta 400 y se cierra, sin ruido.
    srv.on('clientError', (err, socket) => {
      if (socket.writable && !socket.destroyed) socket.end(`HTTP/1.1 ${err.code === 'HPE_HEADER_OVERFLOW' ? '431 Request Header Fields Too Large' : '400 Bad Request'}\r\nConnection: close\r\n\r\n`);
      else socket.destroy();
    });
    // Sin puerto no hay servidor: se dice claro y se sale (el arranque automático lo vuelve a intentar).
    srv.on('error', (err) => {
      console.error(err.code === 'EADDRINUSE' ? `El puerto ${port} ya está ocupado por otro programa (¿otra copia de TicoVibes?).` : `No se pudo abrir el puerto ${port}: ${err.message}`);
      process.exit(1);
    });
    srv.listen(port, host, onReady);
    return srv;
  };
  listen(config.port, config.host, {}, () => {
    console.log(`TicoVibes listo: abre http://localhost:${config.port} en tu navegador`);
  });
  if (config.publicPort) {
    listen(config.publicPort, '127.0.0.1', { publicMode: true }, () => {
      console.log(`Puerto público (música y voz, para Cloudflare) en http://127.0.0.1:${config.publicPort}` +
        (config.voiceToken ? '' : ' (falta voiceToken: la voz está apagada)'));
    });
  }
}

// Aunque un paso falle, el servidor se apaga (antes un error aquí lo dejaba encendido a medias).
function shutdown() {
  try { shutdownSteps(); } catch (err) { console.error('[apagar]', err); }
  process.exit(0);
}
function shutdownSteps() {
  hls.stopAll();
  optimizer.stop();
  downloads.stop();
  meta.tags.saveNow();
  meta.progress.saveNow();
  users.sessions.saveNow();
  control.flush();
  if (boletin.store.timer) boletin.store.saveNow();
  for (const st of [invitaciones.store, casa.store, limpieza.store, revision.store]) if (st.timer) st.saveNow();
  revision.stop();
  requests.store.saveNow();
  jams.flush(); // Ver juntos / Escuchar juntos siguen abiertas al volver
  fiestas.jams.flush(); // la fiesta también
  musica.store.saveNow(); // la fila para seguir en otro aparato
  optimizer.jobs.saveNow();
  downloads.jobs.saveNow();
  online.store.saveNow();
  audioAnalysis.store.saveNow();
  karaoke.stop();
  karaoke.store.saveNow();
  avisos.store.saveNow();
  marcas.store.saveNow();
  trickplay.store.saveNow();
  embeddedSubs.store.saveNow();
  grabador.stop();
  iaServ.flush();
  process.exit(0);
}
process.on('SIGINT', shutdown);
// Un error suelto en un trabajo de fondo (un disco que se desconecta a media lectura, un programa externo que
// falla raro) no debe cortarle la película a toda la casa: se anota y el servidor sigue. Si los errores llegan
// en ráfaga (más de 30 en un minuto), algo anda mal de verdad: se cierra y el arranque automático lo levanta.
const sueltos = [];
function errorSuelto(kind, err) {
  console.error(`[error] ${kind}:`, err && err.stack ? err.stack : err);
  const now = Date.now();
  sueltos.push(now);
  while (sueltos.length && now - sueltos[0] > 60000) sueltos.shift();
  if (sueltos.length > 30) { console.error('[error] Demasiados errores seguidos: el servidor se reinicia.'); try { shutdown(); } finally { process.exit(1); } }
}
process.on('uncaughtException', (err) => errorSuelto('sin atrapar', err));
process.on('unhandledRejection', (err) => errorSuelto('promesa sin atrapar', err));
process.on('SIGTERM', shutdown);

main().catch((err) => { console.error('No se pudo arrancar:', err); process.exit(1); });
