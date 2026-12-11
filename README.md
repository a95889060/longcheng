# 隆誠工程行－油漆工程管理 App（獨立部署版）

黑黃專業工程風，繁體中文、新台幣、台灣時區 UTC+8。管理員與師傅權限分離，師傅只看得到自己的出勤，領薪簽名只在老闆端顯示。

## 已實作（對照需求）

- **登入與權限**：老闆 Email＋高安全性密碼；師傅中文帳號＋六位數數字密碼；密碼 SHA-256 雜湊儲存（不存明文）；連續錯誤 5 次鎖定 15 分鐘；記住登入只存工作階段憑證；離職／停用立即無法登入；師傅端伺服器邏輯上只回傳自己的資料（Supabase RLS 見 `supabase/schema.sql`）。
- **計薪期**：每月 6–20 號一期、21 號–隔月 5 號一期（`src/lib/payPeriod.ts`），師傅查詢顯示天數與可領金額。
- **出勤**：全天／上午半天／下午半天／加班，加班時數自填；防重複回報；同一天跨工地可各記半天；同一天正常工數超過 1 工提醒老闆；審核後員工不可改。
- **薪資**：日薪 ×1、半天 ×0.5、加班時數 × 管理員設定的加班費率；月薪不套用日薪公式；未付薪資自動計算。
- **發薪簽收**：任意日期、可全額／部分／預支、同日多次、現金／轉帳；員工在老闆手機上手寫簽名，簽名與付款紀錄永久關聯，僅老闆端「簽名紀錄」可見。
- **工程／員工／報價／丈量／支出／請款／財務／照片／設定／備份**：均可實際新增、查詢、計算、儲存。丈量固定選項為矽酸蓋板、牆壁（有批土／沒批土），含 m²↔坪（÷3.305785）↔才（×36）換算，可一鍵帶入報價單。報價含稅 5% 自動計算，可用瀏覽器列印匯出 PDF。
- **PWA**：`manifest.webmanifest`＋ Service Worker（vite-plugin-pwa），可加入手機主畫面。

## 尚未完全做到、需你確認的限制

1. **LINE 傳送報價單**：App 內不直接串 LINE，請先列印存 PDF 再用 LINE 傳送（需 LINE 官方帳號另行申請）。
2. **照片雲端儲存**：目前照片以本機上傳暫存；正式 Supabase 上線後請改用 Storage 儲存桶（schema 已預留 `photo_url` / `receipt_url` / `signature_url`）。
3. **月薪制細算**：月薪員工的勞健保、請假扣薪等細則未內建，請依公司規定在薪資頁人工確認。
4. **正式 PDF／Excel 報表**：報價與薪資明細可用瀏覽器列印存 PDF；出勤可匯出 CSV 在 Excel 製圖，尚未內建伺服器端 Excel 產生器。

## 1. 建立 Supabase 專案

1. 到 https://supabase.com 建立免費專案（Free 方案即可起步）。
2. 左側 SQL Editor → New query，貼上 `supabase/schema.sql` 全部內容執行。
3. 需要示範資料再執行 `supabase/seed.sql`（示範員工密碼請在 App 內重設，正式使用請刪除示範資料）。
4. Settings → API，抄下 Project URL 與 anon public key。**不要把 service_role key 放進前端。**

## 2. 本機執行

```bash
cd long-cheng-standalone
cp .env.example .env
# 編輯 .env，填入 VITE_SUPABASE_URL 與 VITE_SUPABASE_ANON_KEY
npm install
npm run dev
# 開 http://localhost:5173
```

未填 Supabase 時為本機模式（localStorage），方便先試用；填好後請重新整理，設定頁會顯示「已連接 Supabase」。

第一次使用：先建立老闆帳號（Email＋8 碼以上密碼），再到員工管理新增師傅（預設密碼 123456，請立即重設為六位數）。

## 3. 建置與部署

```bash
npm run build
npm run preview
```

- **Vercel**：Import Git Repository → Framework 選 Vite → Environment Variables 加入 `VITE_SUPABASE_URL`、`VITE_SUPABASE_ANON_KEY` → Deploy。
- **Netlify**：New site from Git → Build command `npm run build`、Publish directory `dist` → 同樣加入上述兩個環境變數。
- 部署後用手機瀏覽器開網址 → 分享 → 加入主畫面，即為 PWA。

## 4. 推上 GitHub

```bash
git init
git add .
git commit -m "隆誠工程管理獨立版 v1.0.0"
git branch -M main
git remote add origin https://github.com/<你的帳號>/<你的 repo>.git
git push -u origin main
```

`.env` 已在 `.gitignore`，不會上傳金鑰。請先在 GitHub 建立空 repo，不要勾選 README，否則 push 會衝突。

## 5. 資料備份與移轉

- App 內「備份」頁可匯出完整 JSON、匯出出勤 CSV、匯入 JSON 還原。更換手機或停用 Muse 前務必先匯出。
- 從 Muse 版搬過來：先在 Muse 版備份頁匯出 JSON，再在本版備份頁匯入（欄位名稱相同者可直接對應，簽名圖以 data URL 形式保留）。

## 檔案結構

```
package.json  vite.config.ts  index.html  .env.example
public/manifest.webmanifest
src/main.tsx  src/App.tsx  src/index.css
src/lib/types.ts  src/lib/payPeriod.ts  src/lib/salary.ts
src/lib/supabase.ts  src/lib/store.ts
supabase/schema.sql  supabase/seed.sql
README.md
```
