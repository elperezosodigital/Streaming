# Instala TicoVibes en una PC Windows y lo deja arrancando solo con Windows.
# Uso (PowerShell como administrador):
#   powershell -ExecutionPolicy Bypass -File instalar.ps1
#   o, sin descargar nada antes:
#   irm https://raw.githubusercontent.com/elperezosodigital/Streaming/main/scripts/windows/instalar.ps1 | iex
#
# Qué hace (se puede volver a ejecutar sin problema; también sirve para actualizar):
#   1. Instala con winget lo que falte: Node.js LTS, ffmpeg y Git.
#   2. Descarga o actualiza el código en C:\TicoVibes (sus datos en data\ no se tocan) y baja fpcalc (AcoustID).
#   3. Crea la tarea programada "TicoVibes" que lo arranca al encender la PC, aunque nadie inicie sesión.
#      Con TICOVIBES_SSD_MAC=1 la tarea corre con tu usuario al iniciar sesión y antes monta el SSD Mac (APFS)
#      en WSL con scripts\windows\montar-ssd-mac.ps1 (WSL solo existe dentro de una sesión de usuario).
#   4. Abre el puerto 8080 en el Firewall SOLO para la red local (perfil Privado, subred local).
#   5. Programa la actualización automática: tarea "TicoVibes - Revisar cambios" (cada 5 minutos; si se unió un PR
#      nuevo a main, actualiza apenas nadie esté viendo) y "TicoVibes - Actualizar" (4:00 AM, red de seguridad).
#   6. Arranca el servidor y prueba que responda.
# No pide ni guarda claves: la clave de TMDB y el PIN de administrador se ponen en la página.

param(
  [string]$Carpeta = 'C:\TicoVibes',
  [string]$Rama = $(if ($env:TICOVIBES_RAMA) { $env:TICOVIBES_RAMA } else { 'main' }),
  [int]$Puerto = 8080
)
$ErrorActionPreference = 'Stop'
$ssdMac = $env:TICOVIBES_SSD_MAC -eq '1'
$Repo = 'https://github.com/elperezosodigital/Streaming.git'
function Paso($t) { Write-Host "`n==> $t" -ForegroundColor Cyan }

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { throw 'Abre PowerShell como administrador (clic derecho > Ejecutar como administrador) y vuelve a intentarlo.' }

function Refrescar-Path {
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
}
function Buscar($exe, $extra) {
  Refrescar-Path
  $c = Get-Command $exe -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($c) { return $c.Source }
  foreach ($d in $extra) {
    if (Test-Path $d) {
      $f = Get-ChildItem -Path $d -Recurse -Filter $exe -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($f) { return $f.FullName }
    }
  }
  return $null
}
function Instalar-Paquete($id) {
  if (-not (Get-Command winget -ErrorAction SilentlyContinue)) { throw "No está winget. Instala 'App Installer' desde Microsoft Store, o instala $id a mano." }
  winget.exe install --id $id -e --scope machine --accept-source-agreements --accept-package-agreements --silent
  if ($LASTEXITCODE -ne 0) { winget.exe install --id $id -e --accept-source-agreements --accept-package-agreements --silent }
}

Paso 'Node.js'
$node = Buscar 'node.exe' @("$env:ProgramFiles\nodejs")
$ver = if ($node) { [int]((& $node -v).TrimStart('v').Split('.')[0]) } else { 0 }
if ($ver -lt 18) { Instalar-Paquete 'OpenJS.NodeJS.LTS'; $node = Buscar 'node.exe' @("$env:ProgramFiles\nodejs") }
if (-not $node) { throw 'No se encontró node.exe después de instalarlo.' }
Write-Host "Node $(& $node -v) en $node"

Paso 'ffmpeg'
$ffDirs = @("$env:ProgramFiles\WinGet", "$env:LOCALAPPDATA\Microsoft\WinGet", 'C:\ffmpeg')
$ffmpeg = Buscar 'ffmpeg.exe' $ffDirs
if (-not $ffmpeg) { Instalar-Paquete 'Gyan.FFmpeg'; $ffmpeg = Buscar 'ffmpeg.exe' $ffDirs }
if (-not $ffmpeg) { throw 'No se encontró ffmpeg.exe después de instalarlo.' }
# Si es un acceso directo de winget, usamos el ejecutable real (la tarea corre como SYSTEM).
$real = (Get-Item $ffmpeg).Target; if ($real) { $ffmpeg = @($real)[0] }
$ffprobe = Join-Path (Split-Path $ffmpeg) 'ffprobe.exe'
Write-Host ((& $ffmpeg -version | Select-Object -First 1))

