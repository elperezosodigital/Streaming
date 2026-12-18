// Idea 13: asistente para conversar dentro de TicoVibes («¿qué vemos esta noche?», «pon algo como Coldplay»).
//
// Usa el proveedor de IA con herramientas que ejecuta ESTE server (la IA nunca ve la biblioteca entera ni los
// datos de otros): buscar en la biblioteca, recomendar, lo que la persona dejó a medias, lo que ven sus AMIGOS
// (solo amigos), poner música y abrir un título. Todo respeta el perfil infantil (lo que no le toca no existe)
// y fuera de casa (por internet) solo hay música, igual que en el resto de TicoVibes.
// Las acciones (poner música, abrir un título) las hace la app que pregunta: aquí solo se deciden y se validan.
'use strict';

const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const words = (s) => norm(s).split(/[^a-z0-9ñ]+/).filter((w) => w.length > 1);
const MAX_RONDAS = 5;

const HERRAMIENTAS = [
  { type: 'function', function: { name: 'buscar_biblioteca', description: 'Busca en la biblioteca de la casa películas, series o música por nombre, artista, actor, género o tema.',
    parameters: { type: 'object', properties: { texto: { type: 'string', description: 'Lo que se busca' },
      tipo: { type: 'string', enum: ['pelicula', 'serie', 'musica', 'todo'], description: 'Qué tipo de cosa' } }, required: ['texto'] } } },
  { type: 'function', function: { name: 'recomendar', description: 'Recomienda películas o series de la biblioteca según lo que la persona ha visto y le gustó.',
    parameters: { type: 'object', properties: { tipo: { type: 'string', enum: ['pelicula', 'serie', 'todo'] }, genero: { type: 'string', description: 'Género opcional, por ejemplo comedia o terror' } } } } },
  { type: 'function', function: { name: 'seguir_viendo', description: 'Lo que la persona dejó a medias (películas y episodios).', parameters: { type: 'object', properties: {} } } },
  { type: 'function', function: { name: 'lo_que_ven_mis_amigos', description: 'Lo que han visto últimamente los amigos de la persona en TicoVibes.', parameters: { type: 'object', properties: {} } } },
  { type: 'function', function: { name: 'poner_musica', description: 'Pone música en la app: de un artista, álbum o canción, o música parecida a un artista.',
    parameters: { type: 'object', properties: { consulta: { type: 'string', description: 'Artista, álbum o canción' },
      parecido_a: { type: 'string', description: 'Poner música parecida a este artista' } } } } },
  { type: 'function', function: { name: 'abrir_titulo', description: 'Abre en la app la ficha de una película o serie (con el id que dio otra herramienta).',
    parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } } },
];

class Asistente {
  constructor({ ia }) { this.ia = ia; }

  // ctx: { user, kidAge, publicMode, items: [...visibles], shows: [...visibles], progress, friendsActivity(), recommend(), autoplay(seeds) }
  herramientas(ctx) {
    return ctx.publicMode ? HERRAMIENTAS.filter((h) => ['buscar_biblioteca', 'poner_musica'].includes(h.function.name)) : HERRAMIENTAS;
  }

  ficha(x) {
    if (x.kind === 'audio') return { id: x.id, tipo: 'cancion', titulo: x.title, sub: [x.artist, x.album].filter(Boolean).join(' · ') };
    if (x.episodes != null || x.seasonImages) return { id: x.id, tipo: 'serie', titulo: x.name, sub: [x.year, (x.genres || []).slice(0, 2).join(', ')].filter(Boolean).join(' · ') };
    return { id: x.id, tipo: 'pelicula', titulo: x.title, sub: [x.year, (x.genres || []).slice(0, 2).join(', ')].filter(Boolean).join(' · ') };
  }

