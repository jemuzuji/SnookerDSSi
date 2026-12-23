@echo off
setlocal
cd /d "%~dp0"

echo =========================================================
echo   SnookerDSSi AR Visual Anchor Server - Windows Edition
echo =========================================================
echo.

set "PY_CMD="

py -3 --version >nul 2>nul
if not errorlevel 1 set "PY_CMD=py -3"

if not defined PY_CMD (
    python --version >nul 2>nul
    if not errorlevel 1 set "PY_CMD=python"
)

if not defined PY_CMD (
    for %%P in (
        "%LOCALAPPDATA%\Programs\Python\Python313\python.exe"
        "%LOCALAPPDATA%\Programs\Python\Python312\python.exe"
        "%LOCALAPPDATA%\Programs\Python\Python311\python.exe"
        "%LOCALAPPDATA%\Programs\Python\Python310\python.exe"
        "C:\Program Files\Python312\python.exe"
        "C:\Program Files\Python311\python.exe"
    ) do (
        if not defined PY_CMD if exist %%P set "PY_CMD=%%P"
    )
)

if not defined PY_CMD (
    echo [ERROR] Python 3 not found.
    echo Run in PowerShell: winget install -e --id Python.Python.312
    echo Then close and reopen PowerShell and run .\start_windows.bat again.
    pause
    exit /b 1
)

if not exist ".venv\Scripts\python.exe" (
    echo [1/3] Creating Python virtual environment using %PY_CMD% ...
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
echo Opening clean Cloudflare Tunnel link window...
start "SnookerDSSi Tunnel Link" cmd /c start_tunnel.bat
echo.
".venv\Scripts\python.exe" -m uvicorn main:app --host 0.0.0.0 --port 8765
pause
