// 第 3 階段對照層：本 App 內部模型（camelCase）↔ 既有 Supabase 表（snake_case）。
// 依據：第 0 階段盤點報告（~/workspace/supabase-stage0-report.md，13 張表＋2 檢視，144 欄）
//      ＋第 1 階段 001_stage1_add_only.sql 新增的欄位。
// 原則：表名一律用既有舊名，絕不用 attendances / receipts / quotes；
//      不確定的欄位寫明「假設」，不要硬猜成定論（見 002_stage3_mapping.md）。
import type {
  Attendance, DB, Dispatch, Employee, EmployeeSalarySummaryRow, Expense,
  Measurement, Project, ProjectSummaryRow, Quote, Receipt, SalaryPayment, Settings,
} from './types'
import { periodForDate } from './payPeriod'
import { workDays } from './salary'

export const isUuid = (v: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v || '')

const num = (v: unknown, d = 0): number => {
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : d
}
const str = (v: unknown, d = ''): string => (v == null ? d : String(v))
const dateOrNull = (v: string): string | null => (v ? v : null)

// 職位對照：App「半技工」↔ 既有 job_type「半技師」（第 0 階段報告：
// job_type 取值為 師傅／半技師／學徒／行政人員／其他）。
const toJobType = (p: Employee['position']): string =>
  p === '半技工' ? '半技師' : p
const fromJobType = (j: string): Employee['position'] =>
  j === '半技師' ? '半技工' : j === '學徒' ? '學徒' : j === '其他' ? '其他' : '師傅'

// 出勤狀態對照：App 待審核／已審核／已退回 ↔ attendance.approval_status
// pending / approved / rejected（預設 pending）。
const toApproval = (s: Attendance['status']): string =>
  s === '已審核' ? 'approved' : s === '已退回' ? 'rejected' : 'pending'
const fromApproval = (s: string): Attendance['status'] =>
  s === 'approved' ? '已審核' : s === 'rejected' ? '已退回' : '待審核'

// ── projects ──────────────────────────────────────────────
// 既有欄位：name、customer、phone、address、start_date、end_date、
// contract_amount、received_amount、status、notes、owner_id；
// 第 1 階段新增：code、contact、extra_amount、expected_end、actual_end、client。
// received_amount 由 payments 加總而來，本 App 不寫入（避免與請款重複計算）。
export function toProjectRow(p: Project, ownerId: string): Record<string, unknown> {
  return {
    id: p.id, owner_id: ownerId, code: p.code, name: p.name,
    customer: p.client, client: p.client, contact: p.contact, phone: p.phone,
    address: p.address, start_date: dateOrNull(p.startDate),
    end_date: dateOrNull(p.expectedEnd), expected_end: dateOrNull(p.expectedEnd),
    actual_end: dateOrNull(p.actualEnd), contract_amount: p.contractAmount,
    extra_amount: p.extraAmount, status: p.status, notes: p.note,
  }
}
export function fromProjectRow(r: any): Project {
  return {
    id: str(r.id), code: str(r.code), name: str(r.name),
    client: str(r.client || r.customer), contact: str(r.contact), phone: str(r.phone),
    address: str(r.address), startDate: str(r.start_date),
    expectedEnd: str(r.expected_end || r.end_date), actualEnd: str(r.actual_end),
    contractAmount: num(r.contract_amount), extraAmount: num(r.extra_amount),
    status: (r.status as Project['status']) || '施工中', note: str(r.notes),
  }
}

