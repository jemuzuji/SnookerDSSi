# SnookerDSSi — Web 3D AR Snooker

เกมสนุ๊กเกอร์ 3 มิติบนเว็บในมุมมอง **AR เดินรอบโต๊ะจริง (1:1 Scale)** สร้างด้วย HTML5, CSS3 และ ES Modules (`Three.js`, `PeerJS`, `QRCode.js`, Web Audio API) เล่นได้ทันทีผ่านเบราว์เซอร์บนมือถือ, iPad และคอมพิวเตอร์ หรือ deploy บน GitHub Pages โดยไม่ต้องมีเซิร์ฟเวอร์เกม

## ฟีเจอร์หลัก

### โต๊ะสนุ๊กเกอร์ 3 มิติสเกลจริง 1:1
- **ขนาดโต๊ะ 3 ระดับ:** `8 ฟุต` (2.44 × 1.22 ม., 6 ขา), `10 ฟุต` (3.05 × 1.52 ม., 6 ขา) และ `12 ฟุต` (3.66 × 1.83 ม., 8 ขา)
- **สไตล์โต๊ะ 3 แบบ:**
  - `Championship Mahogany` (ผ้าเขียวคลาสสิก โทนดำ–แดง)
  - `Minimal Oak` (มินิมอลกระจกฝ้าสไตล์ iOS AR)
  - `Smart Neon` (ขอบคาร์บอนไฟ LED ฟ้า ผ้าสีน้ำเงิน–เขียว)
- **จำนวนลูกแดง:** เลือกเล่นได้ทั้ง `6 แดง`, `10 แดง` และ `15 แดง`

### ระบบ AR เดินรอบโต๊ะ & การรองรับอุปกรณ์
- **WebXR 6DoF Hit-Test:** วางโต๊ะล็อคติดพื้นจริงบนอุปกรณ์ที่รองรับ WebXR (`immersive-ar`)
- **60fps Gyroscope World-Lock Fallback:** ใช้กล้องหลัง + เซนเซอร์ IMU สำหรับ iOS / iPadOS และเบราว์เซอร์ที่ยังไม่รองรับ WebXR
- **รองรับ iPad แนวนอนเต็มรูปแบบ:** ปรับสตรีมกล้องหลังเป็นแนวนอนอัตโนมัติ, คำนวณมุมหน้าจอด้วยแรงโน้มถ่วง (Gravity-backed Screen Angle) เพื่อป้องกันโต๊ะเอียง 90°, ปรับ FOV สำหรับจอแท็บเล็ต 4:3 และจัดวาง HUD แนวนอนให้กดถนัดมือ
- **ล็อคการซูมหน้าจอมือถือ:** ป้องกันการซูมเข้า-ออกโดยไม่ได้ตั้งใจจากการแตะ 2 ครั้ง (Double-tap), Pinch-zoom และ iOS Input Auto-Zoom

### การควบคุม ฟิสิกส์ และกติกาสนุ๊กเกอร์สากล
- **สลับโหมดเล็ง / เดินดูโต๊ะ:** ปุ่ม `🎯 เล็งแทง` และ `🚶 เดินดูโต๊ะ` แยกจังหวะเดินรอบโต๊ะกับการลากนิ้วเล็งมุมและดึงไม้คิวแทงอย่างอิสระ
- **ตัวเลือกจุดกระทบลูกขาวขยายใหญ่ (`220px`):** กดเปิดหน้าต่างเลือกจุดแทง Topspin / Backspin / Sidespin ได้ละเอียด
- **ฟิสิกส์ 3 มิติ & เสียงสังเคราะห์:** จำลองการหมุนลูก (Spin), การชิ่งขอบยาง และสร้างเสียงกระทบลูก/ไม้คิวแบบ Real-time ด้วย Web Audio API
- **กติกาสนุ๊กเกอร์สากล:**
  - ช่วงยังมีลูกแดง: ต้องแทงลูกแดงให้ลงก่อน จึงจะเลือกแทงลูกสีได้ (ลูกสีที่ลงจะถูกตั้งกลับจุดเดิม)
  - ช่วงเก็บสี (แดงหมดโต๊ะ): ต้องไล่แทงตามลำดับ **เหลือง (2) → เขียว (3) → น้ำตาล (4) → น้ำเงิน (5) → ชมพู (6) → ดำ (7)**
  - คำนวณฟาวล์ แต้มปรับ (4–7 แต้ม), นับเบรก และระบบวางลูกขาวในกรอบ D (`Ball in Hand`)

