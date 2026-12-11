# 隆誠工程行－油漆工程管理 App（獨立部署版）

黑黃專業工程風，繁體中文、新台幣、台灣時區 UTC+8。管理員與師傅權限分離，師傅只看得到自己的出勤，領薪簽名只在老闆端顯示。

## 第 3 階段狀態（2026-12-11，程式接線已完成，未上線、未推送）

- **已接線**：新版 Vite App 從 localStorage 改接既有 Supabase 專案
  `hjqhwdbptxlweauqebof`，表名一律用既有舊名（`attendance` 單數、`payments` 工程收款、
  `quotations` 逐項列、`salary_payments` 簽名存 `signature_data` 文字），
  對照層見 `src/lib/mapping.ts`，完整對照與缺口見
  `supabase/migrations/002_stage3_mapping.md`（說明文件，不是 SQL，不要執行）。
- **管理員登入**：Supabase Auth Email＋密碼，登入後打 staff-management Edge Function
  `check` 確認 admin_accounts，失敗就登出；App 內不再建立管理員帳號。
  寫入一律帶 `owner_id`（多管理員隔離，沿用既有 RLS）。
- **師傅登入**：走 staff-auth Edge Function（中文帳號、六位數密碼），鎖定在伺服器端；
  伺服器 `STAFF_LOGIN_ENABLED` 目前為 false，程式會顯示「員工登入尚未開放」。
- **統計讀檢視**：工程預估利潤讀 `project_summary`、薪資總數讀
  `employee_salary_summary`，前端不重算總數；勞務成本與實際發薪分開計算。
- **本機模式保留**：未填 `VITE_SUPABASE_URL`／`VITE_SUPABASE_ANON_KEY` 時仍可建置、
  開啟與本機試用；設定頁誠實顯示「已連接／未設定」。
- **已知限制**：Edge Function CORS 只允許舊版與新版兩個完整網域（不設 *）；師傅打卡已可上雲端
  （staff-auth `my_data`／`submit_attendance`，見 `supabase/functions/staff-auth/index.ts`）；
  上午／下午半天讀回時一律視為上午半天；照片不上雲端；GPS、LINE、原生 PDF／Excel 未做。
  詳見「尚未完全做到」與 `002_stage3_mapping.md` §六。

## 已實作（對照需求）

- **登入與權限**：老闆 Supabase Auth Email＋密碼（登入後以 staff-management `check`
  確認管理員身分）；師傅中文帳號＋六位數數字密碼（staff-auth Edge Function，
  伺服器端鎖定：連續錯誤 5 次鎖 15 分鐘）；記住登入（管理員由 supabase-js 留存
  session，師傅 token 30 天／12 小時）；離職／停用立即無法登入；師傅端只看得到
  自己的出勤，領薪簽名只在老闆端顯示。
- **計薪期**：每月 6–20 號一期、21 號–隔月 5 號一期（`src/lib/payPeriod.ts`），師傅查詢顯示天數與可領金額。
- **出勤**：全天／上午半天／下午半天／加班，加班時數自填；防重複回報；同一天跨工地可各記半天；同一天正常工數超過 1 工提醒老闆；審核後員工不可改。
- **薪資**：日薪 ×1、半天 ×0.5、加班時數 × 管理員設定的加班費率；月薪不套用日薪公式；未付薪資自動計算。
- **發薪簽收**：任意日期、可全額／部分／預支、同日多次、現金／轉帳；員工在老闆手機上手寫簽名，簽名與付款紀錄永久關聯，僅老闆端「簽名紀錄」可見。
- **工程／員工／報價／丈量／支出／請款／財務／照片／設定／備份**：均可實際新增、查詢、計算、儲存。丈量固定選項為矽酸蓋板、牆壁（有批土／沒批土），含 m²↔坪（÷3.305785）↔才（×36）換算，可一鍵帶入報價單。報價含稅 5% 自動計算，可用瀏覽器列印匯出 PDF。
- **PWA**：`manifest.webmanifest`＋ Service Worker（vite-plugin-pwa），可加入手機主畫面。

## 尚未完全做到、需你確認的限制

