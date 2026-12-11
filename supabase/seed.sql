-- 隆誠工程行：示範資料（DEMO，正式使用請先刪除）
-- 密碼皆為 123456 的 SHA-256 雜湊示意，正式請由管理員在 App 內重設。
-- 注意：以下 password_hash 僅為佔位，實際登入前請在 App 員工管理重設密碼。
insert into public.employees (code, name, phone, position, salary_type, daily_wage, monthly_wage, overtime_rate, hire_date, status, login_name, password_hash)
values
  ('E-001', '王師傅', '0912345678', '師傅', '日薪', 3100, 0, 250, '2024-01-06', '在職', '王師傅', 'sha256:demo-placeholder-reset-in-app'),
  ('E-002', '李學徒', '0923456789', '學徒', '日薪', 1800, 0, 200, '2025-06-01', '在職', '李學徒', 'sha256:demo-placeholder-reset-in-app')
on conflict (code) do nothing;

insert into public.projects (code, name, client, address, start_date, contract_amount, status)
values
  ('LC-001', '松德88 油漆工程', '陳先生', '台北市信義區松德路88號', '2026-12-06', 150000, '施工中'),
  ('LC-002', '雞肉飯店面油漆', '林老闆', '台北市大安區', '2026-12-10', 80000, '未開工')
on conflict (code) do nothing;
