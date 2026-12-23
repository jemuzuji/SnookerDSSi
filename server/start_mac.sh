#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"

echo "========================================================="
echo "  SnookerDSSi AR Visual Anchor Server (macOS M1 Edition)"
echo "========================================================="

if ! command -v python3 >/dev/null 2>&1; then
  echo "[ERROR] ไม่พบ python3 กรุณาติดตั้ง Python 3.10+"
  exit 1
fi

if [ ! -d ".venv" ]; then
  echo "[1/3] กำลังสร้าง Virtual Environment (.venv)..."
  python3 -m venv .venv
fi

echo "[2/3] กำลังติดตั้งไลบรารี (FastAPI + OpenCV)..."
source .venv/bin/activate
pip3 install --quiet --upgrade pip
pip3 install --quiet -r requirements.txt

echo ""
echo "[3/3] กำลังเปิดเซิร์ฟเวอร์ที่ http://localhost:8765"
echo "========================================================="
echo " วิธีให้มือถือเชื่อมต่อผ่าน HTTPS (ฟรี):"
echo " เปิด Terminal อีกหน้าต่างแล้วรัน:"
echo "   cloudflared tunnel --url http://localhost:8765"
echo " (ถ้ายังไม่มี cloudflared รัน: brew install cloudflared)"
echo "========================================================="
echo ""

uvicorn main:app --host 0.0.0.0 --port 8765
