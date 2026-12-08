# Kept for older instructions: same as install.ps1.
param([switch]$Uninstall)
& (Join-Path $PSScriptRoot 'install.ps1') -Uninstall:$Uninstall
