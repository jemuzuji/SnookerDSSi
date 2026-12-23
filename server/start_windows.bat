@echo off
chcp 65001 >nul
title SnookerDSSi — AR Visual Anchor Server
echo =========================================================
echo   SnookerDSSi AR Visual Anchor Server (Windows Edition)
echo =========================================================
echo.

where python >nul 2>nul
if %errorlevel% neq 0 (
  echo [ERROR] ไม่พบ Python ในเครื่อง กรุณาติดตั้ง Python 3.10+ จาก https://www.python.org
  pause
  exit /b 1
)

if not exist ".venv" (
  echo [1/3] กำลังสร้าง Virtual Environment (.venv)...
  python -m venv .venv
)

echo [2/3] กำลังติดตั้งไลบรารี (FastAPI + OpenCV)...
call .venv\Scripts\activate.bat
pip install --quiet --upgrade pip
pip install --quiet -r requirements.txt

echo.
echo [3/3] กำลังเปิดเซิร์ฟเวอร์ที่ http://localhost:8765
echo.
echo =========================================================
echo  วิธีให้มือถือเชื่อมต่อผ่าน HTTPS (ฟรี):
echo  เปิด Command Prompt อีกหน้าต่างแล้วรันคำสั่งนี้:
echo    cloudflared tunnel --url http://localhost:8765
echo  แล้วคัดลอกลิงก์ https://xxxx.trycloudflare.com
echo  ไปวางในช่อง "AR Server URL" ในเกม SnookerDSSi!
echo =========================================================
echo.

uvicorn main:app --host 0.0.0.0 --port 8765
pause
