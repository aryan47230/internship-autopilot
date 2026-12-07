# Stops the background worker and website started by start.ps1.
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -match 'apps[\\/]worker[\\/]src[\\/]main\.ts|next(\.js)?["'']? dev apps[\\/]web|next[\\/]dist.*apps[\\/]web' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue; "stopped $($_.ProcessId)" }
