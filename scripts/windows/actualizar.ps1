# Actualización de TicoVibes. Dos tareas programadas lo corren:
#   - "TicoVibes - Revisar cambios" cada 5 minutos con -Rapido: si en GitHub hay un commit nuevo en main (un PR
#     recién unido), actualiza enseguida, aunque alguien esté viendo algo (ver paso 3).
#   - "TicoVibes - Actualizar" cada noche a las 4:00 AM (red de seguridad).
# Este script crea la tarea de cada 5 minutos si falta, así que basta con que corra una vez.
# 1. Baja la app de Android más nueva (GitHub Releases "android-*") a data\apps\android\ para el aviso en la app.
# 1b. Si falta, baja fpcalc (Chromaprint, oficial y con SHA256 revisado) a data\bin para las huellas de AcoustID.
# 2. Si hay código nuevo, lo baja.
# 3. Avisa a los reproductores (POST /api/maintenance): las apps y la web pausan el video, muestran
#    "TicoVibes se está actualizando" y lo reanudan solas en el mismo punto cuando el servidor vuelve.
#    Después reinicia el servidor. data\ y config.json no se tocan.
param(
  [string]$Carpeta = 'C:\TicoVibes',
  [string]$Rama = 'main',
  [int]$Puerto = 8080,
  [string]$Git = 'git',
  [int]$EsperaMax = 120, # ya no se usa: antes se esperaba a que nadie viera nada
  [int]$Quieto = 300,    # ya no se usa
  [switch]$Rapido
)
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$Api = 'https://api.github.com/repos/elperezosodigital/Streaming'
$log = Join-Path $Carpeta 'logs\actualizar.log'
New-Item -ItemType Directory -Force -Path (Split-Path $log) | Out-Null
function Log($t) { "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] $t" | Tee-Object -FilePath $log -Append }
function G { & $Git -c "safe.directory=*" -C $Carpeta @args }

