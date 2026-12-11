// 師傅資料端點（2026-12-11 新增）：師傅打卡上雲端。
// 師傅沒有直接讀寫業務表的 RLS 政策，因此一律走 staff-auth Edge Function，
// 以登入時拿到的 staff session token（64 字元 hex）驗證身分。
// 後端動作：my_data（自己的員工資料＋可施工工地＋自己的出勤紀錄）、
// submit_attendance（打卡寫入雲端，狀態待審核，等老闆在「出勤派工」審核）。
// 照片沒有 DB 欄位，photoDataUrl 只留本機，不上雲端。
import { callEdgeFunction } from './supabase'
import { fromAttendanceRow, fromEmployeeRow, fromProjectRow } from './mapping'
import type { Attendance, Employee, Project } from './types'

export class StaffDataError extends Error {
  constructor(message: string, public status?: number) { super(message) }
}

function fail(status: number, data: any, fallback: string): never {
  if (status === 403) {
    throw new StaffDataError('Edge Function 目前只允許正式網域呼叫，請用主網址開啟', 403)
  }
  throw new StaffDataError(data?.message || data?.error || fallback, status)
}

export interface StaffData {
  employee: Employee
  projects: Project[]
  attendance: Attendance[]
}

/** 師傅登入／恢復 session 後呼叫：載入自己的員工資料、可施工工地、自己的出勤紀錄。 */
export async function fetchStaffData(token: string): Promise<StaffData> {
  const { status, data } = await callEdgeFunction('staff-auth', { action: 'my_data' }, token)
  if (status === 401) throw new StaffDataError('登入已失效，請重新登入', 401)
  if (status !== 200 || data?.success === false || !data?.employee) {
    fail(status, data, '員工雲端資料讀取失敗')
  }
  const employee = fromEmployeeRow(data.employee)
  const projects: Project[] = Array.isArray(data.projects)
    ? data.projects.map((r: any) => fromProjectRow(r))
    : []
  const attendance: Attendance[] = Array.isArray(data.attendance)
    ? data.attendance.map((r: any) =>
        fromAttendanceRow(r, employee.name, String(r.project_name || '')))
    : []
  return { employee, projects, attendance }
}

/** 師傅打卡：把出勤寫進雲端（待審核）。成功回傳後端建立的那筆紀錄。 */
export async function submitStaffAttendance(
  token: string,
  input: {
    projectId: string
    workDate: string
    type: Attendance['type']
    overtimeHours: number
    note: string
  },
): Promise<Attendance> {
  const { status, data } = await callEdgeFunction('staff-auth', {
    action: 'submit_attendance',
    project_id: input.projectId,
    work_date: input.workDate,
    type: input.type,
    overtime_hours: input.overtimeHours,
    note: input.note,
  }, token)
  if (status === 401) throw new StaffDataError('登入已失效，請重新登入', 401)
  if (status !== 200 || data?.success === false || !data?.attendance) {
    fail(status, data, '打卡送出失敗')
  }
  const r = data.attendance
  // 後端回傳的 work_days 0.5 無法分辨上午／下午半天，依既有缺口，
  // 這裡用送出的 type 為準（後端回傳列沒有 type 欄位）。
  const rec = fromAttendanceRow(r, '', String(r.project_name || ''))
  rec.type = input.type
  return rec
}
