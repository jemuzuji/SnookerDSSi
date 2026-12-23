@echo off
setlocal
cd /d "%~dp0"

echo =========================================================
echo   SnookerDSSi AR Visual Anchor Server - Windows Edition
echo =========================================================
echo.

set "PY_CMD="
where python >nul 2>nul
if not errorlevel 1 set "PY_CMD=python"
if not defined PY_CMD (
    where py >nul 2>nul
    if not errorlevel 1 set "PY_CMD=py -3"
)

if not defined PY_CMD (
    echo [ERROR] Python not found. Please install Python 3.10+ and check "Add Python to PATH".
    pause
    exit /b 1
)

if not exist ".venv\Scripts\python.exe" (
    echo [1/3] Creating Python virtual environment...
    %PY_CMD% -m venv .venv
    if errorlevel 1 (
        echo [ERROR] Failed to create virtual environment.
        pause
        exit /b 1
    )
)

echo [2/3] Installing dependencies...
".venv\Scripts\python.exe" -m pip install --upgrade pip -q
".venv\Scripts\python.exe" -m pip install -r requirements.txt
if errorlevel 1 (
    echo [ERROR] Failed to install packages.
    pause
    exit /b 1
)

echo.
echo [3/3] Starting AR Visual Anchor Server on 0.0.0.0:8765 ...
echo Open another terminal and run: cloudflared tunnel --url localhost:8765
echo.
".venv\Scripts\python.exe" -m uvicorn main:app --host 0.0.0.0 --port 8765
pause