1. **LINE 傳送報價單**：App 內不直接串 LINE，請先列印存 PDF 再用 LINE 傳送（需 LINE 官方帳號另行申請）。
2. **照片雲端儲存**：目前照片以本機上傳暫存；既有 `attendance`、`expenses` 表沒有照片欄位，正式做法是改用 Supabase Storage 儲存桶（未做）。
3. **月薪制細算**：月薪員工的勞健保、請假扣薪等細則未內建，請依公司規定在薪資頁人工確認。
4. **正式 PDF／Excel 報表**：報價與薪資明細可用瀏覽器列印存 PDF；出勤可匯出 CSV 在 Excel 製圖，尚未內建伺服器端 Excel 產生器。
5. **員工登入**：`STAFF_LOGIN_ENABLED` 已設為 true，師傅可用中文帳號＋六位數密碼登入；鎖定（錯 5 次鎖 15 分鐘）在伺服器端。
6. **Edge Function CORS**：staff-auth、staff-management 只允許兩個完整來源 `https://longcheng-app.a95889060.workers.dev` 與 `https://longcheng-v2.pages.dev`，不設 *，其他來源回 403；單次部署預覽子網域不在清單內，一律用主網址測試。
7. **師傅打卡上雲端**：staff-auth 新增 `my_data`（自己的員工資料＋施工中／未開工工地＋自己的出勤紀錄）與 `submit_attendance`（打卡寫入雲端，狀態待審核），皆以 Bearer staff token 經 `staff_validate_session` 驗證；老闆在「出勤派工」即可看到待審核並審核通過。部署前須先確認資料庫備份狀態。
8. **欄位對照缺口**：上午／下午半天讀回一律視為上午半天；報價單頭與請款狀態靠 notes JSON envelope 保留；`salary_payments.payment_method` 的 `bank_transfer` 取值為假設，待驗證。詳見 `supabase/migrations/002_stage3_mapping.md` §六。
9. **GPS 打卡未做**：出勤不記錄時間與位置（依既定規則，師傅打卡不記錄時間）。

## 1. Supabase 專案（沿用既有專案，不要新建、不要執行 schema.sql）

1. 沿用既有專案 `hjqhwdbptxlweauqebof`（https://hjqhwdbptxlweauqebof.supabase.co）。
2. 第 1 階段（只加欄位）與第 2 階段（補 RLS）已在 Supabase Dashboard 執行完成，政策總數 22 條。
3. **不要執行 `supabase/schema.sql`**：它是舊版設計（`attendances`、`receipts`、`quotes`、`employees` 含 login_name／password_hash、`signature_url`），與既有表不符；正確對照見 `supabase/migrations/002_stage3_mapping.md`。
4. Settings → API，抄下 Project URL 與 anon public key，填進 `.env`（`VITE_SUPABASE_URL`、`VITE_SUPABASE_ANON_KEY`）。**不要把 service_role key 放進前端。**
5. 管理員帳號：先在 Supabase Dashboard → Authentication 建立使用者，並確認 `admin_accounts` 有對應 `user_id`，再用該 Email 登入 App。

## 2. 本機執行

```bash
cd long-cheng-standalone
cp .env.example .env
# 編輯 .env，填入 VITE_SUPABASE_URL 與 VITE_SUPABASE_ANON_KEY
npm install
npm run dev
# 開 http://localhost:5173
```

未填 Supabase 時為本機模式（localStorage），方便先試用（登入頁有「本機試用」入口）；填好後請重新整理，設定頁會顯示「已連接 Supabase」。

第一次使用（已設定 Supabase）：用 Supabase Auth 建立的管理員 Email 登入，再到員工管理新增師傅（預設密碼 123456，請立即重設為六位數；員工登入帳號由 staff-auth 建立在 `staff_credentials`）。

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
src/lib/supabase.ts  src/lib/store.ts  src/lib/mapping.ts  src/lib/remote.ts  src/lib/auth.ts
supabase/migrations/001_stage1_add_only.sql  supabase/migrations/002_stage3_mapping.md
supabase/schema.sql（舊版結構，留作對照，勿執行）  supabase/seed.sql（示範資料，勿直接用）
README.md
```
