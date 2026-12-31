// Skill de Alexa "Tico Vibes". Corre en Amazon (Alexa-hosted, gratis) y le habla al
// servidor de la casa por la dirección pública de Cloudflare, usando el token de voz.
//
// - Música: suena en el mismo Echo (reproductor de audio de Alexa), o en un reproductor
//   si dices "…en la sala".
// - Películas y series: se mandan a un reproductor de TicoVibes abierto (Fire TV, navegador).
//   El video nunca pasa por internet público.
//
// No necesita librerías: funciona con Node.js 16 (el de Alexa-hosted) o más nuevo.
'use strict';
const http = require('http');
const https = require('https');
const agents = { 'http:': new http.Agent({ keepAlive: true, maxSockets: 4 }), 'https:': new https.Agent({ keepAlive: true, maxSockets: 4 }) };

// Datos en config.js (Alexa-hosted) o en variables de entorno (Lambda propia).
// El servidor de TicoVibes también usa este archivo (POST /alexa) con createHandler(su config).
function fileConfig() {
  try { return require('./config'); } catch (e) {
    return { serverUrl: process.env.TICOVIBES_URL || '', token: process.env.VOICE_TOKEN || '', skillId: process.env.SKILL_ID || '' };
  }
}

function createHandler(config) {

  // ---------- Utilidades ----------
  function say(text, { end = true, reprompt, directives } = {}) {
    const response = { shouldEndSession: end };
    if (text) response.outputSpeech = { type: 'PlainText', text };
    if (reprompt) response.reprompt = { outputSpeech: { type: 'PlainText', text: reprompt } };
    if (directives) response.directives = directives;
    return { version: '1.0', response };
  }
  const empty = () => ({ version: '1.0', response: {} });

  // Alexa-hosted corre Node.js 16, que no trae fetch: usamos https/http de Node.
  function api(path, body) {
    const url = new URL(config.serverUrl.replace(/\/$/, '') + path);
    const lib = url.protocol === 'http:' ? http : https;
    if (!agents[url.protocol]) return Promise.reject(new Error('Dirección del servidor inválida'));
    const payload = body ? JSON.stringify(body) : null;
    const headers = { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' };
    if (payload) headers['Content-Length'] = Buffer.byteLength(payload);
    return new Promise((resolve, reject) => {
      let timer;
      const finish = (err, data) => { clearTimeout(timer); if (err) reject(err); else resolve(data); };
      const req = lib.request(url, {
        method: body ? 'POST' : 'GET',
        headers, agent: agents[url.protocol],
        timeout: 6500, // Alexa espera máximo ~8 s
      }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        let bytes = 0;
        res.on('data', (d) => {
          bytes += Buffer.byteLength(d);
          if (bytes > 2 * 1024 * 1024) { req.destroy(new Error('Respuesta demasiado grande')); return; }
          text += d;
        });
        res.on('aborted', () => finish(new Error('Respuesta interrumpida')));
        res.on('error', finish);
        res.on('end', () => {
          let data = {};
          try { data = JSON.parse(text); } catch (e) { /* respuesta sin JSON */ }
          finish(null, { status: res.statusCode, data });
        });
      });
      const abort = () => { const e = new Error('Tiempo agotado'); e.name = 'AbortError'; req.destroy(e); };
      timer = setTimeout(abort, 6500);
      req.on('timeout', abort);
      req.on('error', finish);
      if (payload) req.write(payload);
      req.end();
    });
  }

  // Valor de una casilla. Si Alexa lo reconoció como un nombre de tu biblioteca (modelo generado
  // desde TicoVibes), usamos el nombre bien escrito en vez de lo que oyó.
  function slot(request, name) {
    const s = request.intent && request.intent.slots && request.intent.slots[name];
    if (!s || !s.value) return '';
    const auth = (s.resolutions && s.resolutions.resolutionsPerAuthority) || [];
    for (const a of auth) {
      if (a.status && a.status.code === 'ER_SUCCESS_MATCH' && a.values && a.values[0]) return a.values[0].value.name;
    }
    return s.value;
  }

  // Le cuenta a TicoVibes qué oyó Alexa y qué pasó: se ve en Perfil → Alexa → «Lo que oyó Alexa».
  function report(entry) {
    return api('/api/voice/log', entry).catch(() => {});
  }

  function audioState(event) {
    return (event.context && event.context.AudioPlayer) || {};
  }
  function supportsAudio(event) {
    const ifaces = (event.context && event.context.System && event.context.System.device &&
      event.context.System.device.supportedInterfaces) || {};
    return !!ifaces.AudioPlayer;
  }
  // Quién habla: la cuenta de Alexa del Echo (cada casa/persona tiene la suya).
  function alexaUser(event) {
    return (event.context && event.context.System && event.context.System.user && event.context.System.user.userId) ||
      (event.session && event.session.user && event.session.user.userId) || '';
  }

  async function link(event, code) {
    if (!code) return say('Dime el código de cuatro números que sale en tu perfil de TicoVibes.', { end: false, reprompt: '¿Cuál es el código?' });
    const { status, data } = await api('/api/voice/link-account', { code, alexaUser: alexaUser(event) });
    if (status === 200 || status === 404) return say(data.speech || 'No pude vincular.');
    return say('No pude hablar con TicoVibes.');
  }

  // ¿Está sonando (o en pausa) música de TicoVibes en este Echo?
  function echoHasMusic(event) {
    const a = audioState(event);
    return !!a.token && ['PLAYING', 'PAUSED', 'STOPPED', 'BUFFER_UNDERRUN'].includes(a.playerActivity);
  }

  // El token de cada canción es "<id>" o "<id>.<cola>": así el servidor sabe qué sigue.
  function playDirective(song, behavior = 'REPLACE_ALL', previousToken, tokenOverride) {
    const stream = { url: song.url, token: tokenOverride || song.token || song.id, offsetInMilliseconds: song.offset || 0 };
    if (behavior === 'ENQUEUE') stream.expectedPreviousToken = previousToken;
    return {
      type: 'AudioPlayer.Play',
      playBehavior: behavior,
      audioItem: { stream, metadata: { title: song.title, subtitle: song.artist || song.folder || 'TicoVibes' } },
    };
  }

  // ---------- Intenciones ----------
  async function play(event, query, fields = {}) {
    const asked = query || [fields.song, fields.album, fields.artist].filter(Boolean).join(' de ');
    if (!asked) return say('¿Qué quieres escuchar o ver?', { end: false, reprompt: 'Dime un artista, una canción, un álbum, una película o una serie.' });

    const { status, data } = await api('/api/voice/play', { q: query || undefined, ...fields, here: supportsAudio(event), alexaUser: alexaUser(event) });
    if (status === 404) {
      // No cerramos: así se puede repetir sin volver a decir "Alexa, pídele a tico vibes…".
      return say(`${data.speech || `No encontré ${asked}.`} ¿Lo dices de otra forma?`, { end: false, reprompt: 'Dime el nombre del artista, la canción o el álbum.' });
    }
    if (status !== 200) return say('No pude hablar con TicoVibes. Revisa que el servidor esté encendido.');

    if (data.device) return say(data.speech); // se mandó a un reproductor (tele, navegador)

    if (data.kind === 'audio' && supportsAudio(event)) {
      return say(`Poniendo ${data.say || data.title}.`, { directives: [playDirective(data)] });
    }
    if (data.kind === 'audio') return say(`Encontré ${data.say || data.title}, pero este dispositivo no reproduce música.`);
    return say(`Encontré ${data.say || data.title}. Para verlo, abre TicoVibes en la tele o en el navegador y activa el control remoto.`);
  }

  async function control(event, action, device) {
    // Si no nombró reproductor y hay música de TicoVibes en este Echo, la orden es para el Echo.
    if (!device && echoHasMusic(event)) {
      const a = audioState(event);
      if (action === 'pause' || action === 'stop') return say('', { directives: [{ type: 'AudioPlayer.Stop' }] });
      if (action === 'resume') {
        const { status, data } = await api(`/api/voice/link/${a.token}?offset=${a.offsetInMilliseconds || 0}`);
        if (status !== 200) return say('No pude retomar la canción.');
        return say('', { directives: [playDirective(data, 'REPLACE_ALL', undefined, a.token)] });
      }
      if (action === 'next' || action === 'previous') {
        const { status, data } = await api(`/api/voice/${action === 'next' ? 'next' : 'prev'}/${a.token}`);
        if (status !== 200) return say(action === 'next' ? 'Esa era la última.' : 'Esta es la primera.');
        return say('', { directives: [playDirective(data)] });
      }
    }
    const { status, data } = await api('/api/voice/control', { action, device: device || undefined });
    if (status === 200) return say(action === 'pause' ? 'Pausado.' : 'Listo.');
    return say(data.speech || 'No pude hacerlo.');
  }

  // "¿Qué canción es esta?"
  async function nowPlaying(event) {
    const a = audioState(event);
    if (!a.token) return say('Ahora no está sonando nada de TicoVibes en este dispositivo.');
    const { status, data } = await api(`/api/voice/link/${a.token}`);
    if (status !== 200) return say('No sé cuál es.');
    return say(data.artist ? `Es ${data.title}, de ${data.artist}.` : `Es ${data.title}.`);
  }

  async function devices() {
    const { status, data } = await api('/api/voice/devices');
    if (status !== 200) return say('No pude hablar con TicoVibes.');
    if (!data.devices.length) return say('No hay reproductores abiertos ahora.');
    return say(`Están conectados: ${data.devices.join(', ')}.`);
  }

  // Eventos del reproductor de audio: Alexa avisa y nosotros encolamos la siguiente canción.
  async function audioEvent(request) {
    if (request.type === 'AudioPlayer.PlaybackNearlyFinished' && request.token) {
      const { status, data } = await api(`/api/voice/next/${request.token}`);
      if (status === 200) return say('', { directives: [playDirective(data, 'ENQUEUE', request.token)] });
    }
    if (request.type === 'AudioPlayer.PlaybackFailed' && request.token) {
      const err = request.error || {};
      await report({ event: 'fallo', heard: request.token, error: `${err.type || ''} ${err.message || ''}`.trim() });
      // Un reintento, convirtiendo en vivo a MP3. El token termina en "r" para no reintentar sin fin.
      if (!/r$/.test(request.token)) {
        const offset = (request.currentPlaybackState && request.currentPlaybackState.offsetInMilliseconds) || 0;
        const { status, data } = await api(`/api/voice/link/${request.token}?offset=${offset}&retry=1`);
        if (status === 200) return say('', { directives: [playDirective(data, 'REPLACE_ALL', undefined, `${request.token}r`)] });
      }
    }
    return empty(); // PlaybackStarted, Finished, Stopped: no se responde nada.
  }

  // ---------- Entrada ----------
  return async (event) => {
    const request = event.request || {};
    const appId = (event.session && event.session.application && event.session.application.applicationId) ||
      (event.context && event.context.System && event.context.System.application && event.context.System.application.applicationId);
    if (config.skillId && appId !== config.skillId) throw new Error('Skill no autorizada');

    try {
      if (request.type && request.type.startsWith('AudioPlayer.')) return await audioEvent(request);
      if (request.type && request.type.startsWith('PlaybackController.')) {
        // Botones físicos o de la pantalla del Echo.
        const map = { PauseCommandIssued: 'pause', PlayCommandIssued: 'resume', NextCommandIssued: 'next', PreviousCommandIssued: 'previous' };
        const action = map[request.type.split('.')[1]];
        if (!action) return empty();
        const r = await control(event, action);
        delete r.response.outputSpeech; // estos eventos no admiten voz
        delete r.response.shouldEndSession;
        return r;
      }
      if (request.type === 'LaunchRequest') {
        return say('¡Pura vida! ¿Qué quieres escuchar o ver?', { end: false, reprompt: 'Por ejemplo: pon música de Malpaís, o pon Lost en la sala.' });
      }
      if (request.type === 'SessionEndedRequest') return empty();
      if (request.type !== 'IntentRequest') return empty();

      const device = slot(request, 'dispositivo');
      switch (request.intent.name) {
        case 'PonerIntent': return await play(event, slot(request, 'consulta'));
        case 'PonerMusicaIntent':
          return await play(event, '', { artist: slot(request, 'artista') || undefined, album: slot(request, 'album') || undefined,
            song: slot(request, 'cancion') || undefined });
        case 'AnteriorIntent': return await control(event, 'previous', device);
        case 'QueSuenaIntent': return await nowPlaying(event);
        case 'PausarIntent':
        case 'AMAZON.PauseIntent': return await control(event, 'pause', device);
        case 'SeguirIntent':
        case 'AMAZON.ResumeIntent': return await control(event, 'resume', device);
        case 'SiguienteIntent':
        case 'AMAZON.NextIntent': return await control(event, 'next', device);
        case 'AMAZON.PreviousIntent': return await control(event, 'previous', device);
        case 'DetenerIntent': return await control(event, 'stop', device);
        case 'DispositivosIntent': return await devices();
        case 'VincularIntent': return await link(event, slot(request, 'codigo'));
        case 'AMAZON.HelpIntent':
          return say('Puedes decir: pon música de Malpaís; pon el álbum Uno; pon Contramarea de Malpaís; ' +
            'pon Lost temporada dos capítulo tres en la sala; siguiente; anterior; o qué canción es esta. ¿Qué quieres?',
          { end: false, reprompt: '¿Qué quieres escuchar o ver?' });
        case 'AMAZON.CancelIntent':
        case 'AMAZON.StopIntent':
          if (echoHasMusic(event)) return say('', { directives: [{ type: 'AudioPlayer.Stop' }] });
          return say('¡Pura vida!');
        case 'AMAZON.LoopOnIntent': case 'AMAZON.LoopOffIntent': case 'AMAZON.ShuffleOnIntent':
        case 'AMAZON.ShuffleOffIntent': case 'AMAZON.RepeatIntent': case 'AMAZON.StartOverIntent':
          return say('Eso todavía no lo sé hacer.');
        case 'AMAZON.FallbackIntent':
        default:
          await report({ event: 'no entendió', heard: '' });
          return say('No entendí. Dime, por ejemplo: pon música de Malpaís, o pon la canción Contramarea.',
            { end: false, reprompt: '¿Qué quieres escuchar?' });
      }
    } catch (err) {
      console.error(err);
      return say(err.name === 'AbortError'
        ? 'TicoVibes tardó demasiado en responder. ¿Está encendida la computadora?'
        : 'Algo falló hablando con TicoVibes.');
    }
  };
}

let fromFile = null;
exports.createHandler = createHandler;
exports.handler = (event) => {
  if (!fromFile) fromFile = createHandler(fileConfig());
  return fromFile(event);
};
