# 第 3 階段對照文件：新版 App ↔ 既有 Supabase 表

> 只有說明文件，**不是 SQL，不要在 SQL Editor 執行**。
> 本階段只改本機程式碼（`src/`），沒有動資料庫、沒有新增／修改任何表或政策。
> 專案：hjqhwdbptxlweauqebof（https://hjqhwdbptxlweauqebof.supabase.co）
> 依據：第 0 階段盤點報告（`~/workspace/supabase-stage0-report.md`，13 張表＋2 檢視，144 欄）
> ＋第 1 階段 `001_stage1_add_only.sql`＋第 2 階段 RLS（政策總數 22 條）。

## 一、為什麼不改 `supabase/schema.sql`

`supabase/schema.sql` 是舊版設計，與既有資料庫**不符**，且 `CREATE TABLE IF NOT EXISTS`
會靜默保留舊結構、`CREATE POLICY` 沒有 `IF NOT EXISTS` 會報錯，所以：

- 不要執行它，也不要把它改成重建舊表。
- 它錯的地方（以第 0 階段報告為準）：
  - `attendances`（複數）→ 既有表是 `attendance`（單數）
  - `receipts` → 既有表是 `payments`（工程收款）
  - `quotes`（items 用 jsonb）→ 既有表是 `quotations`（逐項列，一列一個品項）
  - `employees` 含 `login_name` / `password_hash` → 員工帳號在 `staff_credentials` 獨立表
  - `salary_payments.signature_url` → 既有欄位是 `signature_data`（text）
  - `employees.auth_user_id`、出勤 `photo_url` 等欄位既有表根本沒有
- 正確對照由程式碼 `src/lib/mapping.ts`（轉換）＋`src/lib/remote.ts`（讀寫）實作。

## 二、表名對照（App 內部舊稱 → Supabase 既有表名）

| App 內部（`DB` 欄位） | Supabase 表 | 說明 |
|---|---|---|
| `projects` | `projects` | 同名；第 1 階段加 code、contact、extra_amount、expected_end、actual_end、client |
| `employees` | `employees` | 同名；第 1 階段加 code、salary_type、monthly_wage、overtime_rate、hire_date、status |
| `attendances` | `attendance` | **單數**，不要用 attendances |
| `dispatches` | `dispatches` | 第 1 階段新增表 |
| `measurements` | `measurements` | 第 1 階段新增表 |
| `expenses` | `expenses` | 同名 |
| `receipts` | `payments` | **工程收款**，不要用 receipts |
| `quotes` | `quotations` | **逐項列**，不要用 quotes |
| `payments`（薪資發放） | `salary_payments` | 簽名在 signature_data |
| `settings` | `settings` | 第 1 階段新增表，id＝1 單筆 |

## 三、欄位對照與假設（標「假設」者尚未以 Dashboard 驗證，不要當定論）

### projects
既有：name、customer、phone、address、start_date、end_date、contract_amount、
received_amount、status、notes、owner_id。
對照：`client` 同時寫 `client` 與 `customer`（第 1 階段回填邏輯相同）；
`expectedEnd` 寫 `expected_end`，同時回寫 `end_date`（舊欄位語意相同）；
`received_amount` **不寫入**（由 payments 加總而來，避免重複計算）。

### employees
既有：name、phone、job_type、daily_wage、active、notes、owner_id。
對照：App `position`「半技工」↔ 既有 `job_type`「半技師」；
`status`（在職／離職／停用）與 `active` 雙向同步（在職＝true，其餘＝false）。
帳號／密碼雜湊**不在此表**，在 `staff_credentials`（username、password_hash、enabled，
以 employee_id 關聯），由 staff-auth Edge Function 管理。

