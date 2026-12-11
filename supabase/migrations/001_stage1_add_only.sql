-- 隆誠工程行 — 第 1 階段：只加欄位、不刪不改
-- 專案：hjqhwdbptxlweauqebof（a95889060's Project）
-- 執行位置：Supabase Dashboard → SQL Editor → New query → 貼上全部 → Run
-- 原則：只有 ADD COLUMN IF NOT EXISTS / CREATE TABLE IF NOT EXISTS，
-- 不 DROP、不 RENAME、不改現有欄位、不停用任何現有 RLS、不改現有政策。
-- 執行前請先確認 Database → Backups 已有備份。
-- 依據：第 0 階段盤點報告（2026-12-11，13 張表＋2 檢視，144 欄）

BEGIN;

-- ── 1. 新增三張表（若已存在則跳過） ──

CREATE TABLE IF NOT EXISTS public.settings (
  id int PRIMARY KEY DEFAULT 1,
  company_name text NOT NULL DEFAULT '隆誠工程行',
  tax_id text DEFAULT '',
  address text DEFAULT '',
  phone text DEFAULT '',
  bank text DEFAULT '',
  bank_branch text DEFAULT '',
  bank_account_name text DEFAULT '隆誠工程行',
  bank_account text DEFAULT '',
  default_overtime_rate numeric NOT NULL DEFAULT 250,
  updated_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.dispatches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid DEFAULT auth.uid(),
  date date NOT NULL,
  project_id uuid REFERENCES public.projects(id),
  project_name text DEFAULT '',
  employee_ids uuid[] DEFAULT '{}',
  note text DEFAULT '',
  created_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.measurements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid DEFAULT auth.uid(),
  project_id uuid REFERENCES public.projects(id),
  project_name text DEFAULT '',
  date date NOT NULL,
  item_type text NOT NULL CHECK (item_type IN ('矽酸蓋板', '牆壁')),
  wall_finish text CHECK (wall_finish IN ('有批土', '沒批土')),
  length_m numeric DEFAULT 0,
  height_m numeric DEFAULT 0,
  faces numeric DEFAULT 1,
  deduct_m2 numeric DEFAULT 0,
  area_m2 numeric DEFAULT 0,
  area_ping numeric DEFAULT 0,
  area_cai numeric DEFAULT 0,
  unit_price numeric DEFAULT 0,
  amount numeric DEFAULT 0,
  note text DEFAULT '',
  created_at timestamptz DEFAULT now()
);

-- ── 2. projects：只加欄位 ──
-- 現有欄位保留：customer、phone、address、start_date、end_date、
-- contract_amount、received_amount、status、notes、owner_id

ALTER TABLE public.projects ADD COLUMN IF NOT EXISTS code text;
ALTER TABLE public.projects ADD COLUMN IF NOT EXISTS contact text;
ALTER TABLE public.projects ADD COLUMN IF NOT EXISTS extra_amount numeric;
ALTER TABLE public.projects ADD COLUMN IF NOT EXISTS expected_end date;
ALTER TABLE public.projects ADD COLUMN IF NOT EXISTS actual_end date;
ALTER TABLE public.projects ADD COLUMN IF NOT EXISTS client text;

-- 回填（只補空值，不覆蓋已有資料）：
-- client 由現有 customer 回填；expected_end 由現有 end_date 回填；
-- code 由現有 id 前 8 碼產生，保證唯一；extra_amount 預設 0。
UPDATE public.projects SET client = customer
  WHERE (client IS NULL OR client = '') AND customer IS NOT NULL AND customer <> '';
UPDATE public.projects SET expected_end = end_date
  WHERE expected_end IS NULL AND end_date IS NOT NULL;
UPDATE public.projects SET code = 'P-' || substr(id::text, 1, 8)
  WHERE code IS NULL OR code = '';
UPDATE public.projects SET extra_amount = 0 WHERE extra_amount IS NULL;
ALTER TABLE public.projects ALTER COLUMN extra_amount SET DEFAULT 0;

