# Instala Ollama en el server para la inteligencia artificial de TicoVibes (opcional):
#   - buscar películas y series «por significado» y la fila «Más como esto» (modelo de embeddings, pequeño),
#   - playlists por descripción con un modelo de lenguaje (opcional, lento en el mini PC sin tarjeta gráfica).
# Uso (PowerShell como administrador, en el server):
#   irm https://raw.githubusercontent.com/elperezosodigital/Streaming/main/scripts/windows/instalar-ollama.ps1 | iex
#
# Que hace (se puede volver a correr sin problema):
#   1. Si Ollama no esta, baja el instalador oficial (ollama.com/download/OllamaSetup.exe) y lo instala sin preguntas.
#   2. Baja el modelo de embeddings nomic-embed-text (unos 270 MB).
#   3. Con TICOVIBES_OLLAMA_CHAT=1 baja tambien llama3.2:3b (unos 2 GB) para las playlists por descripcion.
#   4. Prueba que contesta en http://127.0.0.1:11434 y dice que poner en TicoVibes.
# Despues, en la web: Bibliotecas > Inteligencia artificial > Servidor de embeddings:
#   Direccion http://127.0.0.1:11434, Modelo nomic-embed-text, Guardar. Los vectores se calculan de noche.
# Ollama queda escuchando solo en esta PC (127.0.0.1): no se abre ningun puerto hacia afuera.

param(
  [string]$ModeloEmbeddings = 'nomic-embed-text',
  [string]$ModeloChat = $(if ($env:TICOVIBES_OLLAMA_CHAT -eq '1') { 'llama3.2:3b' } else { '' })
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
function Paso($t) { Write-Host "`n==> $t" -ForegroundColor Cyan }
function Ok($t) { Write-Host "    OK  $t" -ForegroundColor Green }

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { throw 'Abre PowerShell como administrador (clic derecho > Ejecutar como administrador) y vuelve a intentarlo.' }
$curl = Join-Path $env:SystemRoot 'System32\curl.exe'

function Buscar-Ollama {
  $cmd = Get-Command ollama -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  foreach ($p in @("$env:LOCALAPPDATA\Programs\Ollama\ollama.exe", "$env:ProgramFiles\Ollama\ollama.exe")) { if (Test-Path $p) { return $p } }
  return $null
}

# 1. Ollama
Paso 'Ollama'
$ollama = Buscar-Ollama
if ($ollama) { Ok "ya estaba: $ollama" } else {
  $setup = Join-Path $env:TEMP 'OllamaSetup.exe'
  & $curl -fL --retry 5 -A 'TicoVibes' -o $setup 'https://ollama.com/download/OllamaSetup.exe'
  if ($LASTEXITCODE -ne 0) { throw 'No se pudo bajar el instalador de Ollama.' }
  $firma = Get-AuthenticodeSignature $setup
  if ($firma.Status -ne 'Valid') { Remove-Item $setup -Force; throw "La firma del instalador no es valida ($($firma.Status)): no se instalo." }
  Ok "firma revisada: $($firma.SignerCertificate.Subject)"
  Start-Process $setup -ArgumentList '/VERYSILENT', '/NORESTART', '/SUPPRESSMSGBOXES' -Wait
  $ollama = Buscar-Ollama
  if (-not $ollama) { throw 'Ollama no quedo instalado. Prueba instalarlo a mano desde https://ollama.com/download' }
  Ok "instalado: $ollama"
}

# Que este corriendo (la app de Ollama arranca sola con Windows; si no, se abre aqui).
function Responde { try { Invoke-RestMethod 'http://127.0.0.1:11434/api/tags' -TimeoutSec 5 | Out-Null; return $true } catch { return $false } }
if (-not (Responde)) {
  Start-Process $ollama -ArgumentList 'serve' -WindowStyle Hidden
  for ($i = 0; $i -lt 30 -and -not (Responde); $i++) { Start-Sleep 1 }
}
if (-not (Responde)) { throw 'Ollama no contesta en http://127.0.0.1:11434. Reinicia la PC y vuelve a correr este script.' }
Ok 'contesta en http://127.0.0.1:11434'

# 2 y 3. Modelos
foreach ($m in @($ModeloEmbeddings, $ModeloChat) | Where-Object { $_ }) {
  Paso "Modelo $m"
  & $ollama pull $m
  if ($LASTEXITCODE -ne 0) { throw "No se pudo bajar el modelo $m" }
  Ok "$m listo"
}

# 4. Prueba
Paso 'Prueba'
$t0 = Get-Date
$r = Invoke-RestMethod 'http://127.0.0.1:11434/api/embed' -Method Post -ContentType 'application/json' -Body (@{ model = $ModeloEmbeddings; input = @('un robot que se enamora') } | ConvertTo-Json)
Ok "embeddings: $($r.embeddings[0].Count) numeros en $([math]::Round(((Get-Date) - $t0).TotalSeconds, 1)) s"

Write-Host "`nListo. En TicoVibes (web, como administrador): Bibliotecas > Inteligencia artificial" -ForegroundColor Green
Write-Host "  Servidor de embeddings: http://127.0.0.1:11434   Modelo: $ModeloEmbeddings   > Guardar > Probar"
if ($ModeloChat) { Write-Host "  Modelo de lenguaje:     http://127.0.0.1:11434   Modelo: $ModeloChat   > Guardar > Probar" }