  buscar(ctx, texto, tipo = 'todo') {
    const q = words(texto);
    if (!q.length) return [];
    const score = (hay) => { const h = norm(hay); let s = 0; for (const w of q) if (h.includes(w)) s++; return s; };
    const out = [];
    if (!ctx.publicMode && (tipo === 'pelicula' || tipo === 'todo')) {
      for (const it of ctx.items) if (it.category === 'movie') {
        const s = score([it.title, it.year, (it.genres || []).join(' '), (it.cast || []).join(' '), it.director, it.plot].join(' '));
        if (s) out.push({ s: s + (score(it.title) ? 2 : 0), x: it });
      }
    }
    if (!ctx.publicMode && (tipo === 'serie' || tipo === 'todo')) {
      for (const sh of ctx.shows) {
        const s = score([sh.name, sh.year, (sh.genres || []).join(' '), (sh.cast || []).join(' '), sh.plot].join(' '));
        if (s) out.push({ s: s + (score(sh.name) ? 2 : 0), x: { ...sh, seasonImages: sh.seasonImages || {} } });
      }
    }
    if (tipo === 'musica' || tipo === 'todo') {
      // Música: una ficha por artista o álbum que coincide (no cada canción).
      const seen = new Set();
      for (const it of ctx.items) if (it.kind === 'audio') {
        const s = score([it.artist, it.albumArtist, it.album, it.title, (it.genres || []).join(' ')].join(' '));
        if (!s) continue;
        const k = `${norm(it.albumArtist || it.artist)}|${norm(it.album)}`;
        if (seen.has(k) && !score(it.title)) continue;
        seen.add(k);
        out.push({ s, x: it });
      }
    }
    return out.sort((a, b) => b.s - a.s).slice(0, 8).map((o) => this.ficha(o.x));
  }

  canciones(ctx, { consulta = '', parecido_a = '' }) {
    const audio = ctx.items.filter((i) => i.kind === 'audio');
    const de = (q) => {
      const ws = words(q);
      if (!ws.length) return [];
      return audio.filter((it) => { const h = norm([it.artist, it.albumArtist, it.album, it.title].join(' ')); return ws.every((w) => h.includes(w)); });
    };
    if (parecido_a) {
      const seeds = de(parecido_a).slice(0, 5).map((i) => i.id);
      if (!seeds.length) return { songs: [], titulo: '' };
      const ids = ctx.autoplay(seeds);
      const byId = new Map(audio.map((i) => [i.id, i]));
      return { songs: [...seeds.slice(0, 1), ...ids].map((id) => byId.get(id)).filter(Boolean).slice(0, 30), titulo: `Parecido a ${parecido_a}` };
    }
    const songs = de(consulta).sort((a, b) => String(a.album || '').localeCompare(String(b.album || '')) || (a.track || 0) - (b.track || 0));
    return { songs: songs.slice(0, 100), titulo: consulta };
  }