### attendance（單數）
既有：employee_id、project_id、work_date、work_days、daily_wage、overtime_pay、
total_wage、notes、work_period、overtime_hours、approval_status、submitted_by、
approved_by、approved_at、owner_id。
對照：App 出勤類型換算 `work_days`（全天 1、半天 0.5、加班 0）；
`daily_wage` 寫入出勤當時的日薪快照（不隨後調薪改變）；
`total_wage`＝正常工資＋加班費；`work_period` 由計薪期（6–20／21–隔月 5）算出；
狀態 待審核／已審核／已退回 ↔ pending／approved／rejected。

### dispatches / measurements
第 1 階段新增表，欄位與 App 幾乎 1:1（dispatches：date、project_id、project_name、
employee_ids uuid[]、note；measurements：length_m、height_m、faces、deduct_m2、
area_m2、area_ping、area_cai、unit_price、amount、item_type、wall_finish）。
App measurements 的 `width` 欄位舊表沒有，只留本機。

### expenses
既有：project_id、expense_date、category、item_name、supplier、quantity、unit、
unit_price、total_amount、paid、notes、owner_id。
對照：App `item`→item_name、`price`→unit_price、`amount`→total_amount；
`unit` 無對應值，寫入時省略（欄位可空）。

### payments（工程收款；App 內部稱 receipts）
既有：project_id、payment_type、request_date、due_date、requested_amount、
received_amount、received_date、payment_method、notes、owner_id。
對照：App `stage`→payment_type、`amount`→requested_amount；
**假設**：status 已收款／部分收款時 received_amount＝本次金額、received_date＝請款日期，
未請款／已請款時 received_amount＝0；payment_method 沿用 App 原值（現金／轉帳／支票，
舊表此欄為自由文字）。舊表沒有「請款狀態」欄位，狀態與備註以 JSON 包在 notes
（`__longcheng_receipt__` envelope），讀回時解析；沒有 envelope 的舊列，
以 received_amount＞0 推斷為「已收款」，否則「未請款」。

### quotations（報價是逐項列）
既有：project_id、item_name、description、quantity、unit、unit_price、total_amount、
notes、owner_id。**沒有報價單頭欄位**（code、date、client、稅率、版本、狀態）。
對照：一個報價單＝多列，每列一個品項；單頭資訊以 JSON 包在每列的 notes
（`__longcheng_quote__` envelope），讀回時依 envelope 的 code 分組；
沒有 envelope 的舊列，以 project_id＋建立日期合併為一張（盡力而為）。

### salary_payments
既有：employee_id、amount、payment_date、payment_type（預設 'salary'）、
payment_method（預設 'cash'）、notes、signature_data、signed_at、owner_id。
對照：簽名存 `signature_data`（簽名 data URL 文字），**不是 signature_url**，
只在老闆端顯示；`owner_id` 無預設值，寫入時明確帶上。
**假設**：payment_method 取值為 'cash'／'bank_transfer'（舊表只有預設值 'cash'，
未見檢查條件約束，實際可接受值待以 Dashboard 驗證；若後端拒寫，發薪同步會報錯並顯示在設定頁）。

### settings
第 1 階段新增表，欄位 1:1（company_name、tax_id、address、phone、bank、bank_branch、
bank_account_name、bank_account、default_overtime_rate），id＝1 upsert。

## 四、檢視（唯讀，前端不重算總數）

- `project_summary`：contract_amount、quotation_total、labor_cost、expense_cost、
  received_total、estimated_profit（＝合約金額－出勤工資－支出）。首頁顯示檢視的預估利潤。
- `employee_salary_summary`：total_work_days、total_overtime_hours、total_salary、
  total_paid、total_advance、unpaid_salary。薪資頁顯示檢視的薪資總數。
- 勞務成本（出勤工資）與實際發薪是不同統計，不可重複計入工程成本；財務頁維持分開計算。

## 五、登入接線

- 管理員：Supabase Auth Email＋密碼 → staff-management Edge Function `check`
  確認 admin_accounts 有該使用者，失敗就登出。App 內不再建立管理員帳號
  （管理員須先在 Supabase Dashboard → Authentication 建立使用者）。
