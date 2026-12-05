# Deja listo un SSD con formato Mac (APFS) para que TicoVibes lo lea a través de WSL.
# Lo llama iniciar-ticovibes.cmd antes de arrancar el servidor (instalado con TICOVIBES_SSD_MAC=1).
# Necesita permisos de administrador (wsl --mount) y apfs-fuse instalado en la distribución.
# Solo lee el disco: apfs-fuse lo monta en modo lectura, nada se escribe en el SSD.
param(
  [string]$Distro = $(if ($env:TICOVIBES_WSL_DISTRO) { $env:TICOVIBES_WSL_DISTRO } else { 'Ubuntu' }),
  [string]$Punto = $(if ($env:TICOVIBES_WSL_PUNTO) { $env:TICOVIBES_WSL_PUNTO } else { '/mnt/mac' }),
  [int]$Espera = 120
)
$ErrorActionPreference = 'Continue'
$APFS = '{7c3457ef-0000-11aa-aa11-00306543ecac}'
function Log($t) { Write-Output "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] [ssd-mac] $t" }
function EnWsl([string[]]$cmd) { & wsl.exe -d $Distro -u root -- @cmd }
function Montado { EnWsl @('mountpoint', '-q', $Punto) | Out-Null; return $LASTEXITCODE -eq 0 }

# 1. Mantener WSL encendido: si se apaga, el disco se desmonta y TicoVibes deja de verlo.
$vivo = Get-CimInstance Win32_Process -Filter "Name='wsl.exe'" | Where-Object { $_.CommandLine -like '*ticovibes-keepalive*' }
if (-not $vivo) {
  Start-Process wsl.exe -ArgumentList @('-d', $Distro, '-u', 'root', '--', 'sh', '-c', '"while :; do sleep 3600; done # ticovibes-keepalive"') -WindowStyle Hidden
  Log "WSL ($Distro) encendido y se mantiene vivo"
  Start-Sleep 3
}

# 2. Montar el SSD si no lo está.
$intento = 0
while (-not (Montado) -and $intento -lt 3) {
  $intento++
  $disco = Get-Disk | Where-Object { Get-Partition -DiskNumber $_.Number -ErrorAction SilentlyContinue | Where-Object { $_.GptType -eq $APFS } } | Select-Object -First 1
  if (-not $disco) { Log 'No encontré ningún disco APFS conectado; reintento en 20 s'; Start-Sleep 20; continue }
  $part = Get-Partition -DiskNumber $disco.Number | Where-Object { $_.GptType -eq $APFS } | Select-Object -First 1
  Log "Disco APFS: #$($disco.Number) $($disco.FriendlyName), partición $($part.PartitionNumber)"
  & wsl.exe --mount "\\.\PHYSICALDRIVE$($disco.Number)" --bare 2>&1 | Out-Null   # si ya estaba conectado, da error y seguimos
  Start-Sleep 3
  # Dentro de WSL el disco aparece como /dev/sdX: lo reconocemos por su tamaño exacto.
  $dev = EnWsl @('lsblk', '-bdnpo', 'NAME,SIZE') | ForEach-Object { $c = -split $_; if ($c.Count -eq 2 -and [int64]$c[1] -eq $disco.Size) { $c[0] } } | Select-Object -First 1
  if (-not $dev) { Log 'WSL no muestra el disco todavía; reintento'; Start-Sleep 10; continue }
  $devPart = "$dev$($part.PartitionNumber)"
  EnWsl @('mkdir', '-p', $Punto) | Out-Null
  $salida = EnWsl @('apfs-fuse', '-o', 'allow_other', $devPart, $Punto) 2>&1
  if (Montado) { Log "Montado $devPart en $Punto" } else { Log "apfs-fuse no pudo montar ${devPart}: $salida"; Start-Sleep 10 }
}
if (-not (Montado)) { Log 'No se pudo montar el SSD Mac; TicoVibes arranca igual sin él'; exit 0 }

# 3. Esperar a que Windows lo vea por \\wsl.localhost (lo que usa el acceso directo C:\SSD-Mac).
$unc = "\\wsl.localhost\$Distro" + ($Punto -replace '/', '\')
for ($i = 0; $i -lt $Espera; $i += 2) { if (Test-Path -LiteralPath $unc) { Log "Windows ya ve $unc"; exit 0 }; Start-Sleep 2 }
Log "Windows no ve $unc después de $Espera s"