// ── employees ─────────────────────────────────────────────
// 既有欄位：name、phone、job_type、daily_wage、active、notes、owner_id；
// 第 1 階段新增：code、salary_type、monthly_wage、overtime_rate、hire_date、status。
// 帳號／密碼雜湊不在此表（staff_credentials 獨立表，見 auth.ts）。
export function toEmployeeRow(e: Employee, ownerId: string): Record<string, unknown> {
  return {
    id: e.id, owner_id: ownerId, code: e.code, name: e.name, phone: e.phone,
    job_type: toJobType(e.position), daily_wage: e.dailyWage,
    active: e.status === '在職', notes: e.note, salary_type: e.salaryType,
    monthly_wage: e.monthlyWage, overtime_rate: e.overtimeRate,
    hire_date: dateOrNull(e.hireDate), status: e.status,
  }
}
export function fromEmployeeRow(r: any): Employee {
  const status = (r.status as Employee['status'])
    || (r.active === false ? '停用' : '在職')
  return {
    id: str(r.id), code: str(r.code), name: str(r.name), phone: str(r.phone),
    position: fromJobType(str(r.job_type, '師傅')),
    salaryType: (r.salary_type as Employee['salaryType']) || '日薪',
    dailyWage: num(r.daily_wage), monthlyWage: num(r.monthly_wage),
    overtimeRate: num(r.overtime_rate, 250), hireDate: str(r.hire_date),
    status, note: str(r.notes),
  }
}

// ── attendance（單數）─────────────────────────────────────
// 既有欄位：employee_id、project_id、work_date、work_days、daily_wage、
// overtime_pay、total_wage、notes、work_period、overtime_hours、
// approval_status、submitted_by、approved_by、approved_at、owner_id。
// 假設：加班紀錄的 work_days＝0、overtime_hours 為加班時數；
// total_wage 以出勤當時的日薪快照計算（daily_wage 快照寫入，不隨後調薪改變）。
// 已知缺口：舊表沒有「上午／下午半天」之分，work_days＝0.5 讀回時一律視為上午半天；
// 也沒有照片欄位，photoDataUrl 只留本機，不上雲端（見 002_stage3_mapping.md）。
export function toAttendanceRow(
  a: Attendance, ownerId: string, emp?: Employee,
): Record<string, unknown> {
  const daily = emp?.dailyWage ?? 0
  const rate = emp?.overtimeRate ?? 0
  const normalPay = Math.round(workDays(a) * daily)
  const otPay = Math.round((a.overtimeHours || 0) * rate)
  return {
    id: a.id, owner_id: ownerId, employee_id: a.employeeId, project_id: a.projectId || null,
    work_date: a.date, work_days: workDays(a), daily_wage: daily,
    overtime_pay: otPay, total_wage: normalPay + otPay, notes: a.note,
    work_period: periodForDate(a.date).key, overtime_hours: a.overtimeHours || 0,
    approval_status: toApproval(a.status),
  }
}
export function fromAttendanceRow(r: any, employeeName = '', projectName = ''): Attendance {
  const wd = num(r.work_days)
  // 0.5 天無法分辨上下午，依缺口說明一律讀為上午半天。
  const type: Attendance['type'] =
    num(r.overtime_hours) > 0 && wd === 0 ? 'overtime'
      : wd >= 1 ? 'full'
      : wd > 0 ? 'am_half'
      : 'overtime'
  return {
    id: str(r.id), employeeId: str(r.employee_id), employeeName,
    date: str(r.work_date), projectId: str(r.project_id), projectName,
    type, overtimeHours: num(r.overtime_hours), note: str(r.notes),
    status: fromApproval(str(r.approval_status, 'pending')),
    createdAt: str(r.created_at),
  }
}

// ── dispatches ────────────────────────────────────────────
// 第 1 階段新增表：date、project_id、project_name、employee_ids uuid[]、note、owner_id。
export function toDispatchRow(d: Dispatch, ownerId: string): Record<string, unknown> {
  return {
    id: d.id, owner_id: ownerId, date: d.date, project_id: d.projectId || null,
    project_name: d.projectName, employee_ids: d.employeeIds, note: d.note,
  }
}
export function fromDispatchRow(r: any): Dispatch {
  return {
    id: str(r.id), date: str(r.date), projectId: str(r.project_id),
    projectName: str(r.project_name), employeeIds: Array.isArray(r.employee_ids) ? r.employee_ids : [],
    note: str(r.note),
  }
}

