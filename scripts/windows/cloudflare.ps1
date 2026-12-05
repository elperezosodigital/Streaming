# Publica la MÚSICA de TicoVibes (y la voz para Alexa/Siri) en tu dominio con Cloudflare Tunnel.
# El video y la administración NO salen a internet: se ven en casa o por Tailscale.
#
# Antes: crea el túnel en el panel de Cloudflare (ver docs/acceso-externo.md, paso 2) y ten
# a mano el comando de instalación que te da. Este script te lo pide; no lo guardes en ningún otro lado.
#
# Uso (PowerShell como administrador):
#   powershell -ExecutionPolicy Bypass -File scripts\windows\cloudflare.ps1
#   (opcional) -Dominio ticovibes.hernanshic.com -PuertoPublico 8081 -DireccionPrivada https://mi-pc.tu-red.ts.net
#
# Qué hace (se puede volver a ejecutar):
#   1. Instala cloudflared con winget si falta.
#   2. En config.json pone publicPort, publicUrl, privateUrl y crea un voiceToken si no hay.
#   3. Instala cloudflared como servicio de Windows con el token de tu túnel.
#   4. Reinicia TicoVibes y prueba que la música responda y el resto no.

param(
  [string]$Carpeta = 'C:\TicoVibes',
  [string]$Dominio = 'ticovibes.hernanshic.com',
  [int]$PuertoPublico = 8081,
  [string]$DireccionPrivada = ''
)
$ErrorActionPreference = 'Stop'
function Paso($t) { Write-Host "`n==> $t" -ForegroundColor Cyan }

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { throw 'Abre PowerShell como administrador (clic derecho > Ejecutar como administrador) y vuelve a intentarlo.' }
if (-not (Test-Path (Join-Path $Carpeta 'src\server.js'))) { throw "No encontré TicoVibes en $Carpeta. Usa -Carpeta para indicar dónde está." }

function Refrescar-Path {
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
}

Paso 'cloudflared'
Refrescar-Path
$cf = Get-Command cloudflared -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $cf) {
  winget install --id Cloudflare.cloudflared -e --accept-source-agreements --accept-package-agreements --silent
  Refrescar-Path
  $cf = Get-Command cloudflared -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $cf) {
    $f = Get-ChildItem "${env:ProgramFiles(x86)}\cloudflared", "$env:ProgramFiles\cloudflared" -Filter cloudflared.exe -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($f) { $cf = $f }
  }
}
if (-not $cf) { throw 'No se pudo instalar cloudflared. Descárgalo de https://github.com/cloudflare/cloudflared/releases e intenta de nuevo.' }
$cfExe = if ($cf.Source) { $cf.Source } else { $cf.FullName }
Write-Host (& $cfExe --version)

Paso 'config.json de TicoVibes'
$cfgFile = Join-Path $Carpeta 'config.json'
$cfg = if (Test-Path $cfgFile) { Get-Content $cfgFile -Raw | ConvertFrom-Json } else { [pscustomobject]@{} }
function Poner($k, $v) { $cfg | Add-Member -NotePropertyName $k -NotePropertyValue $v -Force }
if (-not $cfg.voiceToken) {
  $bytes = New-Object byte[] 24
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  Poner 'voiceToken' (([Convert]::ToBase64String($bytes)) -replace '\+', '-' -replace '/', '_' -replace '=', '')
  Write-Host 'Creé un voiceToken nuevo.'
}
Poner 'publicPort' $PuertoPublico
Poner 'publicUrl' "https://$Dominio"
if ($DireccionPrivada) { Poner 'privateUrl' $DireccionPrivada.TrimEnd('/') }
# Ya no se usa Tailscale Funnel: el nombre viejo se quita para no confundir.
if ($cfg.PSObject.Properties.Name -contains 'voicePort') { $cfg.PSObject.Properties.Remove('voicePort') }
# Sin BOM: Node no lee JSON con BOM.
[IO.File]::WriteAllText($cfgFile, ($cfg | ConvertTo-Json -Depth 5), (New-Object Text.UTF8Encoding $false))
Write-Host "Guardado en $cfgFile"

Paso 'Túnel de Cloudflare'
Write-Host 'Pega el comando de instalación que te dio Cloudflare (o solo el token) y presiona Enter.'
Write-Host 'No se muestra en pantalla ni se guarda en TicoVibes.'
$seguro = Read-Host -AsSecureString 'Comando o token'
$texto = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($seguro))
$token = ([regex]::Matches($texto, '[A-Za-z0-9_\-]{60,}={0,2}') | Select-Object -Last 1).Value
if (-not $token) { throw 'No encontré un token en lo que pegaste. Copia de nuevo el comando de Cloudflare.' }
if (Get-Service cloudflared -ErrorAction SilentlyContinue) {
  Write-Host 'Ya había un servicio cloudflared: lo reinstalo con este túnel.'
  & $cfExe service uninstall 2>$null | Out-Null
  Start-Sleep 2
}
& $cfExe service install $token
if ($LASTEXITCODE -ne 0) { throw 'cloudflared no se pudo instalar como servicio.' }
$texto = $null; $token = $null

Paso 'Reiniciar TicoVibes'
if (Get-ScheduledTask -TaskName 'TicoVibes' -ErrorAction SilentlyContinue) {
  Stop-ScheduledTask -TaskName 'TicoVibes' -ErrorAction SilentlyContinue
  Get-Process node -ErrorAction SilentlyContinue | Where-Object { $_.Path -and (Get-CimInstance Win32_Process -Filter "ProcessId=$($_.Id)").CommandLine -like '*src\server.js*' } | Stop-Process -Force
  Start-ScheduledTask -TaskName 'TicoVibes'
} else {
  Write-Warning 'No encontré la tarea "TicoVibes" (instalar.ps1). Reinicia TicoVibes a mano para que tome la configuración.'
}

Paso 'Prueba'
$ok = $false
for ($i = 0; $i -lt 40 -and -not $ok; $i++) {
  Start-Sleep 2
  try { $ok = (Invoke-WebRequest -UseBasicParsing "https://$Dominio/" -TimeoutSec 5).StatusCode -eq 200 } catch {}
}
if (-not $ok) {
  Write-Warning "https://$Dominio todavía no responde. Revisa en Cloudflare que la ruta del túnel apunte a http://127.0.0.1:$PuertoPublico y espera un minuto."
  exit 1
}
$cerrado = $false
try { Invoke-WebRequest -UseBasicParsing "https://$Dominio/api/libraries" -TimeoutSec 5 | Out-Null } catch { $cerrado = $_.Exception.Response.StatusCode.value__ -eq 404 }
Write-Host "`nListo: https://$Dominio responde." -ForegroundColor Green
if ($cerrado) { Write-Host 'La administración no se ve desde internet (bien).' } else { Write-Warning 'Ojo: /api/libraries no dio 404. ¿La ruta apunta al puerto 8080 en vez del 8081?' }
Write-Host "`nTu voiceToken (para Alexa y los Atajos de Siri) está en $cfgFile. Cópialo de ahí; no lo pegues en chats."
