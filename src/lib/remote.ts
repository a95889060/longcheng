// 第 3 階段 Supabase 資料層：管理員以 Supabase Auth 登入後，
// 以 RLS（owner_id＝auth.uid()）直接讀寫既有表；
// 師傅端不走這裡（沒有直接讀表的政策，見 002_stage3_mapping.md 缺口）。
// 所有寫入都帶 owner_id；salary_payments 的 owner_id 無預設值，務必明確帶上。
import { supabase } from './supabase'
import type { DB, EmployeeSalarySummaryRow, ProjectSummaryRow } from './types'
import { emptyDB } from './store'
import {
  diffById, fromAttendanceRow, fromDispatchRow, fromEmployeeRow, fromEmployeeSalarySummaryRow,
  fromExpenseRow, fromMeasurementRow, fromPaymentRow, fromProjectRow, fromProjectSummaryRow,
  fromQuotationRows, fromSalaryPaymentRow, fromSettingsRow, isUuid,
  QUOTE_ENVELOPE_KEY, toAttendanceRow, toDispatchRow, toEmployeeRow,
  toExpenseRow, toMeasurementRow, toPaymentRow, toProjectRow, toQuotationRows,
  toSalaryPaymentRow, toSettingsRow,
} from './mapping'
import { uid } from './store'

export interface RemoteLoadResult { db: DB; warnings: string[] }
export interface SyncResult { remap: Record<string, Record<string, string>>; errors: string[] }

/** 以管理員身分從 Supabase 載入全部資料（取代本機 loadDB）。 */
export async function loadRemoteDB(ownerId: string): Promise<RemoteLoadResult> {
  if (!supabase) return { db: emptyDB(), warnings: ['未設定 Supabase'] }
  const client = supabase
  const db = emptyDB()
  const warnings: string[] = []
  const q = async (table: string) => {
    const { data, error } = await client.from(table).select('*').eq('owner_id', table === 'settings' ? undefined as any : ownerId)
    if (error) { warnings.push(`${table} 讀取失敗：${error.message}`); return [] as any[] }
    return (data || []) as any[]
  }
  // settings 沒有 owner_id 欄位，單獨讀 id=1。
  const [projects, employees, attendance, dispatches, salaryPayments, quotations,
    measurements, expenses, payments] = await Promise.all([
    q('projects'), q('employees'), q('attendance'), q('dispatches'),
    q('salary_payments'), q('quotations'), q('measurements'), q('expenses'), q('payments'),
  ])
  const { data: settingsRows, error: settingsErr } = await client.from('settings').select('*').eq('id', 1).maybeSingle()
  if (settingsErr) warnings.push(`settings 讀取失敗：${settingsErr.message}`)
  else if (settingsRows) db.settings = fromSettingsRow(settingsRows)

  const empName = new Map(employees.map((e: any) => [e.id, e.name]))
  const projName = new Map(projects.map((p: any) => [p.id, p.name]))
  db.projects = projects.map(fromProjectRow)
  db.employees = employees.map(fromEmployeeRow)
  db.attendances = attendance.map((r: any) => fromAttendanceRow(r, empName.get(r.employee_id) || '', projName.get(r.project_id) || ''))
  db.dispatches = dispatches.map(fromDispatchRow)
  db.payments = salaryPayments.map((r: any) => fromSalaryPaymentRow(r, empName.get(r.employee_id) || ''))
  db.quotes = fromQuotationRows(quotations, '')
  // 報價單頭的 projectName 依 project_id 補回
  db.quotes.forEach(qt => { qt.projectName = projName.get(qt.projectId) || qt.projectName })
  db.measurements = measurements.map(fromMeasurementRow)
  db.expenses = expenses.map((r: any) => fromExpenseRow(r, projName.get(r.project_id) || ''))
  db.receipts = payments.map((r: any) => fromPaymentRow(r, projName.get(r.project_id) || ''))
  return { db, warnings }
}