  // Ejecuta una herramienta. Devuelve lo que ve la IA; las acciones y fichas quedan en `salida`.
  ejecutar(ctx, name, args, salida) {
    const fichas = (list) => { for (const f of list) if (!salida.fichas.some((x) => x.id === f.id)) salida.fichas.push(f); return list; };
    switch (name) {
      case 'buscar_biblioteca': {
        const r = fichas(this.buscar(ctx, args.texto, ctx.publicMode ? 'musica' : args.tipo || 'todo'));
        return r.length ? r : 'No hay nada así en la biblioteca.';
      }
      case 'recomendar': {
        const list = ctx.recommend({ tipo: args.tipo || 'todo', genero: args.genero || '' }).slice(0, 8).map((x) => this.ficha(x));
        return list.length ? fichas(list) : 'Todavía no hay recomendaciones: casi no ha visto nada.';
      }
      case 'seguir_viendo': {
        const list = ctx.continuing().slice(0, 8);
        return list.length ? list : 'No tiene nada a medias.';
      }
      case 'lo_que_ven_mis_amigos': {
        const list = ctx.friendsActivity();
        return list.length ? list : 'Sus amigos no han visto nada últimamente (o todavía no tiene amigos en TicoVibes).';
      }
      case 'poner_musica': {
        const { songs, titulo } = this.canciones(ctx, args);
        if (!songs.length) return 'No encontré esa música en la biblioteca.';
        salida.acciones.push({ tipo: 'musica', ids: songs.map((s) => s.id), titulo });
        return `Listo, puse ${songs.length} canciones. Empieza con «${songs[0].title}» de ${songs[0].artist || 'artista desconocido'}.`;
      }
      case 'abrir_titulo': {
        if (ctx.publicMode) return 'Fuera de casa solo hay música.';
        const it = ctx.items.find((i) => i.id === args.id && i.category === 'movie');
        const sh = it ? null : ctx.shows.find((s) => s.id === args.id);
        if (!it && !sh) return 'Ese título no existe.';
        salida.acciones.push({ tipo: 'abrir', id: args.id, clase: it ? 'pelicula' : 'serie', titulo: it ? it.title : sh.name });
        return `Listo, abrí «${it ? it.title : sh.name}».`;
      }
      default: return 'Esa herramienta no existe.';
    }
  }

  async conversar(ctx, mensajes) {
    const hist = (Array.isArray(mensajes) ? mensajes : []).filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
      .slice(-12).map((m) => ({ role: m.role, content: m.content.slice(0, 1500) }));
    if (!hist.length || hist[hist.length - 1].role !== 'user') throw Object.assign(new Error('Escribe qué quieres'), { status: 400 });
    const d = new Date();
    const sys = ['Eres el asistente de TicoVibes, el streaming privado de una familia en Costa Rica. Hablas en español sencillo de Costa Rica, breve y amable (2 a 4 frases).',
      'Solo recomiendas y pones lo que HAY en la biblioteca de la casa: usa las herramientas para buscar y nunca inventes títulos ni ids.',
      'Para poner música usa poner_musica. Para abrir una película o serie usa abrir_titulo con el id que te dio otra herramienta.',
      `Hoy es ${d.toLocaleDateString('es-CR', { weekday: 'long', day: 'numeric', month: 'long' })} y son las ${d.toLocaleTimeString('es-CR', { hour: 'numeric', minute: '2-digit' })}. La persona se llama ${ctx.user.name}.`,
      ctx.kidAge ? `Es un perfil infantil (hasta ${ctx.kidAge} años): solo habla de lo que dan las herramientas, que ya está filtrado para su edad.` : '',
      ctx.publicMode ? 'La persona está fuera de casa: solo hay música (películas y series solo se ven en la casa).' : ''].filter(Boolean).join('\n');
    const messages = [{ role: 'system', content: sys }, ...hist];
    const salida = { acciones: [], fichas: [] };
    const tools = this.herramientas(ctx);
    for (let i = 0; i < MAX_RONDAS; i++) {
      const r = await this.ia.chat(messages, { tools, temperature: 0.5, maxTokens: 500, timeoutMs: 240000 });
      if (!r.toolCalls.length) return { respuesta: r.content || 'Listo.', ...salida };
      messages.push({ role: 'assistant', content: r.message.content || '', tool_calls: r.toolCalls.map((t) => ({ id: t.id, type: 'function', function: { name: t.name, arguments: JSON.stringify(t.args) } })) });
      for (const t of r.toolCalls) {
        let result;
        try { result = this.ejecutar(ctx, t.name, t.args || {}, salida); } catch (err) { result = `Error: ${err.message}`; }
        messages.push({ role: 'tool', tool_call_id: t.id, name: t.name, content: JSON.stringify(result).slice(0, 4000) });
      }
    }
    return { respuesta: salida.acciones.length ? 'Listo.' : 'Perdón, no pude terminar. ¿Me lo dices de otra forma?', ...salida };
  }
}

module.exports = { Asistente, HERRAMIENTAS };
