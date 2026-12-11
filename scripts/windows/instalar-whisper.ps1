# Instala Whisper (whisper.cpp) en el server para "Identificar pelicula o serie por el dialogo".
# Uso (PowerShell como administrador, en el server):
#   irm https://raw.githubusercontent.com/elperezosodigital/Streaming/main/scripts/windows/instalar-whisper.ps1 | iex
#
# Que hace (se puede volver a correr sin problema: lo que ya esta bien no se vuelve a bajar):
#   1. Baja whisper-bin-x64.zip de la compilacion oficial mas nueva (github.com/ggml-org/whisper.cpp), revisa su huella
#      SHA256 con la que publica GitHub y deja whisper-cli.exe con sus .dll en C:\TicoVibes\data\bin\whisper\.
#      Es la version solo-procesador: no necesita tarjeta grafica.
#   2. Si a whisper-cli le falta el runtime de Visual C++, lo instala (vc_redist oficial de Microsoft).
#   3. Baja el modelo ggml-small.bin (unos 466 MB) de huggingface.co/ggerganov/whisper.cpp a C:\TicoVibes\data\models\
#      y revisa su huella SHA256 con la que publica Hugging Face. Con TICOVIBES_WHISPER_MODELO=base baja el
#      modelo base (142 MB, mas rapido y acierta menos).
#   4. Prueba: Windows dice una frase con su voz, Whisper la pasa a texto y se muestra cuanto tardo.
# No reinicia TicoVibes: el server vuelve a buscar Whisper solo (al minuto) o al abrir Bibliotecas > Identificar por audio.

