import { createClient, type SupabaseClient } from '@supabase/supabase-js'

// Supabase 連線：只從環境變數讀取，絕不把真實金鑰寫進程式碼。
// 未設定時回傳 null，App 會改用本機模式（localStorage），並在設定頁提示完成 Supabase 設定。
const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const anon = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined

export const isSupabaseConfigured = Boolean(url && anon && !url.includes('your-project'))
export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(url as string, anon as string)
  : null

export function supabaseStatus(): string {
  return isSupabaseConfigured ? '已連接 Supabase' : '未設定 Supabase（本機模式）'
}
