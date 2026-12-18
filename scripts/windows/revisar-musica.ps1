# Por qué TicoVibes no ve todas las canciones de una carpeta de música. SOLO MIRA: no cambia, no borra, no reinicia nada.
# Correr en PowerShell (mejor como administrador) en el server:
#   irm https://raw.githubusercontent.com/elperezosodigital/Streaming/main/scripts/windows/revisar-musica.ps1 | iex
# Recorre las carpetas de las bibliotecas de Música con las MISMAS reglas que usa TicoVibes al escanear
# (src/library.js: walk + scanMusic) y cuenta cada archivo que se salta y por qué.
# Deja el informe en C:\TicoVibes\logs\revisar-musica.txt y lo copia al portapapeles para pegarlo en el chat.
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
$Carpeta = 'C:\TicoVibes'
$informe = Join-Path $Carpeta 'logs\revisar-musica.txt'

$node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = Join-Path $env:ProgramFiles 'nodejs\node.exe' }
if (-not (Test-Path $node)) { Write-Host 'No encontré node.exe' -ForegroundColor Red; return }

$js = @'
const fs = require('fs').promises;
const path = require('path');
// Igual que AUDIO en src/library.js.
const OK = new Set(['.mp3', '.m4a', '.aac', '.ogg', '.opus', '.flac', '.wav', '.ec3', '.eac3', '.mka', '.mkv', '.mp4']);
// Lo que suele ser música aunque TicoVibes no lo lea.
const OTRO_AUDIO = new Set(['.aif', '.aiff', '.aifc', '.alac', '.wma', '.ape', '.wv', '.dsf', '.dff', '.m4b', '.m4p',
  '.mpc', '.tta', '.ac3', '.dts', '.thd', '.mlp', '.mp2', '.amr', '.caf', '.webm', '.oga', '.spx', '.mid', '.midi']);
