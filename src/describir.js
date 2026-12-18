// Playlists por descripción, con una razón por canción («música para cocinar un domingo»).
//
// Con modelo de lenguaje (opcional, ⚙ Inteligencia artificial, src/ia.js): primero se preseleccionan aquí hasta
// 150 canciones candidatas (para no mandar toda la biblioteca) y se le manda un resumen compacto de cada una
// (título, artista, género, año, BPM, tono y energía) más un resumen de la biblioteca; el modelo elige y escribe
// por qué cada una. Sin modelo (o si falla): se arma aquí con etiquetas, géneros, BPM, tono, década y la energía
// que mide el análisis de sonido (src/sonido.js / src/audio-dsp.js), y la razón se escribe con lo que coincidió.
'use strict';

const { artistOf } = require('./mixes');
const { parseJsonReply } = require('./ia');

// Nombre del artista para mostrar (si la canción no lo trae en las etiquetas, el de la carpeta).
const shownArtist = (it) => it.artist || it.albumArtist || String(it.folder || '').split(' / ')[0] || '';
function fold(s) { return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9&]+/g, ' ').trim(); }

// Ánimos y actividades: palabras que los disparan, ritmo (BPM), energía (0 a 1), tono y géneros que le van.
const MOODS = [
  { words: 'cocinar cocina cocinando receta almuerzo cena_en_casa', bpm: [85, 125], energy: [0.3, 0.7], genres: 'jazz bossa soul funk latin salsa pop bolero', reason: 'con buen ritmo para cocinar', name: 'Para cocinar' },
  { words: 'domingo manana desayuno cafe sabado_en_la_manana', bpm: [70, 115], energy: [0.15, 0.55], genres: 'acoustic folk jazz soul bossa pop indie', reason: 'suave para empezar el día con calma', name: 'Domingo tranquilo' },
  { words: 'fiesta bailar baile rumba parrandear party bailable discoteca', bpm: [100, 135], energy: [0.6, 1], genres: 'reggaeton salsa merengue cumbia bachata dance pop electronic house latin', reason: 'para bailar', name: 'A bailar' },
  { words: 'correr ejercicio gimnasio gym entrenar cardio pesas trotar', bpm: [120, 185], energy: [0.65, 1], genres: 'rock electronic dance hip hop rap reggaeton metal', reason: 'con energía para entrenar', name: 'A entrenar' },
  { words: 'dormir relajar relajarse calma tranquila tranquilo meditar descansar', bpm: [50, 100], energy: [0, 0.35], genres: 'ambient classical piano new age acoustic lofi', reason: 'tranquila para relajarse', name: 'Para relajarse' },
  { words: 'estudiar concentrarse trabajar leer oficina enfocarse', bpm: [60, 115], energy: [0.1, 0.45], genres: 'classical piano jazz lofi ambient instrumental soundtrack', reason: 'para concentrarse sin distraerse', name: 'Para concentrarse' },
  { words: 'triste llorar melancolia melancolica despecho desamor nostalgia', energy: [0, 0.5], mode: 'menor', genres: 'balada bolero ranchera blues soul', reason: 'para el despecho', name: 'Despecho' },
  { words: 'feliz alegre contento contenta animo animada positiva verano playa sol', energy: [0.5, 1], mode: 'mayor', genres: 'tropical reggae pop salsa calypso ska', reason: 'alegre y con sol', name: 'Buena vibra' },
  { words: 'carro viaje carretera paseo manejar road_trip roadtrip', bpm: [90, 135], energy: [0.45, 0.9], genres: 'rock pop classic rock country latin', reason: 'para el viaje en carro', name: 'De paseo' },
  { words: 'romantica romantico amor enamorados cena_romantica pareja aniversario', bpm: [60, 110], energy: [0.1, 0.55], genres: 'balada bolero r&b soul romantic pop bachata', reason: 'romántica', name: 'Romántica' },
  { words: 'lluvia lluviosa noche nocturna madrugada', energy: [0.05, 0.5], genres: 'jazz lofi indie soul acoustic', reason: 'para una noche tranquila', name: 'Noche' },
  { words: 'limpiar limpieza oficio casa_limpia', bpm: [100, 135], energy: [0.55, 0.95], genres: 'pop salsa merengue rock dance', reason: 'con ritmo para hacer oficio', name: 'Para hacer oficio' },
  { words: 'navidad navidena navideno diciembre villancicos christmas', genres: 'navidad christmas holiday villancicos', titles: 'navidad christmas noche de paz jingle feliz navidad santa', reason: 'navideña', name: 'Navidad' },
];
for (const m of MOODS) { m.wordList = m.words.split(' ').map((w) => fold(w.replace(/_/g, ' '))); m.genreList = m.genres.split(' ').map(fold); }

