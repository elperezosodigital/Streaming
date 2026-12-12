# Server demo de TicoVibes para la revisión de Apple (App Store).
# Es una SEGUNDA copia de TicoVibes, aparte de la tuya: otro puerto (8090), otros datos (C:\TicoVibes-demo\data)
# y solo contenido libre de derechos. Tu biblioteca, tus usuarios y tu progreso no se tocan.
#
# Uso (PowerShell como administrador, en server-ticovibes, con TicoVibes ya instalado en C:\TicoVibes):
#   irm https://raw.githubusercontent.com/elperezosodigital/Streaming/main/scripts/windows/instalar-demo.ps1 | iex
#
# Qué hace (se puede volver a ejecutar; lo ya bajado no se baja otra vez):
#   1. Baja unos 2,5 GB de contenido libre:
#      Películas: Big Buck Bunny, Sintel y Tears of Steel (Blender Foundation, CC BY).
#      Serie:     Caminandes, 3 episodios (Blender Foundation, CC BY).
#      Música:    banda sonora de Tears of Steel (Joram Letwory, CC BY-ND) y tres obras clásicas de
#                 Musopen en FLAC (dominio público): Grieg, Mozart y Mendelssohn.
#   2. Crea C:\TicoVibes-demo\config.json: puerto 8090 solo en 127.0.0.1 (lo saca a internet Cloudflare),
#      radio apagada (la app esconde la pestaña Radio).
#   3. Crea la tarea "TicoVibes Demo" que lo arranca con Windows, con el mismo código de C:\TicoVibes
#      (la actualización nocturna también lo reinicia).
# Después: abrir http://127.0.0.1:8090 EN EL SERVER, crear el administrador del demo y el usuario "Revisor".

param(
  [string]$Carpeta = 'C:\TicoVibes-demo',
  [string]$Codigo = 'C:\TicoVibes',
  [int]$Puerto = 8090
)
$ErrorActionPreference = 'Stop'
function Paso($t) { Write-Host "`n==> $t" -ForegroundColor Cyan }

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { throw 'Abre PowerShell como administrador y vuelve a intentarlo.' }
$cmdPrincipal = Join-Path $Codigo 'iniciar-ticovibes.cmd'
if (-not (Test-Path $cmdPrincipal)) { throw "No encuentro $cmdPrincipal. Instala TicoVibes primero (scripts\windows\instalar.ps1)." }

# Node y ffmpeg: los mismos que usa tu TicoVibes.
$txt = Get-Content $cmdPrincipal -Raw
$ffmpeg = [regex]::Match($txt, 'set "FFMPEG_PATH=([^"]+)"').Groups[1].Value
$ffprobe = [regex]::Match($txt, 'set "FFPROBE_PATH=([^"]+)"').Groups[1].Value
$node = [regex]::Match($txt, '"([^"]+node\.exe)" src\\server\.js').Groups[1].Value
if (-not $node) { $node = (Get-Command node.exe).Source }
Write-Host "Node: $node`nffmpeg: $ffmpeg"

$pel = Join-Path $Carpeta 'Peliculas'
$ser = Join-Path $Carpeta 'Series'
$mus = Join-Path $Carpeta 'Musica'
$tmp = Join-Path $Carpeta 'descargas'
foreach ($d in @($pel, $ser, $mus, $tmp, "$Carpeta\data", "$Carpeta\logs")) { New-Item -ItemType Directory -Force -Path $d | Out-Null }

function Bajar($url, $destino) {
  if ((Test-Path $destino) -and (Get-Item $destino).Length -gt 0) { Write-Host "  ya está: $(Split-Path $destino -Leaf)"; return }
  New-Item -ItemType Directory -Force -Path (Split-Path $destino) | Out-Null
  Write-Host "  bajando $(Split-Path $destino -Leaf)…"
  & curl.exe -L --fail --retry 3 -s -S -A 'TicoVibes-demo/1.0' -o "$destino.part" $url
  if ($LASTEXITCODE -ne 0) { Remove-Item "$destino.part" -ErrorAction SilentlyContinue; Write-Warning "No se pudo bajar $url"; return }
  Move-Item -Force "$destino.part" $destino
}
function Nfo($archivo, $xml) {
  if (Test-Path $archivo) { return }
  New-Item -ItemType Directory -Force -Path (Split-Path $archivo) | Out-Null
  Set-Content -Encoding UTF8 -Path $archivo -Value $xml
}

