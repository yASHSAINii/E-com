@echo off
rem Starts the server, the worker, the shop and the admin panel, each in its own window.
if not exist "%~dp0server\.env" (
  echo server\.env is missing. See GUIDE.md, sections 9 and 14.
  pause
  exit /b 1
)
if not exist "%~dp0server\node_modules" (
  echo Please run "npm install" in server, client and admin first.
  pause
  exit /b 1
)
start "1 Server" /D "%~dp0server" cmd /k npm run dev
start "2 Worker - codes appear here" /D "%~dp0server" cmd /k npm run worker
start "3 Shop" /D "%~dp0client" cmd /k npm run dev
start "4 Admin panel" /D "%~dp0admin" cmd /k npm run dev
timeout /t 8 /nobreak >nul
start "" http://localhost:5173
start "" http://localhost:5174