Paso 'Git'
$git = Buscar 'git.exe' @("$env:ProgramFiles\Git\cmd")
if (-not $git) { Instalar-Paquete 'Git.Git'; $git = Buscar 'git.exe' @("$env:ProgramFiles\Git\cmd") }
if (-not $git) { throw 'No se encontró git.exe después de instalarlo.' }

Paso "Código en $Carpeta (rama $Rama)"
New-Item -ItemType Directory -Force -Path $Carpeta | Out-Null
Push-Location $Carpeta
try {
  & $git config --global --add safe.directory ($Carpeta -replace '\\', '/')
  if (-not (Test-Path '.git')) { & $git init -q; & $git remote add origin $Repo }
  & $git fetch -q origin $Rama
  if ($LASTEXITCODE -ne 0) { throw "No se pudo bajar la rama $Rama." }
  & $git checkout -q -B $Rama FETCH_HEAD
  & $git reset -q --hard FETCH_HEAD   # solo afecta archivos del programa; data\ y config.json no están en git
  Write-Host "Versión: $(& $git log -1 --format='%h %s')"
} finally { Pop-Location }

Paso 'fpcalc (huellas de AcoustID)'
# Version oficial de github.com/acoustid/chromaprint, con su huella SHA256 revisada. Si falla, TicoVibes funciona igual.
$fpcalc = Join-Path $Carpeta 'data\bin\fpcalc.exe'
if (Test-Path $fpcalc) { Write-Host "Ya esta: $fpcalc" } else {
  try {
    $zipUrl = 'https://github.com/acoustid/chromaprint/releases/download/v1.6.2/chromaprint-fpcalc-1.6.2-windows-x86_64.zip'
    $zipSha = 'B74369726676670AF3AB0EADFF45F960CF969FDF4A87A971BA37EAF8D530E874'
    $tmpZip = Join-Path $env:TEMP 'chromaprint-fpcalc.zip'
    Invoke-WebRequest $zipUrl -OutFile $tmpZip -UseBasicParsing
    if ((Get-FileHash $tmpZip -Algorithm SHA256).Hash -ne $zipSha) { throw 'la huella SHA256 no coincide; no se instalo' }
    $tmpDir = Join-Path $env:TEMP 'chromaprint-fpcalc'
    if (Test-Path $tmpDir) { Remove-Item -Recurse -Force $tmpDir }
    Expand-Archive $tmpZip -DestinationPath $tmpDir -Force
    New-Item -ItemType Directory -Force -Path (Split-Path $fpcalc) | Out-Null
    Copy-Item (Get-ChildItem $tmpDir -Recurse -Filter 'fpcalc.exe' | Select-Object -First 1).FullName $fpcalc
    Remove-Item -Recurse -Force $tmpDir, $tmpZip
    Write-Host "fpcalc 1.6.2 instalado en $fpcalc"
  } catch { Write-Host "No se pudo instalar fpcalc ($($_.Exception.Message)). TicoVibes funciona igual, sin AcoustID." -ForegroundColor Yellow }
}