const NO_VALIDO = /[<>:"|?*\u0000-\u001f]|[ .]$/;

const r = { ok: 0, porExt: {}, otroAudio: {}, ocultos: [], statFalla: [], carpetaFalla: [], raros: [], nombreRaro: [] };
const ejemplos = (lista, x) => { if (lista.length < 30) lista.push(x); else lista.extra = (lista.extra || 0) + 1; };

async function walk(dir, seen) {
  try { const real = await fs.realpath(dir); if (seen.has(real)) return; seen.add(real); } catch {}
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch (e) { ejemplos(r.carpetaFalla, `${dir}  (${e.code || e.message})`); return; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    const ext = path.extname(e.name).toLowerCase();
    if (NO_VALIDO.test(e.name)) ejemplos(r.nombreRaro, full);
    if (e.name.startsWith('.') || e.name.startsWith('@') || e.name === '$RECYCLE.BIN' || e.name === 'System Volume Information') {
      if (OK.has(ext) || OTRO_AUDIO.has(ext)) ejemplos(r.ocultos, full);
      continue;
    }
    let kind = e.isDirectory() ? 'dir' : e.isFile() ? 'file' : null;
    if (!kind && e.isSymbolicLink()) {
      try { const st = await fs.stat(full); kind = st.isDirectory() ? 'dir' : st.isFile() ? 'file' : null; } catch {}
    }
    if (kind === 'dir') { await walk(full, seen); continue; }
    if (kind !== 'file') { ejemplos(r.raros, full); continue; }
    r.porExt[ext || '(sin extensión)'] = (r.porExt[ext || '(sin extensión)'] || 0) + 1;
    if (OTRO_AUDIO.has(ext)) { r.otroAudio[ext] = (r.otroAudio[ext] || 0) + 1; continue; }
    if (!OK.has(ext)) continue;
    try { await fs.stat(full); r.ok++; } catch (err) { ejemplos(r.statFalla, `${full}  (${err.code || err.message})`); }
  }
}

(async () => {
  for (const raiz of process.argv.slice(2)) {
    for (const k of Object.keys(r)) r[k] = Array.isArray(r[k]) ? [] : typeof r[k] === 'number' ? 0 : {};
    const t = Date.now();
    await walk(raiz, new Set());
    console.log(`\n=== ${raiz} (${Math.round((Date.now() - t) / 1000)} s) ===`);
    console.log(`Canciones que TicoVibes SÍ puede leer: ${r.ok}`);
    console.log('Archivos por tipo: ' + Object.entries(r.porExt).sort((a, b) => b[1] - a[1]).map(([e, n]) => `${e} ${n}`).join(', '));
    const otros = Object.entries(r.otroAudio);
    console.log(`Audio en formato que TicoVibes NO lee: ${otros.reduce((s, [, n]) => s + n, 0)}` + (otros.length ? ` (${otros.map(([e, n]) => `${e} ${n}`).join(', ')})` : ''));
    const lista = (t, l) => { console.log(`${t}: ${l.length + (l.extra || 0)}`); for (const x of l) console.log('   ' + x); if (l.extra) console.log(`   … y ${l.extra} más`); };
    lista('Canciones que no se pueden abrir (se saltan)', r.statFalla);
    lista('Carpetas que no se pueden leer (se saltan enteras)', r.carpetaFalla);
    lista('Cosas que no son ni archivo ni carpeta (se saltan)', r.raros);
    lista('Canciones con nombre que empieza con . o @ (se saltan)', r.ocultos);
    lista('Nombres con caracteres que Windows no acepta (? : * " < > | o punto/espacio al final)', r.nombreRaro);
  }
})();
'@
$tmp = Join-Path $env:TEMP 'tv-revisar-musica.js'
Set-Content -Path $tmp -Value $js -Encoding UTF8

$rutas = @()
$libs = Join-Path $Carpeta 'data\libraries.json'
if (Test-Path $libs) {
  $j = Get-Content $libs -Raw -Encoding UTF8 | ConvertFrom-Json
  $lista = if ($j.list) { $j.list } elseif ($j.libraries) { $j.libraries } else { $j }
  foreach ($l in $lista) { if ($l.type -eq 'music') { $rutas += $l.paths } }
}
if (-not $rutas) { $rutas = @('T:\Music') }
$rutas = $rutas | Where-Object { $_ } | Select-Object -Unique

$out = New-Object System.Collections.Generic.List[string]
$out.Add("=== TicoVibes: revisar música $(Get-Date -Format 'yyyy-MM-dd HH:mm') ===")
$out.Add("Carpetas de las bibliotecas de Música: $($rutas -join ', ')")
foreach ($ruta in $rutas) { if (-not (Test-Path -LiteralPath $ruta)) { $out.Add("OJO: $ruta no existe o no se ve ahora") } }
Write-Host 'Recorriendo las carpetas (puede tardar un par de minutos)…' -ForegroundColor Cyan
foreach ($l in (& $node $tmp @rutas 2>&1)) { $out.Add([string]$l) }

$log = Join-Path $Carpeta 'logs\ticovibes.log'
if (Test-Path $log) {
  $out.Add(''); $out.Add('=== Registro de TicoVibes: últimos escaneos y carpetas que no pudo leer ===')
  $lineas = Get-Content $log -Tail 20000 -Encoding UTF8
  foreach ($l in ($lineas | Select-String -SimpleMatch '[biblioteca]' | Select-Object -Last 15)) { $out.Add([string]$l.Line) }
  foreach ($l in ($lineas | Select-String -SimpleMatch '[vigilar]' | Select-Object -Last 5)) { $out.Add([string]$l.Line) }
}
Remove-Item $tmp -Force
$out | Set-Content -Path $informe -Encoding UTF8
$out | ForEach-Object { Write-Host $_ }
($out -join "`r`n") | Set-Clipboard
Write-Host "`nListo: informe en $informe y copiado al portapapeles." -ForegroundColor Green
