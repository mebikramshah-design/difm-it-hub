@echo off
rem Stops the public review copy (tunnel + demo server on port 3200). Your real system on port 3000 keeps running.
taskkill /f /im cloudflared.exe >nul 2>&1
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:":3200 .*LISTENING"') do taskkill /f /t /pid %%p >nul 2>&1
taskkill /f /fi "WINDOWTITLE eq IT Hub review*" >nul 2>&1
if exist "%~dp0review-demo\PUBLIC-LINK.txt" del "%~dp0review-demo\PUBLIC-LINK.txt"
echo Review copy stopped. The public link no longer works.
timeout /t 3 >nul