// ── salary_payments ───────────────────────────────────────
// 既有欄位：employee_id、amount、payment_date、payment_type（預設 'salary'）、
// payment_method（預設 'cash'）、notes、signature_data、signed_at、owner_id
// （owner_id 無預設值，寫入時必須明確帶上）。
// 假設：payment_method 取值為 'cash' / 'bank_transfer'（舊表只有預設值 'cash'，
// 未見檢查條件約束，實際取值待以 Dashboard 驗證；若後端拒寫，見 002 缺口）。
export function toSalaryPaymentRow(p: SalaryPayment, ownerId: string): Record<string, unknown> {
  return {
    id: p.id, owner_id: ownerId, employee_id: p.employeeId, amount: p.amount,
    payment_date: p.date, payment_type: 'salary',
    payment_method: p.method === '銀行轉帳' ? 'bank_transfer' : 'cash',
    notes: p.note, signature_data: p.signatureData,
    signed_at: p.signedAt || new Date().toISOString(),
  }
}
export function fromSalaryPaymentRow(r: any, employeeName = ''): SalaryPayment {
  return {
    id: str(r.id), employeeId: str(r.employee_id), employeeName,
    date: str(r.payment_date), amount: num(r.amount),
    method: r.payment_method === 'bank_transfer' ? '銀行轉帳' : '現金',
    note: str(r.notes), signatureData: str(r.signature_data),
    signedAt: str(r.signed_at),
  }
}

// ── quotations（報價是「逐項列」）─────────────────────────
// 既有欄位：project_id、item_name、description、quantity、unit、unit_price、
// total_amount、notes、owner_id。沒有報價單頭（code / date / client / 稅率／版本／
// 狀態）欄位：單頭資訊以 JSON 包在每列的 notes（見 QUOTE_ENVELOPE_KEY），
// 讀回時依 envelope 分組；沒有 envelope 的舊列，以 project_id＋建立日期合併為一張
// （盡力而為，見 002_stage3_mapping.md）。
export const QUOTE_ENVELOPE_KEY = '__longcheng_quote__'
export interface QuoteEnvelope {
  [QUOTE_ENVELOPE_KEY]: { code: string; date: string; client: string; address: string; taxRate: number; version: number; status: string; paymentTerms: string; note: string }
}
export function quoteEnvelope(q: Quote): string {
  const env: QuoteEnvelope = {
    [QUOTE_ENVELOPE_KEY]: {
      code: q.code, date: q.date, client: q.client, address: q.address,
      taxRate: q.taxRate, version: q.version, status: q.status,
      paymentTerms: q.paymentTerms, note: q.note,
    },
  }
  return JSON.stringify(env)
}
export function parseQuoteEnvelope(notes: string): QuoteEnvelope[typeof QUOTE_ENVELOPE_KEY] | null {
  try {
    const o = JSON.parse(notes || '')
    return o && typeof o === 'object' && o[QUOTE_ENVELOPE_KEY] ? o[QUOTE_ENVELOPE_KEY] : null
  } catch { return null }
}
export function toQuotationRows(q: Quote, ownerId: string): Record<string, unknown>[] {
  return q.items.map(it => ({
    owner_id: ownerId, project_id: q.projectId || null, item_name: it.name,
    description: it.spec, quantity: it.qty, unit: it.unit, unit_price: it.price,
    total_amount: it.qty * it.price, notes: quoteEnvelope(q),
  }))
}
export function fromQuotationRows(rows: any[], projectName = ''): Quote[] {
  const groups = new Map<string, { env: any; items: any[]; projectId: string; created: string }>()
  for (const r of rows) {
    const env = parseQuoteEnvelope(str(r.notes))
    const key = env ? `env:${env.code}` : `legacy:${r.project_id}:${str(r.created_at).slice(0, 10)}`
    const g = groups.get(key) || { env, items: [], projectId: str(r.project_id), created: str(r.created_at) }
    g.items.push(r)
    groups.set(key, g)
  }
  return [...groups.values()].map((g, i) => ({
    id: g.env ? `q-${g.env.code}` : `q-legacy-${i}`,
    code: g.env?.code || `Q-?`,
    date: g.env?.date || g.created.slice(0, 10),
    client: g.env?.client || '', projectId: g.projectId, projectName,
    address: g.env?.address || '',
    items: g.items.map(it => ({
      name: str(it.item_name), spec: str(it.description), qty: num(it.quantity, 1),
      unit: str(it.unit, '坪'), price: num(it.unit_price),
    })),
    taxRate: (g.env?.taxRate ?? 0.05) as Quote['taxRate'],
    note: g.env?.note || '', paymentTerms: g.env?.paymentTerms || '',
    version: g.env?.version || 1,
    status: (g.env?.status as Quote['status']) || '草稿',
  }))
}

