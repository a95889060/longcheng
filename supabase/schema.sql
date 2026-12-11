-- 隆誠工程行－油漆工程管理 App：Supabase Schema
-- 在 Supabase Dashboard → SQL Editor 貼上整份執行。
-- 權限原則：管理員與員工完全隔離，員工只能看到自己的出勤；
-- 正式上線請啟用 Supabase Auth，並把 app_role / employee_id 寫入 JWT claims 再收緊以下範例原則。
-- 本檔案的 RLS 以「auth.uid() 對應 employees.auth_user_id」為設計，初期可用 service_role 搭配後端驗證。

create extension if not exists pgcrypto;

create table if not exists public.settings (
  id int primary key default 1,
  company_name text not null default '隆誠工程行',
  tax_id text default '', address text default '', phone text default '',
  bank text default '', bank_branch text default '',
  bank_account_name text default '隆誠工程行', bank_account text default '',
  default_overtime_rate numeric not null default 250,
  updated_at timestamptz default now()
);

create table if not exists public.employees (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,
  name text not null,
  phone text default '',
  position text not null default '師傅' check (position in ('師傅','半技工','學徒','其他')),
  salary_type text not null default '日薪' check (salary_type in ('日薪','月薪')),
  daily_wage numeric not null default 3100,
  monthly_wage numeric not null default 0,
  overtime_rate numeric not null default 250,
  hire_date date,
  status text not null default '在職' check (status in ('在職','離職','停用')),
  login_name text unique not null,
  password_hash text not null,
  auth_user_id uuid,
  note text default '',
  created_at timestamptz default now()
);

create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,
  name text not null,
  client text default '', contact text default '', phone text default '',
  address text default '',
  start_date date, expected_end date, actual_end date,
  contract_amount numeric not null default 0,
  extra_amount numeric not null default 0,
  status text not null default '施工中' check (status in ('未開工','施工中','暫停施工','已完工','已結案')),
  note text default '',
  created_at timestamptz default now()
);

create table if not exists public.attendances (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id),
  employee_name text not null,
  date date not null,
  project_id uuid references public.projects(id),
  project_name text default '',
  type text not null check (type in ('full','am_half','pm_half','overtime')),
  overtime_hours numeric not null default 0,
  note text default '',
  photo_url text,
  status text not null default '待審核' check (status in ('待審核','已審核','已退回')),
  created_at timestamptz default now(),
  unique (employee_id, date, project_id, type)
);

create table if not exists public.dispatches (
  id uuid primary key default gen_random_uuid(),
  date date not null,
  project_id uuid references public.projects(id),
  project_name text default '',
  employee_ids uuid[] default '{}',
  note text default ''
);

create table if not exists public.salary_payments (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id),
  employee_name text not null,
  date date not null,
  amount numeric not null check (amount > 0),
  method text not null check (method in ('現金','銀行轉帳')),
  note text default '',
  signature_url text not null,
  signed_at timestamptz default now(),
  created_at timestamptz default now()
);

create table if not exists public.quotes (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,
  date date not null,
  client text default '',
  project_id uuid references public.projects(id),
  project_name text default '',
  address text default '',
  items jsonb not null default '[]',
  tax_rate numeric not null default 0.05,
  note text default '', payment_terms text default '',
  version int not null default 1,
  status text not null default '草稿'
);

create table if not exists public.measurements (
  id uuid primary key default gen_random_uuid(),
  project_id uuid references public.projects(id),
  project_name text default '',
  date date not null,
  item_type text not null check (item_type in ('矽酸蓋板','牆壁')),
  wall_finish text check (wall_finish in ('有批土','沒批土')),
  length_m numeric default 0, height_m numeric default 0, faces numeric default 1, deduct_m2 numeric default 0,
  area_m2 numeric default 0, area_ping numeric default 0, area_cai numeric default 0,
  unit_price numeric default 0, amount numeric default 0,
  note text default ''
);

create table if not exists public.expenses (
  id uuid primary key default gen_random_uuid(),
  date date not null,
  project_id uuid references public.projects(id),
  project_name text default '',
  category text not null,
  item text not null,
  qty numeric default 1, price numeric default 0, amount numeric default 0,
  supplier text default '', paid boolean default true, note text default '', receipt_url text
);

create table if not exists public.receipts (
  id uuid primary key default gen_random_uuid(),
  project_id uuid references public.projects(id),
  project_name text default '',
  date date not null, expected_date date,
  amount numeric not null default 0,
  method text not null check (method in ('現金','轉帳','支票')),
  stage text default '',
  status text not null default '未請款' check (status in ('未請款','已請款','部分收款','已收款')),
  note text default ''
);

-- RLS（範例：先開啟，正式請依 Auth claims 收緊）
alter table public.employees enable row level security;
alter table public.projects enable row level security;
alter table public.attendances enable row level security;
alter table public.dispatches enable row level security;
alter table public.salary_payments enable row level security;
alter table public.quotes enable row level security;
alter table public.measurements enable row level security;
alter table public.expenses enable row level security;
alter table public.receipts enable row level security;
alter table public.settings enable row level security;

-- 管理員（service_role / 具 admin 角色者）可全權存取；以下僅為起步原則，
-- 員工端請一律走後端或 Supabase Edge Function 驗證，禁止員工直接讀取他人出勤、薪資、報價與財務。
-- 員工只能讀取自己的出勤（需 auth_user_id 對應 employees.auth_user_id）：
create policy "employee_read_own_attendance" on public.attendances for select
  using (exists (select 1 from public.employees e where e.id = attendances.employee_id and e.auth_user_id = auth.uid()));
create policy "employee_insert_own_attendance" on public.attendances for insert
  with check (exists (select 1 from public.employees e where e.id = attendances.employee_id and e.auth_user_id = auth.uid()));

insert into public.settings (id) values (1) on conflict (id) do nothing;