/** 讀 project_summary 檢視（工程統計，不在前端重算總數）。 */
export async function fetchProjectSummaries(): Promise<{ rows: ProjectSummaryRow[]; error?: string }> {
  if (!supabase) return { rows: [] }
  const { data, error } = await supabase.from('project_summary').select('*')
  if (error) return { rows: [], error: error.message }
  return { rows: (data || []).map(fromProjectSummaryRow) }
}

/** 讀 employee_salary_summary 檢視（薪資總數，不在前端重算總數）。 */
export async function fetchEmployeeSalarySummaries(): Promise<{ rows: EmployeeSalarySummaryRow[]; error?: string }> {
  if (!supabase) return { rows: [] }
  const { data, error } = await supabase.from('employee_salary_summary').select('*')
  if (error) return { rows: [], error: error.message }
  return { rows: (data || []).map(fromEmployeeSalarySummaryRow) }
}

// ── 差異同步：App 的 update(next) 進來後，只把變動的列寫回 Supabase ──
// 寫入失敗不丟例外，改回傳 errors 由 App 顯示；本機 state 已先更新，資料不會丟。
async function upsertRow(
  table: string, row: Record<string, unknown>, isNew: boolean,
  remap: Record<string, Record<string, string>>,
): Promise<void> {
  if (!supabase) return
  const client = supabase
  const id = String(row.id || '')
  const tryWrite = async (r: Record<string, unknown>, insert: boolean) => {
    if (insert) return client.from(table).insert(r as any)
    const { id: _omit, ...rest } = r as any
    return client.from(table).update(rest).eq('id', String(r.id))
  }
  let { error } = await tryWrite(row, isNew)
  if (error && !isUuid(id)) {
    // 本機舊資料的短 id 寫不進 uuid 欄位：換一個新 uuid 重試，並記錄對照。
    const newId = uid()
    ;(remap[table] ||= {})[id] = newId
    const retry = await tryWrite({ ...row, id: newId }, true)
    if (retry.error) throw new Error(`${table} 寫入失敗：${retry.error.message}`)
    return
  }
  if (error) throw new Error(`${table} 寫入失敗：${error.message}`)
}

async function deleteRow(table: string, id: string): Promise<void> {
  if (!supabase) return
  if (!isUuid(id)) return // 舊短 id 從未寫進雲端，無須刪除
  const { error } = await supabase.from(table).delete().eq('id', id)
  if (error) throw new Error(`${table} 刪除失敗：${error.message}`)
}

