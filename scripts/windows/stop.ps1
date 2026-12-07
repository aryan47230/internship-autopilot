# Stops the background worker and website started by start.ps1
# (and anything else still listening on port 3000, like an old `npm run web`).
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -match 'apps[\\/]worker[\\/]src[\\/]main\.ts|next(\.js)?["'']? dev apps[\\/]web|next[\\/]dist.*apps[\\/]web' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue; "stopped $($_.ProcessId)" }
Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue |
  ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue; "stopped $($_.OwningProcess) (port 3000)" }
