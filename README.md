# NextBrain Chart

🔗 **Live Demo:** https://chart.nextbrainth.com

แดชบอร์ดกราฟ Real-time (2×2) สำหรับ `USTECm`, `US500m`, `XAUUSDm`, `EURUSDm`
ข้อมูลจาก MetaTrader 5 → FastAPI (REST + WebSocket) → Vela (`@luxalgo/vela`, dark theme)

```
MT5 Terminal ──(IPC)── backend/server.py (Windows) ──REST/WS── frontend (Vite) ── Vela workspace
```

## ข้อกำหนด
- Windows + MT5 Terminal **เปิดและ login ค้างไว้** (แพ็กเกจ `MetaTrader5` ใช้ได้เฉพาะ Windows)
- Python 3.10+ (ฝั่ง Windows), Node 18+ (Windows หรือ WSL2 ก็ได้)
- ใน MT5: Tools → Options → Expert Advisors → ไม่จำเป็นต้องเปิด Algo Trading, แต่ symbol ต้องอยู่ใน Market Watch ได้ (backend เรียก `symbol_select` ให้เอง)

## วิธีง่ายที่สุดบน Windows
1. เปิด MT5 แล้ว login
2. ดับเบิลคลิก **`start-mt5.bat`** (ครั้งแรกติดตั้งให้เอง ใช้เวลาไม่กี่นาที) แล้วเปิดสองหน้าต่างที่ขึ้นมาค้างไว้
3. หน้าเว็บเปิดเอง กด **MT5** ที่แถบบน

รายชื่อ symbol อ่านจาก Market Watch ของโบรกเกอร์เอง ไม่ต้องแก้ชื่อในโค้ด ถ้าไม่เห็นตัวที่ต้องการ ให้เพิ่มใน Market Watch แล้วสลับโหมดใหม่
ตัวเชื่อมนี้**อ่านอย่างเดียว ไม่มีคำสั่งส่งออเดอร์** และเปิดให้เฉพาะเครื่องนี้

## 1) รัน Backend (PowerShell บน Windows — ไม่ใช่ใน WSL)
```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
uvicorn server:app --host 127.0.0.1 --port 8000
```
(ถ้ารัน frontend ใน WSL2 แบบไม่มี mirrored networking ต้องใช้ `--host 0.0.0.0` ซึ่งทุกเครื่องในวง LAN จะอ่านประวัติเทรดได้)

ทดสอบ: <http://localhost:8000/api/health> → `{"connected":true,...}` และ
<http://localhost:8000/api/history?symbol=XAUUSDm&timeframe=15&limit=5>

ตัวแปรที่เลือกใช้ได้ (ใส่ใน `backend/.env` หรือตั้งก่อนรัน uvicorn):

| ตัวแปร | ความหมาย |
|---|---|
| `MT5_SERVER_UTC_OFFSET_HOURS` | ระบุ offset เวลาของโบรกเกอร์เอง (เช่น `3`) ถ้าไม่ตั้ง จะ auto-detect จาก tick ล่าสุด — ตอนตลาดปิดตรวจไม่ได้และจะใช้ 0 พร้อม warning |
| `MT5_PATH` | path ของ `terminal64.exe` ถ้ามีหลาย terminal |
| `MT5_BRIDGE_DISABLE_ALERTS` | `1` = ไม่ตรวจ alert และไม่ส่ง Telegram เลย `start-mt5.bat` ตั้งเป็น `1` ให้แล้ว ค่าที่ตั้งไว้ในสภาพแวดล้อมชนะค่าใน `backend/.env` |
| `MT5_LOGIN` / `MT5_PASSWORD` / `MT5_SERVER` | login เอง (ปกติไม่ต้อง ถ้า terminal login อยู่แล้ว) |

## 2) รัน Frontend
**บน Windows:**
```powershell
cd frontend
npm install
npm run dev
```
**บน WSL2 (Ubuntu 24.04):** WSL เห็น `localhost` ของ Windows ได้ก็ต่อเมื่อเปิด mirrored networking
(`%UserProfile%\.wslconfig` → `[wsl2]` `networkingMode=mirrored` แล้ว `wsl --shutdown`) ถ้าไม่เปิด ให้ชี้ไป IP ของ Windows host:
```bash
cd frontend
npm install
VITE_BACKEND=http://$(ip route show default | awk '{print $3}'):8000 npm run dev
```
กรณีนี้ (และเฉพาะกรณีนี้) ต้องเปิดตัวกลางให้เครื่องอื่นเรียกได้: รันด้วย `--host 0.0.0.0` และตั้ง env
`MT5_ALLOW_LAN=1` กับ `MT5_ALLOWED_HOSTS=<windows-ip>:8000` ไม่อย่างนั้นตัวกลางจะปฏิเสธ (มันตอบเฉพาะเครื่องนี้)
แล้วอนุญาต port 8000 ใน Windows Firewall (inbound, Private network):
```powershell
New-NetFirewallRule -DisplayName "MT5 bridge 8000" -Direction Inbound -LocalPort 8000 -Protocol TCP -Action Allow
```
เปิด <http://localhost:5173>

