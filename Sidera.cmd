@echo off
rem Starts Sidera and opens it in your browser. Close this window to stop it.
title Sidera
cd /d "%~dp0"
netstat -ano | findstr /r /c:":4680 .*LISTENING" >nul
if not errorlevel 1 (
  echo Sidera is already running. Opening it.
  start "" http://localhost:4680
  exit /b
)
if not exist "web\dist\index.html" call npm run build
start "" /b cmd /c "timeout /t 4 /nobreak >nul & start http://localhost:4680"
node server\main.ts
pause
