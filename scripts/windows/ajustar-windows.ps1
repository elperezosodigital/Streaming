# Ajustes de Windows para que server-ticovibes no gaste procesador ni disco en cosas que un server no necesita.
# Son los "ajustes seguros" que Hernan eligió (2026-12-12). Nada toca las películas, la música ni lo que baja por P2P.
# Correr en PowerShell como administrador:
#   irm https://raw.githubusercontent.com/elperezosodigital/Streaming/main/scripts/windows/ajustar-windows.ps1 | iex
# Para deshacer todo (vuelve cada cosa a como estaba):
#   & ([scriptblock]::Create((irm https://raw.githubusercontent.com/elperezosodigital/Streaming/main/scripts/windows/ajustar-windows.ps1))) -Deshacer
#
# Qué hace:
#   1. Apaga la búsqueda de Windows (servicio WSearch). Así no indexa D:, el SSD Mac ni los miles de archivos
#      de C:\TicoVibes\data. Buscar en el menú Inicio o en el Explorador sigue funcionando, solo que sin índice.
#   2. Defender deja de revisar C:\TicoVibes\data. Ahí solo hay archivos que TicoVibes mismo crea (miniaturas,
#      karaoke, carátulas, caché). Las carpetas de películas, música y descargas se siguen revisando como siempre.
#   3. Apaga la telemetría de Windows (servicio DiagTrack).
#   4. Lenovo Vantage pasa a arranque manual (se abre igual si uno lo busca).
#   5. Quita del arranque Logitech Download Assistant y el autoarranque de Edge.
# Todo lo que cambia queda anotado en C:\TicoVibes\logs\ajustes-windows.json para poder deshacerlo.
param([switch]$Deshacer)
$ErrorActionPreference = 'Continue'
$respaldo = 'C:\TicoVibes\logs\ajustes-windows.json'
$datos = 'C:\TicoVibes\data'
New-Item -ItemType Directory -Force -Path (Split-Path $respaldo) | Out-Null
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { Write-Host 'Hay que abrir PowerShell como administrador.' -ForegroundColor Red; return }
function Ok($t) { Write-Host "  OK  $t" -ForegroundColor Green }
function Nota($t) { Write-Host "  --  $t" -ForegroundColor Yellow }

# Lugares del arranque automático donde pueden estar Logitech y Edge (la máquina y cada usuario).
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
  Write-Host 'Deshaciendo los ajustes de Windows...' -ForegroundColor Cyan
  foreach ($s in $r.servicios) {
    Set-Service -Name $s.nombre -StartupType $s.inicio
    if ($s.estado -eq 'Running') { Start-Service -Name $s.nombre }
    Ok "$($s.nombre): vuelve a $($s.inicio)"
  }
  if ($r.exclusionAgregada) { Remove-MpPreference -ExclusionPath $datos; Ok "Defender vuelve a revisar $datos" }
  foreach ($v in $r.arranque) { New-ItemProperty -Path $v.llave -Name $v.nombre -Value $v.valor -PropertyType String -Force | Out-Null; Ok "Vuelve al arranque: $($v.nombre)" }
  Rename-Item $respaldo "$respaldo.deshecho-$(Get-Date -Format yyyyMMdd-HHmm)"
  Write-Host 'Listo: todo quedó como antes.' -ForegroundColor Green
  return
}

if (Test-Path $respaldo) { Write-Host "Ya se habían aplicado (hay $respaldo). Para volver a aplicarlos, primero deshacerlos." -ForegroundColor Yellow; return }
Write-Host 'Ajustes de Windows para server-ticovibes' -ForegroundColor Cyan
$hecho = [ordered]@{ fecha = (Get-Date).ToString('s'); servicios = @(); exclusionAgregada = $false; arranque = @() }

# 1, 3 y 4: servicios.
foreach ($x in @(@{ n = 'WSearch'; a = 'Disabled'; t = 'Búsqueda de Windows apagada (no indexa los discos)' },
                 @{ n = 'DiagTrack'; a = 'Disabled'; t = 'Telemetría de Windows apagada' },
                 @{ n = 'LenovoVantageService'; a = 'Manual'; t = 'Lenovo Vantage en arranque manual' })) {
  $s = Get-Service -Name $x.n -ErrorAction SilentlyContinue
  if (-not $s) { Nota "$($x.n) no está en esta PC"; continue }
  if ([string]$s.StartType -eq $x.a) { Nota "$($x.n) ya estaba así"; continue }
  $hecho.servicios += @{ nombre = $x.n; inicio = [string]$s.StartType; estado = [string]$s.Status }
  if ($x.a -eq 'Disabled') { Stop-Service -Name $x.n -Force -ErrorAction SilentlyContinue }
  Set-Service -Name $x.n -StartupType $x.a
  Ok $x.t
}

# 2: Defender no revisa los archivos que TicoVibes crea.
$mp = Get-MpPreference -ErrorAction SilentlyContinue
if ($mp -and -not (@($mp.ExclusionPath) -contains $datos)) {
  Add-MpPreference -ExclusionPath $datos
  $hecho.exclusionAgregada = $true
  Ok "Defender ya no revisa $datos (películas, música y descargas se siguen revisando)"
} else { Nota "Defender: $datos ya estaba excluida o Defender no está" }

# 5: arranque automático.
foreach ($llave in LlavesRun) {
  $props = Get-ItemProperty -Path $llave
  foreach ($p in $props.PSObject.Properties) {
    if ($p.Name -match '^(Logitech Download Assistant|Logi Download Assistant|MicrosoftEdgeAutoLaunch_)') {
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