param(
  [string]$Carpeta = 'C:\TicoVibes',
  [string]$Modelo = $(if ($env:TICOVIBES_WHISPER_MODELO) { $env:TICOVIBES_WHISPER_MODELO } else { 'small' })
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
function Paso($t) { Write-Host "`n==> $t" -ForegroundColor Cyan }
function Ok($t) { Write-Host "    OK  $t" -ForegroundColor Green }

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { throw 'Abre PowerShell como administrador (clic derecho > Ejecutar como administrador) y vuelve a intentarlo.' }
if (-not (Test-Path $Carpeta)) { throw "No existe $Carpeta. Instala TicoVibes primero." }
$curl = Join-Path $env:SystemRoot 'System32\curl.exe'
if (-not (Test-Path $curl)) { throw 'Falta curl.exe (viene con Windows 10/11).' }

$data = Join-Path $Carpeta 'data'
$binDir = Join-Path $data 'bin\whisper'
$modDir = Join-Path $data 'models'
$cli = Join-Path $binDir 'whisper-cli.exe'
New-Item -ItemType Directory -Force -Path $binDir, $modDir | Out-Null

function Bajar($url, $destino) {
  & $curl -fL --retry 5 --retry-delay 3 -C - -A 'TicoVibes' -o $destino $url
  if ($LASTEXITCODE -ne 0) { throw "No se pudo bajar $url (curl $LASTEXITCODE)" }
}
function Probar-Cli {
  if (-not (Test-Path $cli)) { return 'falta' }
  $ErrorActionPreference = 'Continue'   # whisper-cli escribe en stderr; en PowerShell 5.1 eso no debe cortar el script
  $out = & $cli --help 2>&1 | Out-String
  if ($LASTEXITCODE -eq -1073741515) { return 'faltan-dll' }   # 0xC0000135: falta una DLL (runtime de Visual C++)
  if ($LASTEXITCODE -eq 0 -or $out -match 'usage') { return 'ok' }
  return "error $LASTEXITCODE"
}

# 1. whisper-cli.exe
Paso 'Whisper (whisper-cli.exe)'
if ((Probar-Cli) -eq 'ok') {
  Ok "ya estaba en $binDir"
} else {
  # Las versiones vX.Y.Z ya no traen programas armados: van en compilaciones "bNNNN" publicadas el mismo dia.
  # Se toma la mas nueva (de la lista oficial, en orden) que traiga whisper-bin-x64.zip.
  $rels = Invoke-RestMethod 'https://api.github.com/repos/ggml-org/whisper.cpp/releases?per_page=30' -Headers @{ 'User-Agent' = 'TicoVibes' }
  $rel = $null; $asset = $null
  foreach ($r in $rels) {
    if ($r.draft) { continue }
    $a = $r.assets | Where-Object { $_.name -eq 'whisper-bin-x64.zip' } | Select-Object -First 1
    if ($a) { $rel = $r; $asset = $a; break }
  }
  if (-not $asset) { throw 'Ninguna version reciente de whisper.cpp trae whisper-bin-x64.zip. Avisale a Claude.' }
  Write-Host "    Bajando $($asset.name) de la version $($rel.tag_name) ($([math]::Round($asset.size / 1MB, 1)) MB)..."
  $zip = Join-Path $env:TEMP 'whisper-bin-x64.zip'
  Remove-Item $zip -Force -ErrorAction SilentlyContinue
  Bajar $asset.browser_download_url $zip
  $hash = (Get-FileHash $zip -Algorithm SHA256).Hash
  if ($asset.digest -match '^sha256:([0-9a-fA-F]{64})$') {
    if ($hash -ne $Matches[1].ToUpper()) { Remove-Item $zip -Force; throw 'La huella SHA256 del zip no coincide con la de GitHub: no se instalo.' }
    Ok 'huella SHA256 revisada con la de GitHub'
  } else {
    Write-Host "    (GitHub no publica huella para este archivo; SHA256 = $hash)" -ForegroundColor Yellow
  }
  $tmp = Join-Path $env:TEMP 'whisper-bin-x64'
  if (Test-Path $tmp) { Remove-Item -Recurse -Force $tmp }
  Expand-Archive $zip -DestinationPath $tmp -Force
  $exe = Get-ChildItem $tmp -Recurse -Filter 'whisper-cli.exe' | Select-Object -First 1
  if (-not $exe) { throw 'El zip no trae whisper-cli.exe. Avisale a Claude.' }
  Copy-Item (Join-Path $exe.DirectoryName '*') $binDir -Recurse -Force
  Remove-Item -Recurse -Force $tmp, $zip
  Ok "whisper-cli.exe $($rel.tag_name) en $binDir"
}

# 2. Runtime de Visual C++ (solo si falta). Se revisa antes de correr whisper-cli para que Windows no
#    muestre la ventana de "falta una DLL".
$sys = Join-Path $env:SystemRoot 'System32'
$faltaVc = @('vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll') | Where-Object { -not (Test-Path (Join-Path $sys $_)) }
$estado = if ($faltaVc) { 'faltan-dll' } else { Probar-Cli }
if ($estado -eq 'faltan-dll') {
  Paso 'Runtime de Visual C++ (le falta a whisper-cli)'
  $vc = Join-Path $env:TEMP 'vc_redist.x64.exe'
  Bajar 'https://aka.ms/vs/17/release/vc_redist.x64.exe' $vc
  $sig = Get-AuthenticodeSignature $vc
  if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch 'Microsoft Corporation') { throw 'El instalador de Visual C++ no tiene firma valida de Microsoft: no se ejecuto.' }
  Start-Process $vc -ArgumentList '/install', '/quiet', '/norestart' -Wait
  Remove-Item $vc -Force -ErrorAction SilentlyContinue
  $estado = Probar-Cli
}
if ($estado -ne 'ok') { throw "whisper-cli.exe no arranca ($estado)." }
Ok 'whisper-cli.exe arranca'