### โหมดการเล่น
- **VS Bot:** แข่งกับบอท AI เลือกความยากได้ 3 ระดับ (`Easy`, `Medium`, `Pro`)
- **2 Devices AR (Multiplayer):** เล่นข้ามเครื่อง 2 อุปกรณ์ผ่าน WebRTC (`PeerJS`) ด้วย Room Code / QR Code พร้อมซิงค์สถานะโต๊ะแบบ Real-time และรองรับการซิงค์พิกัดโต๊ะ AR ร่วมกันผ่าน AR Visual Anchor Server
- **Pass & Play:** สลับกันเล่นบนเครื่องเดียว

## โครงสร้างโปรเจกต์

```text
SnookerDSSi/
├── index.html              # หน้าเว็บหลัก, Lobby, HUD และ Modal ต่างๆ
├── styles.css              # สไตล์ Responsive, Mobile Zoom-Lock และ iPad Landscape HUD
├── src/
│   ├── main.js             # Game loop, AR/Gyro control, Aiming UI และ Multiplayer sync
│   ├── scene.js            # Three.js 3D table, balls, cue, lighting, WebXR & Camera stream
│   ├── physics.js          # 3D ball physics, spin, cushion collisions & pocket detection
│   ├── rules.js            # กติกาสนุ๊กเกอร์สากล (Red -> Color -> Yellow..Black clearance)
│   ├── bot.js              # ระบบ AI บอท 3 ระดับความยาก
│   ├── constants.js        # สเกลโต๊ะ 1:1, ตำแหน่งจุดตั้งลูก และค่าสี/คะแนน
│   ├── network.js          # WebRTC PeerJS Host/Guest networking
│   ├── audio.js            # Procedural Web Audio API sound effects
│   └── arAnchorClient.js   # Client เชื่อมต่อ AR Visual Anchor Server
└── server/                 # (ตัวเลือกเสริม) AR Visual Anchor Server สำหรับซิงค์ AR 2 เครื่อง
    ├── main.py             # FastAPI + OpenCV SIFT + RANSAC Essential Matrix
    ├── requirements.txt    # Python dependencies
    ├── start_windows.bat   # สคริปต์รันบน Windows (รองรับ AMD RX 580 / CPU)
    ├── start_mac.sh        # สคริปต์รันบน macOS (Apple Silicon / Intel)
    └── README_SERVER.md    # คู่มือการติดตั้งและใช้งานฝั่ง Server แบบละเอียด
```

## วิธีรันทดสอบบนเครื่อง (Local)

รันคำสั่งในโฟลเดอร์โปรเจกต์เพื่อเปิดเว็บเซิร์ฟเวอร์ (ไม่ต้องติดตั้ง `node_modules`):

```bash
python3 -m http.server 8080
```

จากนั้นเปิดเบราว์เซอร์ไปที่ `http://localhost:8080`

> หมายเหตุ: เบราว์เซอร์มือถือ/iPad บังคับใช้ **HTTPS** สำหรับการเปิดกล้อง (`getUserMedia`), Gyroscope และ WebXR แนะนำให้เปิดผ่าน **GitHub Pages** หรือสร้าง Tunnel ชั่วคราวด้วย `cloudflared tunnel --url http://localhost:8080`

## การเปิด AR Visual Anchor Server (ตัวเลือกเสริมสำหรับ 2 Devices AR)

หากต้องการให้มือถือ/iPad 2 เครื่องซิงค์ตำแหน่งโต๊ะ AR บนพื้นที่จริงตรงกันด้วยภาพจากกล้อง สามารถรัน Python Server บนเครื่องคอมพิวเตอร์แล้วเชื่อมผ่าน Cloudflare Tunnel (HTTPS) ได้ดังนี้:

### 1. รันเซิร์ฟเวอร์ (Port `8765`)
- **บน Windows:** ดับเบิลคลิกไฟล์ `server/start_windows.bat`
- **บน macOS (เช่น MacBook Air M1):**
  ```bash
  cd server
  ./start_mac.sh
  ```

### 2. เปิดลิงก์ HTTPS ด้วย Cloudflare Tunnel
เปิด Terminal อีกหน้าต่างแล้วรัน:
```bash
cloudflared tunnel --url http://localhost:8765
```
คัดลอกลิงก์ `trycloudflare.com` ที่ปรากฏใน Terminal ไปวางในช่อง **AR Visual Anchor Server URL** ในหน้าสร้างห้อง `2 Devices AR` ของเครื่อง Host (เครื่อง Guest ที่สแกนเข้าห้องจะได้รับ URL นี้อัตโนมัติ)

ดูรายละเอียดเพิ่มเติมและ Endpoints (`GET /health`, `POST /anchor/register`, `POST /anchor/localize`) ได้ที่ [server/README_SERVER.md](server/README_SERVER.md)
