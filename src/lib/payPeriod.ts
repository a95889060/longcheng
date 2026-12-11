// 隆誠工程行計薪期：每月 6 號–20 號為一期，21 號–隔月 5 號為一期。
// 以台北時區（Asia/Taipei）日期字串 YYYY-MM-DD 計算，不用時間。
export interface PayPeriod { key: string; label: string; start: string; end: string; startDate: Date; endDate: Date }

function d(y: number, m: number, day: number): Date { return new Date(y, m - 1, day) }
function fmt(dt: Date): string {
  const y = dt.getFullYear(); const m = String(dt.getMonth() + 1).padStart(2, '0'); const dd = String(dt.getDate()).padStart(2, '0')
  return `${y}-${m}-${dd}`
}
export function fmtTW(s: string): string { const [y, m, dd] = s.split('-'); return `${Number(y)}/${Number(m)}/${Number(dd)}` }

export function periodForDate(dateStr: string): PayPeriod {
  const [y, m, day] = dateStr.split('-').map(Number)
  if (day >= 6 && day <= 20) {
    return { key: `${y}-${String(m).padStart(2, '0')}-06`, label: `${y}年${m}月6號–20號期`, start: fmt(d(y, m, 6)), end: fmt(d(y, m, 20)), startDate: d(y, m, 6), endDate: d(y, m, 20) }
  }
  if (day >= 21) {
    const nm = m === 12 ? 1 : m + 1; const ny = m === 12 ? y + 1 : y
    return { key: `${y}-${String(m).padStart(2, '0')}-21`, label: `${y}年${m}月21號–${ny}年${nm}月5號期`, start: fmt(d(y, m, 21)), end: fmt(d(ny, nm, 5)), startDate: d(y, m, 21), endDate: d(ny, nm, 5) }
  }
  // 1–5 號歸屬上月 21 號起的那一期
  const pm = m === 1 ? 12 : m - 1; const py = m === 1 ? y - 1 : y
  return { key: `${py}-${String(pm).padStart(2, '0')}-21`, label: `${py}年${pm}月21號–${y}年${m}月5號期`, start: fmt(d(py, pm, 21)), end: fmt(d(y, m, 5)), startDate: d(py, pm, 21), endDate: d(y, m, 5) }
}

export function listPeriods(center: string, before = 3, after = 3): PayPeriod[] {
  const cur = periodForDate(center)
  const out: PayPeriod[] = [cur]
  let s = cur.startDate
  for (let i = 0; i < before; i++) { const prev = new Date(s); prev.setDate(prev.getDate() - 1); const p = periodForDate(fmt(prev)); if (!out.some(x => x.key === p.key)) out.unshift(p); s = p.startDate }
  let e = cur.endDate
  for (let i = 0; i < after; i++) { const next = new Date(e); next.setDate(next.getDate() + 1); const p = periodForDate(fmt(next)); if (!out.some(x => x.key === p.key)) out.push(p); e = p.endDate }
  return out
}

export function todayTW(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
}
