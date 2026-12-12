# Revisión de recursos del server de TicoVibes. SOLO MIRA: no cambia nada, no reinicia nada, no borra nada.
# Correr en PowerShell como administrador:
#   irm https://raw.githubusercontent.com/elperezosodigital/Streaming/main/scripts/windows/revisar-recursos.ps1 | iex
# Deja el informe en C:\TicoVibes\logs\recursos.txt y lo copia al portapapeles para pegarlo en el chat.
# No muestra contraseñas, tokens ni claves (de config.json solo lee los nombres de las opciones y valores sin secretos).
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
$Carpeta = 'C:\TicoVibes'
$out = New-Object System.Collections.Generic.List[string]
function W($t) { $out.Add([string]$t) }
function GB($b) { '{0:N1} GB' -f ($b / 1GB) }

W "=== TicoVibes: revisión de recursos $(Get-Date -Format 'yyyy-MM-dd HH:mm') ==="
$cs = Get-CimInstance Win32_ComputerSystem; $os = Get-CimInstance Win32_OperatingSystem; $cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
W "PC: $($cs.Manufacturer) $($cs.Model) | $($os.Caption) $($os.Version)"
W "CPU: $($cpu.Name.Trim()) | $($cpu.NumberOfCores) núcleos / $($cpu.NumberOfLogicalProcessors) hilos | carga ahora $($cpu.LoadPercentage) %"
W "RAM: $(GB ($cs.TotalPhysicalMemory)) total, $(GB ($os.FreePhysicalMemory * 1KB)) libre | archivo de paginación en uso: $((Get-CimInstance Win32_PageFileUsage | Measure-Object CurrentUsage -Sum).Sum) MB"
W "Encendida desde: $($os.LastBootUpTime) ($([int]((Get-Date) - $os.LastBootUpTime).TotalHours) h)"
foreach ($g in Get-CimInstance Win32_VideoController) { W "GPU: $($g.Name) | driver $($g.DriverVersion)" }
$plan = (powercfg /getactivescheme) -join ' '; W "Plan de energía: $plan"

W ''; W '--- Discos ---'
$fisicos = @{}; foreach ($p in Get-PhysicalDisk) { $fisicos[[string]$p.DeviceId] = "$($p.MediaType) $($p.BusType) $($p.FriendlyName)" }
foreach ($v in Get-Volume | Where-Object { $_.DriveLetter } | Sort-Object DriveLetter) {
  $tipo = ''; try { $n = (Get-Partition -DriveLetter $v.DriveLetter | Get-Disk).Number; $tipo = $fisicos[[string]$n] } catch {}
  W ("{0}: {1,-14} {2,-6} libre {3} de {4} | {5}" -f $v.DriveLetter, $v.FileSystemLabel, $v.FileSystem, (GB $v.SizeRemaining), (GB $v.Size), $tipo)
}

W ''; W '--- Procesos que más procesador usan (medido 10 s) ---'
$a = @{}; foreach ($p in Get-Process) { $a[$p.Id] = $p.TotalProcessorTime.TotalSeconds }
Start-Sleep -Seconds 10
$hilos = [Environment]::ProcessorCount
$medidos = foreach ($p in Get-Process) {
  if ($a.ContainsKey($p.Id)) { [pscustomobject]@{ Nombre = $p.ProcessName; Id = $p.Id; Cpu = [math]::Round(($p.TotalProcessorTime.TotalSeconds - $a[$p.Id]) / 10 / $hilos * 100, 1); RamMB = [int]($p.WorkingSet64 / 1MB) } }
}
foreach ($m in $medidos | Sort-Object Cpu -Descending | Select-Object -First 12) { W ("{0,5} %  {1,6} MB  {2} ({3})" -f $m.Cpu, $m.RamMB, $m.Nombre, $m.Id) }
W ''; W '--- Procesos que más memoria usan ---'
foreach ($m in $medidos | Sort-Object RamMB -Descending | Select-Object -First 12) { W ("{0,6} MB  {1,5} %  {2}" -f $m.RamMB, $m.Cpu, $m.Nombre) }
W ''; W '--- Procesos de TicoVibes (node, ffmpeg, python, whisper) ---'
foreach ($p in Get-CimInstance Win32_Process | Where-Object { $_.Name -match '^(node|ffmpeg|ffprobe|python|whisper|fpcalc|cloudflared|tailscaled|slskd)' }) {
  $cmd = [string]$p.CommandLine; if ($cmd.Length -gt 160) { $cmd = $cmd.Substring(0, 160) + '…' }
  $cmd = $cmd -replace '(token|key|clave|password)[=: ]+\S+', '$1=***'
  W ("{0} ({1}) {2} MB prioridad {3} | {4}" -f $p.Name, $p.ProcessId, [int]($p.WorkingSetSize / 1MB), $p.Priority, $cmd)
}

