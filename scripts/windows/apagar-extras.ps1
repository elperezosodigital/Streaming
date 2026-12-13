# Apaga en server-ticovibes lo que no es de Windows ni de TicoVibes (lista aprobada por Hernan, 2026-12-12).
# Va aparte de ajustar-windows.ps1 y tiene su propio respaldo, así cada uno se deshace por su lado.
# Correr en PowerShell como administrador:
#   irm https://raw.githubusercontent.com/elperezosodigital/Streaming/main/scripts/windows/apagar-extras.ps1 | iex
# Para deshacer todo (vuelve cada cosa a como estaba):
#   & ([scriptblock]::Create((irm https://raw.githubusercontent.com/elperezosodigital/Streaming/main/scripts/windows/apagar-extras.ps1))) -Deshacer
#
# Qué apaga:
#   - Lenovo Vantage: su servicio y todas sus tareas programadas (\Lenovo\Vantage\...).
#   - Lenovo System Update: sus tareas (\TVT\...). Windows Update sigue trayendo drivers.
#   - Chrome: la entrada de arranque GoogleChromeAutoLaunch_... (Chrome sigue abriendo a mano).
#   - Impresoras (servicio Spooler).
#   - IA de Windows (servicio WSAIFabricSvc).
#   - Paneles de Intel (igccservice e igfxCUIService): solo los paneles; el driver y Quick Sync no se tocan.
# No toca: TicoVibes, Demo, Listas, slskd, Prowlarr, FlareSolverr, qBittorrent, aMule, AirDC++, Google Drive,
# Tailscale, Cloudflare, Perezoso Remoto, Hashido/WinFsp (disco Mac), Defender ni los drivers.
# Todo lo que cambia queda anotado en C:\TicoVibes\logs\apagar-extras.json para poder deshacerlo.
param([switch]$Deshacer)
$ErrorActionPreference = 'Continue'
$respaldo = 'C:\TicoVibes\logs\apagar-extras.json'
New-Item -ItemType Directory -Force -Path (Split-Path $respaldo) | Out-Null
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { Write-Host 'Hay que abrir PowerShell como administrador (clic derecho en Inicio > Terminal (Admin)).' -ForegroundColor Red; return }
function Ok($t) { Write-Host "  OK  $t" -ForegroundColor Green }
function Nota($t) { Write-Host "  --  $t" -ForegroundColor Yellow }
function Mal($t) { Write-Host "  !!  $t" -ForegroundColor Red }

# Cambia el tipo de arranque de un servicio; si Set-Service no puede (servicios protegidos), usa el registro.
function PonerInicio($nombre, $start) {
  $tipos = @{ 2 = 'Automatic'; 3 = 'Manual'; 4 = 'Disabled' }
  try { Set-Service -Name $nombre -StartupType $tipos[[int]$start] -ErrorAction Stop; return $true } catch {}
  try { Set-ItemProperty "HKLM:\SYSTEM\CurrentControlSet\Services\$nombre" -Name Start -Value ([int]$start) -Type DWord -ErrorAction Stop; return $true }
  catch { return $false }
}

