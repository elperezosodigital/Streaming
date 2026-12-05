# Publica la MÚSICA de TicoVibes (y la voz para Alexa/Siri) en tu dominio con Cloudflare Tunnel.
# El video y la administración NO salen a internet: se ven en casa o por Tailscale.
#
# Crea el túnel por ti: no hay que entrar al panel de Cloudflare ni copiar tokens.
# Lo único que pide es un clic de "Authorize" en el navegador (la primera vez).
#
# Uso (PowerShell como administrador, en la PC de TicoVibes):
#   powershell -ExecutionPolicy Bypass -File C:\TicoVibes\scripts\windows\cloudflare.ps1
#   (opcional) -Dominio ticovibes.hernanshic.com -DireccionPrivada https://mi-pc.tu-red.ts.net
#
# Qué hace (se puede volver a ejecutar sin problema):
#   1. Instala cloudflared con winget si falta.
#   2. La primera vez abre Cloudflare en el navegador: eliges el dominio y tocas Authorize.
#   3. Crea el túnel "ticovibes" (o reusa el que ya existe) y el registro DNS del dominio.
#   4. Lo deja arrancando solo con Windows (tarea programada "TicoVibes Cloudflare").
#   5. En config.json pone publicPort, publicUrl, privateUrl y crea un voiceToken si no hay.
#   6. Reinicia TicoVibes y prueba que la música responda y la administración no.

param(
  [string]$Carpeta = 'C:\TicoVibes',
  [string]$Dominio = 'ticovibes.hernanshic.com',
  [int]$PuertoPublico = 8081,
  [string]$DireccionPrivada = '',
  [string]$NombreTunel = 'ticovibes'
)
$ErrorActionPreference = 'Stop'
function Paso($t) { Write-Host "`n==> $t" -ForegroundColor Cyan }

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { throw 'Abre PowerShell como administrador (clic derecho > Ejecutar como administrador) y vuelve a intentarlo.' }
if (-not (Test-Path (Join-Path $Carpeta 'src\server.js'))) { throw "No encontré TicoVibes en $Carpeta. Usa -Carpeta para indicar dónde está." }

function Refrescar-Path {
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
}

# ---------- 1. cloudflared ----------
Paso 'cloudflared'
Refrescar-Path
$cfExe = (Get-Command cloudflared -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (-not $cfExe) {
  winget install --id Cloudflare.cloudflared -e --accept-source-agreements --accept-package-agreements --silent
  Refrescar-Path
  $cfExe = (Get-Command cloudflared -ErrorAction SilentlyContinue | Select-Object -First 1).Source
  if (-not $cfExe) {
    $f = Get-ChildItem "${env:ProgramFiles(x86)}\cloudflared", "$env:ProgramFiles\cloudflared" -Filter cloudflared.exe -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($f) { $cfExe = $f.FullName }
  }
}
if (-not $cfExe) { throw 'No se pudo instalar cloudflared. Descárgalo de https://github.com/cloudflare/cloudflared/releases e intenta de nuevo.' }
Write-Host (& $cfExe --version)

# Todo lo del túnel vive aquí (fuera de la carpeta del programa, para que las actualizaciones no lo toquen).
$cfDir = Join-Path $env:ProgramData 'TicoVibes\cloudflared'
New-Item -ItemType Directory -Force -Path $cfDir | Out-Null
# Solo administradores y SYSTEM pueden leer las llaves del túnel.
icacls $cfDir /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' | Out-Null
$cert = Join-Path $cfDir 'cert.pem'
$cred = Join-Path $cfDir "$NombreTunel.json"
$yml = Join-Path $cfDir 'config.yml'

# ---------- 2. Autorizar en Cloudflare (solo la primera vez) ----------
Paso 'Autorizar en Cloudflare'
if (-not (Test-Path $cert)) {
  $zona = ($Dominio -split '\.' | Select-Object -Last 2) -join '.'
  Write-Host "Se abrirá Cloudflare en el navegador. Entra con tu cuenta, elige el dominio $zona y toca Authorize." -ForegroundColor Yellow
  Write-Host 'Si no se abre solo, copia el enlace que aparece abajo en el navegador.'
  $userCert = Join-Path $env:USERPROFILE '.cloudflared\cert.pem'
  if (Test-Path $userCert) { Remove-Item $userCert -Force }  # uno viejo haría que cloudflared no pregunte
  & $cfExe tunnel login
  if (-not (Test-Path $userCert)) { throw 'No se completó la autorización en Cloudflare. Vuelve a ejecutar el script.' }
  Move-Item $userCert $cert -Force
} else {
  Write-Host 'Ya estaba autorizado.'
}
# cloudflared busca el certificado de la cuenta en esta variable (así no depende del perfil de usuario).
$env:TUNNEL_ORIGIN_CERT = $cert
$cf = @('tunnel')

# ---------- 3. Túnel y DNS ----------
Paso "Túnel '$NombreTunel'"
function Buscar-Tunel {
  $raw = (& $cfExe @cf list --output json) -join "`n"
  if ($LASTEXITCODE -ne 0) { throw 'No pude listar los túneles de tu cuenta de Cloudflare.' }
  if (-not $raw.Trim() -or $raw.Trim() -eq 'null') { return $null }
  return @($raw | ConvertFrom-Json) | Where-Object { $_.name -eq $NombreTunel } | Select-Object -First 1
}
$tunel = Buscar-Tunel
if (-not $tunel) {
  & $cfExe @cf create --credentials-file $cred $NombreTunel
  if ($LASTEXITCODE -ne 0) { throw 'No se pudo crear el túnel.' }
  $tunel = Buscar-Tunel
  Write-Host "Túnel creado: $($tunel.id)"
} else {
  Write-Host "Ya existía: $($tunel.id)"
  if (-not (Test-Path $cred)) {
    # Sin el archivo de llaves (otra PC, o se borró): se regenera desde Cloudflare.
    & $cfExe @cf token --credentials-file $cred $NombreTunel | Out-Null
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path $cred)) { throw "El túnel '$NombreTunel' ya existe pero no tengo sus llaves. Bórralo en Cloudflare (Networking > Tunnels) y vuelve a ejecutar." }
  }
}
if (-not $tunel.id) { throw 'No pude leer el identificador del túnel.' }