Paso 'Películas (Blender Foundation, CC BY)'
$bbb = Join-Path $pel 'Big Buck Bunny (2008)\Big Buck Bunny (2008).mp4'
if (-not (Test-Path $bbb)) {
  $zip = Join-Path $tmp 'bbb.zip'
  Bajar 'https://download.blender.org/demo/movies/BBB/bbb_sunflower_1080p_30fps_normal.mp4.zip' $zip
  if (Test-Path $zip) {
    Expand-Archive -Force $zip (Join-Path $tmp 'bbb')
    New-Item -ItemType Directory -Force -Path (Split-Path $bbb) | Out-Null
    Get-ChildItem (Join-Path $tmp 'bbb') -Recurse -Filter *.mp4 | Select-Object -First 1 | Move-Item -Destination $bbb
    Remove-Item -Recurse -Force (Join-Path $tmp 'bbb'), $zip
  }
}
Nfo (Join-Path $pel 'Big Buck Bunny (2008)\movie.nfo') '<movie><title>Big Buck Bunny</title><year>2008</year><plot>Un conejo gigante y bonachón se venga de tres roedores que lo molestan. Película abierta de la Blender Foundation (CC BY 3.0, peach.blender.org).</plot></movie>'
Bajar 'https://download.blender.org/demo/movies/Sintel.2010.1080p.mkv' (Join-Path $pel 'Sintel (2010)\Sintel (2010).mkv')
Nfo (Join-Path $pel 'Sintel (2010)\movie.nfo') '<movie><title>Sintel</title><year>2010</year><plot>Una joven busca a la pequeña dragona que crió. Película abierta de la Blender Foundation (CC BY 3.0, durian.blender.org).</plot></movie>'
Bajar 'https://download.blender.org/demo/movies/ToS/tears_of_steel_720p.mov' (Join-Path $pel 'Tears of Steel (2012)\Tears of Steel (2012).mov')
Nfo (Join-Path $pel 'Tears of Steel (2012)\movie.nfo') '<movie><title>Tears of Steel</title><year>2012</year><plot>En una Ámsterdam del futuro, un grupo de científicos intenta salvar el mundo de los robots. Película abierta de la Blender Foundation (CC BY 3.0, mango.blender.org).</plot></movie>'

Paso 'Serie: Caminandes (Blender Foundation, CC BY)'
$cam = Join-Path $ser 'Caminandes (2013)'
Nfo (Join-Path $cam 'tvshow.nfo') '<tvshow><title>Caminandes</title><plot>Koro, una llama de la Patagonia, se mete en problemas por querer comer siempre del otro lado. Cortos abiertos de la Blender Foundation (CC BY 3.0, caminandes.com).</plot></tvshow>'
Bajar 'https://archive.org/download/Caminandes1LlamaDrama/01_llama_drama_1080p.mp4' (Join-Path $cam 'Season 01\Caminandes S01E01 Llama Drama.mp4')
Bajar 'https://archive.org/download/Caminandes2GranDillama/02_gran_dillama_1080p.mp4' (Join-Path $cam 'Season 01\Caminandes S01E02 Gran Dillama.mp4')
Bajar 'https://archive.org/download/CaminandesLlamigos/Caminandes_%20Llamigos-1080p.mp4' (Join-Path $cam 'Season 01\Caminandes S01E03 Llamigos.mp4')

Paso 'Música: Tears of Steel (Joram Letwory, CC BY-ND)'
$ost = Join-Path $mus 'Joram Letwory\Tears of Steel (2012)'
foreach ($t in @('01 40 years later', '02 The dome', '03 The battle', '04 End credits')) {
  Bajar ('https://download.blender.org/demo/movies/ToS/Tears-Of-Steel-OST/' + [uri]::EscapeDataString("$t.mp3")) (Join-Path $ost "$t.mp3")
}

