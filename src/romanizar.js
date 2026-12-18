// Pronunciación de letras en japonés y coreano con letras latinas (como en Apple Music), con tablas sencillas:
//   - Japonés: hiragana y katakana a romaji (Hepburn). Los kanji quedan igual: leerlos necesita un diccionario.
//   - Coreano: hangul a la romanización revisada (la oficial de Corea del Sur), con el enlace de la consonante
//     final cuando la sílaba siguiente empieza con vocal (한국어 -> hangugeo).
// Lo que no es japonés ni coreano queda como está.
'use strict';

// ---------- Japonés ----------
const KANA = {
  あ: 'a', い: 'i', う: 'u', え: 'e', お: 'o',
  か: 'ka', き: 'ki', く: 'ku', け: 'ke', こ: 'ko', が: 'ga', ぎ: 'gi', ぐ: 'gu', げ: 'ge', ご: 'go',
  さ: 'sa', し: 'shi', す: 'su', せ: 'se', そ: 'so', ざ: 'za', じ: 'ji', ず: 'zu', ぜ: 'ze', ぞ: 'zo',
  た: 'ta', ち: 'chi', つ: 'tsu', て: 'te', と: 'to', だ: 'da', ぢ: 'ji', づ: 'zu', で: 'de', ど: 'do',
  な: 'na', に: 'ni', ぬ: 'nu', ね: 'ne', の: 'no',
  は: 'ha', ひ: 'hi', ふ: 'fu', へ: 'he', ほ: 'ho', ば: 'ba', び: 'bi', ぶ: 'bu', べ: 'be', ぼ: 'bo',
  ぱ: 'pa', ぴ: 'pi', ぷ: 'pu', ぺ: 'pe', ぽ: 'po',
  ま: 'ma', み: 'mi', む: 'mu', め: 'me', も: 'mo',
  や: 'ya', ゆ: 'yu', よ: 'yo',
  ら: 'ra', り: 'ri', る: 'ru', れ: 're', ろ: 'ro',
  わ: 'wa', ゐ: 'i', ゑ: 'e', を: 'o', ん: 'n', ゔ: 'vu',
  ぁ: 'a', ぃ: 'i', ぅ: 'u', ぇ: 'e', ぉ: 'o', ゃ: 'ya', ゅ: 'yu', ょ: 'yo', ゎ: 'wa',
};
const SMALL_Y = { ゃ: 'a', ゅ: 'u', ょ: 'o' };
const SMALL_V = { ぁ: 'a', ぃ: 'i', ぅ: 'u', ぇ: 'e', ぉ: 'o' };

// Katakana -> hiragana (misma tabla).
const toHira = (ch) => {
  const c = ch.codePointAt(0);
  return c >= 0x30a1 && c <= 0x30f6 ? String.fromCodePoint(c - 0x60) : ch;
};

function kanaToRomaji(text) {
  const chars = [...String(text)].map(toHira);
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const next = chars[i + 1];
    if (ch === 'っ') {
      // Consonante doble: la primera letra de lo que sigue (ch -> tch).
      const r = next ? syllable(chars, i + 1).r : '';
      out += r.startsWith('ch') ? 't' : (r && /^[a-z]/.test(r) && !/^[aeiou]/.test(r) ? r[0] : '');
      continue;
    }
    if (ch === 'ー') { const v = /[aeiou](?!.*[aeiou])/.exec(out); out += v ? v[0] : ''; continue; }
    if (KANA[ch] === undefined) { out += ch; continue; }
    const s = syllable(chars, i);
    out += s.r;
    i += s.used - 1;
  }
  return out;
}
// Una sílaba desde i: con ゃゅょ (kya, sha, cha, ja) o con vocales pequeñas (fa, ti, che).
function syllable(chars, i) {
  const ch = chars[i];
  const base = KANA[ch];
  if (base === undefined) return { r: '', used: 1 };
  const next = chars[i + 1];
  if (next && SMALL_Y[next] && /i$/.test(base) && base.length > 1) {
    const stem = base.slice(0, -1);
    const r = /^(sh|ch|j)$/.test(stem) ? stem + SMALL_Y[next] : stem + 'y' + SMALL_Y[next];
    return { r, used: 2 };
  }
  if (next && SMALL_V[next] && base.length > 1) {
    const stem = base === 'fu' ? 'f' : base === 'tsu' ? 'ts' : base === 'vu' ? 'v' : base === 'te' || base === 'de' ? base[0] : base.slice(0, -1);
    return { r: stem + SMALL_V[next], used: 2 };
  }
  // ん antes de vocal o «y»: n' para que se lea bien (kin'yoobi).
  if (ch === 'ん' && next && KANA[next] && /^[aeiouy]/.test(KANA[next])) return { r: "n'", used: 1 };
  return { r: base, used: 1 };
}

