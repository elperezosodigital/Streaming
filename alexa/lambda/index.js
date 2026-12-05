// Skill de Alexa "Tico Vibes". Corre en Amazon (Alexa-hosted, gratis) y le habla al
// servidor de la casa por la dirección pública de Tailscale Funnel, usando el token de voz.
// No necesita librerías: solo Node.js 18+ (fetch incluido).
'use strict';

// Datos en config.js (Alexa-hosted) o en variables de entorno (Lambda propia).
const config = (() => {
  try { return require('./config'); } catch {
    return { serverUrl: process.env.TICOVIBES_URL || '', token: process.env.VOICE_TOKEN || '', skillId: process.env.SKILL_ID || '' };
  }
})();

// ---------- Utilidades ----------
function say(text, { end = true, reprompt, directives } = {}) {
  const response = {
    outputSpeech: { type: 'PlainText', text },
    shouldEndSession: end,
  };
  if (reprompt) response.reprompt = { outputSpeech: { type: 'PlainText', text: reprompt } };
  if (directives) {
    response.directives = directives;
    // VideoApp.Launch no admite shouldEndSession.
    if (directives.some((d) => d.type === 'VideoApp.Launch')) delete response.shouldEndSession;
  }
  return { version: '1.0', response };
}

async function api(path, body) {
  const url = config.serverUrl.replace(/\/$/, '') + path;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 6000); // Alexa espera máximo ~8 s
  try {
    const res = await fetch(url, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}

function slot(request, name) {
  const s = request.intent && request.intent.slots && request.intent.slots[name];
  return s && s.value ? s.value : '';
}

function supportsVideo(event) {
  const ifaces = (event.context && event.context.System && event.context.System.device &&
    event.context.System.device.supportedInterfaces) || {};
  return !!ifaces.VideoApp;
}

// ---------- Intenciones ----------
async function play(event, query) {
  if (!query) return say('¿Qué quieres ver?', { end: false, reprompt: 'Dime el nombre de una película o serie.' });

  // "aquí" o "en esta pantalla": se reproduce en el Echo Show mismo.
  const here = /\b(aqui|aquí|esta pantalla|este echo)\b/i.test(query);
  const q = query.replace(/\s*\b(en\s+)?(aqui|aquí|esta pantalla|este echo)\b\s*/i, ' ').trim();

  const { status, data } = await api('/api/voice/play', { q, device: here ? 'none' : undefined });
  if (status === 404) return say(data.speech || `No encontré ${q}.`);
  if (status !== 200) return say('No pude hablar con TicoVibes. Revisa que el servidor esté encendido.');

  // Nadie escuchando (o pidió "aquí") y este Echo tiene pantalla: lo reproduce aquí.
  if ((!data.device || here) && supportsVideo(event) && data.kind === 'video') {
    const title = data.showName ? `${data.showName} · T${data.season}:E${data.episode}` : data.title;
    return say(`Poniendo ${data.title}.`, {
      directives: [{
        type: 'VideoApp.Launch',
        videoItem: { source: data.url + (data.t ? `&t=${Math.floor(data.t)}` : ''), metadata: { title, subtitle: 'TicoVibes' } },
      }],
    });
  }
  if (!data.device) {
    return say(`Encontré ${data.title}, pero no hay ningún reproductor de TicoVibes abierto. ` +
      'Abre TicoVibes en la tele o en el navegador y activa el control remoto.');
  }
  return say(data.speech);
}

async function control(action, device) {
  const { status, data } = await api('/api/voice/control', { action, device: device || undefined });
  if (status === 200) return say(action === 'pause' ? 'Pausado.' : 'Listo.');
  return say(data.speech || 'No pude hacerlo.');
}

async function devices() {
  const { status, data } = await api('/api/voice/devices');
  if (status !== 200) return say('No pude hablar con TicoVibes.');
  if (!data.devices.length) return say('No hay reproductores abiertos ahora.');
  return say(`Están conectados: ${data.devices.join(', ')}.`);
}

// ---------- Entrada ----------
exports.handler = async (event) => {
  const request = event.request || {};
  if (config.skillId && event.session && event.session.application &&
      event.session.application.applicationId !== config.skillId) {
    throw new Error('Skill no autorizada');
  }
  try {
    if (request.type === 'LaunchRequest') {
      return say('¡Pura vida! ¿Qué quieres ver?', { end: false, reprompt: 'Por ejemplo: pon Shrek, o pon Lost en la sala.' });
    }
    if (request.type === 'SessionEndedRequest') return { version: '1.0', response: {} };
    if (request.type !== 'IntentRequest') return say('Listo.');

    const device = slot(request, 'dispositivo');
    switch (request.intent.name) {
      case 'PonerIntent': return await play(event, slot(request, 'consulta'));
      case 'PausarIntent':
      case 'AMAZON.PauseIntent': return await control('pause', device);
      case 'SeguirIntent':
      case 'AMAZON.ResumeIntent': return await control('resume', device);
      case 'SiguienteIntent':
      case 'AMAZON.NextIntent': return await control('next', device);
      case 'AMAZON.PreviousIntent': return await control('previous', device);
      case 'DetenerIntent': return await control('stop', device);
      case 'DispositivosIntent': return await devices();
      case 'AMAZON.HelpIntent':
        return say('Puedes decir: pon Shrek; pon Lost temporada dos capítulo tres en la sala; pausa la tele; ' +
          'siguiente capítulo; o qué pantallas están conectadas. ¿Qué quieres ver?', { end: false, reprompt: '¿Qué quieres ver?' });
      case 'AMAZON.CancelIntent':
      case 'AMAZON.StopIntent': return say('¡Pura vida!');
      case 'AMAZON.FallbackIntent':
      default:
        return say('No entendí. Prueba con: pon y el nombre de la película.', { end: false, reprompt: '¿Qué quieres ver?' });
    }
  } catch (err) {
    console.error(err);
    return say(err.name === 'AbortError'
      ? 'TicoVibes tardó demasiado en responder. ¿Está encendida la computadora?'
      : 'Algo falló hablando con TicoVibes.');
  }
};
