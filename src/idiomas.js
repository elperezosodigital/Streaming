// Nombres de idiomas en español para las pistas de audio y subtítulos que vienen dentro de los videos
// (las etiquetas de los MKV traen códigos como "spa", "eng" o "por").
'use strict';

// Código de 3 letras (ISO 639-2, el de los MKV) o de 2 -> código de 2 letras.
const TO2 = {
  spa: 'es', esl: 'es', es: 'es', eng: 'en', en: 'en', por: 'pt', pt: 'pt', fre: 'fr', fra: 'fr', fr: 'fr',
  ger: 'de', deu: 'de', de: 'de', ita: 'it', it: 'it', jpn: 'ja', ja: 'ja', kor: 'ko', ko: 'ko', chi: 'zh', zho: 'zh',
  zh: 'zh', rus: 'ru', ru: 'ru', ara: 'ar', ar: 'ar', hin: 'hi', hi: 'hi', cat: 'ca', ca: 'ca', dut: 'nl', nld: 'nl',
  nl: 'nl', swe: 'sv', sv: 'sv', nor: 'no', no: 'no', dan: 'da', da: 'da', fin: 'fi', fi: 'fi', pol: 'pl', pl: 'pl',
  tur: 'tr', tr: 'tr', heb: 'he', he: 'he', gre: 'el', ell: 'el', el: 'el', tha: 'th', th: 'th', ukr: 'uk', uk: 'uk',
};
const NAMES = {
  es: 'Español', en: 'Inglés', pt: 'Portugués', fr: 'Francés', de: 'Alemán', it: 'Italiano', ja: 'Japonés',
  ko: 'Coreano', zh: 'Chino', ru: 'Ruso', ar: 'Árabe', hi: 'Hindi', ca: 'Catalán', nl: 'Neerlandés', sv: 'Sueco',
  no: 'Noruego', da: 'Danés', fi: 'Finés', pl: 'Polaco', tr: 'Turco', he: 'Hebreo', el: 'Griego', th: 'Tailandés',
  uk: 'Ucraniano',
};

function lang2(code) {
  const c = String(code || '').toLowerCase().split(/[-_]/)[0];
  return TO2[c] || null;
}

function langName(code) {
  const c = lang2(code);
  return c ? NAMES[c] : null;
}

function channelsLabel(ch) {
  if (!ch) return '';
  if (ch >= 8) return '7.1';
  if (ch >= 6) return '5.1';
  if (ch === 2) return 'Estéreo';
  if (ch === 1) return 'Mono';
  return `${ch} canales`;
}

// Nombre para mostrar: "Español (Latino)", "Inglés · 5.1", "Pista 2".
// El título de la pista se agrega si dice algo más que el idioma (p. ej. "Latino", "Comentarios").
function trackLabel({ lang, title, channels, forced, n, kind }) {
  const name = langName(lang);
  const t = String(title || '').trim();
  const extra = t && (!name || !new RegExp(`^${name}$`, 'i').test(t)) && !/^(stereo|estéreo|surround|5\.1|7\.1|default)$/i.test(t) ? t : '';
  let label = name ? (extra ? `${name} (${extra})` : name) : (extra || `${kind === 'audio' ? 'Pista' : 'Subtítulos'} ${n + 1}`);
  if (kind === 'audio' && channels) label += ` · ${channelsLabel(channels)}`;
  if (forced) label += ' (solo partes en otro idioma)';
  return label;
}

module.exports = { lang2, langName, trackLabel, channelsLabel };