Paso "DNS: $Dominio"
& $cfExe @cf route dns --overwrite-dns $NombreTunel $Dominio
if ($LASTEXITCODE -ne 0) { & $cfExe @cf route dns $NombreTunel $Dominio }  # versiones viejas sin --overwrite-dns
if ($LASTEXITCODE -ne 0) { throw "No se pudo crear el registro DNS de $Dominio. ¿Elegiste ese dominio al autorizar?" }

# Solo el puerto público (música y voz). Cualquier otro nombre: 404.
@"
# Generado por scripts\windows\cloudflare.ps1
tunnel: $($tunel.id)
credentials-file: $cred
logfile: $cfDir\cloudflared.log
no-autoupdate: true
ingress:
  - hostname: $Dominio
    service: http://127.0.0.1:$PuertoPublico
  - service: http_status:404
"@ | Set-Content -Encoding ASCII $yml
& $cfExe tunnel --config $yml ingress validate
if ($LASTEXITCODE -ne 0) { throw 'La configuración del túnel no es válida.' }

# ---------- 4. Arranque con Windows ----------
Paso 'Arranque con Windows'
# Una instalación anterior con token dejaba un servicio "cloudflared": se quita para que no compita.
if (Get-Service cloudflared -ErrorAction SilentlyContinue) {
  & $cfExe service uninstall 2>$null | Out-Null
  Start-Sleep 2
}
$accion = New-ScheduledTaskAction -Execute $cfExe -Argument "tunnel --config `"$yml`" run $NombreTunel"
$cuando = New-ScheduledTaskTrigger -AtStartup
$quien = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$ajustes = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable
Stop-ScheduledTask -TaskName 'TicoVibes Cloudflare' -ErrorAction SilentlyContinue
Get-Process cloudflared -ErrorAction SilentlyContinue | Stop-Process -Force
Register-ScheduledTask -TaskName 'TicoVibes Cloudflare' -Action $accion -Trigger $cuando -Principal $quien -Settings $ajustes -Description 'Túnel de Cloudflare para la música de TicoVibes' -Force | Out-Null
Start-ScheduledTask -TaskName 'TicoVibes Cloudflare'

# ---------- 5. config.json ----------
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
if ($cfg.PSObject.Properties.Name -contains 'voicePort') { $cfg.PSObject.Properties.Remove('voicePort') }
# Sin BOM: Node no lee JSON con BOM.
[IO.File]::WriteAllText($cfgFile, ($cfg | ConvertTo-Json -Depth 5), (New-Object Text.UTF8Encoding $false))
Write-Host "Guardado en $cfgFile"

# ---------- 6. Reiniciar TicoVibes y probar ----------
Paso 'Reiniciar TicoVibes'
if (Get-ScheduledTask -TaskName 'TicoVibes' -ErrorAction SilentlyContinue) {
  Stop-ScheduledTask -TaskName 'TicoVibes' -ErrorAction SilentlyContinue
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*src\server.js*' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-ScheduledTask -TaskName 'TicoVibes'
} else {
  Write-Warning 'No encontré la tarea "TicoVibes" (instalar.ps1). Reinicia TicoVibes a mano para que tome la configuración.'
}

Paso 'Prueba'
$ok = $false
for ($i = 0; $i -lt 45 -and -not $ok; $i++) {
  Start-Sleep 2
  try { $ok = (Invoke-WebRequest -UseBasicParsing "https://$Dominio/" -TimeoutSec 5).StatusCode -eq 200 } catch {}
}
if (-not $ok) {
  Write-Warning "https://$Dominio todavía no responde. Puede tardar unos minutos la primera vez. Revisa $cfDir\cloudflared.log"
  Get-Content "$cfDir\cloudflared.log" -Tail 15 -ErrorAction SilentlyContinue
  exit 1
}
$cerrado = $false
try { Invoke-WebRequest -UseBasicParsing "https://$Dominio/api/libraries" -TimeoutSec 5 | Out-Null } catch { $cerrado = $_.Exception.Response.StatusCode.value__ -eq 404 }
Write-Host "`nListo: https://$Dominio responde." -ForegroundColor Green
if ($cerrado) { Write-Host 'La administración no se ve desde internet (bien).' } else { Write-Warning 'Ojo: /api/libraries no dio 404. Revisa que TicoVibes tenga publicPort 8081.' }
Write-Host "`nTu voiceToken (para Alexa y los Atajos de Siri) está en $cfgFile. Cópialo de ahí; no lo pegues en chats."