Vite proxy `/api` และ `/ws` ไปที่ backend จึงไม่ติด CORS

ตัวแปร env ฝั่ง frontend (วางไว้ใน `frontend/.env.local`, ดูตัวอย่างใน `frontend/.env.example`):

| ตัวแปร | ความหมาย |
|---|---|
| `VITE_BACKEND` | URL ของ backend (ค่าเริ่มต้น `http://localhost:8000`) |
| `VITE_API_BASE_URL` | URL ของ backend บน Render ถ้าไม่ตั้ง หน้าเว็บจะซ่อน AI อธิบาย โควตา การเข้าสู่ระบบ และเติมเครดิต ส่วนวิเคราะห์ SMC และวาดแผนที่ทำงานในเบราว์เซอร์สำหรับทุกคน |
| `VITE_IC_PARTNERS_URL` | ลิงก์ IC Markets cTrader partner/IB — ค่าเริ่มต้น `""` จะซ่อนปุ่ม/แบนเนอร์ทั้งหมด; เมื่อได้ลิงก์ที่อนุมัติแล้วให้ใส่ URL (`https://...`) ใน `.env.local` หรือ env ของ deploy แล้ว build ใหม่ |

### Security headers
`frontend/securityHeaders.js` สร้าง `dist/_headers` ให้ Cloudflare Pages ตอน build ถ้าเพิ่ม API ภายนอก ต้องเพิ่มที่อยู่ในไฟล์นี้ด้วย มิฉะนั้น test จะไม่ผ่าน
Content Security Policy เริ่มแบบรายงานใน console อย่างเดียว ตั้ง `CSP_ENFORCE=true` ใน env ของ Cloudflare Pages แล้ว build ใหม่เพื่อบังคับใช้ ลบค่านี้เพื่อกลับไปแบบรายงาน

BYOK (AI Quant) เก็บ API Key ของทุกค่าย (Gemini, DeepSeek, Claude (Anthropic), OpenAI, OpenRouter, Groq) ไว้ใน `localStorage` ของเบราว์เซอร์เท่านั้น ไม่มีคีย์ฝั่งเซิร์ฟเวอร์

## cTrader Open API OAuth (Backend Proxy)
ปุ่ม **Connect cTrader** และสถานะ Connected/Disconnected อยู่ในหน้าเว็บ; เมื่อ cTrader redirect กลับมาพร้อม `?code=...` หน้าเว็บจะส่ง code ไปแลก token ที่ backend proxy (`backend/main.py`) แล้วเก็บ `access_token`/`refresh_token` ใน `localStorage` (URL จะถูกล้าง `?code` อัตโนมัติ)

```powershell
# จากรากโปรเจกต์ — อ่านค่า CTRADER_CLIENT_SECRET จาก backend/.env เท่านั้น
uvicorn backend.main:app --reload --port 8000
```