# 0. Tarea "TicoVibes - Revisar cambios": cada 5 minutos, como SYSTEM. Se crea si falta (o si cambió).
$tareaRapida = 'TicoVibes - Revisar cambios'
try {
  $gitExe = $Git
  if (-not [IO.Path]::IsPathRooted($gitExe)) { $c = Get-Command $Git -ErrorAction SilentlyContinue | Select-Object -First 1; if ($c) { $gitExe = $c.Source } }
  $argsRapido = "-NoProfile -ExecutionPolicy Bypass -File `"$Carpeta\scripts\windows\actualizar.ps1`" -Rapido -Carpeta `"$Carpeta`" -Rama `"$Rama`" -Puerto $Puerto -Git `"$gitExe`""
  $t = Get-ScheduledTask -TaskName $tareaRapida -ErrorAction SilentlyContinue
  if (-not $t -or $t.Actions[0].Arguments -ne $argsRapido) {
    $cada5 = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5)
    Register-ScheduledTask -TaskName $tareaRapida -Force -Description 'Actualiza TicoVibes apenas se une un PR nuevo a main (revisa cada 5 minutos)' `
      -Action (New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $argsRapido -WorkingDirectory $Carpeta) `
      -Trigger $cada5 `
      -Principal (New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest) `
      -Settings (New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 30)) | Out-Null
    Log "Tarea '$tareaRapida' programada: revisa main cada 5 minutos"
  }
} catch { Log "No se pudo programar '$tareaRapida': $($_.Exception.Message)" }

# Solo una actualización a la vez (la nocturna y la de cada 5 minutos no se pisan).
$candado = New-Object Threading.Mutex($false, 'Global\TicoVibesActualizar')
try { $libre = $candado.WaitOne(0) } catch [Threading.AbandonedMutexException] { $libre = $true }
if (-not $libre) { if (-not $Rapido) { Log 'Ya hay otra actualización corriendo' }; exit 0 }

# Modo rápido: ¿hay un commit nuevo en GitHub? Si no, termina sin escribir nada en el registro.
if ($Rapido) {
  $remoto = ((G ls-remote origin "refs/heads/$Rama" 2>$null) -split '\s+')[0]
  if (-not $remoto -and $Rama -ne 'main') { $Rama = 'main'; $remoto = ((G ls-remote origin 'refs/heads/main' 2>$null) -split '\s+')[0] }
  if (-not $remoto) { exit 0 }
  $local = (G rev-parse HEAD 2>$null)
  if ($local -and $remoto -eq $local.Trim()) { exit 0 }
}

# Carpeta de datos (config.json puede cambiarla).
$data = Join-Path $Carpeta 'data'
$cfgFile = Join-Path $Carpeta 'config.json'
if (Test-Path $cfgFile) {
  try { $cfg = (Get-Content $cfgFile -Raw) | ConvertFrom-Json; if ($cfg.dataDir) { $data = [IO.Path]::GetFullPath((Join-Path $Carpeta $cfg.dataDir)) } } catch {}
}

# 1. App de Android.
try {
  $rel = Invoke-RestMethod "$Api/releases?per_page=30" -Headers @{ 'User-Agent' = 'TicoVibes' } -TimeoutSec 30 |
    Where-Object { $_.tag_name -like 'android-*' -and -not $_.draft } | Select-Object -First 1
  if ($rel) {
    $apkA = $rel.assets | Where-Object { $_.name -eq 'TicoVibes.apk' } | Select-Object -First 1
    $verA = $rel.assets | Where-Object { $_.name -eq 'version.json' } | Select-Object -First 1
    if ($apkA -and $verA) {
      $nueva = Invoke-RestMethod $verA.browser_download_url -Headers @{ 'User-Agent' = 'TicoVibes' } -TimeoutSec 30
      $dir = Join-Path $data 'apps\android'
      $actual = 0
      $verFile = Join-Path $dir 'version.json'
      # La primera vez todavía no hay versión guardada: no es un error.
      if (Test-Path $verFile) {
        try { $actual = [int]((Get-Content $verFile -Raw -ErrorAction Stop | ConvertFrom-Json).versionCode) } catch {}
      }
      if ([int]$nueva.versionCode -gt $actual) {
        New-Item -ItemType Directory -Force -Path $dir | Out-Null
        $tmp = Join-Path $dir 'TicoVibes.apk.part'
        Invoke-WebRequest $apkA.browser_download_url -OutFile $tmp -UseBasicParsing -Headers @{ 'User-Agent' = 'TicoVibes' }
        Move-Item -Force $tmp (Join-Path $dir 'TicoVibes.apk')
        ($nueva | ConvertTo-Json -Compress) | Set-Content -Encoding ASCII (Join-Path $dir 'version.json')
        Log "App Android actualizada a $($nueva.versionName) ($($nueva.versionCode))"
      }
    }
  }
} catch { Log "No se pudo revisar la app de Android: $($_.Exception.Message)" }

# 1b. fpcalc (Chromaprint) para las huellas de AcoustID: version oficial de github.com/acoustid/chromaprint,
#     con su huella SHA256 revisada. Va a data\bin\fpcalc.exe (TicoVibes lo busca ahi al arrancar).
$fpcalc = Join-Path $data 'bin\fpcalc.exe'
if (-not (Test-Path $fpcalc)) {
  try {
    $zipUrl = 'https://github.com/acoustid/chromaprint/releases/download/v1.6.2/chromaprint-fpcalc-1.6.2-windows-x86_64.zip'
    $zipSha = 'B74369726676670AF3AB0EADFF45F960CF969FDF4A87A971BA37EAF8D530E874'
    $tmpZip = Join-Path $env:TEMP 'chromaprint-fpcalc.zip'
    Invoke-WebRequest $zipUrl -OutFile $tmpZip -UseBasicParsing -Headers @{ 'User-Agent' = 'TicoVibes' }
    if ((Get-FileHash $tmpZip -Algorithm SHA256).Hash -ne $zipSha) { throw 'la huella SHA256 no coincide; no se instalo' }
    $tmpDir = Join-Path $env:TEMP 'chromaprint-fpcalc'
    if (Test-Path $tmpDir) { Remove-Item -Recurse -Force $tmpDir }
    Expand-Archive $tmpZip -DestinationPath $tmpDir -Force
    New-Item -ItemType Directory -Force -Path (Split-Path $fpcalc) | Out-Null
    Copy-Item (Get-ChildItem $tmpDir -Recurse -Filter 'fpcalc.exe' | Select-Object -First 1).FullName $fpcalc
    Remove-Item -Recurse -Force $tmpDir, $tmpZip
    Log 'fpcalc 1.6.2 instalado en data\bin (huellas de AcoustID)'
  } catch { Log "No se pudo instalar fpcalc: $($_.Exception.Message)" }
}

# 2. Código del servidor.
G fetch -q origin $Rama 2>&1 | Out-Null
if ($LASTEXITCODE -ne 0 -and $Rama -ne 'main') {
  Log "La rama $Rama ya no existe; sigo con main"
  $Rama = 'main'
  G fetch -q origin main 2>&1 | Out-Null
}
if ($LASTEXITCODE -ne 0) { Log 'No se pudo bajar el código (¿sin internet?)'; exit 1 }
$antes = (G rev-parse HEAD).Trim()
$nuevo = (G rev-parse FETCH_HEAD).Trim()
if ($antes -eq $nuevo) { Log 'El servidor ya está al día'; exit 0 }
G checkout -q -B $Rama FETCH_HEAD 2>&1 | Out-Null
G reset -q --hard FETCH_HEAD 2>&1 | Out-Null
Log "Código actualizado: $(G log -1 --format='%h %s')"

# 2b. ¿Hace falta reiniciar? Si el cambio es solo de las apps (iPhone, Android), documentos, pruebas o estos
#     mismos scripts, el servidor sigue igual: no se pausa a nadie ni se corta lo que se hace de fondo.
#     Ante la duda (no se pudo comparar, o cambió cualquier otra cosa) se reinicia como siempre.
$cambios = @(G diff --name-only $antes $nuevo 2>$null)
$soloApps = '^(ios|android|docs|siri|claude|test|\.github)/|\.md$|^scripts/windows/'
if ($LASTEXITCODE -eq 0 -and $cambios.Count -gt 0 -and -not ($cambios | Where-Object { $_ -notmatch $soloApps })) {
  Log "Sin reiniciar: el cambio no toca el servidor ($($cambios.Count) archivo/s de apps, documentos o scripts)"
  exit 0
}

# 3. Aviso de pausa: los reproductores abiertos preguntan cada 5 segundos; se les da hasta 12 para pausar.
#    El aviso vence solo a los 5 minutos si algo sale mal (y se borra al arrancar el servidor nuevo).
function Avisar([int]$p) {
  try { Invoke-RestMethod "http://127.0.0.1:$p/api/maintenance" -Method Post -ContentType 'application/json' -Body '{"seconds":300}' -TimeoutSec 5 } catch { $null }
}
$av = Avisar $Puerto
if (Get-ScheduledTask -TaskName 'TicoVibes Demo' -ErrorAction SilentlyContinue) { Avisar 8090 | Out-Null }
if ($av -and $av.watching -gt 0) {
  Log "Aviso de pausa a los reproductores ($($av.watching) abierta/s); se reanudan solos al volver"
  for ($i = 0; $i -lt 12; $i++) {
    Start-Sleep 1
    try { $st = Invoke-RestMethod "http://127.0.0.1:$Puerto/api/status" -TimeoutSec 3 } catch { $st = $null }
    if (-not $st -or $st.watching -eq 0) { break }
  }
}

# Instalaciones viejas: el arranque no se reiniciaba solo si TicoVibes se caía. Se le agrega el ciclo.
$cmd = Join-Path $Carpeta 'iniciar-ticovibes.cmd'
if ((Test-Path $cmd) -and -not (Select-String -Path $cmd -Pattern '^:inicio' -Quiet)) {
  $lineas = Get-Content $cmd | ForEach-Object {
    if ($_ -match 'src\\server\.js') {
      ':inicio'; $_
      'rem Si TicoVibes se cae, vuelve a arrancar solo a los 5 segundos.'
      "echo [%date% %time%] TicoVibes se cerro; vuelve a arrancar en 5 s >> `"$Carpeta\logs\ticovibes.log`""
      'ping -n 6 127.0.0.1 >nul'
      'goto inicio'
    } else { $_ }
  }
  $lineas | Set-Content -Encoding ASCII $cmd
  Log 'Arranque: ahora TicoVibes vuelve a arrancar solo si se cae'
  # cmd lee el archivo mientras corre: se detiene la tarea entera para que arranque con el nuevo.
  Stop-ScheduledTask -TaskName 'TicoVibes' -ErrorAction SilentlyContinue
}

