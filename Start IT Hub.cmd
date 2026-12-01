@echo off
rem Starts DIFM IT Hub (IT app + IT Help Hub portal) as its own program.
rem Keep this window open (minimise it). Closing it stops the system.
title DIFM IT Hub server
cd /d "%~dp0"
netstat -ano | findstr /r /c:":3000 .*LISTENING" >nul
if not errorlevel 1 (
  echo DIFM IT Hub is already running on http://localhost:3000
  if /i not "%~1"=="/autostart" start "" http://localhost:3000
  timeout /t 5 >nul
  exit /b 0
)
echo Starting DIFM IT Hub...
echo   IT team:          http://localhost:3000
echo   IT Help Hub:      http://localhost:3000/portal
echo.
echo Keep this window open. Close it (or run "Stop IT Hub") to stop the system.
echo.
rem At Windows sign-in (/autostart) just run quietly; otherwise open the app in the browser
if /i not "%~1"=="/autostart" start "" /min cmd /c "timeout /t 3 >nul && start "" http://localhost:3000"
:run
call npm start
echo.
echo The server stopped. Restarting in 5 seconds (close this window to stop)...
timeout /t 5 >nul
goto run
