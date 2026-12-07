# Makes Windows run start.ps1 every time you sign in (no admin needed).
# Remove it again with:  powershell -ExecutionPolicy Bypass -File scripts\windows\install-startup.ps1 -Uninstall
param([switch]$Uninstall)
$Link = Join-Path ([Environment]::GetFolderPath('Startup')) 'Internship Autopilot.lnk'
if ($Uninstall) { Remove-Item $Link -ErrorAction SilentlyContinue; "Removed $Link"; return }
$Start = Join-Path $PSScriptRoot 'start.ps1'
$sh = (New-Object -ComObject WScript.Shell).CreateShortcut($Link)
$sh.TargetPath = "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe"
$sh.Arguments = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$Start`""
$sh.WorkingDirectory = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$sh.WindowStyle = 7  # minimized
$sh.Save()
"Installed: Internship Autopilot will start and scan every time you sign in."
"Starting it now..."
& powershell -NoProfile -ExecutionPolicy Bypass -File $Start
