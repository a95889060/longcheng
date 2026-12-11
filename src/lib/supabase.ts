import { createClient, type SupabaseClient } from '@supabase/supabase-js'

// Supabase 連線：只從環境變數讀取，絕不把真實金鑰寫進程式碼。
// 未設定時回傳 null，App 會改用本機模式（localStorage），並在設定頁提示完成 Supabase 設定。
// 既有專案：hjqhwdbptxlweauqebof（https://hjqhwdbptxlweauqebof.supabase.co），
// URL / anon key 請填在 .env（VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY），不要寫死在程式碼。
const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const anon = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined

export const isSupabaseConfigured = Boolean(url && anon && !url.includes('your-project'))
export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(url as string, anon as string)
  : null

export const supabaseUrl = isSupabaseConfigured ? (url as string) : ''
export const supabaseAnonKey = isSupabaseConfigured ? (anon as string) : ''

export function supabaseStatus(): string {
  return isSupabaseConfigured ? '已連接 Supabase' : '未設定 Supabase（本機模式）'
}

/** 呼叫 Edge Function 的共用 fetch（不用 supabase.functions.invoke，
 *  才能直接依 HTTP 狀態碼區分 503 尚未開放 / 429 鎖定 / 403 網域未授權）。 */
export async function callEdgeFunction(
  fnName: 'staff-auth' | 'staff-management',
  body: Record<string, unknown>,
  accessToken?: string,
): Promise<{ status: number; data: any }> {
  const res = await fetch(`${supabaseUrl}/functions/v1/${fnName}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: supabaseAnonKey,
      Authorization: `Bearer ${accessToken || supabaseAnonKey}`,
    },
    body: JSON.stringify(body),
  })
  let data: any = null
  try { data = await res.json() } catch { /* 非 JSON 回應 */ }
  return { status: res.status, data }
}

/** 目前登入管理員的 Supabase Auth access token（沒有時回傳 null）。 */
export async function getAdminAccessToken(): Promise<string | null> {
  if (!supabase) return null
  const { data } = await supabase.auth.getSession()
  return data.session?.access_token ?? null
}