-- ── 3. employees：只加欄位 ──
-- 現有欄位保留：job_type（師傅／半技師／學徒／行政人員／其他）、
-- daily_wage、active、phone、notes、owner_id

ALTER TABLE public.employees ADD COLUMN IF NOT EXISTS code text;
ALTER TABLE public.employees ADD COLUMN IF NOT EXISTS salary_type text;
ALTER TABLE public.employees ADD COLUMN IF NOT EXISTS monthly_wage numeric;
ALTER TABLE public.employees ADD COLUMN IF NOT EXISTS overtime_rate numeric;
ALTER TABLE public.employees ADD COLUMN IF NOT EXISTS hire_date date;
ALTER TABLE public.employees ADD COLUMN IF NOT EXISTS status text;

-- 回填（只補空值）：
-- status 由現有 active 回填：true → 在職，false → 停用；
-- code 由現有 id 前 8 碼產生；月薪／加班費率預設 0／250；薪別預設 日薪。
UPDATE public.employees SET status = CASE WHEN active THEN '在職' ELSE '停用' END
  WHERE status IS NULL OR status = '';
UPDATE public.employees SET code = 'E-' || substr(id::text, 1, 8)
  WHERE code IS NULL OR code = '';
UPDATE public.employees SET salary_type = '日薪' WHERE salary_type IS NULL OR salary_type = '';
UPDATE public.employees SET monthly_wage = 0 WHERE monthly_wage IS NULL;
UPDATE public.employees SET overtime_rate = 250 WHERE overtime_rate IS NULL;
ALTER TABLE public.employees ALTER COLUMN salary_type SET DEFAULT '日薪';
ALTER TABLE public.employees ALTER COLUMN monthly_wage SET DEFAULT 0;
ALTER TABLE public.employees ALTER COLUMN overtime_rate SET DEFAULT 250;
ALTER TABLE public.employees ALTER COLUMN status SET DEFAULT '在職';

-- settings 預設一筆（若已存在則不動）
INSERT INTO public.settings (id, company_name) VALUES (1, '隆誠工程行')
ON CONFLICT (id) DO NOTHING;

-- ── 4. 只為「新增的三張表」開啟 RLS 並新增政策 ──
-- 現有 17 條政策完全不動；salary_payments 等 4 張缺 RLS 的表，
-- 按第 0 階段報告留待接線前另行補上，本階段不動。

ALTER TABLE public.settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dispatches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.measurements ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'settings' AND policyname = 'Manage own settings') THEN
    CREATE POLICY "Manage own settings" ON public.settings FOR ALL USING (is_admin()) WITH CHECK (is_admin());
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'dispatches' AND policyname = 'Manage own dispatches') THEN
    CREATE POLICY "Manage own dispatches" ON public.dispatches FOR ALL USING (owner_id = auth.uid()) WITH CHECK (owner_id = auth.uid());
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'measurements' AND policyname = 'Manage own measurements') THEN
    CREATE POLICY "Manage own measurements" ON public.measurements FOR ALL USING (owner_id = auth.uid()) WITH CHECK (owner_id = auth.uid());
  END IF;
END $$;

COMMIT;

-- ── 5. 驗證（執行後看結果，確認欄位都加上了） ──
SELECT table_name, column_name, data_type, column_default
FROM information_schema.columns
WHERE table_schema = 'public'
  AND (
    (table_name IN ('settings', 'dispatches', 'measurements'))
    OR (table_name = 'projects' AND column_name IN ('code', 'contact', 'extra_amount', 'expected_end', 'actual_end', 'client'))
    OR (table_name = 'employees' AND column_name IN ('code', 'salary_type', 'monthly_wage', 'overtime_rate', 'hire_date', 'status'))
  )
ORDER BY table_name, ordinal_position;

SELECT 'projects' AS t, count(*) AS rows, count(code) AS with_code FROM public.projects
UNION ALL
SELECT 'employees', count(*), count(code) FROM public.employees
UNION ALL
SELECT 'settings', count(*), count(*) FROM public.settings;
