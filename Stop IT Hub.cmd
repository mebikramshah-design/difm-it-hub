@echo off
rem Stops DIFM IT Hub (whatever is listening on port 3000).
set found=
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:":3000 .*LISTENING"') do (
  set found=1
  taskkill /f /t /pid %%p >nul 2>&1
)
taskkill /f /fi "WINDOWTITLE eq DIFM IT Hub server*" >nul 2>&1
if defined found (echo DIFM IT Hub stopped.) else (echo DIFM IT Hub was not running.)
timeout /t 3 >nul
