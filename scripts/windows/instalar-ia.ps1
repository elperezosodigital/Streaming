# Instala lo que usan los «Extras con IA» de TicoVibes (ideas 9 a 16), todo en esta PC y sin pagar nada:
#   1. Ollama + un modelo pequeño (proveedor de IA: resúmenes, asistente, locutor, nombres de capítulos, traducir).
#   2. Piper + una voz en español (la voz del locutor que presenta las canciones).
#   3. Real-ESRGAN ncnn-vulkan (mejorar la imagen de videos viejos usando la gráfica Intel por Vulkan).
# Uso (PowerShell como administrador, en el server):
#   irm https://raw.githubusercontent.com/elperezosodigital/Streaming/main/scripts/windows/instalar-ia.ps1 | iex
# Para saltarse una parte: -SinOllama, -SinPiper o -SinRealEsrgan. Para otro modelo: -Modelo 'qwen2.5:3b'.
# Se puede volver a correr: lo que ya está bien no se vuelve a bajar. No reinicia TicoVibes.
#
# Después, en la web: ⚙ Bibliotecas → Extras con IA
#   - Proveedor de IA: dirección http://localhost:11434 y el modelo (por ejemplo llama3.2:3b). Probar.
#   - Voz del locutor: motor «Piper en esta PC». Probar.
# El reconocimiento de caras (CompreFace) y la búsqueda de fotos (immich-machine-learning) van en Docker:
# ver docs/ia-servicios.md (y docs/inteligencia-artificial.md para las ideas 1 a 8).