# 3. Modelo
Paso "Modelo ggml-$Modelo.bin"
$rutaModelo = Join-Path $modDir "ggml-$Modelo.bin"
if ((Test-Path $rutaModelo) -and (Get-Item $rutaModelo).Length -gt 50MB) {
  Ok "ya estaba ($([math]::Round((Get-Item $rutaModelo).Length / 1MB)) MB)"
} else {
  $url = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-$Modelo.bin"
  # Hugging Face publica la huella SHA256 de cada modelo en el encabezado X-Linked-Etag.
  $head = & $curl -sI -A 'TicoVibes' $url | Out-String
  $sha = if ($head -match '(?im)^x-linked-etag:\s*"?([0-9a-f]{64})"?') { $Matches[1].ToUpper() } else { $null }
  if (-not $sha) { throw "Hugging Face no dio la huella de ggml-$Modelo.bin. Revisa el nombre del modelo o la conexion." }
  Write-Host '    Bajando (si se corta, vuelve a correr el comando: sigue donde quedo)...'
  $parte = "$rutaModelo.part"
  $yaCompleto = (Test-Path $parte) -and ((Get-FileHash $parte -Algorithm SHA256).Hash -eq $sha)
  if (-not $yaCompleto) { Bajar $url $parte }
  if ((Get-FileHash $parte -Algorithm SHA256).Hash -ne $sha) { Remove-Item $parte -Force; throw 'La huella SHA256 del modelo no coincide con la de Hugging Face: se borro. Vuelve a correr el comando.' }
  Move-Item $parte $rutaModelo -Force
  Ok "huella SHA256 revisada; $([math]::Round((Get-Item $rutaModelo).Length / 1MB)) MB en $modDir"
}

# 4. Prueba de punta a punta con la voz de Windows
Paso 'Prueba: Windows dice una frase y Whisper la escribe'
$wav = Join-Path $env:TEMP 'ticovibes-prueba-whisper.wav'
try {
  Add-Type -AssemblyName System.Speech
  $voz = New-Object System.Speech.Synthesis.SpeechSynthesizer
  $es = $voz.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -like 'es*' } | Select-Object -First 1
  if ($es) { $voz.SelectVoice($es.VoiceInfo.Name); $frase = 'Hola, esta es una prueba de TicoVibes. Que viva Costa Rica.' }
  else { $frase = 'Hello, this is a TicoVibes test. Long live Costa Rica.' }
  $fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
  $voz.SetOutputToWaveFile($wav, $fmt); $voz.Speak($frase); $voz.Dispose()
  Write-Host "    Dijo:     $frase"
  $hilos = [Math]::Max(1, [Math]::Min(8, [Environment]::ProcessorCount - 1))
  $t = [Diagnostics.Stopwatch]::StartNew()
  $ErrorActionPreference = 'Continue'
  $texto = (& $cli -m $rutaModelo -f $wav -l auto -nt -np -t $hilos 2>$null | Out-String).Trim()
  $t.Stop()
  if ($LASTEXITCODE -ne 0) { throw "whisper-cli fallo ($LASTEXITCODE)" }
  Write-Host "    Escribio: $texto"
  Ok ("tardo {0:N1} s con {1} hilos" -f $t.Elapsed.TotalSeconds, $hilos)
} catch {
  Write-Host "    La prueba no salio: $($_.Exception.Message)" -ForegroundColor Yellow
  Write-Host '    Whisper quedo instalado igual; pruebalo desde la app o mandale este mensaje a Claude.' -ForegroundColor Yellow
} finally {
  $ErrorActionPreference = 'Stop'
  Remove-Item $wav -Force -ErrorAction SilentlyContinue
}

# 5. Aviso al server (sin reiniciar): /api/identify/capabilities vuelve a buscar Whisper si ya paso un minuto.
try {
  $cap = Invoke-RestMethod 'http://127.0.0.1:8080/api/identify/capabilities' -TimeoutSec 10
  if ($cap.dialogue) { Ok 'TicoVibes ya ve Whisper: el boton de dialogos aparece en las apps' }
  else { Write-Host '    TicoVibes lo vera en un minuto (o abre Bibliotecas > Identificar por audio).' -ForegroundColor Yellow }
} catch { Write-Host '    No se pudo preguntar a TicoVibes en el puerto 8080; abre Bibliotecas > Identificar por audio para revisar.' -ForegroundColor Yellow }

Write-Host "`nListo: Whisper instalado." -ForegroundColor Green
