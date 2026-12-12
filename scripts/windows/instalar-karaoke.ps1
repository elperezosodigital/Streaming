# Instala Demucs en el server para el karaoke (bajar la voz de cualquier cancion, como Apple Music Sing).
# Uso (PowerShell como administrador, en el server):
#   irm https://raw.githubusercontent.com/elperezosodigital/Streaming/main/scripts/windows/instalar-karaoke.ps1 | iex
#
# Que hace (se puede volver a correr sin problema: lo que ya esta bien no se vuelve a bajar):
#   1. Baja Python 3.12 oficial (paquete "python" de la Python Software Foundation en nuget.org, revisa su huella
#      SHA512) y lo deja aparte en C:\TicoVibes\data\karaoke\python. No toca ningun otro Python del server.
#   2. Instala ahi Demucs 4.1.0 y PyTorch 2.8.0 (version solo-procesador, no necesita tarjeta grafica). ~1 GB.
#   3. Baja el modelo htdemucs (unos 80 MB, de huggingface.co/adefossez/HTDemucs) a C:\TicoVibes\data\karaoke\hf.
#   4. Prueba: separa la voz de una cancion de tu biblioteca y dice cuanto tardo. El resultado queda en
#      C:\TicoVibes\data\karaoke\prueba\ (instrumental.m4a y voz.m4a) para que lo escuches.
#      Para elegir la cancion: $env:TICOVIBES_KARAOKE_PRUEBA='D:\Musica\Artista\Album\01 Cancion.flac' antes del comando.
# No reinicia TicoVibes.