- `GET /health` → `{"status":"ok"}` เมื่อโปรแกรมทำงาน, `GET /ready` → ตอบ 503 เมื่อฐานข้อมูลใช้ไม่ได้
- การเข้าสู่ระบบด้วย Google และสิทธิ์ admin: ดู [docs/LOGIN.md](docs/LOGIN.md)
- โควตาฟรีและการจำกัดการใช้งาน: ดู [docs/LIMITS.md](docs/LIMITS.md)
- การจ่ายเงิน การตามรายการที่หาย และการคืนเงิน: ดู [docs/PAYMENTS.md](docs/PAYMENTS.md)
- เครดิต การหัก การคืน และการปรับด้วยมือ: ดู [docs/CREDITS.md](docs/CREDITS.md)
- ฐานข้อมูล, การสำรอง และการกู้คืน: ดู [docs/DATABASE.md](docs/DATABASE.md)
- ปิดเป็นค่าเริ่มต้น เปิดด้วยค่า `true` ใน env ของ backend: `BILLING_CHECKOUT_ENABLED` (สร้างรายการเติมเงิน), `API_DOCS_ENABLED` (`/docs`, `/redoc`, `/openapi.json`)
- ต้องตั้ง `CTRADER_ENABLED=true` ใน `backend/.env` ก่อน มิฉะนั้น endpoint ด้านล่างจะตอบ 404
- `POST /api/ctrader/token` body `{"code":"..."}` → แลก token กับ `https://openapi.ctrader.com/apps/token`
- ต้องมี `frontend/.env` (หรือ `.env.local`) สำหรับ `VITE_CTRADER_CLIENT_ID`, `VITE_CTRADER_REDIRECT_URI`, `VITE_BACKEND_URL` — ห้ามใส่ `CTRADER_CLIENT_SECRET` ฝั่ง frontend เด็ดขาด
- `backend/.env` ถูก ignore โดย Git; ดูตัวอย่างคีย์ที่ `backend/.env.example` (ใส่ secret เฉพาะใน `.env` เท่านั้น)

## API
| | |
|---|---|
| `GET /api/history?symbol=&timeframe=&limit=&from=&to=` | แท่งเทียนเรียงเก่า→ใหม่ `{time(ms UTC, เวลาเปิดแท่ง), open, high, low, close, volume(tick volume)}`; `from`/`to` เป็น epoch ms |
| `GET /api/symbols` | รายการ symbol สำหรับ search |
| `WS /ws/stream/{symbol}/{timeframe}` | ส่งแท่งที่เปลี่ยน (แท่งที่เพิ่งปิด + แท่งที่กำลังวิ่ง) poll ทุก 0.5 วินาที |
| `GET /api/health` | สถานะการเชื่อมต่อ MT5 |

Timeframe รับได้ทั้งแบบ Vela (`1`,`15`,`60`,`240`,`1D`,`1W`,`1M`) และแบบอื่น (`1h`, `H4`, `D`) — mapping อยู่ใน `config.py`

## ข้อควรรู้
- MT5 เรียกผ่านโมดูลที่ไม่ thread-safe → ทุกการเรียกอยู่ใต้ `threading.Lock` และรันใน worker thread
- เวลา MT5 เป็นเวลาของเซิร์ฟเวอร์โบรกเกอร์ ไม่ใช่ UTC; backend แปลงเป็น UTC ให้ก่อนส่ง (ดูตาราง env ด้านบน)
- ปริมาณ (volume) คือ tick volume ของ MT5
- ใช้ `uvicorn` worker เดียว (อย่าใส่ `--workers N`) เพราะ terminal เป็น resource เดียว
- สถานะกราฟ (symbol, timeframe, indicators, drawings) ถูกเก็บใน localStorage (`persist: true`) — ถ้าอยากรีเซ็ต: `localStorage.clear()` ใน console

## Marks: เทรดของบอท + Liquidity Sweep
หมุดอยู่บนแถบเหนือแกนเวลา (`chart.marks`) แบ่งเป็น 2 กลุ่ม เปิด/ปิดได้ที่แผงมุมขวาล่าง (Trades / Sweeps, ปุ่ม ↻ รีเฟรช) หรือที่ Settings → Events ของแต่ละกราฟ — โหลดใหม่เมื่อเปลี่ยน symbol/timeframe และทุก 30 วินาที (อัปเดตเฉพาะเมื่อข้อมูลเปลี่ยน ตำแหน่งที่เลื่อนดูอยู่ไม่ขยับ)

| หมุด | สี |
|---|---|
| Entry Buy `B` / Entry Sell `S` | เขียว `#22c55e` / แดง `#ef4444` |
| TP `TP` / SL `SL` / ปิดมือ `X` | `#10b981` / `#f97316` / เทา |
| BSL Sweep / SSL Sweep | เหลือง `#eab308` / ม่วง `#a855f7` |

- **เทรด**: `GET /api/marks` อ่านจาก `mt5.history_deals_get` (ย้อนหลัง `days`, ค่าเริ่มต้น 7) แปลงเวลาเป็น UTC ด้วย offset เดียวกับ `/api/history` แยก TP/SL จาก `deal.reason`; P/L = profit + commission + swap + fee
- **สัญญาณ sweep**: เก็บใน `backend/signals.json` (ไม่มีไฟล์ = ไม่มีหมุด) แสดงบนทุก timeframe