W ''; W '--- Servicios encendidos que no son de Windows ---'
foreach ($s in Get-CimInstance Win32_Service | Where-Object { $_.State -eq 'Running' -and $_.PathName -notmatch '\\Windows\\' } | Sort-Object Name) {
  W ("{0} | {1} | {2}" -f $s.Name, $s.DisplayName, $s.StartMode)
}
W ''; W '--- Servicios de Windows que pesan en un server ---'
foreach ($n in 'WSearch', 'SysMain', 'DiagTrack', 'wuauserv', 'WinDefend', 'XblGameSave', 'Spooler', 'MapsBroker', 'WMPNetworkSvc') {
  $s = Get-Service $n; if ($s) { W ("{0,-14} {1,-8} {2}" -f $n, $s.Status, $s.StartType) }
}
$mp = Get-MpPreference
if ($mp) {
  W "Defender: tiempo real $(-not $mp.DisableRealtimeMonitoring) | exclusiones de carpetas: $((@($mp.ExclusionPath) | Where-Object { $_ }) -join '; ') | de procesos: $((@($mp.ExclusionProcess) | Where-Object { $_ }) -join '; ')"
  W "Defender: análisis programado día $($mp.ScanScheduleDay) a las $($mp.ScanScheduleTime) | uso máx. CPU al analizar $($mp.ScanAvgCPULoadFactor) %"
}

W ''; W '--- Programas que arrancan solos ---'
foreach ($s in Get-CimInstance Win32_StartupCommand) { W "$($s.Name) | $($s.Location)" }
W ''; W '--- Tareas programadas que no son de Windows ---'
foreach ($t in Get-ScheduledTask | Where-Object { $_.TaskPath -eq '\' -and $_.State -ne 'Disabled' }) {
  $i = $t | Get-ScheduledTaskInfo
  W ("{0} | {1} | última {2} (resultado {3}) | próxima {4}" -f $t.TaskName, $t.State, $i.LastRunTime, $i.LastTaskResult, $i.NextRunTime)
}

W ''; W '--- TicoVibes ---'
if (Test-Path "$Carpeta\config.json") {
  $c = Get-Content "$Carpeta\config.json" -Raw | ConvertFrom-Json
  $seguro = 'port', 'publicPort', 'hwaccel', 'host', 'dataDir', 'listasUrl', 'publicUrl', 'privateUrl', 'lanUrl'
  W ('config.json: ' + (($c.PSObject.Properties | ForEach-Object { if ($seguro -contains $_.Name) { "$($_.Name)=$($_.Value)" } else { "$($_.Name)=(oculto)" } }) -join ', '))
}
W "node: $((& node -v) 2>$null) | ffmpeg: $(((& "$Carpeta\data\bin\ffmpeg.exe" -version 2>$null) | Select-Object -First 1)) $((& ffmpeg -version 2>$null) | Select-Object -First 1)"
W "git en C:\TicoVibes: $((& git -c safe.directory=* -C $Carpeta log --oneline -1) 2>$null)"
if (Test-Path "$Carpeta\data") {
  W 'Tamaño de data\ por carpeta:'
  foreach ($d in Get-ChildItem "$Carpeta\data" -Directory) {
    $m = Get-ChildItem $d.FullName -Recurse -File | Measure-Object Length -Sum
    W ("  {0,-14} {1,10}  {2} archivos" -f $d.Name, (GB $m.Sum), $m.Count)
  }
  W 'Archivos .json más grandes de data\:'
  foreach ($f in Get-ChildItem "$Carpeta\data" -Filter *.json -File | Sort-Object Length -Descending | Select-Object -First 10) { W ("  {0,-28} {1:N0} KB" -f $f.Name, ($f.Length / 1KB)) }
}
$tlog = "$Carpeta\logs\ticovibes.log"
if (Test-Path $tlog) {
  W ''; W '--- Lo que TicoVibes dijo al arrancar y avisos de los trabajos de fondo ---'
  foreach ($x in Select-String -Path $tlog -Pattern 'ffmpeg encontrado|Karaoke:|Huellas de AcoustID|\[(etiquetas|miniaturas|marcas|subtítulos|análisis|karaoke|livianas|descargas)\]' | Select-Object -Last 25) { W $x.Line }
}
foreach ($l in 'ticovibes.log', 'actualizar.log') {
  $f = "$Carpeta\logs\$l"
  if (Test-Path $f) {
    W ''; W "--- Últimas líneas de $l ($([int]((Get-Item $f).Length / 1KB)) KB) ---"
    foreach ($x in Get-Content $f -Tail 40) { W ($x -replace '(token|key|clave)=\S+', '$1=***') }
  }
}

$texto = $out -join "`r`n"
New-Item -ItemType Directory -Force -Path "$Carpeta\logs" | Out-Null
$texto | Set-Content -Path "$Carpeta\logs\recursos.txt" -Encoding UTF8
try { $texto | Set-Clipboard } catch {}
$texto
Write-Host ''
Write-Host "Listo. El informe quedó en $Carpeta\logs\recursos.txt y está copiado: pégalo en el chat." -ForegroundColor Green
