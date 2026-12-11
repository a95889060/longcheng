import type { DB, Employee, Settings } from './types'

const KEY = 'long-cheng-db-v1'

// 第 3 階段：localStorage 只留「未設定 Supabase 時的本機模式」快取。
// 登入驗證與鎖定已全部移出本機：
// - 管理員登入走 Supabase Auth Email＋密碼（見 src/lib/auth.ts）
// - 師傅登入走 staff-auth Edge Function，鎖定（錯 5 次鎖 15 分鐘）在伺服器端
//   staff_credentials.failed_attempts / locked_until
// 舊的 hashPassword / checkLock / recordFail / clearLock 已刪除，不再使用。

export const defaultSettings: Settings = {
  companyName: '隆誠工程行', taxId: '', address: '', phone: '',
  bank: '', bankBranch: '', bankAccountName: '隆誠工程行', bankAccount: '',
  defaultOvertimeRate: 250
}

export function emptyDB(): DB {
  return { employees: [], projects: [], attendances: [], dispatches: [], payments: [], quotes: [], measurements: [], expenses: [], receipts: [], settings: defaultSettings }
}

export function loadDB(): DB {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return emptyDB()
    const parsed = JSON.parse(raw) as DB
    return { ...emptyDB(), ...parsed, settings: { ...defaultSettings, ...(parsed.settings || {}) } }
  } catch { return emptyDB() }
}
export function saveDB(db: DB) { localStorage.setItem(KEY, JSON.stringify(db)) }

export function demoEmployees(): Employee[] {
  // 僅為示範資料，正式使用請在員工管理刪除或改為真實員工。示範密碼皆為 123456（雜湊後儲存）。
  return []
}

// Supabase 主鍵是 uuid：新紀錄一律用 crypto.randomUUID()，
// 舊的短字串 uid 寫不進 uuid 欄位。localStorage 舊資料的短 id
// 在第一次同步時由 src/lib/remote.ts 換成新 uuid（見 applyIdRemap）。
export const uid = (): string => {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  } catch { /* fall through */ }
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36)
}
export function nextCode(prefix: string, n: number): string { return `${prefix}-${String(n).padStart(3, '0')}` }
