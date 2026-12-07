@echo off
REM THARAA - start the local app (Windows). Needs Docker Desktop.
cd /d "%~dp0"
set PORT=%THARAA_PORT%
if "%PORT%"=="" set PORT=3000
docker info >nul 2>&1
if errorlevel 1 (
  echo Docker is not running. Open Docker Desktop, wait until it says Running, then try again.
  pause
  exit /b 1
)
echo Starting THARAA - the first start builds the app and takes a few minutes...
docker compose up -d --build --wait
if errorlevel 1 (
  echo Start failed. See: docker compose logs app
  pause
  exit /b 1
)
echo THARAA is running: http://localhost:%PORT%
start "" http://localhost:%PORT%
pause