- 師傅：staff-auth Edge Function `login`（中文帳號、六位數密碼）。
  鎖定（錯 5 次鎖 15 分鐘）在伺服器端 staff_credentials；
  本機 hashPassword／checkLock／recordFail／clearLock 已刪除。
  `login` 回 503 時顯示「員工登入尚未開放」，不是錯誤。
  記住登入：staff-auth 依 remember 決定效期（30 天／12 小時），token 存本機，
  開啟時以 `validate_session` 驗證。
- 員工帳號管理（新增／重設密碼／停用／啟用／強制登出）：staff-auth `manage_account`
 （須管理員 Bearer token），密碼固定六位數；新增員工時先等員工列同步完成再建帳號。

## 六、已知缺口（未解決，需使用者確認或後端配合）

1. **Edge Function CORS 只允許舊版網域**（已解決，2026-12-11 17:22）：staff-auth
   與 staff-management 已改為只允許兩個完整來源
   https://longcheng-app.a95889060.workers.dev 與
   https://longcheng-v2.pages.dev，不設 *，其他來源回 403。單次部署預覽子網域
   （例如 24e25cf2.longcheng-v2.pages.dev）不在清單內，不能用來登入測試，
   一律用主網址 https://longcheng-v2.pages.dev。
2. **員工登入尚未開放**（已解決，2026-12-11）：`STAFF_LOGIN_ENABLED` 已設為 true，
   師傅可用中文帳號＋六位數密碼登入；鎖定（錯 5 次鎖 15 分鐘）在伺服器端。
3. **員工端雲端資料讀取／寫入沒有端點**（已解決，2026-12-11，見
   supabase/functions/staff-auth/index.ts）：staff-auth 新增 `my_data`（自己的
   員工資料＋施工中／未開工工地＋自己的出勤紀錄）與 `submit_attendance`（打卡寫入
   雲端，狀態待審核），皆以 Bearer staff token 經 `staff_validate_session`
   驗證，owner_id／employee_id 一律以 session 為準，不信任前端傳值；防重複
   （同一天同一工地同一類型已有 pending／approved 回 409）；日薪／加班費以
   employees 表當時費率快照寫入。師傅登入／恢復 session 後前端呼叫 `my_data`，
   打卡改走 `submit_attendance`；老闆端「出勤派工」已有審核按鈕，資料上雲端後
   即可看到待審核並審核通過。部署前須先確認資料庫備份狀態。
4. **上午／下午半天無法區分**：既有 attendance 只有 work_days（0.5），沒有上下午欄位；
   0.5 天讀回時一律視為上午半天。如需區分，需另加欄位（資料庫變更，待確認）。
5. **照片不上雲端**：既有 attendance、expenses 沒有照片欄位；出勤照片與支出收據照片
   目前只留本機（localStorage 快取），雲端重載後會遺失。正式做法是 Supabase Storage
   儲存桶（未做）。
6. **報價單頭與請款狀態靠 notes JSON envelope**：quotations、payments 舊表沒有單頭／狀態
   欄位，現以 notes 包 JSON 保留；舊資料（第 0 階段前寫入、無 envelope 者）讀回時
   以 project_id＋日期合併，可能分組不準；刪除這類舊報價單時可能殘留列。
7. **payment_method 取值未驗證**：salary_payments 的 'bank_transfer' 與 payments 的
   方法文字皆為假設（見 §三），若後端有檢查條件約束而拒寫，同步錯誤會顯示在設定頁。
8. **本機舊短 id**：localStorage 舊資料的短字串 id 寫不進 uuid 欄位，第一次同步時
   由程式換成新 uuid 並同步修正本機參照（含外鍵）；新紀錄一律用 `crypto.randomUUID()`。
9. **GPS、LINE、原生 PDF／Excel 未做**：維持現狀（報價用瀏覽器列印存 PDF，
   LINE 需另行申請官方帳號；出勤匯出 CSV）。