// ── measurements ──────────────────────────────────────────
// 第 1 階段新增表：project_id、project_name、date、item_type、wall_finish、
// length_m、height_m、faces、deduct_m2、area_m2、area_ping、area_cai、
// unit_price、amount、note、owner_id。App 的 width 欄位舊表沒有，只留本機。
export function toMeasurementRow(m: Measurement, ownerId: string): Record<string, unknown> {
  return {
    id: m.id, owner_id: ownerId, project_id: m.projectId || null, project_name: m.projectName,
    date: m.date, item_type: m.itemType,
    wall_finish: m.itemType === '牆壁' ? m.wallFinish || null : null,
    length_m: m.length, height_m: m.height, faces: m.faces, deduct_m2: m.deduct,
    area_m2: m.areaM2, area_ping: m.areaPing, area_cai: m.areaCai,
    unit_price: m.unitPrice, amount: m.amount, note: m.note,
  }
}
export function fromMeasurementRow(r: any): Measurement {
  return {
    id: str(r.id), projectId: str(r.project_id), projectName: str(r.project_name),
    date: str(r.date), itemType: (r.item_type as Measurement['itemType']) || '矽酸蓋板',
    wallFinish: (r.wall_finish as Measurement['wallFinish']) || undefined,
    length: num(r.length_m), height: num(r.height_m), width: 0, faces: num(r.faces, 1),
    deduct: num(r.deduct_m2), areaM2: num(r.area_m2), areaPing: num(r.area_ping),
    areaCai: num(r.area_cai), unitPrice: num(r.unit_price), amount: num(r.amount),
    note: str(r.note),
  }
}

// ── expenses ──────────────────────────────────────────────
// 既有欄位：project_id、expense_date、category、item_name、supplier、quantity、
// unit、unit_price、total_amount、paid、notes、owner_id。
// 已知缺口：舊表沒有收據照片欄位，receiptDataUrl 只留本機。
export function toExpenseRow(e: Expense, ownerId: string): Record<string, unknown> {
  return {
    id: e.id, owner_id: ownerId, project_id: e.projectId || null, expense_date: e.date,
    category: e.category, item_name: e.item, supplier: e.supplier,
    quantity: e.qty, unit_price: e.price, total_amount: e.amount,
    paid: e.paid, notes: e.note,
  }
}
export function fromExpenseRow(r: any, projectName = ''): Expense {
  return {
    id: str(r.id), date: str(r.expense_date), projectId: str(r.project_id), projectName,
    category: (r.category as Expense['category']) || '其他支出', item: str(r.item_name),
    qty: num(r.quantity, 1), price: num(r.unit_price), amount: num(r.total_amount),
    supplier: str(r.supplier), paid: r.paid !== false, note: str(r.notes),
  }
}