Get-NetTCPConnection -LocalPort $Puerto -State Listen -ErrorAction SilentlyContinue | ForEach-Object {
  $p = Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue
  if ($p -and $p.ProcessName -eq 'node') { Stop-Process -Id $p.Id -Force }
}
# Server demo para la revisión de Apple (instalar-demo.ps1): usa este mismo código. Se cierra su node y
# su iniciar-demo.cmd lo vuelve a arrancar con la versión nueva.
if (Get-ScheduledTask -TaskName 'TicoVibes Demo' -ErrorAction SilentlyContinue) {
  Get-NetTCPConnection -LocalPort 8090 -State Listen -ErrorAction SilentlyContinue | ForEach-Object {
    $p = Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue
    if ($p -and $p.ProcessName -eq 'node') { Stop-Process -Id $p.Id -Force; Log 'Demo reiniciado' }
  }
}
Start-Sleep 3
Start-ScheduledTask -TaskName 'TicoVibes'
for ($i = 0; $i -lt 90; $i++) {
  Start-Sleep 2
  try { Invoke-RestMethod "http://127.0.0.1:$Puerto/api/status" -TimeoutSec 3 | Out-Null; Log 'Servidor reiniciado'; exit 0 } catch {}
}
Log 'El servidor no volvió a responder después de actualizar; revisa logs\ticovibes.log'
exit 1