param(
  [string]$Carpeta = 'C:\TicoVibes',
  [string]$Cancion = $env:TICOVIBES_KARAOKE_PRUEBA
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
function Paso($t) { Write-Host "`n==> $t" -ForegroundColor Cyan }
function Ok($t) { Write-Host "    OK  $t" -ForegroundColor Green }

$PyVersion = '3.12.10'
$TorchVersion = '2.8.0'
$DemucsVersion = '4.1.0'

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { throw 'Abre PowerShell como administrador (clic derecho > Ejecutar como administrador) y vuelve a intentarlo.' }
if (-not (Test-Path $Carpeta)) { throw "No existe $Carpeta. Instala TicoVibes primero." }
$curl = Join-Path $env:SystemRoot 'System32\curl.exe'
if (-not (Test-Path $curl)) { throw 'Falta curl.exe (viene con Windows 10/11).' }

$data = Join-Path $Carpeta 'data'
$kDir = Join-Path $data 'karaoke'
$pyDir = Join-Path $kDir 'python'
$py = Join-Path $pyDir 'python.exe'
$hf = Join-Path $kDir 'hf'
New-Item -ItemType Directory -Force -Path $kDir, $hf | Out-Null
$env:HF_HOME = $hf
$env:HF_HUB_DISABLE_SYMLINKS_WARNING = '1'
$env:HF_HUB_DISABLE_TELEMETRY = '1'
$env:PYTHONUTF8 = '1'

function Bajar($url, $destino) {
  & $curl -fL --retry 5 --retry-delay 3 -A 'TicoVibes' -o $destino $url
  if ($LASTEXITCODE -ne 0) { throw "No se pudo bajar $url (curl $LASTEXITCODE)" }
}
function Py {
  $ErrorActionPreference = 'Continue'   # pip escribe avisos en stderr; en PowerShell 5.1 eso no debe cortar el script
  & $py @args
  if ($LASTEXITCODE -ne 0) { throw "python $($args -join ' ') fallo ($LASTEXITCODE)" }
}

# 1. Python privado de TicoVibes
Paso "Python $PyVersion (solo para el karaoke)"
function PySalida { $ErrorActionPreference = 'Continue'; (& $py @args 2>$null | Out-String).Trim() }
$pyOk = (Test-Path $py) -and ((PySalida -c 'import sys;print(sys.version.split()[0])') -eq $PyVersion)
if ($pyOk) {
  Ok "ya estaba en $pyDir"
} else {
  # nuget.org publica la huella SHA512 de cada paquete en su catalogo.
  $reg = Invoke-RestMethod "https://api.nuget.org/v3/registration5-semver1/python/$PyVersion.json" -Headers @{ 'User-Agent' = 'TicoVibes' }
  $cat = Invoke-RestMethod $reg.catalogEntry -Headers @{ 'User-Agent' = 'TicoVibes' }
  if ($cat.authors -ne 'Python Software Foundation' -or $cat.packageHashAlgorithm -ne 'SHA512') { throw 'El paquete de nuget.org no es el oficial de Python: no se instalo.' }
  $nupkg = Join-Path $env:TEMP "python.$PyVersion.zip"
  Remove-Item $nupkg -Force -ErrorAction SilentlyContinue
  Write-Host "    Bajando Python $PyVersion ($([math]::Round($cat.packageSize / 1MB, 1)) MB)..."
  Bajar $reg.packageContent $nupkg
  $sha = [Convert]::ToBase64String([Security.Cryptography.SHA512]::Create().ComputeHash([IO.File]::ReadAllBytes($nupkg)))
  if ($sha -ne $cat.packageHash) { Remove-Item $nupkg -Force; throw 'La huella SHA512 de Python no coincide con la de nuget.org: no se instalo.' }
  Ok 'huella SHA512 revisada con la de nuget.org'
  $tmp = Join-Path $env:TEMP 'python-nuget'
  if (Test-Path $tmp) { Remove-Item -Recurse -Force $tmp }
  Expand-Archive $nupkg -DestinationPath $tmp -Force
  if (Test-Path $pyDir) { Remove-Item -Recurse -Force $pyDir }
  Move-Item (Join-Path $tmp 'tools') $pyDir
  Remove-Item -Recurse -Force $tmp, $nupkg
  Ok "Python $PyVersion en $pyDir"
}
$ErrorActionPreference = 'Continue'
& $py -m pip --version *> $null
$sinPip = $LASTEXITCODE -ne 0
$ErrorActionPreference = 'Stop'
if ($sinPip) { Py -m ensurepip --default-pip }

# 2. Demucs + PyTorch (solo procesador: en Windows es lo que da pypi.org por defecto)
Paso "Demucs $DemucsVersion y PyTorch $TorchVersion (la primera vez baja ~300 MB)"
Py -m pip install --disable-pip-version-check --no-warn-script-location -q "torch==$TorchVersion" "demucs==$DemucsVersion" numpy
$ver = PySalida -c 'import torch,demucs;print(torch.__version__, demucs.__version__)'
if (-not $ver) { throw 'Demucs no quedo instalado. Mandale este mensaje a Claude.' }
Ok "torch / demucs: $ver"

# 3. Modelo
Paso 'Modelo htdemucs'
Py -c "from demucs.pretrained import get_model; m = get_model('htdemucs'); print('    fuentes:', ', '.join(m.sources))"
Ok "modelo guardado en $hf"

# 4. Prueba con una cancion de la biblioteca
Paso 'Prueba: separar la voz de una cancion y medir cuanto tarda'
$ffmpeg = $env:FFMPEG_PATH
$cmd = Join-Path $Carpeta 'iniciar-ticovibes.cmd'
if (-not $ffmpeg -and (Test-Path $cmd)) {
  $l = Select-String -Path $cmd -Pattern 'set "FFMPEG_PATH=(.+)"' | Select-Object -First 1
  if ($l) { $ffmpeg = $l.Matches[0].Groups[1].Value }
}
if (-not $ffmpeg) { $ffmpeg = 'ffmpeg' }
if (-not $Cancion) {
  $libs = Join-Path $data 'libraries.json'
  if (Test-Path $libs) {
    $musica = (Get-Content $libs -Raw | ConvertFrom-Json).list | Where-Object { $_.type -eq 'music' }
    foreach ($ruta in @($musica | ForEach-Object { $_.paths })) {
      if (-not (Test-Path $ruta)) { continue }
      # Una cancion de mas de 1 MB (no un intro corto) en formato comun.
      $f = Get-ChildItem $ruta -Recurse -File -Include *.flac, *.m4a, *.mp3, *.wav -ErrorAction SilentlyContinue |
        Where-Object { $_.Length -gt 3MB } | Select-Object -First 1
      if ($f) { $Cancion = $f.FullName; break }
    }
  }
}
if (-not $Cancion -or -not (Test-Path -LiteralPath $Cancion)) {
  Write-Host '    No encontre una cancion para probar. Elige una y vuelve a correr el comando asi:' -ForegroundColor Yellow
  Write-Host "    `$env:TICOVIBES_KARAOKE_PRUEBA='D:\Musica\...\cancion.flac'; irm ... | iex" -ForegroundColor Yellow
} else {
  $hilos = [Math]::Max(1, [Environment]::ProcessorCount - 1)
  $salida = Join-Path $kDir 'prueba'
  $script = Join-Path $Carpeta 'scripts\karaoke\separar.py'
  if (-not (Test-Path $script)) {
    # TicoVibes aun no tiene el karaoke (se instala con la actualizacion): se usa la copia de GitHub.
    $script = Join-Path $kDir 'separar.py'
    $base = 'https://raw.githubusercontent.com/elperezosodigital/Streaming'
    try { Invoke-WebRequest "$base/main/scripts/karaoke/separar.py" -OutFile $script -UseBasicParsing }
    catch { Invoke-WebRequest "$base/claude/project-thread-u3k8v4/scripts/karaoke/separar.py" -OutFile $script -UseBasicParsing }
  }
  Write-Host "    Cancion: $Cancion"
  Write-Host "    Usando $hilos hilos del procesador. Puede tardar unos minutos..."
  $env:HF_HUB_OFFLINE = '1'
  $env:FFMPEG_PATH = $ffmpeg
  $ErrorActionPreference = 'Continue'
  $listo = $null; $error1 = $null
  & $py -I $script --entrada $Cancion --salida $salida --hilos $hilos 2>$null | ForEach-Object {
    if ($_ -match '^PROGRESO (\S+)') { Write-Host ("`r    {0,3:N0} %" -f ([double]$Matches[1] * 100)) -NoNewline }
    elseif ($_ -match '^LISTO (.+)') { $listo = $Matches[1] | ConvertFrom-Json }
    elseif ($_ -match '^ERROR (.+)') { $error1 = $Matches[1] }
  }
  $ErrorActionPreference = 'Stop'
  Write-Host ''
  if ($listo) {
    $d = [TimeSpan]::FromSeconds($listo.duracion); $t = [TimeSpan]::FromSeconds($listo.segundos)
    Ok ("cancion de {0:m\:ss} -> tardo {1:m\:ss} ({2:N2} veces lo que dura la cancion, {3} hilos)" -f $d, $t, ($listo.segundos / $listo.duracion), $listo.hilos)
    Write-Host "    Escucha el resultado en $salida (instrumental.m4a y voz.m4a)."
    Write-Host "    Mandale a Claude esta linea: KARAOKE-PRUEBA $($listo | ConvertTo-Json -Compress) cpu=$((Get-CimInstance Win32_Processor | Select-Object -First 1).Name)"
  } else {
    Write-Host "    La prueba no salio: $error1" -ForegroundColor Yellow
    Write-Host '    Demucs quedo instalado igual; mandale este mensaje a Claude.' -ForegroundColor Yellow
  }
}

Write-Host "`nListo: Demucs instalado para el karaoke." -ForegroundColor Green
