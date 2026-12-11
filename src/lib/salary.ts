import type { Attendance, Employee } from './types'

// 工數換算：全天 = 1，上下午半天 = 0.5，加班不計入正常工數，另計加班費。
export function workDays(a: Attendance): number {
  if (a.type === 'full') return 1
  if (a.type === 'am_half' || a.type === 'pm_half') return 0.5
  return 0
}
export function typeLabel(t: Attendance['type']): string {
  return t === 'full' ? '全天（1天）' : t === 'am_half' ? '上午半天（0.5天）' : t === 'pm_half' ? '下午半天（0.5天）' : '加班'
}

export interface SalaryBreakdown {
  days: number; fullCount: number; halfCount: number; overtimeCount: number; overtimeHours: number
  normalPay: number; overtimePay: number; total: number
}

/** 日薪制：正常工資 = 天數 × 日薪；加班費 = 加班時數 × 加班費率（管理員設定）。月薪制不套用此公式。 */
export function calcSalary(emp: Employee, list: Attendance[]): SalaryBreakdown {
  const days = list.reduce((s, a) => s + workDays(a), 0)
  const fullCount = list.filter(a => a.type === 'full').length
  const halfCount = list.filter(a => a.type === 'am_half' || a.type === 'pm_half').length
  const overtimeCount = list.filter(a => a.type === 'overtime').length
  const overtimeHours = list.reduce((s, a) => s + (a.overtimeHours || 0), 0)
  if (emp.salaryType === '月薪') {
    // 月薪另依月薪制度計算，此處僅回傳天數統計，不以日薪換算。
    return { days, fullCount, halfCount, overtimeCount, overtimeHours, normalPay: 0, overtimePay: overtimeHours * emp.overtimeRate, total: overtimeHours * emp.overtimeRate }
  }
  const normalPay = Math.round(days * emp.dailyWage)
  const overtimePay = Math.round(overtimeHours * emp.overtimeRate)
  return { days, fullCount, halfCount, overtimeCount, overtimeHours, normalPay, overtimePay, total: normalPay + overtimePay }
}

export const ntd = (n: number) => `NT$ ${Math.round(n).toLocaleString('zh-TW')}`
// 丈量換算
export const m2ToPing = (m2: number) => m2 / 3.305785
export const pingToM2 = (ping: number) => ping * 3.305785
export const pingToCai = (ping: number) => ping * 36
export const caiToPing = (cai: number) => cai / 36
