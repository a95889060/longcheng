// 第 3 階段登入接線。依據：第 0 階段盤點報告 §四、§五。
// - 管理員：Supabase Auth Email＋密碼，登入後打 staff-management Edge Function
//   的 check 動作確認 admin_accounts 有該使用者，失敗就登出。
//   刪除舊版 localStorage 建立管理員的流程：管理員帳號須先在 Supabase Dashboard
//   → Authentication 建立使用者，且 admin_accounts 有對應 user_id。
// - 師傅：走 staff-auth Edge Function（中文帳號、六位數密碼），
//   鎖定（錯 5 次鎖 15 分鐘）在伺服器端 staff_credentials，
//   本機不再做雜湊比對或鎖定。
// 注意：兩個 Edge Function 的 CORS 只允許舊版與新版兩個完整網域
// （https://longcheng-app.a95889060.workers.dev 與
// https://longcheng-v2.pages.dev，不設 *）；從本機、預覽子網域或其他網域
// 呼叫會回 403，見 002_stage3_mapping.md 與
// supabase/functions/staff-auth/index.ts。
import { supabase, callEdgeFunction, getAdminAccessToken } from './supabase'

export class StaffLoginNotEnabledError extends Error {}
export class StaffLockedError extends Error { constructor(msg: string, public until?: string) { super(msg) } }
export class EdgeFunctionOriginError extends Error {}
export class AdminCheckFailedError extends Error {}

const STAFF_SESSION_KEY = 'long-cheng-staff-session-v1'

export interface AdminSession { userId: string; email: string }
export interface StaffSession { token: string; employeeId: string; employeeName?: string; expiresAt: string }

/** 管理員登入：Auth 驗證 → staff-management check → 失敗登出。 */
export async function adminLogin(email: string, password: string): Promise<AdminSession> {
  if (!supabase) throw new Error('未設定 Supabase')
  const { data, error } = await supabase.auth.signInWithPassword({ email, password })
  if (error || !data.session || !data.user) {
    throw new Error('帳號或密碼不正確')
  }
  const token = data.session.access_token
  try {
    const { status, data: check } = await callEdgeFunction('staff-management', { action: 'check' }, token)
    if (status === 403) {
      await supabase.auth.signOut()
      throw new EdgeFunctionOriginError('Edge Function 目前只允許舊版網域呼叫，請老闆先在 Supabase 更新允許來源後再登入')
    }
    if (status !== 200 || check?.success !== true) {
      await supabase.auth.signOut()
      throw new AdminCheckFailedError('此帳號不是管理員（admin_accounts 查無此使用者），已登出')
    }
  } catch (e) {
    if (e instanceof EdgeFunctionOriginError || e instanceof AdminCheckFailedError) throw e
    await supabase.auth.signOut()
    throw new AdminCheckFailedError('無法確認管理員身分（staff-management 無回應），已登出')
  }
  return { userId: data.user.id, email: data.user.email || email }
}

export async function adminLogout(): Promise<void> {
  if (supabase) await supabase.auth.signOut()
}

/** 查詢 staff-auth 是否開放員工登入（check 回傳 login_enabled）。 */
export async function fetchStaffLoginEnabled(): Promise<boolean | null> {
  if (!supabase) return null
  try {
    const { status, data } = await callEdgeFunction('staff-auth', { action: 'check' })
    if (status === 403) return null // 網域未授權，無法得知
    if (status !== 200) return null
    return data?.login_enabled === true
  } catch { return null }
}

/** 師傅登入：staff-auth login。503＝尚未開放（不是錯誤），429＝鎖定中。 */
export async function staffLogin(username: string, password: string, remember: boolean): Promise<StaffSession> {
  if (!supabase) throw new Error('未設定 Supabase')
  const { status, data } = await callEdgeFunction('staff-auth', {
    action: 'login', username, password, remember,
  })
  if (status === 503) throw new StaffLoginNotEnabledError('員工登入功能尚未開放，請洽老闆')
  if (status === 403) throw new EdgeFunctionOriginError('Edge Function 目前只允許舊版網域呼叫，請老闆先在 Supabase 更新允許來源後再登入')
  if (status === 429) {
    throw new StaffLockedError(data?.error || data?.message || '密碼連續錯誤已鎖定，請 15 分鐘後再試')
  }
  if (status !== 200 || !data?.token || !data?.employee_id) {
    throw new Error(data?.error || data?.message || '帳號或密碼不正確')
  }
  const s: StaffSession = {
    token: data.token, employeeId: data.employee_id,
    employeeName: data.employee_name, expiresAt: data.expires_at || '',
  }
  try { localStorage.setItem(STAFF_SESSION_KEY, JSON.stringify(s)) } catch { /* ignore */ }
  return s
}

/** 讀取本機留存的師傅 session token（記住登入用），並以 validate_session 驗證。 */
export async function restoreStaffSession(): Promise<StaffSession | null> {
  if (!supabase) return null
  let saved: StaffSession | null = null
  try { saved = JSON.parse(localStorage.getItem(STAFF_SESSION_KEY) || 'null') } catch { return null }
  if (!saved?.token) return null
  if (saved.expiresAt && new Date(saved.expiresAt).getTime() < Date.now()) {
    try { localStorage.removeItem(STAFF_SESSION_KEY) } catch { /* ignore */ }
    return null
  }
  try {
    const { status, data } = await callEdgeFunction('staff-auth', { action: 'validate_session' }, saved.token)
    if (status === 200 && (data?.valid === true || data?.employee_id)) {
      return { ...saved, employeeId: data.employee_id || saved.employeeId }
    }
  } catch { /* 驗證失敗視為未登入 */ }
  try { localStorage.removeItem(STAFF_SESSION_KEY) } catch { /* ignore */ }
  return null
}

export async function staffLogout(token?: string): Promise<void> {
  try { localStorage.removeItem(STAFF_SESSION_KEY) } catch { /* ignore */ }
  if (token && supabase) {
    try { await callEdgeFunction('staff-auth', { action: 'logout' }, token) } catch { /* best effort */ }
  }
}

/** 老闆管理師傅帳號：create / reset_password / enable / disable / force_logout。
 *  走 staff-auth manage_account（須管理員 Bearer token），密碼固定六位數。
 *  帳號資料在 staff_credentials，不在 employees 表。 */
export async function manageStaffAccount(
  action: 'create' | 'reset_password' | 'enable' | 'disable' | 'force_logout',
  opts: { employeeId: string; username?: string; password?: string },
): Promise<void> {
  if (!supabase) throw new Error('未設定 Supabase')
  const token = await getAdminAccessToken()
  if (!token) throw new Error('請先以管理員身分登入')
  const { status, data } = await callEdgeFunction('staff-auth', {
    action: 'manage_account', operation: action,
    employee_id: opts.employeeId, username: opts.username, password: opts.password,
  }, token)
  if (status === 403) throw new EdgeFunctionOriginError('Edge Function 目前只允許舊版網域呼叫，請先在 Supabase 更新允許來源')
  if (status !== 200 || data?.success === false || data?.error) {
    throw new Error(data?.error || data?.message || `員工帳號操作失敗（${action}）`)
  }
}