Paso 'Música clásica en FLAC (Musopen, dominio público)'
$obras = @(
  @{ Carpeta = 'Greig_PeerGynt'; Artista = 'Edvard Grieg'; Album = 'Peer Gynt, Suite n.º 1' },
  @{ Carpeta = 'Mozart_SymphonyNo.40inGMinor'; Artista = 'Wolfgang Amadeus Mozart'; Album = 'Sinfonía n.º 40' },
  @{ Carpeta = 'Mendelssohn_ItalianSymphony'; Artista = 'Felix Mendelssohn'; Album = 'Sinfonía n.º 4 Italiana' }
)
try {
  $meta = Invoke-RestMethod 'https://archive.org/metadata/MusopenCollectionAsFlac' -TimeoutSec 60
  foreach ($o in $obras) {
    $pistas = $meta.files | Where-Object { $_.name -like "$($o.Carpeta)/*.flac" } | Sort-Object name
    foreach ($p in $pistas) {
      $hoja = Split-Path $p.name -Leaf
      $n = [regex]::Match($hoja, '-(\d\d)-').Groups[1].Value
      $nombre = ($hoja -replace '^.*-\d\d-', '' -replace '\.flac$', '') -creplace '([a-z])([A-Z])', '$1 $2'
      $url = 'https://archive.org/download/MusopenCollectionAsFlac/' + (($p.name -split '/' | ForEach-Object { [uri]::EscapeDataString($_) }) -join '/')
      Bajar $url (Join-Path $mus "$($o.Artista)\$($o.Album)\$n $nombre.flac")
    }
  }
} catch { Write-Warning "No se pudo leer la lista de Musopen: $_" }