param(
  [string]$Carpeta = 'C:\TicoVibes',
  [string]$Modelo = 'llama3.2:3b',
  [switch]$SinOllama,
  [switch]$SinPiper,
  [switch]$SinRealEsrgan
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
function Paso($t) { Write-Host "`n==> $t" -ForegroundColor Cyan }
function Ok($t) { Write-Host "    OK  $t" -ForegroundColor Green }
function Aviso($t) { Write-Host "    !!  $t" -ForegroundColor Yellow }

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { throw 'Abre PowerShell como administrador (clic derecho > Ejecutar como administrador) y vuelve a intentarlo.' }
if (-not (Test-Path $Carpeta)) { throw "No existe $Carpeta. Instala TicoVibes primero." }
$curl = Join-Path $env:SystemRoot 'System32\curl.exe'
if (-not (Test-Path $curl)) { throw 'Falta curl.exe (viene con Windows 10/11).' }

$data = Join-Path $Carpeta 'data'
$bin = Join-Path $data 'bin'
$tmp = Join-Path $env:TEMP 'ticovibes-ia'
New-Item -ItemType Directory -Force -Path $bin, $tmp | Out-Null

function Bajar($url, $destino) {
  & $curl -fL --retry 5 --retry-delay 3 -A 'TicoVibes' -o $destino $url
  if ($LASTEXITCODE -ne 0) { throw "No se pudo bajar $url (curl $LASTEXITCODE)" }
}

# ---------- 1. Ollama ----------
if (-not $SinOllama) {
  Paso 'Ollama (proveedor de IA en esta PC)'
  $ollama = Get-Command ollama -ErrorAction SilentlyContinue
  $exe = Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama.exe'
  if (-not $ollama -and -not (Test-Path $exe)) {
    $winget = Get-Command winget -ErrorAction SilentlyContinue
    if ($winget) {
      & winget install --id Ollama.Ollama -e --accept-source-agreements --accept-package-agreements --silent
    } else {
      $setup = Join-Path $tmp 'OllamaSetup.exe'
      Bajar 'https://ollama.com/download/OllamaSetup.exe' $setup
      Start-Process $setup -ArgumentList '/VERYSILENT', '/NORESTART' -Wait
    }
  }
  if (-not $ollama) { $ollama = if (Test-Path $exe) { $exe } else { 'ollama' } } else { $ollama = $ollama.Source }
  # Que arranque solo con Windows y escuche solo en esta PC (TicoVibes le habla por localhost).
  [Environment]::SetEnvironmentVariable('OLLAMA_HOST', '127.0.0.1:11434', 'Machine')
  # Un solo modelo a la vez y que se descargue de la memoria a los 5 minutos sin uso (el mini PC tiene poca RAM).
  [Environment]::SetEnvironmentVariable('OLLAMA_MAX_LOADED_MODELS', '1', 'Machine')
  [Environment]::SetEnvironmentVariable('OLLAMA_KEEP_ALIVE', '5m', 'Machine')
  $serve = Get-Process ollama -ErrorAction SilentlyContinue
  if (-not $serve) { Start-Process $ollama -ArgumentList 'serve' -WindowStyle Hidden; Start-Sleep 4 }
  Paso "Bajando el modelo $Modelo (unos 2 GB la primera vez)"
  & $ollama pull $Modelo
  if ($LASTEXITCODE -ne 0) { throw "No se pudo bajar el modelo $Modelo" }
  $prueba = Invoke-RestMethod -Uri 'http://127.0.0.1:11434/v1/chat/completions' -Method Post -ContentType 'application/json' -TimeoutSec 300 `
    -Body (@{ model = $Modelo; messages = @(@{ role = 'user'; content = 'Di hola en una palabra.' }) } | ConvertTo-Json -Depth 4)
  Ok "Ollama responde: $($prueba.choices[0].message.content)"
  Ok "En la web pon: dirección http://localhost:11434 y modelo $Modelo"
}

# ---------- 2. Piper + voz en español ----------
if (-not $SinPiper) {
  Paso 'Piper (voz del locutor)'
  $piperExe = Join-Path $bin 'piper\piper.exe'
  if (-not (Test-Path $piperExe)) {
    $zip = Join-Path $tmp 'piper.zip'
    Bajar 'https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_windows_amd64.zip' $zip
    Expand-Archive -Path $zip -DestinationPath $bin -Force   # deja data\bin\piper\piper.exe
  }
  if (-not (Test-Path $piperExe)) { throw "No quedó $piperExe" }
  Ok $piperExe
  $voces = Join-Path $data 'models\piper'
  New-Item -ItemType Directory -Force -Path $voces | Out-Null
  $voz = 'es_MX-claude-high'
  $base = "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/es/es_MX/claude/high/$voz"
  foreach ($ext in '.onnx', '.onnx.json') {
    $f = Join-Path $voces "$voz$ext"
    if (-not (Test-Path $f)) { Bajar "$base$ext" $f }
  }
  $wav = Join-Path $tmp 'prueba-locutor.wav'
  'Pura vida, esto es TicoVibes.' | & $piperExe --model (Join-Path $voces "$voz.onnx") --output_file $wav
  if (Test-Path $wav) { Ok "Voz lista ($voz). Prueba en $wav" } else { Aviso 'Piper no hizo la prueba de voz' }
  Ok 'En la web elige: Voz del locutor → «Piper en esta PC»'
}

# ---------- 3. Real-ESRGAN ----------
if (-not $SinRealEsrgan) {
  Paso 'Real-ESRGAN ncnn-vulkan (mejorar la imagen con la gráfica Intel)'
  $rDir = Join-Path $bin 'realesrgan'
  $rExe = Join-Path $rDir 'realesrgan-ncnn-vulkan.exe'
  if (-not (Test-Path $rExe)) {
    $zip = Join-Path $tmp 'realesrgan.zip'
    Bajar 'https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesrgan-ncnn-vulkan-20220424-windows.zip' $zip
    New-Item -ItemType Directory -Force -Path $rDir | Out-Null
    Expand-Archive -Path $zip -DestinationPath $rDir -Force
    # Algunos zip traen una subcarpeta: se sube todo a data\bin\realesrgan.
    $dentro = Get-ChildItem $rDir -Recurse -Filter 'realesrgan-ncnn-vulkan.exe' | Select-Object -First 1
    if ($dentro -and $dentro.DirectoryName -ne $rDir) { Get-ChildItem $dentro.DirectoryName | Move-Item -Destination $rDir -Force }
  }
  if (-not (Test-Path $rExe)) { throw "No quedó $rExe" }
  $salida = (& $rExe -h 2>&1 | Out-String)
  if ($salida -match 'Usage') { Ok $rExe } else { Aviso 'Real-ESRGAN no respondió; revisa que el driver de la gráfica Intel esté al día (Vulkan).' }
}

Write-Host "`nListo. Abre la web: ⚙ Bibliotecas → Extras con IA, llena lo que falta y toca Probar." -ForegroundColor Green
Write-Host 'Lo pesado (traducir, capítulos, caras, fotos y mejorar imagen) se hace de noche, de uno en uno.' -ForegroundColor Green
