export type Role = 'admin' | 'employee'
export type AttendanceType = 'full' | 'am_half' | 'pm_half' | 'overtime'
export type ProjectStatus = '未開工' | '施工中' | '暫停施工' | '已完工' | '已結案'
export type EmployeeStatus = '在職' | '離職' | '停用'

export interface Employee {
  id: string; code: string; name: string; phone: string
  position: '師傅' | '半技工' | '學徒' | '其他'
  salaryType: '日薪' | '月薪'; dailyWage: number; monthlyWage: number
  overtimeRate: number; // 每小時加班費
  hireDate: string; status: EmployeeStatus; note: string
}
// 注意：員工登入帳號與密碼雜湊不在 employees 表，
// 而在既有 staff_credentials 表（username / password_hash / enabled，
// 以 employee_id 關聯），由 staff-auth Edge Function 管理。
// 舊版 schema.sql 把 login_name / password_hash 併進 employees 是錯的，見 002_stage3_mapping.md。

export interface Project {
  id: string; code: string; name: string; client: string; contact: string; phone: string
  address: string; startDate: string; expectedEnd: string; actualEnd: string
  contractAmount: number; extraAmount: number; status: ProjectStatus; note: string
}

export interface Attendance {
  id: string; employeeId: string; employeeName: string; date: string // YYYY-MM-DD
  projectId: string; projectName: string
  type: AttendanceType; // 全天 / 上午半天 / 下午半天 / 加班（加班為當日額外）
  overtimeHours: number; note: string; photoDataUrl?: string
  status: '待審核' | '已審核' | '已退回'; createdAt: string
}

export interface Dispatch {
  id: string; date: string; projectId: string; projectName: string
  employeeIds: string[]; note: string
}

export interface SalaryPayment {
  id: string; employeeId: string; employeeName: string; date: string
  amount: number; method: '現金' | '銀行轉帳'; note: string
  // 對照既有 salary_payments.signature_data（text，直接存簽名 data URL 文字），
  // 不是 signature_url 檔案網址。只在老闆端顯示。
  signatureData: string; signedAt: string
}

export interface QuoteItem { name: string; spec: string; qty: number; unit: string; price: number }
export interface Quote {
  id: string; code: string; date: string; client: string; projectId: string; projectName: string
  address: string; items: QuoteItem[]; taxRate: 0 | 0.05; note: string; paymentTerms: string
  version: number; status: '草稿' | '已發送' | '已確認'
}

export interface Measurement {
  id: string; projectId: string; projectName: string; date: string
  itemType: '矽酸蓋板' | '牆壁'; wallFinish?: '有批土' | '沒批土'
  length: number; height: number; width: number; faces: number; deduct: number
  areaM2: number; areaPing: number; areaCai: number; unitPrice: number; amount: number; note: string
}

export interface Expense {
  id: string; date: string; projectId: string; projectName: string
  category: '油漆材料' | '批土材料' | '消耗品' | '工具設備' | '交通費' | '外包費用' | '其他支出'
  item: string; qty: number; price: number; amount: number
  supplier: string; paid: boolean; note: string; receiptDataUrl?: string
}

export interface Receipt {
  id: string; projectId: string; projectName: string; date: string; expectedDate: string
  amount: number; method: '現金' | '轉帳' | '支票'; stage: string
  status: '未請款' | '已請款' | '部分收款' | '已收款'; note: string
}

export interface Settings {
  companyName: string; taxId: string; address: string; phone: string
  bank: string; bankBranch: string; bankAccountName: string; bankAccount: string
  defaultOvertimeRate: number
}

export interface DB {
  employees: Employee[]; projects: Project[]; attendances: Attendance[]
  dispatches: Dispatch[]; payments: SalaryPayment[]; quotes: Quote[]
  measurements: Measurement[]; expenses: Expense[]; receipts: Receipt[]
  settings: Settings
}
// 注意：DB 內部欄位名（attendances / receipts / quotes）是本 App 沿用的舊稱，
// 對照的 Supabase 表名一律是既有舊名：attendance、payments、quotations。
// 對照見 src/lib/mapping.ts 與 supabase/migrations/002_stage3_mapping.md。

// ── 既有檢視（唯讀，不在前端重算總數） ──
// project_summary：contract_amount、quotation_total、labor_cost、expense_cost、
//   received_total、estimated_profit（＝合約金額－出勤工資－支出）
export interface ProjectSummaryRow {
  project_id: string; owner_id: string; project_name: string
  contract_amount: number; quotation_total: number; labor_cost: number
  expense_cost: number; received_total: number; estimated_profit: number
}
// employee_salary_summary：total_work_days、total_overtime_hours、total_salary、
//   total_paid、total_advance、unpaid_salary
export interface EmployeeSalarySummaryRow {
  employee_id: string; owner_id: string; employee_name: string; active: boolean
  total_work_days: number; total_overtime_hours: number; total_salary: number
  total_paid: number; total_advance: number; unpaid_salary: number
}