Paso 'Etiquetas y portadas de la música'
# Los FLAC de Musopen traen todos el mismo álbum ("Musopen Kickstarter Project"): se les pone el compositor y
# la obra para que salgan como tres álbumes. Se hace una sola vez por carpeta (archivo .etiquetas-ok).
function Etiquetar($dir, $artista, $album) {
  $marca = Join-Path $dir '.etiquetas-ok'
  if ((Test-Path $marca) -or -not (Test-Path $dir)) { return }
  foreach ($f in Get-ChildItem $dir -Filter *.flac) {
    $n = [int]$f.BaseName.Substring(0, 2)
    $titulo = $f.BaseName.Substring(3)
    $tmp = "$($f.FullName).tmp.flac"
    & $ffmpeg -v error -y -i $f.FullName -map 0:a -c copy -map_metadata -1 -metadata "title=$titulo" -metadata "artist=$artista" `
      -metadata "album_artist=$artista" -metadata "album=$album" -metadata "track=$n" $tmp
    if ($LASTEXITCODE -eq 0) { Move-Item -Force $tmp $f.FullName } else { Remove-Item $tmp -ErrorAction SilentlyContinue; Write-Warning "No se pudo etiquetar $($f.Name)" }
  }
  New-Item -ItemType File -Force -Path $marca | Out-Null
}
# Retratos de dominio público (Wikimedia Commons) como portada de cada obra.
$retratos = @{
  'Edvard Grieg' = 'https://upload.wikimedia.org/wikipedia/commons/c/c0/Edvard_Grieg_%281888%29_by_Elliot_and_Fry_-_02.jpg'
  'Wolfgang Amadeus Mozart' = 'https://upload.wikimedia.org/wikipedia/commons/1/1e/Wolfgang-amadeus-mozart_1.jpg'
  'Felix Mendelssohn' = 'https://upload.wikimedia.org/wikipedia/commons/8/87/Mendelssohn_Bartholdy.jpg'
}
foreach ($o in $obras) {
  $dir = Join-Path $mus "$($o.Artista)\$($o.Album)"
  Etiquetar $dir $o.Artista $o.Album
  if (Test-Path $dir) { Bajar $retratos[$o.Artista] (Join-Path $dir 'cover.jpg') }
}
# Portada de la banda sonora: un cuadro de la película Tears of Steel.
$tos = Join-Path $pel 'Tears of Steel (2012)\Tears of Steel (2012).mov'
$tosCover = Join-Path $ost 'cover.jpg'
if ((Test-Path $tos) -and -not (Test-Path $tosCover)) {
  & $ffmpeg -v error -y -ss 200 -i $tos -frames:v 1 -vf 'crop=ih:ih,scale=800:800' $tosCover
}

Paso 'Créditos'
@'
Contenido libre de derechos usado SOLO para la revisión de Apple:
- Big Buck Bunny, Sintel, Tears of Steel y Caminandes: (c) Blender Foundation, CC BY 3.0 (blender.org).
- Banda sonora de Tears of Steel: (c) Joram Letwory, CC BY-ND 3.0.
- Grieg, Mozart y Mendelssohn: grabaciones de Musopen, dominio público (archive.org/details/MusopenCollectionAsFlac).
- Portadas de música clásica: retratos de dominio público de Wikimedia Commons.
'@ | Set-Content -Encoding UTF8 (Join-Path $Carpeta 'CREDITOS.txt')

Paso 'Configuración'
$cfgFile = Join-Path $Carpeta 'config.json'
if (-not (Test-Path $cfgFile)) {
  [ordered]@{
    port = $Puerto; host = '127.0.0.1'; radio = $false; tv = $false
    dataDir = "$Carpeta\data"
    movieDirs = @($pel); showDirs = @($ser); musicDirs = @($mus)
  } | ConvertTo-Json | Set-Content -Encoding UTF8 $cfgFile
}
# La TV en vivo (canales de Costa Rica) también va apagada en el demo: Apple revisa la app sin ella.
$cfgObj = Get-Content $cfgFile -Raw | ConvertFrom-Json
if ($cfgObj.tv -ne $false) {
  $cfgObj | Add-Member -NotePropertyName tv -NotePropertyValue $false -Force
  $cfgObj | ConvertTo-Json -Depth 5 | Set-Content -Encoding UTF8 $cfgFile
}
Get-Content $cfgFile

Paso 'Arranque con Windows (tarea "TicoVibes Demo")'
$cmd = Join-Path $Carpeta 'iniciar-demo.cmd'
@"
@echo off
rem Generado por scripts\windows\instalar-demo.ps1
cd /d "$Codigo"
set "CONFIG=$cfgFile"
set "FFMPEG_PATH=$ffmpeg"
set "FFPROBE_PATH=$ffprobe"
:inicio
"$node" src\server.js >> "$Carpeta\logs\demo.log" 2>&1
echo [%date% %time%] Demo se cerro; vuelve a arrancar en 5 s >> "$Carpeta\logs\demo.log"
ping -n 6 127.0.0.1 >nul
goto inicio
"@ | Set-Content -Encoding ASCII $cmd
Register-ScheduledTask -TaskName 'TicoVibes Demo' -Force -Description 'Server demo de TicoVibes para la revisión de Apple' `
  -Action (New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c `"$cmd`"" -WorkingDirectory $Codigo) `
  -Trigger (New-ScheduledTaskTrigger -AtStartup) `
  -Principal (New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest) `
  -Settings (New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable) | Out-Null
Stop-ScheduledTask -TaskName 'TicoVibes Demo' -ErrorAction SilentlyContinue
Get-NetTCPConnection -LocalPort $Puerto -State Listen -ErrorAction SilentlyContinue | ForEach-Object {
  $p = Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue
  if ($p -and $p.ProcessName -eq 'node') { Stop-Process -Id $p.Id -Force }
}
Start-ScheduledTask -TaskName 'TicoVibes Demo'
$ok = $false
for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep 2
  try { $s = Invoke-RestMethod "http://127.0.0.1:$Puerto/api/setup" -TimeoutSec 3; $ok = $true; break } catch {}
}
if (-not $ok) { throw "El demo no responde. Revisa $Carpeta\logs\demo.log" }
Write-Host "`nListo: el demo responde en http://127.0.0.1:$Puerto (radio apagada: $($s.radio -eq $false), TV apagada: $($s.tv -eq $false))." -ForegroundColor Green
Write-Host 'Siguiente: abre esa dirección EN ESTE SERVER, crea el administrador del demo y luego el usuario "Revisor".'