### ทดสอบด้วย DEMO_MARKS (ตลาดปิด/ยังไม่มีเทรด)
```powershell
$env:DEMO_MARKS = "1"
uvicorn server:app --host 127.0.0.1 --port 8000
```
จะมีหมุดตัวอย่าง 6 จุด (BSL, SSL, Buy, TP, Sell, SL) วางบนแท่งสุดท้ายที่มีจริง จึงเห็นได้แม้วันเสาร์ เช็ค: `curl "http://localhost:8000/api/marks?symbol=USTECm&timeframe=15"`

### ให้บอทส่งสัญญาณ
```bash
curl -X POST http://localhost:8000/api/marks/signals -H "Content-Type: application/json" \
  -d '{"symbol":"XAUUSDm","side":"bsl","time":"2026-12-18T14:30:00Z","price":4350.2,"timeframe":"15","source":"fx_game_bot","note":"PDH sweep"}'
```
- `side`: `bsl` (กวาด high) หรือ `ssl` (กวาด low); `time`: epoch วินาที / epoch ms / ISO-8601 (UTC)
- ส่งเป็น list ได้; ถ้าใส่ `id` ซ้ำจะเขียนทับของเดิม (ไม่ใส่ = สร้างให้) ตอบกลับ `{"saved":[...]}`

### เทสต์ backend
```powershell
cd backend
pip install -r requirements-dev.txt
python -m pytest -q   # ใช้ MetaTrader5, Omise และ AI จำลอง ไม่ต้องมี terminal หรือ key
```

### เทสต์ frontend
```powershell
cd frontend
npm ci
npm test
```

## โหมดข้อมูล: Binance (Free) vs MT5
มุมขวาล่างมีสวิตช์ **`[ Binance (Free) | MT5 ]`** — ค่าเริ่มต้นคือ **Binance (Free)** ที่เปิดเว็บแล้วเห็นกราฟ Real-time ทันที ไม่ต้องเปิด MT5 และไม่ต้องรัน Backend

| | Binance (Free) | MT5 |
|---|---|---|
| Symbols (2×2, TF 15) | `PAXGUSDT` (ทอง), `BTCUSDT`, `ETHUSDT`, `SOLUSDT` | `USTECm`, `US500m`, `XAUUSDm`, `EURUSDm` |
| แหล่งข้อมูล | `BinanceProvider` ของ Vela (REST + WebSocket สาธารณะ ไม่ต้องมี API key) | Backend `backend/server.py` |
| ต้องรัน Backend | ไม่ต้อง | ต้อง (และเปิด MT5 Terminal) |
| Drawings | เก็บใน localStorage แยกตาม symbol | เหมือนกัน |
| Marks (เทรดบอท/Sweep) | ปิด (ข้อมูลมาจาก MT5 เท่านั้น) | เปิด |
| Price Alerts | ตรวจในเบราว์เซอร์ทุก 2 วินาที เก็บใน localStorage | ตรวจที่ Backend ทุก 1 วินาที + Telegram |

- กดสลับโหมดแล้วหน้าเว็บจะ reload เอง และจำโหมดล่าสุดใน `localStorage` (`vela.sourceMode` = `binance` | `mt5`)
- แต่ละโหมดมี workspace ที่บันทึกแยกกัน (`vela-workspace-binance` / `vela-workspace`) จึงไม่ปนกัน; drawings ของโหมด MT5 เดิมยังอยู่ครบ
- โหมด Binance ไม่เรียก Backend เลย (ไม่มี `ECONNREFUSED` ใน Console)
- **ข้อจำกัดของ Alerts ในโหมด Binance:** ทำงานเฉพาะตอนเปิดหน้าเว็บค้างไว้ และไม่มี Telegram (ต้องใช้ Backend); ราคาที่ใช้ตรวจมาจาก Binance public API (`data-api.binance.vision` → `api.binance.com` → `api.binance.us`) ถ้าเครือข่ายบล็อก Binance จะเงียบและไม่ trigger
- โหมด MT5 ใช้ Vite proxy ไปที่ `http://localhost:8000` ตามเดิม ถ้า Backend รันพอร์ตอื่น (เช่น 8001) ให้ตั้ง `VITE_BACKEND=http://localhost:8001` ก่อน `npm run dev`