// ── payments（工程收款；App 內部稱 receipts）──────────────
// 既有欄位：project_id、payment_type、request_date、due_date、
// requested_amount、received_amount、received_date、payment_method、notes、owner_id。
// 舊表沒有「請款狀態」欄位：狀態與使用者備註以 JSON 包在 notes（見 RECEIPT_ENVELOPE_KEY）。
// 假設：status 已收款／部分收款時 received_amount＝本次金額、received_date＝請款日期；
// 未請款／已請款時 received_amount＝0。payment_method 沿用 App 原值（現金／轉帳／支票），
// 舊表此欄為自由文字，無檢查條件約束。
export const RECEIPT_ENVELOPE_KEY = '__longcheng_receipt__'
export function receiptEnvelope(r: Receipt): string {
  return JSON.stringify({ [RECEIPT_ENVELOPE_KEY]: { status: r.status, note: r.note } })
}
export function parseReceiptEnvelope(notes: string): { status: string; note: string } | null {
  try {
    const o = JSON.parse(notes || '')
    return o && typeof o === 'object' && o[RECEIPT_ENVELOPE_KEY] ? o[RECEIPT_ENVELOPE_KEY] : null
  } catch { return null }
}
export function toPaymentRow(r: Receipt, ownerId: string): Record<string, unknown> {
  const received = r.status === '已收款' || r.status === '部分收款'
  return {
    id: r.id, owner_id: ownerId, project_id: r.projectId || null,
    payment_type: r.stage, request_date: r.date,
    due_date: dateOrNull(r.expectedDate), requested_amount: r.amount,
    received_amount: received ? r.amount : 0,
    received_date: received ? r.date : null,
    payment_method: r.method, notes: receiptEnvelope(r),
  }
}
export function fromPaymentRow(r: any, projectName = ''): Receipt {
  const env = parseReceiptEnvelope(str(r.notes))
  const received = num(r.received_amount) > 0
  return {
    id: str(r.id), projectId: str(r.project_id), projectName,
    date: str(r.request_date), expectedDate: str(r.due_date),
    amount: num(r.requested_amount),
    method: (r.payment_method as Receipt['method']) || '轉帳',
    stage: str(r.payment_type, '訂金'),
    status: (env?.status as Receipt['status'])
      || (received ? '已收款' : '未請款'),
    note: env?.note ?? str(r.notes),
  }
}

// ── settings（第 1 階段新增表，id＝1 單筆）────────────────
export function toSettingsRow(s: Settings): Record<string, unknown> {
  return {
    id: 1, company_name: s.companyName, tax_id: s.taxId, address: s.address,
    phone: s.phone, bank: s.bank, bank_branch: s.bankBranch,
    bank_account_name: s.bankAccountName, bank_account: s.bankAccount,
    default_overtime_rate: s.defaultOvertimeRate, updated_at: new Date().toISOString(),
  }
}
export function fromSettingsRow(r: any): Settings {
  return {
    companyName: str(r.company_name, '隆誠工程行'), taxId: str(r.tax_id),
    address: str(r.address), phone: str(r.phone), bank: str(r.bank),
    bankBranch: str(r.bank_branch), bankAccountName: str(r.bank_account_name, '隆誠工程行'),
    bankAccount: str(r.bank_account), defaultOvertimeRate: num(r.default_overtime_rate, 250),
  }
}

// ── 檢視（唯讀）───────────────────────────────────────────
export function fromProjectSummaryRow(r: any): ProjectSummaryRow {
  return {
    project_id: str(r.project_id), owner_id: str(r.owner_id), project_name: str(r.project_name),
    contract_amount: num(r.contract_amount), quotation_total: num(r.quotation_total),
    labor_cost: num(r.labor_cost), expense_cost: num(r.expense_cost),
    received_total: num(r.received_total), estimated_profit: num(r.estimated_profit),
  }
}
export function fromEmployeeSalarySummaryRow(r: any): EmployeeSalarySummaryRow {
  return {
    employee_id: str(r.employee_id), owner_id: str(r.owner_id),
    employee_name: str(r.employee_name), active: r.active !== false,
    total_work_days: num(r.total_work_days), total_overtime_hours: num(r.total_overtime_hours),
    total_salary: num(r.total_salary), total_paid: num(r.total_paid),
    total_advance: num(r.total_advance), unpaid_salary: num(r.unpaid_salary),
  }
}

// 依 id 差異比對（同步用）
export function diffById<T extends { id: string }>(prev: T[], next: T[]): { added: T[]; changed: T[]; removed: T[] } {
  const prevMap = new Map(prev.map(x => [x.id, x]))
  const nextMap = new Map(next.map(x => [x.id, x]))
  const added = next.filter(x => !prevMap.has(x.id))
  const removed = prev.filter(x => !nextMap.has(x.id))
  const changed = next.filter(x => {
    const p = prevMap.get(x.id)
    return p && JSON.stringify(p) !== JSON.stringify(x)
  })
  return { added, changed, removed }
}

export type { DB }
