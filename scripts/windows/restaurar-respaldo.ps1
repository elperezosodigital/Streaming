# Restaurar un respaldo de TicoVibes (los .zip que hace el server cada noche, ver docs\respaldos.md).
# PowerShell como administrador:
#   irm https://raw.githubusercontent.com/elperezosodigital/Streaming/main/scripts/windows/restaurar-respaldo.ps1 | iex
# Toma el respaldo más nuevo de la carpeta de respaldos. Para usar otro (por ejemplo, uno bajado de Google Drive):
#   $env:TICOVIBES_RESPALDO = 'C:\Users\yo\Downloads\TicoVibes-respaldo-2026-12-10.zip'; irm ... | iex
# Qué hace:
#   1. Revisa que el .zip esté sano.
#   2. Detiene TicoVibes (y la revisión de actualizaciones de cada 5 min, para que no lo arranque a medias).
#   3. Copia lo que va a reemplazar a C:\TicoVibes\antes-de-restaurar-<fecha>\ (por si te arrepientes).
#   4. Pone los archivos del respaldo encima. Las cachés (carátulas, miniaturas, livianas, karaoke) no se tocan.
#   5. Vuelve a arrancar TicoVibes.
param(
  [string]$Carpeta = 'C:\TicoVibes',
  [string]$Archivo = $env:TICOVIBES_RESPALDO,
  [int]$Puerto = 8080
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { Write-Host 'Abre PowerShell como administrador y vuelve a correrlo.' -ForegroundColor Red; return }

# 1. Cuál respaldo
if (-not $Archivo) {
  $dir = Join-Path $Carpeta 'respaldos'
  $ajustes = Join-Path $Carpeta 'data\respaldo.json'
  if (Test-Path $ajustes) {
    try { $j = Get-Content $ajustes -Raw | ConvertFrom-Json; if ($j.settings.folder) { $dir = $j.settings.folder } } catch {}
  }
  $ultimo = Get-ChildItem -Path $dir -Filter 'TicoVibes-respaldo-*.zip' -ErrorAction SilentlyContinue | Sort-Object Name -Descending | Select-Object -First 1
  if ($ultimo) { $Archivo = $ultimo.FullName }
  else {
    Write-Host "No encontré respaldos en $dir." -ForegroundColor Yellow
    $Archivo = (Read-Host 'Pega la ruta completa del .zip (por ejemplo, el que bajaste de Google Drive)').Trim('"', ' ')
  }
}
if (-not (Test-Path $Archivo)) { Write-Host "No existe: $Archivo" -ForegroundColor Red; return }
Write-Host "Respaldo: $Archivo"

$tmp = Join-Path $env:TEMP ("ticovibes-restaurar-" + (Get-Date -Format 'yyyyMMddHHmmss'))
try {
  Expand-Archive -Path $Archivo -DestinationPath $tmp -Force
} catch {
  Write-Host "El .zip no se pudo abrir: $($_.Exception.Message). No cambié nada." -ForegroundColor Red; return
}
if (-not (Test-Path (Join-Path $tmp 'data'))) {
  Write-Host 'Ese .zip no parece un respaldo de TicoVibes (no trae la carpeta data). No cambié nada.' -ForegroundColor Red
  Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue; return
}
$archivos = Get-ChildItem -Path $tmp -Recurse -File
Write-Host "$($archivos.Count) archivos en el respaldo."

# 2. Detener TicoVibes
$revisar = Get-ScheduledTask -TaskName 'TicoVibes - Revisar cambios' -ErrorAction SilentlyContinue
if ($revisar) { Disable-ScheduledTask -TaskName 'TicoVibes - Revisar cambios' | Out-Null }
Stop-ScheduledTask -TaskName 'TicoVibes' -ErrorAction SilentlyContinue
Get-NetTCPConnection -LocalPort $Puerto -State Listen -ErrorAction SilentlyContinue | ForEach-Object {
  $p = Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue
  if ($p -and $p.ProcessName -eq 'node') { Stop-Process -Id $p.Id -Force }
}
Start-Sleep 3

try {
  # 3. Copia de lo que se va a reemplazar
  $antes = Join-Path $Carpeta ('antes-de-restaurar-' + (Get-Date -Format 'yyyy-MM-dd_HHmm'))
  $guardados = 0
  foreach ($f in $archivos) {
    $rel = $f.FullName.Substring($tmp.Length + 1)
    $actual = Join-Path $Carpeta $rel
    if (Test-Path $actual) {
      $dest = Join-Path $antes $rel
      New-Item -ItemType Directory -Force -Path (Split-Path $dest) | Out-Null
      Copy-Item $actual $dest -Force
      $guardados++
    }
  }
  if ($guardados) { Write-Host "Lo de antes quedó en $antes ($guardados archivos)." }

  # 4. Poner el respaldo
  foreach ($f in $archivos) {
    $rel = $f.FullName.Substring($tmp.Length + 1)
    $dest = Join-Path $Carpeta $rel
    New-Item -ItemType Directory -Force -Path (Split-Path $dest) | Out-Null
    Copy-Item $f.FullName $dest -Force
  }
  Write-Host 'Respaldo restaurado.' -ForegroundColor Green
} finally {
  Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
  # 5. Arrancar de nuevo
  Start-ScheduledTask -TaskName 'TicoVibes' -ErrorAction SilentlyContinue
  if ($revisar) { Enable-ScheduledTask -TaskName 'TicoVibes - Revisar cambios' | Out-Null }
}
for ($i = 0; $i -lt 60; $i++) {
  Start-Sleep 2
  try { Invoke-RestMethod "http://127.0.0.1:$Puerto/api/status" -TimeoutSec 3 | Out-Null; Write-Host 'TicoVibes volvió a arrancar.' -ForegroundColor Green; return } catch {}
}
Write-Host 'TicoVibes no respondió todavía. Revisa C:\TicoVibes\logs\ticovibes.log' -ForegroundColor Yellow