### Deploy เป็น Static Site (ฟรี ไม่มี Backend)
โหมด Binance ใช้แค่ไฟล์ static จึง deploy ให้คนทั่วไปใช้ได้ฟรีบน GitHub Pages / Cloudflare Pages / Vercel / Netlify:
```bash
cd frontend
npm install
npm run build        # ได้โฟลเดอร์ frontend/dist
```
อัปโหลดโฟลเดอร์ `dist` (Build command: `npm run build`, Output: `dist`) — ถ้า host ใต้ sub-path (เช่น GitHub Pages `/repo/`) ให้ build ด้วย `npx vite build --base=/repo/`
ผู้เข้าชมจะเปิดมาที่โหมด Binance โดยอัตโนมัติ และไม่เห็นปุ่ม MT5

### MT5 บนเว็บจริง (โหมดเจ้าของ `?pro=1`)
บน `https://chart.nextbrainth.com/?pro=1` โหมด MT5 อ่านข้อมูลจากตัวกลางบนเครื่องของเจ้าของเองที่ `http://127.0.0.1:8000`
1. Windows: เปิด MT5 และ login ค้างไว้ แล้วรัน `uvicorn server:app --host 127.0.0.1 --port 8000` ในโฟลเดอร์ `backend`
2. เปิดเว็บ `?pro=1` กดปุ่ม MT5 ถ้า Chrome ถามว่าให้เว็บนี้เข้าถึงอุปกรณ์ในเครือข่ายภายในไหม ให้กดอนุญาต
3. ถ้าเชื่อมไม่ได้ จะมีแถบบอกสาเหตุและปุ่มกลับไปใช้ Binance

ตัวกลางยอมให้อ่านเฉพาะหน้าเว็บของเรา (`https://chart.nextbrainth.com` และ dev server ที่ localhost:5173 / 4173) ทั้ง HTTP และ WebSocket
เว็บอื่นที่เปิดอยู่ในเบราว์เซอร์อ่านราคาและประวัติเทรดไม่ได้ เปลี่ยนรายการได้ด้วย env `MT5_ALLOWED_ORIGINS` (คั่นด้วย `,`)
การเปิด `http://127.0.0.1:8000/api/health` จากแถบที่อยู่โดยตรงยังใช้ได้ตามเดิม
ตัวกลางตอบเฉพาะเครื่องนี้ (อุปกรณ์อื่นใน Wi-Fi เดียวกันถูกปฏิเสธ) และเฉพาะชื่อของเครื่องนี้ (127.0.0.1, localhost)
จึงกันเว็บที่แอบชี้ชื่อตัวเองมาที่เครื่องนี้ (DNS rebinding) ได้ด้วย ใช้ Chrome หรือ Edge (Safari อาจไม่ยอมให้เว็บ https เรียกเครื่องนี้)

## Drawings ถาวร (Persistent Drawings)
- `persist: true` ของ Vela เก็บ state ทั้งหมดลง `localStorage` (key `vela-workspace`) รวม drawings ของแต่ละกราฟ (เส้น, กล่อง, Fib, Text) — รีเฟรชหรือปิดเบราว์เซอร์แล้วไม่หาย
- Vela เก็บตาม **cell** ไม่ใช่ตาม symbol จึงมี `frontend/src/drawingsPerSymbol.js` เสริม: เซฟ drawings แยกตาม symbol (`vela.drawings.<symbol>`) และสลับชุดให้อัตโนมัติเมื่อเปลี่ยน symbol ในกราฟ
- ข้อมูลอยู่ใน localStorage ของเบราว์เซอร์/โปรไฟล์นั้น ถ้าล้างข้อมูลเบราว์เซอร์ drawings จะหาย

## Price Alerts (แจ้งเตือนราคา ไม่จำกัดจำนวน)
กดปุ่ม **Alerts** มุมขวาล่าง → เลือก Symbol (ค่าเริ่มต้นตามกราฟที่เลือกอยู่), เงื่อนไข, ราคา/โซน และ Note แล้วกด *Add alert*

| เงื่อนไข | ทริกเกอร์เมื่อ |
|---|---|
| `crosses_above` | ราคา (bid) ข้ามขึ้นเหนือระดับ |
| `crosses_below` | ราคา (bid) ข้ามลงใต้ระดับ |
| `enters_zone` | ราคาเข้าไปในช่วง `zone_low`–`zone_high` จากนอกโซน |

