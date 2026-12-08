# One-time setup, run by "Install Internship Autopilot.cmd" (double-click). No admin needed.
#  - Windows starts Internship Autopilot in the background every time you sign in
#  - the autopilot-db Docker container restarts by itself
#  - Desktop shortcuts: "Internship Autopilot" (opens your link) and "Restart Internship Autopilot"
# Undo: "Install Internship Autopilot.cmd" -> run  scripts\windows\install.ps1 -Uninstall
param([switch]$Uninstall)
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$Startup = Join-Path ([Environment]::GetFolderPath('Startup')) 'Internship Autopilot.lnk'
$Desktop = [Environment]::GetFolderPath('Desktop')
$OpenLink = Join-Path $Desktop 'Internship Autopilot.url'
$RestartLink = Join-Path $Desktop 'Restart Internship Autopilot.lnk'
$Ps = "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe"

if ($Uninstall) {
  Remove-Item $Startup, $OpenLink, $RestartLink -ErrorAction SilentlyContinue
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
  $s.Save()
}
Shortcut $Startup "-File `"$(Join-Path $PSScriptRoot 'start.ps1')`""
Shortcut $RestartLink "-Command `"& '$(Join-Path $PSScriptRoot 'stop.ps1')'; & '$(Join-Path $PSScriptRoot 'start.ps1')' -Open`""

'Setting up and starting (the first run builds the website: a few minutes)...'
& $Ps -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'start.ps1')

$url = (Get-Content (Join-Path $Root 'storage\url.txt') -ErrorAction SilentlyContinue | Select-Object -First 1)
if (-not $url) { $url = 'http://localhost:3000' }
Set-Content -Path $OpenLink -Value "[InternetShortcut]`r`nURL=$url`r`n"
''
"Done. Your link: $url"
'A Desktop shortcut "Internship Autopilot" opens it. Bookmark it on your phone too.'
'It starts by itself whenever you sign in to this laptop. The laptop must be on and awake for the link to work.'
Start-Process $url
