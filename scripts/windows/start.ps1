# Starts Internship Autopilot in the background and opens the dashboard.
# The worker scans for new jobs as soon as it starts, again every 2 hours,
# and again whenever the laptop wakes from sleep.
# install-startup.ps1 makes Windows run this file every time you sign in.
$ErrorActionPreference = 'Continue'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location $Root
$Logs = Join-Path $Root 'storage\logs'
New-Item -ItemType Directory -Force -Path $Logs | Out-Null

function Test-Port([string]$HostName, [int]$Port) {
  $c = New-Object System.Net.Sockets.TcpClient
  try { $c.ConnectAsync($HostName, $Port).Wait(1000) -and $c.Connected } catch { $false } finally { $c.Close() }
}

# 1) If Postgres runs in Docker (container autopilot-db), make sure Docker Desktop
#    and the container are up. Skipped when Docker isn't installed.
$DbContainer = if ($env:AUTOPILOT_DB_CONTAINER) { $env:AUTOPILOT_DB_CONTAINER } else { 'autopilot-db' }
if (Get-Command docker -ErrorAction SilentlyContinue) {
  & docker info *> $null
  if ($LASTEXITCODE -ne 0) {
    $dd = Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'
    if (Test-Path $dd) { Start-Process $dd }
    for ($i = 0; $i -lt 180; $i++) { Start-Sleep -Seconds 2; & docker info *> $null; if ($LASTEXITCODE -eq 0) { break } }
  }
  & docker start $DbContainer *> (Join-Path $Logs 'docker.log')
}

# 2) Wait for Postgres (it can take a minute after boot)
$dbLine = Get-Content (Join-Path $Root '.env') | Where-Object { $_ -match '^DATABASE_URL=' } | Select-Object -First 1
$dbHost = 'localhost'; $dbPort = 5432
if ($dbLine -match '@([^:/]+)(:(\d+))?/') { $dbHost = $Matches[1]; if ($Matches[3]) { $dbPort = [int]$Matches[3] } }
for ($i = 0; $i -lt 120 -and -not (Test-Port $dbHost $dbPort); $i++) { Start-Sleep -Seconds 1 }

# 3) Apply any new database changes (safe to run every time)
& npm.cmd run db:migrate *> (Join-Path $Logs 'migrate.log')

# 4) Worker (skip if it is already running)
$running = Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'apps[\\/]worker[\\/]src[\\/]main\.ts' }
if (-not $running) {
  Start-Process npm.cmd -ArgumentList 'run', 'worker' -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $Logs 'worker.log') -RedirectStandardError (Join-Path $Logs 'worker.err.log')
}

# 5) Website on http://localhost:3000 (skip if it is already up)
if (-not (Test-Port 'localhost' 3000)) {
  Start-Process npm.cmd -ArgumentList 'run', 'web' -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $Logs 'web.log') -RedirectStandardError (Join-Path $Logs 'web.err.log')
  for ($i = 0; $i -lt 90 -and -not (Test-Port 'localhost' 3000); $i++) { Start-Sleep -Seconds 1 }
}

# 6) Open the dashboard
Start-Process 'http://localhost:3000'