- ต้องมีราคาอย่างน้อย 2 ตัวอย่างจึงนับว่า "ข้าม" — alert ที่ตั้งตอนราคาอยู่เลยระดับแล้วจะไม่ยิงทันที
- เมื่อ trigger: สถานะเป็น `triggered`, มี Toast มุมขวาบน + เสียงเตือน (Web Audio, ปุ่ม Mute/Test ใน Drawer) และส่ง Telegram ถ้าตั้งค่าไว้ กด **Reset** เพื่อให้กลับมา active
- Backend เช็กทุก 1 วินาที เฉพาะ symbol ที่มี alert active; ข้อมูลเก็บที่ `backend/alerts.json` (สร้างเอง, ไฟล์เสียจะถือว่าว่าง) — alerts รันบน backend จึงยังทำงานแม้ปิดหน้าเว็บ (Telegram ยังส่ง)

### ตั้งค่า Telegram (ไม่บังคับ)
1. คุยกับ `@BotFather` → `/newbot` เพื่อรับ token
2. ส่งข้อความหา bot สักครั้ง แล้วเปิด `https://api.telegram.org/bot<TOKEN>/getUpdates` เพื่อดู `chat.id`
3. ตั้งตัวแปรก่อนรัน uvicorn (ห้ามใส่ลงในโค้ด/commit):
```powershell
$env:TELEGRAM_BOT_TOKEN = "123456:ABC..."
$env:TELEGRAM_CHAT_ID   = "123456789"
uvicorn server:app --host 127.0.0.1 --port 8000
```
ถ้าไม่ตั้งสองตัวนี้ ระบบข้ามการส่ง Telegram อย่างเงียบๆ (ยังมี Popup + เสียงบนหน้าเว็บ) ตัวแปรอื่น: `ALERTS_FILE` เปลี่ยนที่เก็บไฟล์

### Alert from Drawing (สร้าง Alert จากรูปวาด)
1. วาด **Horizontal Line / Horizontal Ray / Rectangle (Box) / Fib Retracement** บนกราฟ (ใส่ข้อความ text ในรูปวาดไว้ได้ — จะกลายเป็น Note)
2. คลิกกราฟช่องนั้นให้เป็นช่องที่เลือกอยู่ → เปิด Drawer **Alerts** → กด **Alert from Drawing** → คลิกรูปวาดจากรายการ
3. ระบบเติมฟอร์มให้อัตโนมัติ แล้วกด *Add alert* ได้เลย (แก้ค่าก่อนบันทึกได้)

| รูปวาด | ผลที่ได้ |
|---|---|
| Horizontal Line / Ray | ราคาจากเส้น; เส้นอยู่เหนือราคาล่าสุด → `crosses_above`, ต่ำกว่า → `crosses_below` |
| Rectangle / Box | `enters_zone` โดย `zone_low`/`zone_high` = ราคาต่ำสุด/สูงสุดของกล่อง |
| Fib Retracement | เลือกระดับจาก dropdown (`0`, `0.236`, `0.382`, `0.5`, `0.618`, `0.705`, `0.786`, `1` + เลเวลที่เปิดอยู่ในรูปวาด) แล้วได้ `crosses_above`/`crosses_below` ตามราคาล่าสุด |

- ราคาของแต่ละเลเวล Fib คำนวณตามที่ Vela วาดจริง (ค่าเริ่มต้น `reverse: false` → ratio 0 อยู่ที่จุดที่ 2, ratio 1 อยู่ที่จุดที่ 1)
- Alert ที่สร้างจากรูปวาดจะเก็บ `drawing_id` และ `drawing_type` (`hline`, `hray`, `box`, `fibretracement:<ratio>`) และแสดงแท็ก `[Line]` `[Ray]` `[Box]` `[Fib 0.618]` ในรายการ
- Alert คือสำเนา ณ ตอนที่สร้าง: ถ้าภายหลังขยับหรือลบรูปวาด Alert จะไม่ตามไปด้วย
- ฟิลด์ `drawing_id` / `drawing_type` เป็น optional ใน `POST/PATCH /api/alerts`

### Alerts API
| | |
|---|---|
| `GET /api/alerts?symbol=` | รายการ alerts |
| `POST /api/alerts` | สร้าง `{symbol, condition, price \| zone_low+zone_high, note}` |
| `PATCH /api/alerts/{id}` | แก้ราคา/เงื่อนไข/โน้ต หรือ `status` (`active`/`disabled`; ตั้ง `active` ซ้ำ = reset) |
| `DELETE /api/alerts/{id}` | ลบ |
| `WS /ws/alerts` | event `{type:"alert_triggered", alert, message}` |
