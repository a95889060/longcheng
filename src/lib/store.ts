import type { DB, Employee, Settings } from './types'

const KEY = 'long-cheng-db-v1'
const LOCK_KEY = 'long-cheng-locks-v1'

export async function hashPassword(pw: string): Promise<string> {
  // 不以明文儲存密碼。瀏覽器用 SHA-256；Supabase 上線後改由 Supabase Auth / pgcrypto 驗證。
  try {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('lc:' + pw))
    return 'sha256:' + [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('')
  } catch {
    let h = 0; for (const c of pw) h = (h * 31 + c.charCodeAt(0)) >>> 0
    return 'fallback:' + h.toString(16)
  }
}

// 連續錯誤 5 次鎖定 15 分鐘
export function checkLock(loginName: string): { locked: boolean; until?: number } {
  try {
    const locks = JSON.parse(localStorage.getItem(LOCK_KEY) || '{}') as Record<string, { fails: number; until: number }>
    const l = locks[loginName]; if (!l) return { locked: false }
    if (l.until && Date.now() < l.until) return { locked: true, until: l.until }
    if (l.fails >= 5 && !l.until) return { locked: false }
    return { locked: false }
  } catch { return { locked: false } }
}
export function recordFail(loginName: string) {
  try {
    const locks = JSON.parse(localStorage.getItem(LOCK_KEY) || '{}') as Record<string, { fails: number; until: number }>
    const cur = locks[loginName] || { fails: 0, until: 0 }
    cur.fails += 1
    if (cur.fails >= 5) { cur.until = Date.now() + 15 * 60 * 1000; cur.fails = 0 }
    locks[loginName] = cur; localStorage.setItem(LOCK_KEY, JSON.stringify(locks))
  } catch { /* ignore */ }
}
export function clearLock(loginName: string) {
  try {
    const locks = JSON.parse(localStorage.getItem(LOCK_KEY) || '{}') as Record<string, { fails: number; until: number }>
    delete locks[loginName]; localStorage.setItem(LOCK_KEY, JSON.stringify(locks))
  } catch { /* ignore */ }
}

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

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36)
export function nextCode(prefix: string, n: number): string { return `${prefix}-${String(n).padStart(3, '0')}` }