Paso 'Arranque con Windows'
$logs = Join-Path $Carpeta 'logs'; New-Item -ItemType Directory -Force -Path $logs | Out-Null
$cmd = Join-Path $Carpeta 'iniciar-ticovibes.cmd'
@"
@echo off
rem Generado por scripts\windows\instalar.ps1
cd /d "$Carpeta"
set "FFMPEG_PATH=$ffmpeg"
set "FFPROBE_PATH=$ffprobe"
set "PORT=$Puerto"
$(if ($ssdMac) { "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$Carpeta\scripts\windows\montar-ssd-mac.ps1`" >> `"$logs\ticovibes.log`" 2>&1" })
:inicio
"$node" src\server.js >> "$logs\ticovibes.log" 2>&1
rem Si TicoVibes se cae, vuelve a arrancar solo a los 5 segundos.
echo [%date% %time%] TicoVibes se cerro; vuelve a arrancar en 5 s >> "$logs\ticovibes.log"
ping -n 6 127.0.0.1 >nul
goto inicio
"@ | Set-Content -Encoding ASCII $cmd
if ($ssdMac) {
  # WSL y \\wsl.localhost solo existen en la sesión del usuario: la tarea corre con tu usuario al iniciar sesión,
  # con permisos de administrador (wsl --mount los pide) y sin ventana visible.
  $usuario = "$env:USERDOMAIN\$env:USERNAME"
  $vbs = Join-Path $Carpeta 'iniciar-oculto.vbs'
  "CreateObject(`"WScript.Shell`").Run `"`"`"$cmd`"`"`", 0, True" | Set-Content -Encoding ASCII $vbs
  $accion = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "`"$vbs`"" -WorkingDirectory $Carpeta
  $cuando = New-ScheduledTaskTrigger -AtLogOn -User $usuario
  $quien = New-ScheduledTaskPrincipal -UserId $usuario -LogonType Interactive -RunLevel Highest
  Write-Host "La tarea corre como $usuario al iniciar sesión y monta el SSD Mac antes de arrancar."
} else {
  $accion = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c `"$cmd`"" -WorkingDirectory $Carpeta
  $cuando = New-ScheduledTaskTrigger -AtStartup
  $quien = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
}
$ajustes = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable
Stop-ScheduledTask -TaskName 'TicoVibes' -ErrorAction SilentlyContinue
Register-ScheduledTask -TaskName 'TicoVibes' -Action $accion -Trigger $cuando -Principal $quien -Settings $ajustes -Description 'Servidor de streaming TicoVibes' -Force | Out-Null
# Cierra un servidor viejo que siga usando el puerto.
Get-NetTCPConnection -LocalPort $Puerto -State Listen -ErrorAction SilentlyContinue | ForEach-Object {
  $p = Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue
  if ($p -and $p.ProcessName -eq 'node') { Stop-Process -Id $p.Id -Force }
}
Start-ScheduledTask -TaskName 'TicoVibes'

# Actualización nocturna: 4:00 AM, espera si alguien está viendo, y baja también la app de Android más nueva.
$argsAct = "-NoProfile -ExecutionPolicy Bypass -File `"$Carpeta\scripts\windows\actualizar.ps1`" -Carpeta `"$Carpeta`" -Rama `"$Rama`" -Puerto $Puerto -Git `"$git`""
Register-ScheduledTask -TaskName 'TicoVibes - Actualizar' -Force -Description 'Actualiza TicoVibes cada noche' `
  -Action (New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $argsAct -WorkingDirectory $Carpeta) `
  -Trigger (New-ScheduledTaskTrigger -Daily -At 4am) `
  -Principal (New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest) `
  -Settings (New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 3)) | Out-Null
# Revisión cada 5 minutos: actualizar.ps1 crea la tarea "TicoVibes - Revisar cambios" la primera vez que corre.
Start-ScheduledTask -TaskName 'TicoVibes - Actualizar'
Write-Host 'Actualización automática: revisa GitHub cada 5 minutos (y además cada noche a las 4:00 AM).'

Paso 'Firewall (solo red local)'
Get-NetFirewallRule -DisplayName 'TicoVibes*' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName "TicoVibes (red local, TCP $Puerto)" -Direction Inbound -Action Allow -Protocol TCP `
  -LocalPort $Puerto -Profile Private -RemoteAddress LocalSubnet | Out-Null
$redes = Get-NetConnectionProfile
$redes | ForEach-Object { Write-Host "Red '$($_.Name)' ($($_.InterfaceAlias)): $($_.NetworkCategory)" }
if ($redes | Where-Object { $_.NetworkCategory -eq 'Public' }) {
  Write-Warning "Hay una red marcada como Pública: desde ella no se podrá entrar. Si es la red de tu casa, cámbiala a Privada en Configuración > Red e Internet."
}

Paso 'Prueba'
$ok = $false
for ($i = 0; $i -lt $(if ($ssdMac) { 180 } else { 30 }) -and -not $ok; $i++) {
  Start-Sleep 1
  try { $r = Invoke-WebRequest -UseBasicParsing "http://localhost:$Puerto/" -TimeoutSec 3; $ok = $r.StatusCode -eq 200 } catch {}
}
$ips = Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and $_.PrefixOrigin -ne 'WellKnown' }
if ($ok) {
  Write-Host "`nTicoVibes está funcionando." -ForegroundColor Green
  Write-Host "En esta PC:        http://localhost:$Puerto"
  $ips | ForEach-Object { Write-Host "Desde la casa:     http://$($_.IPAddress):$Puerto   ($($_.InterfaceAlias))" }
} else {
  Write-Warning "El servidor no respondió. Revisa $logs\ticovibes.log"
  Get-Content "$logs\ticovibes.log" -Tail 20 -ErrorAction SilentlyContinue
  throw "TicoVibes no arrancó (ver $logs\ticovibes.log)."
}