export async function syncDbChanges(prev: DB, next: DB, ownerId: string): Promise<SyncResult> {
  const remap: Record<string, Record<string, string>> = {}
  const errors: string[] = []
  if (!supabase) return { remap, errors }
  const client = supabase
  const run = async (fn: () => Promise<void>) => { try { await fn() } catch (e: any) { errors.push(e?.message || String(e)) } }

  // settings：單筆 upsert
  if (JSON.stringify(prev.settings) !== JSON.stringify(next.settings)) {
    await run(async () => {
      const { error } = await client.from('settings').upsert(toSettingsRow(next.settings) as any, { onConflict: 'id' })
      if (error) throw new Error(`settings 寫入失敗：${error.message}`)
    })
  }

  const syncTable = async <T extends { id: string }>(
    table: string, prevList: T[], nextList: T[],
    toRow: (x: T) => Record<string, unknown>,
  ) => {
    const { added, changed, removed } = diffById(prevList, nextList)
    for (const x of added) await run(() => upsertRow(table, toRow(x), true, remap))
    for (const x of changed) await run(() => upsertRow(table, toRow(x), false, remap))
    for (const x of removed) await run(() => deleteRow(table, x.id))
  }

  const empById = new Map(next.employees.map(e => [e.id, e]))
  await syncTable('projects', prev.projects, next.projects, p => toProjectRow(p, ownerId))
  await syncTable('employees', prev.employees, next.employees, e => toEmployeeRow(e, ownerId))
  await syncTable('attendance', prev.attendances, next.attendances,
    a => toAttendanceRow(a, ownerId, empById.get(a.employeeId)))
  await syncTable('dispatches', prev.dispatches, next.dispatches, d => toDispatchRow(d, ownerId))
  await syncTable('salary_payments', prev.payments, next.payments, p => toSalaryPaymentRow(p, ownerId))
  await syncTable('measurements', prev.measurements, next.measurements, m => toMeasurementRow(m, ownerId))
  await syncTable('expenses', prev.expenses, next.expenses, e => toExpenseRow(e, ownerId))
  await syncTable('payments', prev.receipts, next.receipts, r => toPaymentRow(r, ownerId))

  // quotations：報價單以「單頭 code」為單位同步（逐項列，見 mapping.ts）。
  // 變動或新增的報價單：先刪該 code 的舊列再重插；刪除的報價單：刪該 code 的列。
  const quoteChanged = (a: DB['quotes'][number] | undefined, b: DB['quotes'][number] | undefined) =>
    JSON.stringify(a) !== JSON.stringify(b)
  const prevQuotes = new Map(prev.quotes.map(x => [x.code, x]))
  const nextQuotes = new Map(next.quotes.map(x => [x.code, x]))
  const deleteQuoteRows = async (code: string) => {
    const { error } = await client.from('quotations').delete()
      .eq('owner_id', ownerId)
      .like('notes', `%${QUOTE_ENVELOPE_KEY}%"code":"${code}"%`)
    if (error) throw new Error(`quotations 刪除失敗：${error.message}`)
  }
  for (const [code, q] of nextQuotes) {
    if (quoteChanged(prevQuotes.get(code), q)) {
      await run(async () => {
        if (prevQuotes.has(code)) await deleteQuoteRows(code)
        const rows = toQuotationRows(q, ownerId)
        if (rows.length === 0) return
        const { error } = await client.from('quotations').insert(rows as any)
        if (error) throw new Error(`quotations 寫入失敗：${error.message}`)
      })
    }
  }
  for (const [code] of prevQuotes) {
    if (!nextQuotes.has(code)) await run(() => deleteQuoteRows(code))
  }

  return { remap, errors }
}

// 把同步時換掉的 id（舊短 id → 新 uuid）套回本機 state，含外鍵參照。
export function applyIdRemap(db: DB, remap: Record<string, Record<string, string>>): DB {
  const empMap = remap['employees'] || {}
  const projMap = remap['projects'] || {}
  const attMap = remap['attendance'] || {}
  const dispMap = remap['dispatches'] || {}
  const salMap = remap['salary_payments'] || {}
  const measMap = remap['measurements'] || {}
  const expMap = remap['expenses'] || {}
  const payMap = remap['payments'] || {}
  const re = (m: Record<string, string>, v: string) => m[v] || v
  return {
    ...db,
    employees: db.employees.map(e => ({ ...e, id: re(empMap, e.id) })),
    projects: db.projects.map(p => ({ ...p, id: re(projMap, p.id) })),
    attendances: db.attendances.map(a => ({
      ...a, id: re(attMap, a.id),
      employeeId: re(empMap, a.employeeId), projectId: re(projMap, a.projectId),
    })),
    dispatches: db.dispatches.map(d => ({
      ...d, id: re(dispMap, d.id), projectId: re(projMap, d.projectId),
      employeeIds: d.employeeIds.map(id => re(empMap, id)),
    })),
    payments: db.payments.map(p => ({ ...p, id: re(salMap, p.id), employeeId: re(empMap, p.employeeId) })),
    measurements: db.measurements.map(m => ({ ...m, id: re(measMap, m.id), projectId: re(projMap, m.projectId) })),
    expenses: db.expenses.map(e => ({ ...e, id: re(expMap, e.id), projectId: re(projMap, e.projectId) })),
    receipts: db.receipts.map(r => ({ ...r, id: re(payMap, r.id), projectId: re(projMap, r.projectId) })),
  }
}
