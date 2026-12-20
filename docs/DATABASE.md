# ฐานข้อมูลของ backend

`backend/db.py` เลือกที่เก็บข้อมูล order, เครดิต, cache ของ AI และ log การใช้ token

| `DATABASE_URL` | ที่เก็บ | ใช้เมื่อ |
|---|---|---|
| ตั้งค่าไว้ | PostgreSQL | ใช้งานจริง |
| ว่าง | ไฟล์ SQLite | พัฒนาและทดสอบ |

- ถ้าตั้ง `DATABASE_URL` ไว้แต่ต่อไม่ได้ ระบบตอบ 503 และไม่กลับไปใช้ SQLite
- ถ้ามี key จริงของ Omise แต่ไม่มี `DATABASE_URL` ทุกอย่างที่ใช้ฐานข้อมูลตอบ 503 รวม webhook และ `/ready` เพื่อไม่ให้ Omise คิดว่ารับเรื่องแล้ว ใช้ SQLite ได้เฉพาะเมื่อไม่มี key หรือ key ขึ้นต้นด้วย `skey_test_`
- ตารางสร้างและอัปเดตเองเมื่อ server ต่อฐานข้อมูลครั้งแรก ตาม `POSTGRES_MIGRATIONS` ห้ามแก้รายการที่ใช้กับฐานข้อมูลจริงแล้ว ให้เพิ่มรายการใหม่
- โค้ดเก่าไม่ทำงานกับฐานข้อมูลที่ใหม่กว่า
- ข้อมูลใน SQLite ไม่ถูกย้ายให้ เพราะยังไม่เคยมีลูกค้าจ่ายเงิน

ใช้ `/health` เป็น health check สำหรับ restart และใช้ `/ready` สำหรับแจ้งเตือน เพราะการ restart ไม่ช่วยเมื่อฐานข้อมูลล่ม

## ทดสอบ

```bash
cd backend
pip install -r requirements-dev.txt
TEST_DATABASE_URL=postgresql://postgres:...@localhost:5432/nextbrain_test python -m pytest
```

ข้อมูลทั้งหมดในฐานข้อมูลนี้จะถูกลบ ชื่อจึงต้องลงท้ายด้วย `_test` ถ้าไม่ตั้งค่านี้ จะทดสอบเฉพาะ SQLite ส่วน test การกู้คืนต้องมี `age`, `pg_dump`, `pg_restore` และ `psql`

## สำรอง

เครื่องที่รันต้องมี `age`, `psql`, `pg_dump` และ `pg_restore` เวอร์ชันหลักเดียวกับ server (เช่น 16 กับ 16) ถ้าไม่ตรง script จะหยุดและบอกเวอร์ชันที่ต้องใช้

1. สร้าง key ครั้งแรกครั้งเดียวบนเครื่องของเจ้าของระบบ: `age-keygen -o nextbrain-backup.key`
2. เก็บไฟล์ `.key` ไว้นอก server อย่างน้อยสองที่ ห้ามใส่ใน Git ถ้าหาย จะเปิดไฟล์สำรองไม่ได้เลย
3. สำรอง (`age1...` คือ public key):

```bash
cd backend
python scripts/db_report.py > report-before.json
BACKUP_AGE_RECIPIENT=age1... scripts/backup_db.sh ./backups
```

ถ้ามีรายการเกิดขึ้นระหว่างคำสั่งทั้งสอง ยอดจะต่างกันตามรายการนั้น ถ้าต้องการเทียบให้ตรง ให้หยุด backend ก่อน

ยังไม่มีการสำรองตามเวลาและการส่งไฟล์ไปเก็บนอก Render ต้องตั้งเมื่อเลือกบริการแล้ว และต้องเสร็จก่อนเปิดรับเงิน

## กู้คืน

ไฟล์สำรองไม่มี session และตัวนับโควตาฟรี หลังกู้คืนทุกคนต้องเข้าสู่ระบบใหม่ และโควตาของวันนั้นเริ่มนับใหม่

1. ปิดการเติมเงิน (`BILLING_CHECKOUT_ENABLED=false`) และหยุด backend
2. สร้างฐานข้อมูลใหม่ที่ว่าง ห้ามกู้ทับของเดิม
3. กู้และตรวจยอด:

```bash
cd backend
TARGET_DATABASE_URL=postgresql://... scripts/restore_db.sh <ไฟล์>.dump.age nextbrain-backup.key
DATABASE_URL=postgresql://... python scripts/db_report.py
```

4. ยอดต้องตรงกับ `report-before.json` และ `paid_without_credits`, `credits_without_payment`, `refunds_without_deduction`, `overspent_purchases` ต้องเป็น 0 ถ้า `unfinished_jobs` ไม่ใช่ 0 ระบบจะคืนเครดิตของงานเหล่านั้นให้เองหลังเปิด backend
5. ตรวจรายการที่จ่ายหลังเวลาสำรองกับหน้า Omise ก่อน เพราะไฟล์สำรองไม่มีรายการเหล่านั้น การให้ Omise ส่ง webhook ซ้ำไม่ช่วย เพราะหา order ไม่เจอ ให้รัน `scripts/payments.py reconcile --days N --apply` โดย N มากกว่าจำนวนวันนับจากเวลาสำรอง ระบบจะสร้าง order ที่หายและให้เครดิตโดยไม่ซ้ำ (ดู [PAYMENTS.md](PAYMENTS.md))
6. เปลี่ยน `DATABASE_URL` เปิด backend ตรวจ `/ready` แล้วจึงเปิดเติมเงิน

เมื่อมีรายการจริงใน PostgreSQL แล้ว ห้ามย้อนกลับไปใช้ SQLite
