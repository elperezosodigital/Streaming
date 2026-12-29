// Busca en la biblioteca de música: remixes que nadie pidió como remix, música de niños y música de fiestas.
//   node limpiar-musica.js ver                       solo mira; guarda el plan y lo muestra numerado
//   node limpiar-musica.js borrar --quitar 1-20,25   manda a la Papelera de Windows SOLO esos números del plan
//   node limpiar-musica.js vivo                      igual que "ver", pero busca versiones en vivo
//   node limpiar-musica.js normales [aplicar]        versiones normales de lo que se quitó (remixes y en vivo): dice en qué
//                                                    listas de Listas estaba cada una y, con "aplicar", las agrega ahí
// No toca pedidos ni etiquetas; las listas, solo con "aplicar". Cada archivo se comprueba (tamaño y fecha) antes de mandarlo.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const BASE = process.env.TICOVIBES || 'C:\\TicoVibes';
const DATA = path.join(BASE, 'data');
const LISTAS = path.join(BASE, 'recursos', 'listas');
const PLAN = path.join(BASE, 'recursos', 'limpiar-musica-plan.json');
const PENDIENTE = path.join(BASE, 'recursos', 'limpiar-musica-pendiente-T.json');
const URL_LISTAS = process.env.LISTAS_URL || 'http://127.0.0.1:8765';
const HECHO = path.join(BASE, 'recursos', `limpiar-musica-hecho-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
const json = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); } catch { return d; } };

const plain = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const flat = (s) => plain(s).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const base = (s) => flat(plain(s).replace(/\s*[([].*?[)\]]/g, ' ').replace(/\s+-\s+.*$/, ' ').replace(/\b(feat|ft|featuring)\b\.?.*$/, ' ').replace(/\b(remix|rmx|remezcla)\b.*$/, ' '));
const artistas = (s) => plain(s).split(/\s*(?:,|&|\+|;|\/|\bx\b|\by\b|\band\b|\bfeat\.?|\bft\.?|\bfeaturing\b|\bwith\b|\bcon\b)\s*/).map(flat).filter(Boolean);
const REMIX = /\b(remix(es|ed|eado)?|rmx|remezclas?|bootleg|mash ?up)\b/;
const QUIZA = /\b(mix|rework(ed)?|refix|flip|vip|dub|edit|re edit|version dance)\b/;
// En vivo: la palabra sola no alcanza ("Live Forever", "Live Your Life"), tiene que ir entre paréntesis, tras un guion o con un lugar.
const VIVO = /\b(en vivo|ao vivo|en directo|en concierto|in concert|unplugged|live (at|from|in|on|version|session|sessions|performance|acoustic|recording|edit|mix|medley|aid|lounge|bbc|\d{4})|recorded live|tiny desk|vivo desde|directo desde|acustico mtv|mtv live|bbc session|peel session|maxidrom|tour edition|last tour on earth)\b/;
const VIVO_SOLO = /\b(live|vivo|directo|concierto|concert|unplugged)\b/;
const parentesis = (s) => flat((String(s || '').match(/[([][^)\]]*[)\]]|\s[-–]\s.*$/g) || []).join(' '));
const FECHA = /\b(19|20)\d\d[.\-_ ]\d\d[.\-_ ]\d\d\b/;
const esVivo = (titulo, nombre) => VIVO.test(flat(titulo)) || VIVO.test(flat(nombre)) || VIVO_SOLO.test(parentesis(titulo)) || VIVO_SOLO.test(parentesis(nombre));
const NINOS = /\b(children s?|childrens|kids?|infantil(es)?|ninos?|ninas?|nursery|lullab(y|ies)|bebes?|baby songs?|cocomelon|pinkfong|baby shark|super simple songs|cantajuego|cri cri|gallina pintadita|vaca lola|bichikids|toy cantando|little baby bum|wiggles|raffi|blippi|ms rachel|sesame|canciones de la granja|zenon|disney|kidz bop|encanto|frozen|moana|paw patrol|peppa|bluey|plim plim|luli pampin|bebefinn|danny go|laurie berkner)\b/;
const FIESTAS = /\b(christmas|xmas|navid\w*|noel|holidays?|santa claus|santa baby|santa tell me|jingle|villancicos?|reindeer|rudolph|snowman|sleigh|mistletoe|let it snow|winter wonderland|silent night|noche de paz|feliz navidad|deck the halls|drummer boy|auld lang syne|hanukkah|halloween|carols?|festiv\w*|birthday|cumpleanos|mananitas|grinch|nochebuena|ano nuevo|new year s?|o holy night|joy to the world|frosty|chestnuts|merry|burrito sabanero|tamborilero)\b/;

function audio(dir, out) {
  let list; try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { console.log(`No pude leer ${dir}: ${e.message}`); return; }
  for (const e of list) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) { if (!/^(\$RECYCLE\.BIN|System Volume Information)$/i.test(e.name)) audio(f, out); } else if (/\.(flac|wav|mp3|m4a|mp4|aac|alac|aiff?|ogg|opus|wma)$/i.test(e.name)) out.push(f);
  }
}

function ver() {
  const libs = (json(path.join(DATA, 'libraries.json'), {}).list || []).filter((l) => l.type === 'music');
  const files = []; for (const l of libs) for (const p of l.paths || [l.path]) audio(p, files);
  const tags = json(path.join(DATA, 'metadata.json'), {});
  const pedidos = json(path.join(DATA, 'requests.json'), {}).list || [];
  const pedidas = pedidos.filter((r) => r.kind === 'cancion').map((r) => ({ t: r.title, a: r.artist, nota: r.note || '', quien: r.userName, estado: r.status }));
  const albumes = pedidos.filter((r) => r.kind === 'album');
  let deListas = 0;
  try {
    for (const n of fs.readdirSync(LISTAS).filter((x) => /\.json$/i.test(x))) {
      for (const x of [].concat(json(path.join(LISTAS, n), []) || [])) if (x && x.t) { pedidas.push({ t: x.t, a: x.a, nota: '', quien: `lista ${n}`, estado: 'lista' }); deListas++; }
    }
  } catch (e) { console.log(`Sin listas: ${e.message}`); }
  const porTitulo = new Map();
  for (const p of pedidas) { const k = base(p.t); if (k) { if (!porTitulo.has(k)) porTitulo.set(k, []); porTitulo.get(k).push(p); } }
  let sinEtiquetas = 0;
  const out = [];
  for (const f of files) {
    const id = crypto.createHash('sha1').update(f).digest('hex').slice(0, 16);
    const m = tags[id]; const t = (m && m.tags) || {}; if (!m) sinEtiquetas++;
    const nombre = path.basename(f, path.extname(f)); const partes = f.split(/[\\/]/);
    const titulo = t.title || nombre; const album = t.album || partes[partes.length - 2] || '';
    const artista = t.artist || t.albumArtist || partes[partes.length - 3] || '';
    const quienes = new Set([...artistas(t.artist), ...artistas(t.albumArtist), ...artistas(partes[partes.length - 3])]);
    const iguales = (porTitulo.get(base(titulo)) || []).filter((p) => { const w = artistas(p.a); return !w.length || w.some((a) => quienes.has(a) || [...quienes].some((b) => b.includes(a) || a.includes(b))); });
    const todo = `${flat(titulo)} | ${flat(nombre)}`;
    const albumPedido = albumes.find((r) => base(r.title) && base(r.title) === base(album) && artistas(r.artist).some((a) => quienes.has(a)));
    const genero = flat(t.genre);
    const st = fs.statSync(f);
    const x = { f, size: st.size, mt: st.mtimeMs, titulo, artista, album, genero: t.genre || '', pedidos: iguales.map((p) => `${p.t} [${p.quien}${p.nota ? ` · ${p.nota}` : ''}]`).slice(0, 4), albumPedido: albumPedido ? albumPedido.title : null };
    const notas = iguales.map((p) => flat(p.nota)).join(' | ');
    const add = (grupo) => out.push({ grupo, ...x });
    if (REMIX.test(todo) || REMIX.test(flat(album))) {
      if (iguales.some((p) => REMIX.test(flat(p.t)))) add('R-pedido');
      else add(!REMIX.test(todo) ? 'R-soloalbum' : iguales.length ? 'R-otraversion' : 'R-sinpedido');
    } else if (QUIZA.test(flat((/[([].*?[)\]]|\s-\s.*$/.exec(titulo) || [''])[0]))) add('R-dudoso');
    if (/infantil|ninos|children|kids/.test(genero)) add('N-genero');
    else if (/ninos|infantil/.test(notas)) add('N-pedido');
    else if (NINOS.test(`${todo} | ${flat(album)} | ${flat(artista)}`)) add('N-palabra');
    if (/holiday|christmas|navid|festiv|halloween/.test(genero)) add('F-genero');
    else if (/festiv|navid|holiday/.test(notas)) add('F-pedido');
    else if (FIESTAS.test(`${todo} | ${flat(album)}`)) add('F-palabra');
  }
  out.sort((a, b) => a.grupo.localeCompare(b.grupo) || a.artista.localeCompare(b.artista) || a.titulo.localeCompare(b.titulo));
  out.forEach((x, i) => { x.n = i + 1; });
  fs.writeFileSync(PLAN, JSON.stringify(out, null, 1));
  const cuenta = {}; for (const x of out) cuenta[x.grupo] = (cuenta[x.grupo] || 0) + 1;
  console.log(`${files.length} canciones (${sinEtiquetas} sin etiquetas leidas), ${pedidas.length - deListas} canciones pedidas, ${albumes.length} albumes pedidos, ${deListas} en listas`);
  console.log(libs.map((l) => (l.paths || [l.path]).join('; ')).join('; '), JSON.stringify(cuenta));
}

function lista(grupo, desde = 1, hasta = 1e9) {
  const c = (s, n) => String(s).slice(0, n);
  for (const x of json(PLAN, [])) if (x.grupo.startsWith(grupo) && x.n >= desde && x.n <= hasta) console.log(`${x.n} ${x.grupo.slice(0, 4)} ${c(x.artista, 28)} - ${c(x.titulo, 60)} {${c(x.album, 30)}} <${c(x.genero, 18)}>${x.pedidos.length ? ` PED ${c(x.pedidos[0], 60)}` : ''}${x.albumPedido ? ' ALBPED' : ''}`);
}

function borrar(nums) {
  const want = new Set();
  for (const p of String(nums || '').split(',').filter(Boolean)) { const [a, b] = p.split('-').map(Number); for (let i = a; i <= (b || a); i++) want.add(i); }
  const plan = json(PLAN, []); const hecho = []; const vistos = new Set(); const fuera = [];
  for (const x of plan) {
    if (!want.has(x.n) || vistos.has(x.f)) continue;
    vistos.add(x.f);
    // Solo C:, que tiene Papelera. El SSD de Mac (T:, APFS) es de solo lectura en Windows: se anota y no se toca.
    if (process.platform === 'win32' && !/^C:/i.test(x.f)) { fuera.push(x); continue; }
    let error = null;
    try {
      const st = fs.statSync(x.f);
      if (st.size !== x.size || st.mtimeMs !== x.mt) throw new Error('cambio desde que se armo el plan');
      execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
        "Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($env:TV_BORRAR, 'OnlyErrorDialogs', 'SendToRecycleBin')"],
      { env: { ...process.env, TV_BORRAR: x.f }, windowsHide: true, timeout: 60000 });
      if (fs.existsSync(x.f)) throw new Error('sigue ahi');
    } catch (e) { error = String(e.message).slice(0, 160); console.log(`ERROR ${x.n} ${x.f}: ${error}`); }
    hecho.push({ n: x.n, f: x.f, size: x.size, grupo: x.grupo, titulo: x.titulo, artista: x.artista, error });
    fs.writeFileSync(HECHO, JSON.stringify(hecho, null, 1));
  }
  // Se suma a lo que ya estaba anotado de otras corridas.
  if (fuera.length) {
    const antes = json(PENDIENTE, []); const hay = new Set(antes.map((x) => x.f));
    fs.writeFileSync(PENDIENTE, JSON.stringify([...antes, ...fuera.filter((x) => !hay.has(x.f)).map((x) => ({ f: x.f, size: x.size, grupo: x.grupo, titulo: x.titulo, artista: x.artista }))], null, 1));
  }
  const gb = (l) => (l.reduce((n, x) => n + x.size, 0) / 1e9).toFixed(2);
  console.log(`Fuera de C: (sin tocar): ${fuera.length}, ${gb(fuera)} GB. Mandados: ${gb(hecho.filter((h) => !h.error))} GB. Por grupo: ${JSON.stringify(hecho.reduce((o, h) => { o[h.grupo[0]] = (o[h.grupo[0]] || 0) + 1; return o; }, {}))} / fuera ${JSON.stringify(fuera.reduce((o, h) => { o[h.grupo[0]] = (o[h.grupo[0]] || 0) + 1; return o; }, {}))}`);
  console.log(`A la Papelera: ${hecho.filter((h) => !h.error).length}. Errores: ${hecho.filter((h) => h.error).length}. Registro: ${HECHO}`);
}

// Repasa lo que pide criterio antes de borrar: pedidos que solo salen de listas de trabajo, remixes con pedido de otro
// artista, discos de remixes y titulos que las palabras de arriba no cubren. Solo mira.
function dudas(parte) {
  const plan = json(PLAN, []);
  const oficiales = []; const trabajo = [];
  for (const r of json(path.join(DATA, 'requests.json'), {}).list || []) if (r.kind === 'cancion') oficiales.push({ t: r.title, a: r.artist, q: r.userName });
  for (const n of fs.readdirSync(LISTAS).filter((x) => /\.json$/i.test(x))) {
    const a = /falsos|revisar/i.test(n) ? trabajo : oficiales;
    for (const x of [].concat(json(path.join(LISTAS, n), []) || [])) if (x && x.t) a.push({ t: x.t, a: x.a, q: n });
  }
  const c = (v, n) => String(v || '').slice(0, n);
  const mismo = (p, x) => { const w = artistas(p.a); const q = [...artistas(x.artista), ...artistas(x.f.split(/[\\/]/).slice(-3)[0])]; return !w.length || w.some((a) => q.some((b) => b.includes(a) || a.includes(b))); };
  const deRemix = (l, x) => l.filter((p) => base(p.t) === base(x.titulo) && REMIX.test(flat(p.t)));
  if (parte === '1') {
    console.log('-- guardados como pedido: solo en listas de trabajo');
    for (const x of plan.filter((y) => y.grupo === 'R-pedido')) if (!deRemix(oficiales, x).some((p) => mismo(p, x))) console.log(`${x.n} ${c(x.artista, 30)} - ${c(x.titulo, 60)} | ${deRemix(trabajo, x).map((p) => `${p.t} [${p.q}]`)[0] || ''}`);
    console.log('-- por borrar, pero hay un remix pedido con ese titulo');
    for (const x of plan.filter((y) => /^R-(otra|sin|solo)/.test(y.grupo))) { const d = deRemix(oficiales, x); if (d.length) console.log(`${x.n} ${c(x.artista, 30)} - ${c(x.titulo, 50)} | ${d.map((p) => `${p.t} / ${p.a} [${p.q}]`).slice(0, 2).join(' ; ')}`); }
  } else if (parte === '2') {
    const tags = json(path.join(DATA, 'metadata.json'), {});
    for (const x of plan.filter((y) => y.grupo === 'R-soloalbum')) { const m = tags[crypto.createHash('sha1').update(x.f).digest('hex').slice(0, 16)] || {}; console.log(`${x.n} ${Math.round(m.duration || 0)}s ${c((m.tags || {}).artist, 60)} | ${x.f.split(/[\\/]/).slice(-3).join(' / ')}`); }
    console.log(`en T: ${plan.filter((x) => /^T:/i.test(x.f)).map((x) => x.n).join(',')}`);
  } else {
    const MAS = /\b(snow\w*|nieve|renos?|pesebre|belen|campanas?|parranda|aguinaldo|december|diciembre|bells?|santa|winter|reyes magos|rondas?|cuna|payas\w*|cepillin|topo gigio|barney|xuxa|tatiana|mickey|minnie|trolls|minions|lion king|rey leon|hakuna|wheels on|old macdonald|abc|dinosaur\w*|elmo|muppet\w*|pocoyo|chuchuwa|granja|kpop demon|toy story|coco|parque|soundtrack|motion picture)\b/;
    const ya = new Set(plan.map((x) => x.f)); const files = [];
    for (const l of (json(path.join(DATA, 'libraries.json'), {}).list || []).filter((y) => y.type === 'music')) for (const p of l.paths) audio(p, files);
    for (const f of files) if (!ya.has(f)) { const k = f.split(/[\\/]/).slice(-3).join(' / '); if (MAS.test(flat(k))) console.log(c(k, 170)); }
  }
}

// Todos los archivos de música con sus etiquetas.
function biblioteca() {
  const libs = (json(path.join(DATA, 'libraries.json'), {}).list || []).filter((l) => l.type === 'music');
  const files = []; for (const l of libs) for (const p of l.paths || [l.path]) audio(p, files);
  const tags = json(path.join(DATA, 'metadata.json'), {});
  return files.map((f) => {
    const m = tags[idDe(f)]; const t = (m && m.tags) || {}; const partes = f.split(/[\\/]/); const nombre = path.basename(f, path.extname(f));
    return { f, nombre, titulo: t.title || nombre, artista: t.artist || t.albumArtist || partes[partes.length - 3] || '', album: t.album || partes[partes.length - 2] || '', genero: t.genre || '',
      quienes: new Set([...artistas(t.artist), ...artistas(t.albumArtist), ...artistas(partes[partes.length - 3])]) };
  });
}
const idDe = (f) => crypto.createHash('sha1').update(f).digest('hex').slice(0, 16);
const coincide = (a, quienes) => { const w = artistas(a); return !w.length || w.some((x) => [...quienes].some((b) => b.includes(x) || x.includes(b))); };

// Pedidos y listas juntos, cada uno con la lista de Listas donde va (mismo reparto que src/listas.js).
function pedidosYListas() {
  const parte = (r) => {
    if (r.userId !== 'top100') return r.userName;
    const g = flat(String(r.note || '').split(' · ')[1]);
    if (/^(blues|jazz)$/.test(g)) return 'Top 100 Blues y jazz';
    if (/^(rock|country|reggae)$|^alternativ|metal/.test(g)) return 'Top 100 Rock country y reggae';
    if (/^clasica|nin[oa]s|infantil|inspiracion|cristian|festiv|navid|holiday/.test(g)) return 'Top 100 Clásica niños y fiestas';
    return 'Top 100';
  };
  const out = [];
  for (const r of json(path.join(DATA, 'requests.json'), {}).list || []) if (r.kind === 'cancion' && r.title) out.push({ t: r.title, a: r.artist || '', lista: parte(r), de: 'pedido', estado: r.status });
  for (const n of fs.readdirSync(LISTAS).filter((x) => /\.json$/i.test(x))) for (const x of [].concat(json(path.join(LISTAS, n), []) || [])) if (x && x.t) out.push({ t: x.t, a: x.a || '', lista: n.replace(/\.json$/i, ''), de: 'lista' });
  return out;
}

function vivo() {
  const todos = pedidosYListas(); const porTitulo = new Map();
  for (const p of todos) { const k = base(p.t); if (k) { if (!porTitulo.has(k)) porTitulo.set(k, []); porTitulo.get(k).push(p); } }
  const libs = biblioteca(); const out = [];
  for (const x of libs) {
    const enTitulo = esVivo(x.titulo, x.nombre); const fecha = FECHA.test(`${x.titulo} ${x.nombre} ${x.album}`);
    const enAlbum = VIVO.test(flat(x.album)) || VIVO_SOLO.test(flat(x.album));
    if (!enTitulo && !fecha && !enAlbum) continue;
    const iguales = (porTitulo.get(base(x.titulo)) || []).filter((p) => coincide(p.a, x.quienes));
    const st = fs.statSync(x.f);
    out.push({ grupo: enTitulo ? 'V-titulo' : fecha ? 'V-fecha' : 'V-album', f: x.f, size: st.size, mt: st.mtimeMs, titulo: x.titulo, artista: x.artista, album: x.album, genero: x.genero,
      pedidos: iguales.map((p) => `${esVivo(p.t, '') ? 'VIVO ' : ''}${p.t} [${p.lista}]`).slice(0, 4), albumPedido: null });
  }
  out.sort((a, b) => a.grupo.localeCompare(b.grupo) || a.artista.localeCompare(b.artista) || a.titulo.localeCompare(b.titulo));
  out.forEach((x, i) => { x.n = i + 1; });
  fs.writeFileSync(PLAN, JSON.stringify(out, null, 1));
  const cuenta = {}; for (const x of out) { const k = `${x.grupo} ${x.f.slice(0, 2)}`; cuenta[k] = (cuenta[k] || 0) + 1; }
  console.log(`${libs.length} canciones. ${JSON.stringify(cuenta)}`);
}

// "Hotel California (Live on MTV, 1994)" -> "Hotel California". Lo demás (feat., Remix si se pidió así) se conserva.
const DE_VIVO = (s) => VIVO.test(flat(s)) || VIVO_SOLO.test(flat(s));
const limpio = (t) => String(t).replace(/\s*(\((?:[^()]|\([^()]*\))*\)|\[(?:[^[\]]|\[[^[\]]*\])*\])/g, (m) => (DE_VIVO(m) || /bonus track/i.test(m) ? '' : m)).replace(/\s+[-–]\s+(.*)$/, (m, d) => (DE_VIVO(d) ? '' : m)).replace(/\s{2,}/g, ' ').trim();

async function normales(aplicar) {
  const quitadas = [];
  for (const n of fs.readdirSync(path.join(BASE, 'recursos')).filter((x) => /^limpiar-musica-hecho-.*\.json$/.test(x))) quitadas.push(...json(path.join(BASE, 'recursos', n), []).filter((x) => !x.error));
  quitadas.push(...json(PENDIENTE, []));
  // La música de niños y de fiestas no se vuelve a pedir aunque la copia quitada fuera un remix o en vivo.
  const deVersion = quitadas.filter((x) => /^[RVO]/.test(x.grupo) && !NINOS.test(flat(`${x.titulo || ''} ${x.f}`)) && !FIESTAS.test(flat(`${x.titulo || ''} ${x.f}`)));
  const fuera = new Set(quitadas.map((x) => x.f));
  const libs = biblioteca(); const tags = new Map(libs.map((x) => [x.f, x]));
  const buenas = new Map();
  for (const x of libs) if (!fuera.has(x.f) && !esVivo(x.titulo, x.nombre) && !VIVO.test(flat(x.album)) && !REMIX.test(flat(`${x.titulo} ${x.nombre} ${x.album}`)) && !QUIZA.test(parentesis(x.titulo))) { const k = base(x.titulo); if (!buenas.has(k)) buenas.set(k, []); buenas.get(k).push(x); }
  const todos = pedidosYListas().filter((p) => !/falsos|revisar/i.test(p.lista));
  const archivos = fs.readdirSync(LISTAS).filter((x) => /\.json$/i.test(x)).map((x) => x.replace(/\.json$/i, ''));
  const nuevas = new Map(); let yaHay = 0; let yaEnLista = 0; const sinLista = [];
  for (const x of deVersion) {
    const e = tags.get(x.f); const titulo = x.titulo || (e && e.titulo) || path.basename(x.f, path.extname(x.f)); const artista = x.artista || (e && e.artista) || '';
    const quienes = new Set([...artistas(artista), ...artistas(x.f.split(/[\\/]/).slice(-3)[0])]);
    const k = base(titulo);
    if (!k) { sinLista.push(`${artista} - ${titulo}`); continue; }
    if ((buenas.get(k) || []).some((y) => [...y.quienes].some((a) => coincide(a, quienes)))) { yaHay++; continue; }
    const iguales = todos.filter((p) => base(p.t) === k && p.a && coincide(p.a, quienes));
    if (!iguales.length) { sinLista.push(`${artista} - ${titulo}`); continue; }
    for (const p of iguales) {
      const lista = archivos.find((n) => flat(n) === flat(p.lista)); if (!lista) { sinLista.push(`${artista} - ${titulo} (no existe la lista ${p.lista})`); continue; }
      const item = { t: limpio(p.t), a: p.a };
      if (todos.some((q) => q.de === 'lista' && flat(q.lista) === flat(lista) && base(q.t) === k && !DE_VIVO(parentesis(q.t)) && REMIX.test(flat(q.t)) === REMIX.test(flat(item.t)) && coincide(q.a, new Set(artistas(p.a))))) { yaEnLista++; continue; }
      // Pidieron el remix y el remix ya está: nada que agregar.
      if (REMIX.test(flat(item.t)) && libs.some((y) => !fuera.has(y.f) && base(y.titulo) === k && REMIX.test(flat(`${y.titulo} ${y.nombre}`)) && !esVivo(y.titulo, y.nombre) && coincide(artista, y.quienes))) { yaHay++; continue; }
      if (!nuevas.has(lista)) nuevas.set(lista, new Map());
      nuevas.get(lista).set(`${k}|${flat(p.a)}`, item);
    }
  }
  for (const [lista, m] of nuevas) for (const i of m.values()) console.log(`+ ${lista}: ${i.a} - ${i.t}`);
  for (const p of todos) if (p.de === 'lista' && esVivo(p.t, '')) console.log(`en vivo en lista: ${p.lista}: ${p.a} - ${p.t}`);
  for (const s of sinLista) console.log(`sin lista: ${s}`);
  console.log(`${deVersion.length} quitadas o pendientes. Ya hay versión normal: ${yaHay}. Ya pedidas en su lista: ${yaEnLista}. Sin lista: ${sinLista.length}. Por agregar: ${[...nuevas.values()].reduce((n, m) => n + m.size, 0)}`);
  if (!aplicar) return;
  fs.cpSync(LISTAS, path.join(BASE, 'recursos', `listas-antes-${Date.now()}`), { recursive: true });
  for (const [lista, m] of nuevas) {
    const ruta = `${URL_LISTAS}/listas/${encodeURIComponent(lista)}`;
    const r = await fetch(ruta); if (!r.ok) { console.log(`ERROR ${lista}: ${r.status}`); continue; }
    const antes = [].concat(await r.json()); const hay = new Set(antes.map((x) => `${flat(x.t)}|${flat(x.a)}`));
    const suma = [...m.values()].filter((i) => !hay.has(`${flat(i.t)}|${flat(i.a)}`));
    const g = await fetch(ruta, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify([...antes, ...suma]) });
    const queda = [].concat(await (await fetch(ruta)).json());
    console.log(`${lista}: ${g.status}, antes ${antes.length}, agregadas ${suma.length}, ahora ${queda.length}`);
  }
}

// Versiones distintas de la original: karaokes, tributos, covers, acústicas, cumbias, instrumentales, aceleradas, mezclas...
// O-seguro: casi nunca es la original. O-palabra: hay que mirarla. O-artista: el título está pedido, pero de otro artista.
const SEGURO = /\b(karaoke|tribute|tributo|homenaje a|made (famous|popular)|originally performed|in the style of|al estilo de|cover(s|ed)?|8 bit|nightcore|sped up|speed up|slowed|reverb|lullaby (version|rendition)|music box|backing track|ringtone|acapella|a cappella|a capella|acapela|drumless|minus one|playback|riff tapes( 2)?|writing in progress|work in progress|drum room (jam|demo)|(first|second) audition|main response|sesiones acusticas|acoustic sessions?)\b/;
const OTRA = /\b(cumbia|cumbiero|cumbiaton|salsa|bachata|merengue|banda|nortena|norteno|mariachi|ranchera|vallenato|reggaeton|regueton|bossa|bolero|tango|flamenc[oa]|jazz|rock|metal|techno|house|trance|hardstyle|drill|guaracha|tribal|dembow|country|reggae|ska|punk|orchest\w*|orquest\w*|sinfonic[oa]|symphonic|acoustic\w*|acustic[oa]s?|unplugged|instrumental|piano|guitar|guitarra|violin|cello|sax|saxofon|string|strings|quartet|choir|coro|demo|maqueta|rough|outtake|alternat(e|ive)|re ?recorded|regrabad[oa]|rework(ed)?|refix|flip|edit|extended|club|dub|mix|mixed|vip|dj|version|versiones|spanish|english|espanol|ingles|portugues|italian[oa]?|session|sessions|sesion|sesiones|stripped|arr|arranged|interlude|medley|mashup|chopped|screwed|bootleg)\b/;
const NORMALES = /\b(album|single|original|radio|lp|main|explicit|clean|deluxe|remaster(ed)?|remasterizad[oa]|\d{4}|taylor s|full|long|short|stereo|mono) (version|edit|mix)\b|\b(version|mix) original\b/g;
const palabras = (s, re) => flat(s).replace(NORMALES, ' ').match(new RegExp(re.source, 'g')) || [];

function versiones() {
  const todos = pedidosYListas().filter((p) => !/falsos|revisar/i.test(p.lista)); const porTitulo = new Map();
  for (const p of todos) { const k = base(p.t); if (k) { if (!porTitulo.has(k)) porTitulo.set(k, []); porTitulo.get(k).push(p); } }
  const tags = json(path.join(DATA, 'metadata.json'), {}); const out = [];
  const libs = biblioteca();
  for (const x of libs) {
    const mismos = porTitulo.get(base(x.titulo)) || []; const iguales = mismos.filter((p) => coincide(p.a, x.quienes));
    const extra = `${parentesis(x.titulo)} ${parentesis(x.nombre)}`; const texto = `${x.titulo} ${x.nombre}`;
    const seguras = [...palabras(texto, SEGURO), ...palabras(x.album, SEGURO), ...palabras(x.artista, SEGURO)];
    const otras = [...palabras(extra, OTRA), ...palabras((x.album.match(/[([][^)\]]*[)\]]/g) || []).join(' '), OTRA)];
    const pedidaAsi = (w) => iguales.some((p) => flat(p.t).includes(w));
    const s = [...new Set(seguras)].filter((w) => !pedidaAsi(w)); const o = [...new Set(otras)].filter((w) => !pedidaAsi(w));
    const grupo = s.length ? 'O-seguro' : o.length ? 'O-palabra' : mismos.length && !iguales.length ? 'O-artista' : null;
    if (!grupo) continue;
    const st = fs.statSync(x.f); const m = tags[idDe(x.f)] || {};
    out.push({ grupo, f: x.f, size: st.size, mt: st.mtimeMs, titulo: x.titulo, artista: x.artista, album: x.album, genero: x.genero, seg: Math.round(m.duration || 0),
      pedidos: (iguales.length ? iguales : mismos).map((p) => `${iguales.length ? '' : 'OTRO '}${p.t} / ${p.a} [${p.lista}]`).slice(0, 3), albumPedido: null });
  }
  out.sort((a, b) => b.grupo.localeCompare(a.grupo) || a.artista.localeCompare(b.artista) || a.titulo.localeCompare(b.titulo));
  out.forEach((x, i) => { x.n = i + 1; });
  fs.writeFileSync(PLAN, JSON.stringify(out, null, 1));
  const cuenta = {}; for (const x of out) { const k = `${x.grupo} ${x.f.slice(0, 2)}`; cuenta[k] = (cuenta[k] || 0) + 1; }
  console.log(`${libs.length} canciones. ${JSON.stringify(cuenta)}`);
}

// Saca de las listas de Listas las canciones en vivo, de niños y de fiestas. Por género del pedido del Top 100 y por palabras.
//   listas [aplicar] [--dejar 3,8]   numera lo que saldría; "aplicar" lo quita (con copia de las listas) menos los números de --dejar
async function listas(args) {
  const dejar = new Set(String(args[args.indexOf('--dejar') + 1] && args.includes('--dejar') ? args[args.indexOf('--dejar') + 1] : '').split(',').filter(Boolean).map(Number));
  const clave = (t, a) => `${flat(t)}|${flat(a)}`;
  const generos = new Map();
  for (const r of json(path.join(DATA, 'requests.json'), {}).list || []) if (r.kind === 'cancion' && r.title && r.userId === 'top100') {
    const k = clave(r.title, r.artist); if (!generos.has(k)) generos.set(k, new Set()); generos.get(k).add(flat(String(r.note || '').split(' · ')[1]));
  }
  const fuera = new Map(); const cuenta = {}; let n = 0;
  for (const nombre of fs.readdirSync(LISTAS).filter((x) => /\.json$/i.test(x)).map((x) => x.replace(/\.json$/i, '')).sort()) {
    for (const x of [].concat(json(path.join(LISTAS, `${nombre}.json`), []) || [])) {
      if (!x || !x.t) continue;
      const g = [...(generos.get(clave(x.t, x.a)) || [])].join(' | '); const texto = flat(`${x.t} | ${x.a}`);
      const por = esVivo(x.t, '') ? 'vivo' : /ninos|infantil|children|kids/.test(g) ? 'ninos-genero' : /festiv|navid|holiday|christmas/.test(g) ? 'fiestas-genero' : FIESTAS.test(flat(x.t)) ? 'fiestas-palabra' : NINOS.test(texto) ? 'ninos-palabra' : null;
      if (!por) continue;
      n++; const queda = dejar.has(n);
      console.log(`${n} ${por} [${nombre}] ${x.a} - ${x.t}${g ? ` <${g}>` : ''}${queda ? ' (se queda)' : ''}`);
      if (queda) continue;
      cuenta[`${nombre} ${por}`] = (cuenta[`${nombre} ${por}`] || 0) + 1;
      if (!fuera.has(nombre)) fuera.set(nombre, new Set()); fuera.get(nombre).add(`${x.t}|${x.a || ''}`);
    }
  }
  for (const [k, v] of Object.entries(cuenta)) console.log(`total ${k}: ${v}`);
  if (args[0] !== 'aplicar') return;
  fs.cpSync(LISTAS, path.join(BASE, 'recursos', `listas-antes-${Date.now()}`), { recursive: true });
  for (const [nombre, quitar] of fuera) {
    const ruta = `${URL_LISTAS}/listas/${encodeURIComponent(nombre)}`;
    const r = await fetch(ruta); if (!r.ok) { console.log(`ERROR ${nombre}: ${r.status}`); continue; }
    const antes = [].concat(await r.json()); const nueva = antes.filter((x) => !quitar.has(`${x.t}|${x.a || ''}`));
    const g = await fetch(ruta, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(nueva) });
    const ahora = [].concat(await (await fetch(ruta)).json());
    console.log(`listo ${nombre}: ${g.status}, antes ${antes.length}, quitadas ${antes.length - nueva.length}, ahora ${ahora.length}`);
  }
}

const [, , que, ...resto] = process.argv;
if (que === 'ver') ver();
else if (que === 'lista') lista(resto[0] || '', Number(resto[1]) || 1, Number(resto[2]) || 1e9);
else if (que === 'vivo') vivo();
else if (que === 'versiones') versiones();
else if (que === 'normales') normales(resto[0] === 'aplicar').catch((e) => { console.log(`ERROR ${e.message}`); process.exitCode = 1; });
else if (que === 'listas') listas(resto).catch((e) => { console.log(`ERROR ${e.message}`); process.exitCode = 1; });
else if (que === 'dudas') dudas(resto[0]);
else if (que === 'borrar' && resto[0] === '--quitar') borrar(resto[1]);
else console.log('Uso: ver | vivo | versiones | normales [aplicar] | listas [aplicar] | lista <grupo> [desde] [hasta] | borrar --quitar 1-20,25');