function LlavesRun {
  $l = @('HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run', 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Run')
  foreach ($u in Get-ChildItem 'Registry::HKEY_USERS' | Where-Object { $_.PSChildName -notmatch '_Classes$' }) {
    $l += "Registry::HKEY_USERS\$($u.PSChildName)\Software\Microsoft\Windows\CurrentVersion\Run"
  }
  $l | Where-Object { Test-Path $_ }
}

if ($Deshacer) {
  if (-not (Test-Path $respaldo)) { Write-Host "No encontré $respaldo : no hay nada que deshacer." -ForegroundColor Yellow; return }
  $r = Get-Content $respaldo -Raw | ConvertFrom-Json
  Write-Host 'Deshaciendo apagar-extras...' -ForegroundColor Cyan
  foreach ($s in @($r.servicios)) {
    if (PonerInicio $s.nombre $s.start) { Ok "$($s.nombre): vuelve a su arranque de antes" } else { Mal "$($s.nombre): no pude devolverlo" }
    if ($s.estado -eq 'Running') { Start-Service -Name $s.nombre -ErrorAction SilentlyContinue }
  }
  foreach ($t in @($r.tareas)) {
    Enable-ScheduledTask -TaskPath $t.ruta -TaskName $t.nombre -ErrorAction SilentlyContinue | Out-Null
    Ok "Tarea encendida: $($t.ruta)$($t.nombre)"
  }
  foreach ($v in @($r.arranque)) { New-ItemProperty -Path $v.llave -Name $v.nombre -Value $v.valor -PropertyType String -Force | Out-Null; Ok "Vuelve al arranque: $($v.nombre)" }
  Rename-Item $respaldo "$respaldo.deshecho-$(Get-Date -Format yyyyMMdd-HHmm)"
  Write-Host 'Listo: todo quedó como antes.' -ForegroundColor Green
  return
}

if (Test-Path $respaldo) { Write-Host "Ya se había aplicado (hay $respaldo). Para volver a aplicarlo, primero deshacerlo." -ForegroundColor Yellow; return }
Write-Host 'Apagando lo que no es de Windows ni de TicoVibes' -ForegroundColor Cyan
$hecho = [ordered]@{ fecha = (Get-Date).ToString('s'); servicios = @(); tareas = @(); arranque = @() }

# Servicios.
foreach ($x in @(@{ n = 'LenovoVantageService'; t = 'Lenovo Vantage' },
                 @{ n = 'Spooler'; t = 'Impresoras' },
                 @{ n = 'WSAIFabricSvc'; t = 'IA de Windows' },
                 @{ n = 'igccservice'; t = 'Panel Intel Graphics Command Center' },
                 @{ n = 'igfxCUIService2.0.0.0'; t = 'Panel de gráficos Intel' })) {
  $s = Get-Service -Name $x.n -ErrorAction SilentlyContinue
  if (-not $s) { Nota "$($x.t): no está en esta PC"; continue }
  $start = (Get-ItemProperty "HKLM:\SYSTEM\CurrentControlSet\Services\$($x.n)" -ErrorAction SilentlyContinue).Start
  if ($start -eq 4) { Nota "$($x.t): ya estaba apagado"; continue }
  Stop-Service -Name $x.n -Force -ErrorAction SilentlyContinue
  if (PonerInicio $x.n 4) {
    $hecho.servicios += @{ nombre = $x.n; start = [int]$start; estado = [string]$s.Status }
    Ok "$($x.t) apagado"
  } else { Mal "$($x.t): Windows no dejó cambiarlo (queda como estaba)" }
}
Get-Process igfxEM, 'LenovoVantage-*' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue

# Tareas programadas de Lenovo.
foreach ($t in Get-ScheduledTask -ErrorAction SilentlyContinue | Where-Object { $_.TaskPath -like '\Lenovo\Vantage\*' -or $_.TaskPath -like '\TVT\*' }) {
  if ($t.State -eq 'Disabled') { continue }
  Disable-ScheduledTask -TaskPath $t.TaskPath -TaskName $t.TaskName -ErrorAction SilentlyContinue | Out-Null
  $hecho.tareas += @{ ruta = $t.TaskPath; nombre = $t.TaskName }
  Ok "Tarea apagada: $($t.TaskPath)$($t.TaskName)"
}

# Arranque de Chrome.
foreach ($llave in LlavesRun) {
  foreach ($p in (Get-ItemProperty -Path $llave).PSObject.Properties) {
    if ($p.Name -match '^GoogleChromeAutoLaunch_') {
      $hecho.arranque += @{ llave = $llave; nombre = $p.Name; valor = [string]$p.Value }
      Remove-ItemProperty -Path $llave -Name $p.Name
      Ok "Quitado del arranque: $($p.Name)"
    }
  }
}

$hecho | ConvertTo-Json -Depth 4 | Set-Content -Path $respaldo -Encoding UTF8
Write-Host ''
Write-Host "Listo. Lo que cambió quedó anotado en $respaldo (sirve para deshacerlo)." -ForegroundColor Green
Write-Host 'No hace falta reiniciar.' -ForegroundColor Green
