@echo off
title Public Finance System
echo Starting Public Finance System...
echo.

:: Start backend in a new window
start "Backend - Public Finance" cmd /k "cd /d "%~dp0backend" && npm run dev"

:: Small delay
timeout /t 2 /nobreak >nul

:: Start frontend in a new window
start "Frontend - Public Finance" cmd /k "cd /d "%~dp0frontend" && npm run dev"

echo Both servers are starting...
echo  Backend:  https://localhost:8000  (HTTPS/TLS - ECDHE, NIST curves)
echo  Frontend: https://localhost:5173  (open this address in the browser)
echo.
echo NOTE: with a self-signed certificate the browser shows a warning once;
echo       choose "Advanced" then "Proceed" to continue.
echo Close the opened terminal windows to stop the servers.
pause