const DECADES = [
  [/\b(60s|60's|sesenta|sesentas|anos 60)\b/, 1960], [/\b(70s|70's|setenta|setentas|anos 70)\b/, 1970], [/\b(80s|80's|ochenta|ochentas|anos 80)\b/, 1980],
  [/\b(90s|90's|noventa|noventas|anos 90)\b/, 1990], [/\b(2000s|dosmil|anos 2000)\b/, 2000], [/\b(2010s|anos 2010)\b/, 2010], [/\b(2020s|anos 2020|actual|actuales|nueva|nuevas|reciente|recientes)\b/, 2020],
];

const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

class Describir {
  constructor({ ia, audioAnalysis }) {
    this.ia = ia;
    this.analysis = audioAnalysis;
  }

  // Energía de 0 a 1 de cada canción (relativa a la biblioteca), del análisis de sonido; null si no hay.
  energies(songs) {
    const raw = new Map();
    for (const it of songs) {
      const r = this.analysis ? this.analysis.result(it) : null;
      if (!r) continue;
      const s = r.sound;
      const x = s ? (s.loud || -30) / 10 + (s.flux || 0) * 4 - (s.dyn || 0) / 10 : r.lufs != null ? r.lufs / 10 : null;
      if (x != null) raw.set(it.id, x + (it.bpm ? (it.bpm - 110) / 120 : 0));
    }
    const sorted = [...raw.values()].sort((a, b) => a - b);
    const out = new Map();
    for (const [id, x] of raw) {
      let lo = 0; let hi = sorted.length;
      while (lo < hi) { const m = (lo + hi) >> 1; if (sorted[m] < x) lo = m + 1; else hi = m; }
      out.set(id, sorted.length > 1 ? lo / (sorted.length - 1) : 0.5);
    }
    return out;
  }

  // Qué pidió la persona: ánimos, géneros, décadas y artistas de la biblioteca.
  parse(text, songs) {
    const q = ` ${fold(text)} `;
    const moods = MOODS.filter((m) => m.wordList.some((w) => q.includes(` ${w} `) || (w.length > 5 && q.includes(` ${w.slice(0, -1)}`))));
    const genres = new Set();
    const artists = new Set();
    for (const it of songs) {
      for (const g of it.genres || []) { const f = fold(g); if (f.length >= 3 && q.includes(` ${f} `)) genres.add(f); }
      const a = artistOf(it);
      if (a.length >= 4 && q.includes(` ${fold(a)} `)) artists.add(a);
    }
    const decades = DECADES.filter(([re]) => re.test(q)).map(([, d]) => d);
    const words = q.trim().split(' ').filter((w) => w.length > 3);
    return { moods, genres: [...genres], artists: [...artists], decades, words };
  }

  // Puntaje de cada canción y la razón (con lo que coincidió).
  score(songs, want, energy) {
    const out = [];
    for (const it of songs) {
      let s = 0;
      const why = [];
      const g = (it.genres || []).map(fold);
      const gHit = want.genres.find((x) => g.some((y) => y === x || y.includes(x)));
      if (gHit) { s += 2.5; why.push(cap((it.genres || []).find((y) => fold(y).includes(gHit)) || gHit)); }
      const a = artistOf(it);
      if (want.artists.includes(a)) { s += 3; if (!why.length) why.push(`De ${shownArtist(it)}`); }
      if (want.decades.length && it.year) {
        const d = want.decades.find((dd) => it.year >= dd && it.year < dd + 10);
        if (d) { s += 1.5; why.push(`de los ${d >= 2000 ? d : String(d).slice(2)}`); } else s -= 1;
      }
      const e = energy.get(it.id);
      for (const m of want.moods) {
        let ms = 0;
        if (m.genreList.some((x) => g.some((y) => y.includes(x)))) { ms += 1; if (!gHit && it.genres && it.genres[0]) why.push(cap(it.genres[0])); }
        if (m.titles && m.titles.split(' ').some((w) => w.length > 3 && fold(it.title).includes(w))) ms += 2;
        if (m.bpm && it.bpm) {
          const inR = (b) => b >= m.bpm[0] && b <= m.bpm[1];
          if (inR(it.bpm) || inR(it.bpm * 2) || inR(it.bpm / 2)) { ms += 1.2; why.push(`${it.bpm} BPM`); } else ms -= 0.6;
        }
        if (m.energy && e != null) {
          if (e >= m.energy[0] && e <= m.energy[1]) { ms += 1.2; why.push(e < 0.35 ? 'suave' : e > 0.65 ? 'movida' : 'ni muy suave ni muy fuerte'); } else ms -= 0.8;
        }
        if (m.mode && it.key) { if (it.key.includes(m.mode)) { ms += 0.6; why.push(`en ${it.key}`); } else ms -= 0.3; }
        s += ms;
      }
      // Palabras sueltas que salen en el título, el álbum o el género.
      const hay = ` ${fold([it.title, it.album, it.artist, it.folder, ...(it.genres || [])].join(' '))} `;
      const wHits = want.words.filter((w) => hay.includes(` ${w} `)).length;
      if (wHits) s += 0.8 * wHits;
      if (s > 0.5) out.push({ it, s, why: [...new Set(why)] });
    }
    return out.sort((x, y) => y.s - x.s);
  }

  reasonText(x, want) {
    const mood = want.moods[0];
    const parts = x.why.slice(0, 3).join(', ');
    if (mood && parts) return `${cap(parts)}: ${mood.reason}.`;
    if (mood) return `${cap(mood.reason)}.`;
    return parts ? `${cap(parts)}.` : 'Coincide con lo que pediste.';
  }

  // Elige `size` sin repetir mucho el artista, con un poco de azar para que no salga siempre igual.
  pickVaried(scored, size, rand) {
    const keyed = scored.slice(0, size * 4).map((x) => ({ ...x, k: x.s * (0.75 + 0.5 * rand()) })).sort((a, b) => b.k - a.k);
    const count = new Map();
    const out = [];
    for (const x of keyed) {
      const a = artistOf(x.it);
      if ((count.get(a) || 0) >= 3) continue;
      count.set(a, (count.get(a) || 0) + 1);
      out.push(x);
      if (out.length >= size) break;
    }
    return out;
  }

  // songs: las canciones que la persona puede oír. Devuelve { name, mode, songs: [{ id, title, artist, why }], note }.
  async make(text, songs, { size = 25, rand = Math.random } = {}) {
    text = String(text || '').trim().slice(0, 300);
    if (text.length < 3) throw Object.assign(new Error('Escribe qué música quieres (por ejemplo: «salsa para cocinar un domingo»)'), { status: 400 });
    size = Math.max(5, Math.min(60, Number(size) || 25));
    const want = this.parse(text, songs);
    const energy = this.energies(songs);
    const scored = this.score(songs, want, energy);
    const name = (want.moods[0] && want.moods[0].name) || cap(text.slice(0, 40));
    let note = null;
    if (this.ia && this.ia.chatReady) {
      try { return await this.withIa(text, songs, scored, energy, size, rand); } catch (err) { note = `El modelo de lenguaje no respondió (${err.message}); la armé sin IA.`; }
    }
    if (!scored.length) {
      throw Object.assign(new Error('No encontré canciones para eso. Prueba con un género (salsa, rock), un ánimo (alegre, tranquila) o una actividad (cocinar, entrenar).'), { status: 404 });
    }
    const picked = this.pickVaried(scored, size, rand);
    return { name, mode: 'etiquetas', note, songs: picked.map((x) => ({ id: x.it.id, title: x.it.title, artist: shownArtist(x.it), album: x.it.album || '', why: this.reasonText(x, want) })) };
  }

  async withIa(text, songs, scored, energy, size, rand) {
    // Candidatas: las que mejor coinciden y, para que el modelo tenga de dónde escoger, otras variadas.
    const cands = scored.slice(0, 110).map((x) => x.it);
    const have = new Set(cands.map((it) => it.id));
    const rest = songs.filter((it) => !have.has(it.id));
    while (cands.length < 150 && rest.length) cands.push(rest.splice(Math.floor(rand() * rest.length), 1)[0]);
    const genres = new Map();
    for (const it of songs) for (const g of it.genres || []) genres.set(g, (genres.get(g) || 0) + 1);
    const summary = `La biblioteca tiene ${songs.length} canciones. Géneros más comunes: ${[...genres].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([g, n]) => `${g} (${n})`).join(', ') || 'sin géneros'}.`;
    const lvl = (e) => (e == null ? '?' : e < 0.33 ? 'baja' : e < 0.66 ? 'media' : 'alta');
    const lines = cands.map((it, i) => `${i + 1}|${it.title}|${shownArtist(it)}|${(it.genres || []).slice(0, 2).join('/')}|${it.year || ''}|${it.bpm || ''}|${it.key || ''}|${lvl(energy.get(it.id))}`);
    const sys = 'Eres el DJ de TicoVibes, una app familiar de música de Costa Rica. Respondes solo con JSON válido, en español sencillo de Costa Rica.';
    const user = `${summary}\nLa persona pidió: «${text}».\nCanciones candidatas (n|título|artista|género|año|BPM|tono|energía):\n${lines.join('\n')}\n\n` +
      `Elige entre ${Math.min(size, cands.length)} y ${Math.min(size + 5, cands.length)} canciones de la lista que mejor encajen, en un orden agradable para escuchar. ` +
      'Para cada una escribe una frase corta (máximo 15 palabras) de por qué encaja. Pon también un nombre corto para la playlist. ' +
      'Formato: {"nombre": "…", "canciones": [{"n": 1, "por_que": "…"}]}';
    const reply = parseJsonReply(await this.ia.chat([{ role: 'system', content: sys }, { role: 'user', content: user }], { json: true }));
    const list = reply && (reply.canciones || reply.songs);
    if (!Array.isArray(list)) throw new Error('respuesta sin canciones');
    const seen = new Set();
    const out = [];
    for (const x of list) {
      const it = cands[Number(x && (x.n ?? x.id)) - 1];
      if (!it || seen.has(it.id)) continue;
      seen.add(it.id);
      out.push({ id: it.id, title: it.title, artist: shownArtist(it), album: it.album || '', why: String(x.por_que || x.why || '').trim().slice(0, 160) || 'Encaja con lo que pediste.' });
      if (out.length >= size + 5) break;
    }
    if (out.length < 3) throw new Error('eligió muy pocas canciones');
    return { name: String((reply.nombre || reply.name || '')).trim().slice(0, 60) || cap(text.slice(0, 40)), mode: 'ia', note: null, songs: out };
  }
}

module.exports = { Describir, MOODS, fold };
