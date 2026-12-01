@echo off
rem Public REVIEW copy of DIFM IT Hub: sample data only, separate from your real system.
rem   - its own database/uploads/backups in the "review-demo" folder
rem   - runs on port 3200 (your real system stays on 3000)
rem   - shared over the internet with a temporary Cloudflare link (https://....trycloudflare.com)
rem The link works while this PC is on and both windows stay open. It changes every time you restart this.
title DIFM IT Hub - review copy
cd /d "%~dp0"
if not exist review-demo mkdir review-demo

netstat -ano | findstr /r /c:":3200 .*LISTENING" >nul
if errorlevel 1 (
  start "IT Hub review server" /min cmd /c "set PORT=3200&& set DB_PATH=%~dp0review-demo\ithub.db&& set REVIEW_MODE=1&& set SEED_PASSWORD=Review-WP79SH5X&& set COOKIE_SECURE=true&& node --disable-warning=ExperimentalWarning server/index.js"
  timeout /t 4 >nul
)

if exist review-demo\tunnel.log del review-demo\tunnel.log
start "IT Hub review tunnel" /min "C:\Program Files (x86)\cloudflared\cloudflared.exe" tunnel --no-autoupdate --url http://localhost:3200 --logfile "%~dp0review-demo\tunnel.log"

echo Waiting for the public link...
set LINK=
for /l %%i in (1,1,30) do (
  if not defined LINK (
    timeout /t 1 >nul
    for /f "tokens=*" %%u in ('powershell -NoProfile -Command "if (Test-Path 'review-demo\tunnel.log') { (Select-String -Path 'review-demo\tunnel.log' -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' | Select-Object -First 1).Matches.Value }"') do set LINK=%%u
  )
)
if not defined LINK (
  echo Could not get a link. Check your internet connection, then run this again.
  pause
  exit /b 1
)
> review-demo\PUBLIC-LINK.txt echo %LINK%
echo.
echo   Review link (IT team):   %LINK%
echo   Review link (staff):     %LINK%/portal
echo.
echo Saved in review-demo\PUBLIC-LINK.txt. Keep the two minimised windows open while people review.
echo To stop sharing, run "Stop Review Copy".
pause
