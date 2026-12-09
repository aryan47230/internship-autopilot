# One-time setup, run by "Install Internship Autopilot.cmd" (double-click). No admin needed.
#  - Windows starts Internship Autopilot in the background every time you sign in
#  - the autopilot-db Docker container restarts by itself
#  - Shortcuts on the Desktop and in the Start menu: "Internship Autopilot" (opens your link in its own
#    browser window, so it can be pinned to the taskbar) and "Restart Internship Autopilot"
# Undo: "Install Internship Autopilot.cmd" -> run  scripts\windows\install.ps1 -Uninstall
param([switch]$Uninstall)
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$Startup = Join-Path ([Environment]::GetFolderPath('Startup')) 'Internship Autopilot.lnk'
$Desktop = [Environment]::GetFolderPath('Desktop')
$Programs = [Environment]::GetFolderPath('Programs')   # Start menu: right-click → Pin to taskbar
$OpenLinks = @((Join-Path $Desktop 'Internship Autopilot.lnk'), (Join-Path $Programs 'Internship Autopilot.lnk'))
$RestartLinks = @((Join-Path $Desktop 'Restart Internship Autopilot.lnk'), (Join-Path $Programs 'Restart Internship Autopilot.lnk'))
$OldUrlLink = Join-Path $Desktop 'Internship Autopilot.url'
$Ps = "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe"

if ($Uninstall) {
  Remove-Item (@($Startup, $OldUrlLink) + $OpenLinks + $RestartLinks) -ErrorAction SilentlyContinue
  & $Ps -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'stop.ps1')
  'Removed. Internship Autopilot will no longer start at sign-in.'; return
}

$DbContainer = if ($env:AUTOPILOT_DB_CONTAINER) { $env:AUTOPILOT_DB_CONTAINER } else { 'autopilot-db' }
if (Get-Command docker -ErrorAction SilentlyContinue) {
  & docker update --restart unless-stopped $DbContainer 2>$null | Out-Null
}

$wsh = New-Object -ComObject WScript.Shell
function Shortcut([string]$path, [string]$psArgs) {
  $s = $wsh.CreateShortcut($path)
  $s.TargetPath = $Ps
  $s.Arguments = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass $psArgs"
  $s.WorkingDirectory = $Root
  $s.WindowStyle = 7
  $s.IconLocation = "$env:WINDIR\System32\shell32.dll,238"
  $s.Save()
}
Shortcut $Startup "-File `"$(Join-Path $PSScriptRoot 'start.ps1')`""
foreach ($l in $RestartLinks) { Shortcut $l "-Command `"& '$(Join-Path $PSScriptRoot 'stop.ps1')'; & '$(Join-Path $PSScriptRoot 'start.ps1')' -Open`"" }

'Setting up and starting (the first run builds the website: a few minutes)...'
& $Ps -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'start.ps1')

$url = (Get-Content (Join-Path $Root 'storage\url.txt') -ErrorAction SilentlyContinue | Select-Object -First 1)
if (-not $url) { $url = 'http://localhost:3000' }
# Opens the app in its own Chrome or Edge window (--app), which Windows lets you pin to the taskbar.
$browser = @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe") | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
Remove-Item $OldUrlLink -ErrorAction SilentlyContinue
foreach ($l in $OpenLinks) {
  $s = $wsh.CreateShortcut($l)
  if ($browser) { $s.TargetPath = $browser; $s.Arguments = "--app=$url"; $s.IconLocation = "$browser,0" }
  else { $s.TargetPath = "$env:WINDIR\explorer.exe"; $s.Arguments = $url }
  $s.Description = 'Internship Autopilot'
  $s.Save()
}
''
"Done. Your link: $url"
'"Internship Autopilot" on the Desktop and in the Start menu opens it. To pin it: Start, find Internship Autopilot,'
'right-click it, then Pin to taskbar. Bookmark the link on your phone too.'
'It starts by itself whenever you sign in to this laptop. The laptop must be on and awake for the link to work.'
Start-Process $url
