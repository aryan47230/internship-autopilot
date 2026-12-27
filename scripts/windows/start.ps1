# Starts Internship Autopilot in the background (no windows). Runs at every sign-in.
#  - starts Docker Desktop + the autopilot-db container if you use them
#  - pulls the latest code from GitHub, then installs/builds/migrates only if something changed
#  - starts the worker (job scans every 2 h, on wake, and on "Scan now") and the website (production build)
#  - keeps Tailscale Serve pointing at the website, so your ts.net link works from any of your devices
# Logs: storage\logs\.  -Open also opens the dashboard when it's ready.
param([switch]$Open)
$ErrorActionPreference = 'Continue'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location $Root
$Logs = Join-Path $Root 'storage\logs'
New-Item -ItemType Directory -Force -Path $Logs | Out-Null
$Log = Join-Path $Logs 'start.log'
function Say([string]$m) { $line = "$(Get-Date -Format s) $m"; Add-Content -Path $Log -Value $line; Write-Host $line }

# Only one copy at a time (sign-in and a double-click can overlap).
$mutex = New-Object System.Threading.Mutex($false, 'Local\InternshipAutopilotStart')
if (-not $mutex.WaitOne(0)) { Say 'Already starting; exiting.'; return }

function Test-Port([string]$HostName, [int]$Port) {
  $c = New-Object System.Net.Sockets.TcpClient
  try { $c.ConnectAsync($HostName, $Port).Wait(1000) -and $c.Connected } catch { $false } finally { $c.Close() }
}
function Run([string]$name, [string[]]$npmArgs) {
  Say "$name..."
  & npm.cmd @npmArgs *> (Join-Path $Logs "$name.log")
  if ($LASTEXITCODE -ne 0) { Say "$name FAILED (see storage\logs\$name.log)"; return $false }
  return $true
}

try {
  # 1) Database in Docker (skipped when Docker isn't installed)
  $DbContainer = if ($env:AUTOPILOT_DB_CONTAINER) { $env:AUTOPILOT_DB_CONTAINER } else { 'autopilot-db' }
  if (Get-Command docker -ErrorAction SilentlyContinue) {
    & docker info *> $null
    if ($LASTEXITCODE -ne 0) {
      Say 'Starting Docker Desktop...'
      $dd = Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'
      if (Test-Path $dd) { Start-Process $dd }
      for ($i = 0; $i -lt 180; $i++) { Start-Sleep -Seconds 2; & docker info *> $null; if ($LASTEXITCODE -eq 0) { break } }
    }
    & docker start $DbContainer *> (Join-Path $Logs 'docker.log')
  }
  $dbLine = Get-Content (Join-Path $Root '.env') | Where-Object { $_ -match '^DATABASE_URL=' } | Select-Object -First 1
  $dbHost = 'localhost'; $dbPort = 5432
  if ($dbLine -match '@([^:/]+)(:(\d+))?/') { $dbHost = $Matches[1]; if ($Matches[3]) { $dbPort = [int]$Matches[3] } }
  for ($i = 0; $i -lt 120 -and -not (Test-Port $dbHost $dbPort); $i++) { Start-Sleep -Seconds 1 }

  # 2) Update from GitHub (only fast-forwards). Your own edits to tracked files are set aside and put back
  #    (--autostash); if one clashes with the update, git keeps it in "git stash list" instead of losing it.
  # "next build" rewrites apps/web/next-env.d.ts; that generated file must not count as your own edit,
  # or every update after the first build is skipped.
  & git checkout -- apps/web/next-env.d.ts 2>$null
  $before = (& git rev-parse HEAD 2>$null)
  if ($before) {
    & git pull --ff-only --autostash *> (Join-Path $Logs 'update.log')
  }
  $head = (& git rev-parse HEAD 2>$null)
  $changed = $head -ne $before
  if ($changed) { Say "Updated $before -> $head" }

  # 3) Dependencies, database changes, production build: only when needed
  $stamp = Join-Path $Root 'storage\.built-commit'
  $built = if (Test-Path $stamp) { (Get-Content $stamp -Raw).Trim() } else { '' }
  $lockChanged = $changed -and (& git diff --name-only $before $head -- package-lock.json)
  if (-not (Test-Path (Join-Path $Root 'node_modules')) -or $lockChanged) { Run 'install' @('ci', '--no-audit', '--no-fund') | Out-Null }
  Run 'migrate' @('run', 'db:migrate') | Out-Null
  $needBuild = $built -ne $head -or -not (Test-Path (Join-Path $Root 'apps\web\.next\BUILD_ID'))

  # 4) Restart what changed
  if ($changed -or $needBuild) { & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'stop.ps1') | Out-Null }
  if ($needBuild -and (Run 'build' @('run', 'web:build'))) { Set-Content -Path $stamp -Value $head }

  $running = Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'apps[\\/]worker[\\/]src[\\/]main\.ts' }
  if (-not $running) {
    Say 'Starting worker'
    Start-Process npm.cmd -ArgumentList 'run', 'worker' -WindowStyle Hidden `
      -RedirectStandardOutput (Join-Path $Logs 'worker.log') -RedirectStandardError (Join-Path $Logs 'worker.err.log')
  }
  if (-not (Test-Port 'localhost' 3000)) {
    # Production server; falls back to dev mode if the build failed.
    $script = if (Test-Path (Join-Path $Root 'apps\web\.next\BUILD_ID')) { 'web:start' } else { 'web' }
    Say "Starting website ($script)"
    Start-Process npm.cmd -ArgumentList 'run', $script -WindowStyle Hidden `
      -RedirectStandardOutput (Join-Path $Logs 'web.log') -RedirectStandardError (Join-Path $Logs 'web.err.log')
    for ($i = 0; $i -lt 120 -and -not (Test-Port 'localhost' 3000); $i++) { Start-Sleep -Seconds 1 }
  }

  # 5) Tailscale: private HTTPS link for your own devices (settings persist; this just re-applies them)
  $url = 'http://localhost:3000'
  if (Get-Command tailscale -ErrorAction SilentlyContinue) {
    & tailscale serve --bg 3000 *> (Join-Path $Logs 'tailscale.log')
    try {
      $dns = ((& tailscale status --json) | ConvertFrom-Json).Self.DNSName.TrimEnd('.')
      if ($dns) { $url = "https://$dns" }
    } catch { }
  }
  Set-Content -Path (Join-Path $Root 'storage\url.txt') -Value $url
  Say "Ready: $url"
  if ($Open) { Start-Process $url }
} finally {
  $mutex.ReleaseMutex()
}
