@echo off
rem Pi-MFX Windows menu. Same jobs as scripts/pimfx.sh on the Pi.
rem SSH login is used for Pi jobs.
rem SSH login is saved in .pimfx-remote (not on GitHub).
setlocal
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\pimfx-win.ps1" %*
set "PIMFX_EXIT=%ERRORLEVEL%"
echo.
pause
exit /b %PIMFX_EXIT%
