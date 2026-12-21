@echo off
rem Double-click to install the CafeTime client on this PC. Windows asks for admin rights first.
rem Fill in config.json in this folder before the first install.
net session >nul 2>&1
if errorlevel 1 (
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" -LockDown
echo.
pause
