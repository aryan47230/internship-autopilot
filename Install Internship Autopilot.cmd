@echo off
rem Double-click once. Sets up Internship Autopilot to run by itself and gives you a link to open.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\windows\install.ps1"
echo.
pause