// ---------- Coreano ----------
const INI = ['g', 'kk', 'n', 'd', 'tt', 'r', 'm', 'b', 'pp', 's', 'ss', '', 'j', 'jj', 'ch', 'k', 't', 'p', 'h'];
const VOW = ['a', 'ae', 'ya', 'yae', 'eo', 'e', 'yeo', 'ye', 'o', 'wa', 'wae', 'oe', 'yo', 'u', 'wo', 'we', 'wi', 'yu', 'eu', 'ui', 'i'];
// Final de sílaba: cómo suena al cerrar la sílaba y cómo pasa a la siguiente si esta empieza con vocal.
const FIN = [
  ['', ''], ['k', 'g'], ['k', 'kk'], ['k', 'ks'], ['n', 'n'], ['n', 'nj'], ['n', 'n'], ['t', 'd'], ['l', 'r'], ['k', 'lg'],
  ['m', 'lm'], ['p', 'lb'], ['l', 'ls'], ['l', 'lt'], ['p', 'lp'], ['l', 'r'], ['m', 'm'], ['p', 'b'], ['p', 'ps'], ['t', 's'],
  ['t', 'ss'], ['ng', 'ng'], ['t', 'j'], ['t', 'ch'], ['k', 'k'], ['t', 't'], ['p', 'p'], ['t', ''],
];
const isHangul = (c) => c >= 0xac00 && c <= 0xd7a3;

function hangulToRoman(text) {
  const chars = [...String(text)];
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i].codePointAt(0);
    if (!isHangul(c)) { out += chars[i]; continue; }
    const n = c - 0xac00;
    const l = Math.floor(n / 588), v = Math.floor((n % 588) / 28), t = n % 28;
    out += INI[l] + VOW[v];
    if (!t) continue;
    const nc = i + 1 < chars.length ? chars[i + 1].codePointAt(0) : 0;
    const nextSilent = isHangul(nc) && Math.floor((nc - 0xac00) / 588) === 11; // la siguiente empieza con ㅇ (vocal)
    out += nextSilent ? FIN[t][1] : FIN[t][0];
  }
  return out;
}

// ---------- Para la letra ----------
const HAS_KANA = /[\u3040-\u30ff]/;
const HAS_HANGUL = /[\uac00-\ud7a3]/;
const HAS_KANJI = /[\u4e00-\u9fff]/;

// Idioma de la letra según las letras que usa: 'ja', 'ko' o null.
function scriptOf(lines) {
  const text = lines.join('\n');
  const kana = (text.match(/[\u3040-\u30ff]/g) || []).length;
  const hangul = (text.match(/[\uac00-\ud7a3]/g) || []).length;
  if (!kana && !hangul) return null;
  return hangul > kana ? 'ko' : 'ja';
}

function romanizeLine(line) {
  let s = String(line || '');
  if (HAS_HANGUL.test(s)) s = hangulToRoman(s);
  if (HAS_KANA.test(s)) s = kanaToRomaji(s);
  return s;
}

// lines: textos de la letra. Devuelve null si no hay nada que pasar a letras latinas.
function romanize(lines) {
  const lang = scriptOf(lines);
  if (!lang) return null;
  const out = lines.map(romanizeLine);
  return { lang, lines: out, kanji: lang === 'ja' && lines.some((l) => HAS_KANJI.test(l)) };
}

module.exports = { romanize, romanizeLine, kanaToRomaji, hangulToRoman, scriptOf };
