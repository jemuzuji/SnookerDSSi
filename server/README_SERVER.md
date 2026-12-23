# SnookerDSSi — AR Visual Anchor Server (Windows / RX 580)

เซิร์ฟเวอร์ช่วยจับคู่ภาพห้องจริงระหว่างเครื่อง **หัวห้อง (Host)** และ **เครื่องเพื่อน (Guest)** เพื่อให้โต๊ะสนุกเกอร์ 3D วางทับกันในตำแหน่งและทิศทางเดียวกันบนเว็บ

## วิธีติดตั้งและรันบน Windows (ใช้เวลา ~2 นาที)

### 1. ติดตั้ง Python 3.10 ขึ้นไป
- ดาวน์โหลดจาก [python.org](https://www.python.org/downloads/) (ตอนติดตั้งติ๊กถูก **Add Python to PATH**)

### 2. กดเปิดเซิร์ฟเวอร์
- เข้าโฟลเดอร์ `server/` แล้วดับเบิลคลิก **`start_windows.bat`**
- สคริปต์จะสร้าง `.venv`, ติดตั้ง FastAPI + OpenCV และเปิดเซิร์ฟเวอร์ที่พอร์ต `8765` ให้อัตโนมัติ

### 3. เปิดลิงก์ HTTPS ให้มือถือเข้าถึงได้ (Cloudflare Tunnel ฟรี)
- ติดตั้ง `cloudflared` (เปิด PowerShell / CMD):
  ```powershell
  winget install Cloudflare.cloudflared
  ```
- รันคำสั่งเปิดอุโมงค์ HTTPS:
  ```powershell
  cloudflared tunnel --url http://localhost:8765
  ```
- คัดลอกลิงก์ที่ได้ เช่น `https://xxxx-xxxx.trycloudflare.com`

### 4. ใช้งานในเกม SnookerDSSi
1. **เครื่องหัวห้อง**: เข้าโหมด `📱 2 เครื่อง AR` → วางลิงก์ `https://xxxx.trycloudflare.com` ในช่อง **AR Server URL** (ระบบจะจำไว้และส่งต่อให้เครื่องเพื่อนอัตโนมัติ!)
2. เข้าหน้าวางโต๊ะ AR → ส่องกล้องไปที่พื้น/มุมห้องที่ต้องการวางโต๊ะ → กด **`☁️ บันทึกจุด AR Server (Host)`**
3. **เครื่องเพื่อน**: ส่องกล้องไปที่บริเวณห้องเดียวกัน → กด **`☁️ ซิงก์ภาพห้อง AR Server`**
4. เซิร์ฟเวอร์จะจับคู่ภาพและคำนวณมุมกล้อง 6DoF ส่งกลับมาจัดตำแหน่งโต๊ะให้ตรงกับหัวห้องทันที!

*(หมายเหตุ: ถ้าต้องการเปิดใช้ GPU DirectML สำหรับ AMD RX 580 8GB เพิ่มเติมในอนาคต สามารถติดตั้ง `pip install onnxruntime-directml` ใน `.venv` ได้เลย)*
