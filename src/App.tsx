import { useEffect, useMemo, useRef, useState } from 'react'
import type { Attendance, DB, Employee, EmployeeSalarySummaryRow, Expense, Measurement, Project, ProjectSummaryRow, Quote, QuoteItem, Receipt, SalaryPayment } from './lib/types'
import { loadDB, saveDB, uid, nextCode } from './lib/store'
import { periodForDate, listPeriods, todayTW, fmtTW } from './lib/payPeriod'
import { calcSalary, typeLabel, workDays, ntd, m2ToPing, pingToCai } from './lib/salary'
import { supabase, supabaseStatus, isSupabaseConfigured } from './lib/supabase'
import { adminLogin, adminLogout, staffLogin, staffLogout, fetchStaffLoginEnabled, restoreStaffSession, manageStaffAccount, StaffLoginNotEnabledError } from './lib/auth'
import { loadRemoteDB, syncDbChanges, applyIdRemap, fetchProjectSummaries, fetchEmployeeSalarySummaries, type SyncResult } from './lib/remote'
import { fetchStaffData, submitStaffAttendance } from './lib/staffData'

const SESSION_KEY = 'long-cheng-session-v1'
type Session = { role: 'admin' | 'employee'; name: string; employeeId?: string; userId?: string; token?: string } | null

function readFileAsDataUrl(f: File): Promise<string> {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = rej; r.readAsDataURL(f) })
}

function SignaturePad({ onDone }: { onDone: (dataUrl: string) => void }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const drawing = useRef(false)
  const start = (e: React.PointerEvent) => { drawing.current = true; const c = ref.current!; const r = c.getBoundingClientRect(); const ctx = c.getContext('2d')!; ctx.beginPath(); ctx.moveTo(e.clientX - r.left, e.clientY - r.top) }
  const move = (e: React.PointerEvent) => { if (!drawing.current) return; const c = ref.current!; const r = c.getBoundingClientRect(); const ctx = c.getContext('2d')!; ctx.lineWidth = 2; ctx.lineTo(e.clientX - r.left, e.clientY - r.top); ctx.stroke() }
  const end = () => { drawing.current = false }
  return (
    <div>
      <canvas ref={ref} width={320} height={140} className="w-full border-2 border-gray-300 bg-white touch-none rounded"
        onPointerDown={start} onPointerMove={move} onPointerUp={end} onPointerLeave={end} />
      <div className="flex gap-2 mt-2">
        <button className="flex-1 bg-gray-200 rounded-lg py-2" onClick={() => { const c = ref.current!; c.getContext('2d')!.clearRect(0, 0, c.width, c.height) }}>清除重簽</button>
        <button className="flex-1 bg-yellow-400 rounded-lg py-2 font-bold" onClick={() => onDone(ref.current!.toDataURL('image/png'))}>確認簽名</button>
      </div>
      <p className="text-xs text-gray-500 mt-1">請員工直接在老闆的手機或平板上簽名。簽名只顯示在老闆的管理畫面，師傅登入後看不到。</p>
    </div>
  )
}

export default function App() {
  const [db, setDb] = useState<DB>(() => loadDB())
  const [session, setSession] = useState<Session>(() => { try { return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null') } catch { return null } })
  const [tab, setTab] = useState('首頁')
  const [showPw, setShowPw] = useState(false)
  const [loginMsg, setLoginMsg] = useState('')
  const [loginRole, setLoginRole] = useState<'admin' | 'employee'>('employee')
  const [loginName, setLoginName] = useState('')
  const [loginPw, setLoginPw] = useState('')
  const [remember, setRemember] = useState(true)
  const [loading, setLoading] = useState(false)
  const [syncError, setSyncError] = useState('')
  const [staffLoginEnabled, setStaffLoginEnabled] = useState<boolean | null>(null)
  const [projectSummaries, setProjectSummaries] = useState<ProjectSummaryRow[]>([])
  const [salarySummaries, setSalarySummaries] = useState<EmployeeSalarySummaryRow[]>([])
  const prevDbRef = useRef(db)
  const lastSyncRef = useRef<Promise<SyncResult>>(Promise.resolve({ remap: {}, errors: [] }))

  // 第 3 階段：update() 同時寫本機快取與 Supabase（管理員）。
  // 雲端同步失敗不擋畫面，只顯示提醒，本機資料已先存好。
  // 師傅端不走這裡：打卡與資料讀取改走 staff-auth 員工資料端點
  // （見 loadStaffData / submitStaffAttendance），不再顯示「尚未接通」。
  const update = (next: DB) => {
    const prev = prevDbRef.current
    prevDbRef.current = next
    setDb(next); saveDB(next)
    if (isSupabaseConfigured && session?.role === 'admin' && session.userId) {
      const ownerId = session.userId
      const p = syncDbChanges(prev, next, ownerId).then(({ remap, errors }) => {
        if (Object.keys(remap).length > 0) {
          setDb(cur => { const fixed = applyIdRemap(cur, remap); prevDbRef.current = fixed; saveDB(fixed); return fixed })
        }
        setSyncError(errors.length ? `雲端同步部分失敗（已保留本機資料）：${errors.slice(0, 3).join('；')}` : '')
        return { remap, errors }
      })
      lastSyncRef.current = p
    }
  }

  // 師傅資料端點：登入／恢復 session 後，載入自己的員工資料（日薪／加班費率）、
  // 老闆的施工中／未開工工地、自己的出勤紀錄，取代本機資料。
  // 注意：雲端是準的，之前在本機送出、但沒上雲端的舊出勤紀錄不會再顯示，
  // 需要的話請用新端點重新回報一次。
  async function loadStaffData(token: string, employeeId: string) {
    try {
      const data = await fetchStaffData(token)
      setDb(cur => {
        const next: DB = {
          ...cur,
          employees: [...cur.employees.filter(e => e.id !== data.employee.id), data.employee],
          projects: data.projects,
          attendances: [
            ...cur.attendances.filter(a => a.employeeId !== employeeId),
            ...data.attendance,
          ],
        }
        prevDbRef.current = next
        saveDB(next)
        return next
      })
      setSyncError('')
    } catch (e: any) {
      setSyncError(`${e?.message || '員工雲端資料讀取失敗'}，目前顯示本機資料`)
    }
  }

  async function loadRemoteAfterLogin(userId: string) {
    setLoading(true)
    try {
      const { db: remote, warnings } = await loadRemoteDB(userId)
      prevDbRef.current = remote; setDb(remote); saveDB(remote)
      const notes: string[] = [...warnings]
      const [ps, ss] = await Promise.all([fetchProjectSummaries(), fetchEmployeeSalarySummaries()])
      setProjectSummaries(ps.rows); setSalarySummaries(ss.rows)
      if (ps.error) notes.push(`project_summary 檢視讀取失敗：${ps.error}`)
      if (ss.error) notes.push(`employee_salary_summary 檢視讀取失敗：${ss.error}`)
      setSyncError(notes.slice(0, 3).join('；'))
    } finally { setLoading(false) }
  }

  // 開啟時：管理員 session 由 supabase-js 自動留存，重新驗證後載入雲端資料；
  // 師傅 session token 以 staff-auth validate_session 驗證。
  useEffect(() => {
    if (!isSupabaseConfigured) return
    fetchStaffLoginEnabled().then(setStaffLoginEnabled)
    ;(async () => {
      const { data } = await supabase!.auth.getSession()
      if (data.session?.user) {
        const s: Session = { role: 'admin', name: data.session.user.email || '', userId: data.session.user.id }
        setSession(s)
        await loadRemoteAfterLogin(data.session.user.id)
        return
      }
      const restored = await restoreStaffSession()
      if (restored) {
        setSession({ role: 'employee', name: restored.employeeName || '', employeeId: restored.employeeId, token: restored.token })
        await loadStaffData(restored.token, restored.employeeId)
      }
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 新增員工時：先等員工列同步進 Supabase，再建立 staff_credentials 登入帳號
  // （staff_manage_account 要求員工屬於該管理員，列還沒寫進去會被拒）。
  async function createEmployeeWithAccount(e: Employee) {
    update({ ...db, employees: [...db.employees, e] })
    if (!isSupabaseConfigured) return
    const r = await lastSyncRef.current
    if (r.errors.length) throw new Error('員工資料同步失敗：' + r.errors[0])
    await manageStaffAccount('create', { employeeId: e.id, username: e.name, password: '123456' })
  }
  async function resetStaffPassword(emp: Employee, pw: string) {
    await manageStaffAccount('reset_password', { employeeId: emp.id, password: pw })
  }
  // 為「已有員工資料、但 staff_credentials 還沒有登入帳號」的師傅建立帳號
  // （例如舊資料匯入的員工）：operation=create，username=員工姓名。
  // 已有帳號者請用重設密碼，不要用建立（後端 create 遇到已存在帳號會回 username_exists）。
  async function createStaffAccount(emp: Employee, pw: string) {
    await manageStaffAccount('create', { employeeId: emp.id, username: emp.name, password: pw })
  }

  const today = todayTW()
  const curPeriod = periodForDate(today)

  async function handleLogin() {
    setLoginMsg('')
    if (!isSupabaseConfigured) { setLoginMsg('本機模式不支援帳號登入，請用下方「本機試用」或依 README 設定 Supabase'); return }
    if (loginRole === 'admin') {
      if (!loginName.includes('@') || !loginPw) { setLoginMsg('請輸入管理員 Email 與密碼'); return }
      try {
        const a = await adminLogin(loginName, loginPw)
        const s: Session = { role: 'admin', name: a.email, userId: a.userId }
        setSession(s); if (remember) localStorage.setItem(SESSION_KEY, JSON.stringify(s))
        await loadRemoteAfterLogin(a.userId)
      } catch (e: any) { setLoginMsg(e?.message || '登入失敗') }
      return
    }
    // 師傅登入：staff-auth Edge Function（中文帳號、六位數密碼）
    if (!loginName) { setLoginMsg('請輸入師傅姓名'); return }
    if (!/^\d{6}$/.test(loginPw)) { setLoginMsg('請輸入六位數數字密碼'); return }
    try {
      const st = await staffLogin(loginName, loginPw, remember)
      const s: Session = { role: 'employee', name: st.employeeName || loginName, employeeId: st.employeeId, token: st.token }
      setSession(s); if (remember) localStorage.setItem(SESSION_KEY, JSON.stringify(s))
      // 師傅資料端點：載入自己的員工資料、可施工工地、自己的出勤紀錄。
      await loadStaffData(st.token, st.employeeId)
    } catch (e: any) {
      if (e instanceof StaffLoginNotEnabledError) setLoginMsg('員工登入尚未開放，請洽老闆')
      else setLoginMsg(e?.message || '登入失敗')
    }
  }
  // 未設定 Supabase 時的本機試用入口（不建管理員帳號、不存密碼雜湊）
  function handleLocalDemo() {
    setSession({ role: 'admin', name: '本機試用（老闆）' }); setTab('首頁')
  }
  async function logout() {
    if (session?.role === 'admin' && isSupabaseConfigured) await adminLogout()
    if (session?.role === 'employee' && session.token) await staffLogout(session.token)
    setSession(null); localStorage.removeItem(SESSION_KEY); setTab('首頁')
  }

  const myEmp = session?.employeeId ? db.employees.find(e => e.id === session.employeeId) : undefined
  const approvedFor = (empId: string) => db.attendances.filter(a => a.employeeId === empId && a.status === '已審核')
  const unpaidFor = (empId: string) => {
    const emp = db.employees.find(e => e.id === empId); if (!emp) return 0
    const total = calcSalary(emp, approvedFor(empId)).total
    const paid = db.payments.filter(p => p.employeeId === empId).reduce((s, p) => s + p.amount, 0)
    return Math.max(0, total - paid)
  }
  const totalUnpaid = db.employees.reduce((s, e) => s + unpaidFor(e.id), 0)

  // ---------- 登入畫面 ----------
  if (!session) {
    return (
      <div className="min-h-screen bg-black text-white flex flex-col">
        <header className="p-5"><h1 className="text-3xl font-black text-yellow-400">隆誠工程管理</h1><p className="text-gray-300">隆誠工程行 · 油漆工程承攬 · {supabaseStatus()}</p></header>
        <main className="flex-1 bg-gray-100 text-black rounded-t-3xl p-5 max-w-xl w-full mx-auto">
          {isSupabaseConfigured ? (
            <section className="bg-yellow-100 border border-yellow-400 rounded-xl p-4 mb-4 text-sm">
              <h2 className="font-bold text-lg">老闆登入</h2>
              <p>請用 Supabase Auth 建立的管理員 Email 登入（首次設定請在 Supabase Dashboard → Authentication 建立使用者，並確認 admin_accounts 有該使用者；App 內不再建立管理員帳號）。</p>
              <p className="mt-1">員工登入狀態：{staffLoginEnabled === true ? '已開放' : staffLoginEnabled === false ? '尚未開放（伺服器 STAFF_LOGIN_ENABLED 未開啟）' : '未知（Edge Function 未回應）'}</p>
            </section>
          ) : (
            <section className="bg-yellow-100 border border-yellow-400 rounded-xl p-4 mb-4 text-sm">
              <h2 className="font-bold text-lg">本機模式（未設定 Supabase）</h2>
              <p>尚未設定 VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY，資料只存本機瀏覽器。帳號登入需設定 Supabase 後才可用。</p>
              <button className="w-full bg-yellow-400 font-bold rounded-lg py-3 mt-2" onClick={handleLocalDemo}>本機試用（以老闆身分進入）</button>
            </section>
          )}
          {loading && <p className="font-bold text-center my-2">雲端資料載入中…</p>}
          <div className="flex gap-2 mb-4">
            <button className={`flex-1 py-3 rounded-xl font-bold ${loginRole === 'employee' ? 'bg-yellow-400' : 'bg-white border'}`} onClick={() => setLoginRole('employee')}>我是師傅</button>
            <button className={`flex-1 py-3 rounded-xl font-bold ${loginRole === 'admin' ? 'bg-yellow-400' : 'bg-white border'}`} onClick={() => setLoginRole('admin')}>我是老闆</button>
          </div>
          <label className="block font-bold">{loginRole === 'admin' ? '管理員 Email' : '師傅姓名（中文帳號）'}</label>
          <input className="w-full border rounded-lg p-3 mt-1" value={loginName} onChange={e => setLoginName(e.target.value)} placeholder={loginRole === 'admin' ? '例如 boss@longcheng.tw' : '例如 王師傅'} />
          <label className="block font-bold mt-3">{loginRole === 'admin' ? '密碼' : '六位數數字密碼'}</label>
          <div className="flex gap-2 mt-1">
            <input className="flex-1 border rounded-lg p-3" type={showPw ? 'text' : 'password'} inputMode={loginRole === 'employee' ? 'numeric' : undefined} value={loginPw} onChange={e => setLoginPw(e.target.value)} />
            <button className="border rounded-lg px-3" onClick={() => setShowPw(!showPw)}>{showPw ? '隱藏' : '顯示'}</button>
          </div>
          <label className="flex items-center gap-2 mt-3"><input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)} />記住登入（只存安全憑證，不存原始密碼）</label>
          {loginMsg && <p className="text-red-600 font-bold mt-2">{loginMsg}</p>}
          <button className="w-full bg-yellow-400 font-black text-xl rounded-xl py-4 mt-4" onClick={handleLogin}>登入</button>
          <p className="text-sm text-gray-500 mt-3">師傅密碼連續錯誤 5 次鎖定 15 分鐘（伺服器端）。師傅帳號由老闆在員工管理建立，離職或停用後立即無法登入。計薪期：每月 6–20 號一期、21 號–隔月 5 號一期。</p>
          <p className="text-sm text-gray-500">Supabase 未設定時為本機模式；正式使用請依 README 設定 VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY。請勿執行 supabase/schema.sql（舊版結構，與既有表不符，見 supabase/migrations/002_stage3_mapping.md）。</p>
        </main>
      </div>
    )
  }

  // ---------- 師傅專用畫面（只看得到自己的出勤，不看簽名、不看營收） ----------
  if (session.role === 'employee' && myEmp) return <EmployeeView db={db} emp={myEmp} update={update} logout={logout} token={session.token || ''} syncError={syncError} />
  if (session.role === 'employee') {
    return (
      <div className="min-h-screen bg-black text-white flex flex-col items-center justify-center p-5">
        <h1 className="text-2xl font-black text-yellow-400">隆誠工程管理</h1>
        <p className="mt-3">登入成功，但找不到你的員工資料，請洽老闆確認員工建檔。</p>
        {syncError && <p className="text-sm text-gray-300 mt-2">{syncError}</p>}
        <button className="bg-yellow-400 text-black font-bold rounded-lg px-6 py-3 mt-4" onClick={logout}>登出</button>
      </div>
    )
  }

  // ---------- 老闆管理畫面 ----------
  return <AdminView db={db} update={update} tab={tab} setTab={setTab} logout={logout} unpaidFor={unpaidFor} totalUnpaid={totalUnpaid} projectSummaries={projectSummaries} salarySummaries={salarySummaries} syncError={syncError} createEmployeeWithAccount={createEmployeeWithAccount} resetStaffPassword={resetStaffPassword} createStaffAccount={createStaffAccount} />
}

// ================= 師傅畫面 =================
function EmployeeView({ db, emp, update, logout, token, syncError }: { db: DB; emp: Employee; update: (d: DB) => void; logout: () => void; token: string; syncError: string }) {
  const today = todayTW()
  const [periodKey, setPeriodKey] = useState(periodForDate(today).key)
  const periods = useMemo(() => listPeriods(today, 3, 3), [today])
  const period = periods.find(p => p.key === periodKey) || periodForDate(today)
  const [projectId, setProjectId] = useState(db.projects.find(p => p.status === '施工中')?.id || '')
  const [type, setType] = useState<Attendance['type']>('full')
  const [otHours, setOtHours] = useState(0)
  const [note, setNote] = useState('')
  const [msg, setMsg] = useState('')
  const myList = db.attendances.filter(a => a.employeeId === emp.id)
  const inPeriod = myList.filter(a => a.date >= period.start && a.date <= period.end && a.status === '已審核')
  const br = calcSalary(emp, inPeriod)
  const activeProjects = db.projects.filter(p => p.status === '施工中' || p.status === '未開工')

  async function submitAttendance(photo?: File) {
    // 防重複：同一員工、同一天、同一工地、同一類型不可重複（後端也會再擋一次）。
    if (myList.some(a => a.date === today && a.projectId === projectId && a.type === type)) { setMsg('今天這個工地、這個類型已經回報過了，不能重複送出'); return }
    // 跨工地：上午 A、下午 B 各 0.5 天是允許的；同一天正常工數超過 1 會在老闆端提醒
    const dayTotal = myList.filter(a => a.date === today).reduce((s, a) => s + workDays(a), 0) + workDays({ type } as Attendance)
    if (dayTotal > 1) setMsg('提醒：今天正常工數已超過 1 工，老闆端會看到異常提醒')
    if (!token) { setMsg('登入已失效，請重新登入後再回報'); return }
    const photoDataUrl = photo ? await readFileAsDataUrl(photo) : undefined
    try {
      // 打卡寫進雲端（待審核），老闆在「出勤派工」就能看到並審核。
      // 注意：上午／下午半天在雲端都是 0.5，讀回一律視為上午半天；
      // 照片沒有雲端欄位，只留本機，不上雲端。
      const rec = await submitStaffAttendance(token, {
        projectId, workDate: today, type, overtimeHours: otHours, note,
      })
      const localRec: Attendance = {
        ...rec, employeeName: emp.name,
        projectName: rec.projectName || db.projects.find(p => p.id === projectId)?.name || '',
        photoDataUrl,
      }
      update({ ...db, attendances: [...db.attendances, localRec] })
      setMsg('已送出，等待老闆審核'); setNote('')
    } catch (e: any) {
      setMsg(e?.message || '打卡送出失敗，請稍後再試')
    }
  }

  return (
    <div className="min-h-screen bg-black text-white">
      <header className="p-5 flex justify-between items-center"><div><h1 className="text-2xl font-black text-yellow-400">隆誠工程管理</h1><p>{emp.name} 師傅 · 今日 {today} · {period.label}（{fmtTW(period.start)}–{fmtTW(period.end)}）</p></div><button className="bg-gray-700 rounded-lg px-3 py-2" onClick={logout}>登出</button></header>
      <main className="bg-gray-100 text-black rounded-t-3xl p-5 max-w-xl mx-auto space-y-4">
        {syncError && <section className="bg-red-100 border border-red-400 rounded-xl p-4 text-sm font-bold text-red-700">{syncError}</section>}
        <section className="bg-yellow-100 border border-yellow-400 rounded-xl p-4 text-sm">計薪期：第一期 每月 6 號–20 號、第二期 每月 21 號–隔月 5 號。今天屬於 {period.label}。</section>
        <section className="bg-white rounded-xl p-4">
          <h2 className="font-black text-xl">今日出勤回報</h2>
          <label className="block font-bold mt-3">施工地點</label>
          <select className="w-full border rounded-lg p-3" value={projectId} onChange={e => setProjectId(e.target.value)}>{activeProjects.map(p => <option key={p.id} value={p.id}>{p.name}（{p.address}）</option>)}{activeProjects.length === 0 && <option value="">目前沒有可施工工地，請洽老闆</option>}</select>
          <label className="block font-bold mt-3">出勤時間</label>
          <div className="grid grid-cols-2 gap-2 mt-1">
            {([['full', '全天'], ['am_half', '上午半天'], ['pm_half', '下午半天'], ['overtime', '加班']] as const).map(([v, l]) => (
              <button key={v} className={`py-3 rounded-xl font-bold border ${type === v ? 'bg-yellow-400' : 'bg-white'}`} onClick={() => setType(v)}>{l}</button>
            ))}
          </div>
          <label className="block font-bold mt-3">加班時數（小時，可填 0）</label>
          <input className="w-full border rounded-lg p-3" type="number" min={0} step={0.5} value={otHours} onChange={e => setOtHours(Number(e.target.value))} />
          <label className="block font-bold mt-3">施工備註（選填）</label>
          <input className="w-full border rounded-lg p-3" value={note} onChange={e => setNote(e.target.value)} />
          <label className="block font-bold mt-3">施工照片（選填）</label>
          <input type="file" accept="image/*" className="w-full" onChange={e => { const f = e.target.files?.[0]; if (f) submitAttendance(f) }} />
          {msg && <p className="font-bold text-green-700 mt-2">{msg}</p>}
          <button className="w-full bg-yellow-400 font-black text-xl rounded-xl py-4 mt-3" disabled={!projectId} onClick={() => submitAttendance()}>送出回報</button>
        </section>
        <section className="bg-white rounded-xl p-4">
          <h2 className="font-black text-xl">我的出勤紀錄</h2>
          <select className="w-full border rounded-lg p-3 mt-2" value={periodKey} onChange={e => setPeriodKey(e.target.value)}>{periods.map(p => <option key={p.key} value={p.key}>{p.label}（{fmtTW(p.start)}–{fmtTW(p.end)}）</option>)}</select>
          <div className="bg-yellow-300 rounded-xl p-4 mt-3 text-center">
            <div className="text-lg font-bold">{period.label}</div>
            <div className="text-3xl font-black">共 {br.days} 天 · 可領 {ntd(br.total)}</div>
            <div className="text-sm">全天 {br.fullCount} 次 · 半天 {br.halfCount} 次 · 加班 {br.overtimeCount} 次（{br.overtimeHours} 小時）</div>
            <div className="text-sm">正常工資 {ntd(br.normalPay)} ＋ 加班費 {ntd(br.overtimePay)}（日薪 {ntd(emp.dailyWage)}）</div>
          </div>
          <ul className="mt-3 space-y-2">{myList.filter(a => a.date >= period.start && a.date <= period.end).map(a => (
            <li key={a.id} className="border rounded-lg p-3 flex justify-between"><span>{a.date} · {a.projectName} · {typeLabel(a.type)}{a.overtimeHours ? ` · 加班 ${a.overtimeHours} 小時` : ''}</span><span className="font-bold">{a.status}</span></li>
          ))}{myList.filter(a => a.date >= period.start && a.date <= period.end).length === 0 && <li className="text-gray-500">這一期還沒有紀錄</li>}</ul>
          <p className="text-xs text-gray-500 mt-3">領薪簽名只在老闆的 App 顯示，師傅登入後看不到。</p>
        </section>
      </main>
    </div>
  )
}

// ================= 老闆管理畫面 =================
function AdminView({ db, update, tab, setTab, logout, unpaidFor, totalUnpaid, projectSummaries, salarySummaries, syncError, createEmployeeWithAccount, resetStaffPassword, createStaffAccount }: { db: DB; update: (d: DB) => void; tab: string; setTab: (t: string) => void; logout: () => void; unpaidFor: (id: string) => number; totalUnpaid: number; projectSummaries: ProjectSummaryRow[]; salarySummaries: EmployeeSalarySummaryRow[]; syncError: string; createEmployeeWithAccount: (e: Employee) => Promise<void>; resetStaffPassword: (emp: Employee, pw: string) => Promise<void>; createStaffAccount: (emp: Employee, pw: string) => Promise<void> }) {
  const today = todayTW()
  const month = today.slice(0, 7)
  const todayAtt = db.attendances.filter(a => a.date === today)
  const pending = db.attendances.filter(a => a.status === '待審核')
  const activeProjects = db.projects.filter(p => p.status === '施工中')
  const monthReceipts = db.receipts.filter(r => r.date.startsWith(month) && r.status !== '未請款').reduce((s, r) => s + r.amount, 0)
  const monthExpenses = db.expenses.filter(e => e.date.startsWith(month)).reduce((s, e) => s + e.amount, 0)
  const outstanding = db.projects.reduce((s, p) => s + (p.contractAmount + p.extraAmount) - db.receipts.filter(r => r.projectId === p.id).reduce((a, r) => a + r.amount, 0), 0)

  const tabs = ['首頁', '工程', '員工', '出勤派工', '薪資', '報價', '丈量', '支出', '請款', '財務', '照片', '設定', '備份']
  return (
    <div className="min-h-screen bg-black text-white">
      <header className="p-4 flex justify-between items-center"><div><h1 className="text-2xl font-black text-yellow-400">隆誠工程管理</h1><p className="text-sm text-gray-300">隆誠工程行 · {supabaseStatus()} · {isSupabaseConfigured ? '' : '本機模式，正式請設定 Supabase'}</p></div><button className="bg-gray-700 rounded-lg px-3 py-2" onClick={logout}>登出</button></header>
      <nav className="flex flex-wrap gap-2 px-4 pb-3">{tabs.map(t => <button key={t} className={`px-4 py-2 rounded-xl font-bold ${tab === t ? 'bg-yellow-400 text-black' : 'bg-gray-800'}`} onClick={() => setTab(t)}>{t}</button>)}</nav>
      <main className="bg-gray-100 text-black rounded-t-3xl p-4 min-h-screen">
        {tab === '首頁' && <Home db={db} todayAtt={todayAtt} pending={pending} activeProjects={activeProjects} monthReceipts={monthReceipts} monthExpenses={monthExpenses} outstanding={outstanding} totalUnpaid={totalUnpaid} setTab={setTab} projectSummaries={projectSummaries} />}
        {tab === '工程' && <Projects db={db} update={update} />}
        {tab === '員工' && <Employees db={db} update={update} supabaseMode={isSupabaseConfigured} createEmployeeWithAccount={createEmployeeWithAccount} resetStaffPassword={resetStaffPassword} createStaffAccount={createStaffAccount} />}
        {tab === '出勤派工' && <AttendanceAdmin db={db} update={update} />}
        {tab === '薪資' && <SalaryAdmin db={db} update={update} unpaidFor={unpaidFor} salarySummaries={salarySummaries} />}
        {tab === '報價' && <Quotes db={db} update={update} />}
        {tab === '丈量' && <Measurements db={db} update={update} />}
        {tab === '支出' && <Expenses db={db} update={update} />}
        {tab === '請款' && <Receipts db={db} update={update} />}
        {tab === '財務' && <Finance db={db} />}
        {tab === '照片' && <Photos db={db} />}
        {tab === '設定' && <SettingsView db={db} update={update} syncError={syncError} />}
        {tab === '備份' && <Backup db={db} update={update} />}
      </main>
    </div>
  )
}

function Home({ db, todayAtt, pending, activeProjects, monthReceipts, monthExpenses, outstanding, totalUnpaid, setTab, projectSummaries }: any) {
  const cards: [string, string][] = [
    ['今日出勤', `${todayAtt.length} 人`], ['施工中工程', `${activeProjects.length} 件`], ['待審核出勤', `${pending.length} 筆`],
    ['本月營收（已收款）', ntd(monthReceipts)], ['本月支出', ntd(monthExpenses)], ['本月利潤', ntd(monthReceipts - monthExpenses)],
    ['待收工程款', ntd(Math.max(0, outstanding))], ['未付員工薪資', ntd(totalUnpaid)]
  ]
  return (
    <div>
      <h2 className="font-black text-2xl mb-3">公司營運首頁</h2>
      {projectSummaries && projectSummaries.length > 0 && (
        <section className="bg-white rounded-xl p-4 mb-3">
          <h3 className="font-bold">各工程預估利潤（Supabase project_summary 檢視，合約金額－出勤工資－支出）</h3>
          <p className="text-xs text-gray-500">檢視數字為準，不在前端重算；勞務成本與實際發薪是不同統計，不重複計入成本。</p>
          {projectSummaries.map((s: ProjectSummaryRow) => (
            <div key={s.project_id} className="flex justify-between border-t py-2 text-sm">
              <span>{s.project_name} · 合約 {ntd(s.contract_amount)} · 人工 {ntd(s.labor_cost)} · 支出 {ntd(s.expense_cost)} · 已收 {ntd(s.received_total)}</span>
              <b>{ntd(s.estimated_profit)}</b>
            </div>
          ))}
        </section>
      )}
      <p className="text-sm mb-3">今日派工：{db.dispatches.filter((d: any) => d.date === todayTW()).map((d: any) => `${d.projectName}`).join('、') || '尚未派工'}</p>
      <div className="grid grid-cols-2 gap-3">{cards.map(([k, v]) => <div key={k} className="bg-white rounded-xl p-4"><div className="text-gray-500">{k}</div><div className="text-2xl font-black">{v}</div></div>)}</div>
      <div className="grid grid-cols-2 gap-2 mt-4">
        {(['工程', '員工', '報價', '出勤派工', '支出', '請款', '薪資'] as const).map(t => <button key={t} className="bg-yellow-400 font-bold rounded-xl py-3" onClick={() => setTab(t)}>新增{t === '薪資' ? '發薪' : t}</button>)}
      </div>
      <h3 className="font-bold mt-4">今日出勤明細</h3>
      <ul className="space-y-2 mt-2">{todayAtt.map((a: Attendance) => <li key={a.id} className="bg-white rounded-lg p-3">{a.employeeName} · {a.projectName} · {typeLabel(a.type)} · {a.status}</li>)}{todayAtt.length === 0 && <li className="text-gray-500">今日尚無出勤</li>}</ul>
    </div>
  )
}

function Projects({ db, update }: { db: DB; update: (d: DB) => void }) {
  const [name, setName] = useState(''); const [client, setClient] = useState(''); const [address, setAddress] = useState(''); const [amount, setAmount] = useState(0); const [q, setQ] = useState('')
  const list = db.projects.filter(p => !q || p.name.includes(q) || p.client.includes(q) || p.address.includes(q))
  function add() {
    if (!name) { alert('請輸入工程名稱'); return }
    const p: Project = { id: uid(), code: nextCode('LC', db.projects.length + 1), name, client, contact: '', phone: '', address, startDate: todayTW(), expectedEnd: '', actualEnd: '', contractAmount: amount, extraAmount: 0, status: '施工中', note: '' }
    update({ ...db, projects: [...db.projects, p] }); setName(''); setClient(''); setAddress(''); setAmount(0)
  }
  return (
    <div>
      <h2 className="font-black text-2xl">工程管理</h2>
      <input className="w-full border rounded-lg p-3 mt-3" placeholder="搜尋工程 / 客戶 / 地址" value={q} onChange={e => setQ(e.target.value)} />
      <div className="bg-white rounded-xl p-4 mt-3 space-y-2">
        <input className="w-full border rounded-lg p-3" placeholder="工程名稱" value={name} onChange={e => setName(e.target.value)} />
        <input className="w-full border rounded-lg p-3" placeholder="客戶名稱" value={client} onChange={e => setClient(e.target.value)} />
        <input className="w-full border rounded-lg p-3" placeholder="施工地址" value={address} onChange={e => setAddress(e.target.value)} />
        <input className="w-full border rounded-lg p-3" type="number" placeholder="合約金額" value={amount || ''} onChange={e => setAmount(Number(e.target.value))} />
        <button className="w-full bg-yellow-400 font-bold rounded-lg py-3" onClick={add}>新增工程</button>
      </div>
      {list.map(p => {
        const approved = db.attendances.filter(a => a.projectId === p.id && a.status === '已審核')
        const labor = approved.reduce((s, a) => { const e = db.employees.find(x => x.id === a.employeeId); return s + (e ? calcSalary(e, [a]).total : 0) }, 0)
        const material = db.expenses.filter(e => e.projectId === p.id && (e.category === '油漆材料' || e.category === '批土材料')).reduce((s, e) => s + e.amount, 0)
        const other = db.expenses.filter(e => e.projectId === p.id && e.category !== '油漆材料' && e.category !== '批土材料').reduce((s, e) => s + e.amount, 0)
        const received = db.receipts.filter(r => r.projectId === p.id).reduce((s, r) => s + r.amount, 0)
        const income = p.contractAmount + p.extraAmount; const cost = labor + material + other; const profit = income - cost
        return (
          <div key={p.id} className="bg-white rounded-xl p-4 mt-3">
            <div className="flex justify-between"><b>{p.code} {p.name}</b><span>{p.status}</span></div>
            <div className="text-sm text-gray-600">{p.client} · {p.address}</div>
            <div className="grid grid-cols-2 gap-1 text-sm mt-2">
              <span>合約 {ntd(income)}</span><span>已收 {ntd(received)} · 未收 {ntd(Math.max(0, income - received))}</span>
              <span>人工 {ntd(labor)}</span><span>材料 {ntd(material)}</span>
              <span>其他成本 {ntd(other)}</span><span>總成本 {ntd(cost)}</span>
              <span>預估利潤 {ntd(profit)}</span><span>利潤率 {income ? (profit / income * 100).toFixed(1) + '%' : '—'}</span>
            </div>
            <div className="flex gap-2 mt-2">
              <select className="border rounded-lg p-2" value={p.status} onChange={e => update({ ...db, projects: db.projects.map(x => x.id === p.id ? { ...x, status: e.target.value as Project['status'] } : x) })}>{(['未開工', '施工中', '暫停施工', '已完工', '已結案'] as const).map(s => <option key={s}>{s}</option>)}</select>
              <button className="border rounded-lg px-3" onClick={() => { if (confirm('刪除此工程？相關紀錄不會自動刪除')) update({ ...db, projects: db.projects.filter(x => x.id !== p.id) }) }}>刪除</button>
            </div>
          </div>
        )
      })}
    </div>
  )
}

function Employees({ db, update, supabaseMode, createEmployeeWithAccount, resetStaffPassword, createStaffAccount }: { db: DB; update: (d: DB) => void; supabaseMode: boolean; createEmployeeWithAccount: (e: Employee) => Promise<void>; resetStaffPassword: (emp: Employee, pw: string) => Promise<void>; createStaffAccount: (emp: Employee, pw: string) => Promise<void> }) {
  const [name, setName] = useState(''); const [phone, setPhone] = useState(''); const [wage, setWage] = useState(3100); const [salaryType, setSalaryType] = useState<'日薪' | '月薪'>('日薪')
  async function add() {
    if (!name) { alert('請輸入姓名'); return }
    // 員工登入帳號在 staff_credentials（獨立表），不在 employees 表；
    // 由 staff-auth Edge Function 建立（createEmployeeWithAccount 會先等員工列同步完成）。
    const e: Employee = { id: uid(), code: nextCode('E', db.employees.length + 1), name, phone, position: '師傅', salaryType, dailyWage: wage, monthlyWage: wage * 22, overtimeRate: db.settings.defaultOvertimeRate, hireDate: todayTW(), status: '在職', note: '' }
    if (!supabaseMode) {
      update({ ...db, employees: [...db.employees, e] })
      alert(`${name} 已建立（本機模式：員工登入帳號需設定 Supabase 後才可建立）`)
    } else {
      try {
        await createEmployeeWithAccount(e)
        alert(`${name} 已建立，員工登入帳號預設密碼 123456（六位數），請請他登入後由你協助改密碼，或在下方重設`)
      } catch (err: any) {
        alert(`${name} 員工資料已建立，但員工登入帳號建立失敗：${err?.message || err}，請到 Supabase 確認 staff-auth 設定`)
      }
    }
    setName(''); setPhone('')
  }
  async function resetPw(emp: Employee) {
    if (!supabaseMode) { alert('本機模式不支援重設員工密碼，請先設定 Supabase'); return }
    const pw = prompt('輸入新六位數密碼', '123456'); if (!pw || !/^\d{6}$/.test(pw)) { alert('請輸入六位數數字密碼'); return }
    try { await resetStaffPassword(emp, pw); alert('密碼已重設（伺服器端雜湊儲存，不留明文；舊 session 已撤銷）') }
    catch (err: any) { alert(`重設失敗：${err?.message || err}`) }
  }
  // 沒有登入帳號的舊員工用「建立登入帳號」（operation=create，帳號即姓名）。
  // 已有帳號者請用上方的「重設密碼」，不要用建立（已存在會失敗）。
  async function createAccount(emp: Employee) {
    if (!supabaseMode) { alert('本機模式不支援建立員工登入帳號，請先設定 Supabase'); return }
    const pw = prompt(`為 ${emp.name} 建立登入帳號，輸入六位數密碼`, '123456'); if (!pw || !/^\d{6}$/.test(pw)) { alert('請輸入六位數數字密碼'); return }
    try { await createStaffAccount(emp, pw); alert(`${emp.name} 登入帳號已建立（帳號即姓名，密碼六位數，伺服器端雜湊儲存），師傅可用手機登入`) }
    catch (err: any) { alert(`建立失敗：${err?.message || err}`) }
  }
  // 刪除員工：只限沒有出勤、發薪紀錄的員工（例如剛建錯的重複資料）。
  // 有紀錄者為保留薪資歷史不能直接刪除，請改成離職或停用。
  // 刪除會經由 update() 同步刪除 Supabase employees 列；若該員工已有
  // staff_credentials 登入帳號，後端沒有刪除帳號的 API，登入帳號不會自動刪除，
  // 需另外用停用處理，刪除前會先提醒。
  function deleteEmployee(emp: Employee) {
    const hasAttendance = db.attendances.some(a => a.employeeId === emp.id)
    const hasPayment = db.payments.some(p => p.employeeId === emp.id)
    if (hasAttendance || hasPayment) { alert(`「${emp.name}」已有出勤或發薪紀錄，為保留紀錄不能直接刪除，請改成離職或停用`); return }
    if (!confirm(`確定要刪除員工「${emp.name}」？刪除後員工資料會從雲端移除，無法復原。若他已有登入帳號，登入帳號不會自動刪除，請另外停用。`)) return
    update({ ...db, employees: db.employees.filter(x => x.id !== emp.id) })
  }
  return (
    <div>
      <h2 className="font-black text-2xl">員工管理</h2>
      <p className="text-sm text-gray-600">每位員工薪資獨立設定，調整薪資不影響已成立的出勤與薪資紀錄（薪資以出勤當時的日薪快照計算為原則，正式上線建議將日薪寫入出勤紀錄）。</p>
      <div className="bg-white rounded-xl p-4 mt-3 space-y-2">
        <input className="w-full border rounded-lg p-3" placeholder="姓名（即登入帳號，如 王師傅）" value={name} onChange={e => setName(e.target.value)} />
        <input className="w-full border rounded-lg p-3" placeholder="電話" value={phone} onChange={e => setPhone(e.target.value)} />
        <div className="flex gap-2"><select className="border rounded-lg p-3" value={salaryType} onChange={e => setSalaryType(e.target.value as any)}><option>日薪</option><option>月薪</option></select>
        <input className="flex-1 border rounded-lg p-3" type="number" value={wage} onChange={e => setWage(Number(e.target.value))} placeholder="日薪" /></div>
        <button className="w-full bg-yellow-400 font-bold rounded-lg py-3" onClick={add}>新增員工（預設密碼 123456）</button>
      </div>
      <p className="text-sm text-gray-600 mt-3">師傅登入帳號由老闆在這裡建立，師傅用自己手機登入即可。已有帳號者用「重設密碼」；若師傅登入顯示帳號或密碼錯誤、且之前從未建立過登入帳號，請用該員工的「建立登入帳號」。刪除只限沒有出勤、發薪紀錄的員工（例如建錯的重複資料）；有紀錄者請改離職或停用，刪除也不會自動刪除已建立的登入帳號。</p>
      {db.employees.map(e => (
        <div key={e.id} className="bg-white rounded-xl p-4 mt-3">
          <b>{e.code} {e.name}</b> · {e.position} · {e.salaryType} {e.salaryType === '日薪' ? ntd(e.dailyWage) : ntd(e.monthlyWage)} · 加班 {ntd(e.overtimeRate)}/小時
          <div className="text-sm">電話 {e.phone} · 到職 {e.hireDate} · 狀態 {e.status}</div>
          <div className="flex flex-wrap gap-2 mt-2">
            <input className="border rounded-lg p-2 w-28" type="number" defaultValue={e.dailyWage} onBlur={ev => update({ ...db, employees: db.employees.map(x => x.id === e.id ? { ...x, dailyWage: Number(ev.target.value) } : x) })} />
            <span className="text-sm self-center">日薪（改此值不影響舊紀錄金額顯示邏輯，請見備註）</span>
            <button className="border rounded-lg px-3 py-2" onClick={() => resetPw(e)}>重設密碼</button>
            <button className="border border-yellow-500 text-yellow-700 rounded-lg px-3 py-2" onClick={() => createAccount(e)}>建立登入帳號</button>
            <button className="border border-red-500 text-red-600 rounded-lg px-3 py-2" onClick={() => deleteEmployee(e)}>刪除</button>
            <select className="border rounded-lg p-2" value={e.status} onChange={ev => update({ ...db, employees: db.employees.map(x => x.id === e.id ? { ...x, status: ev.target.value as Employee['status'] } : x) })}><option>在職</option><option>離職</option><option>停用</option></select>
          </div>
        </div>
      ))}
    </div>
  )
}

function AttendanceAdmin({ db, update }: { db: DB; update: (d: DB) => void }) {
  const [date, setDate] = useState(todayTW()); const [projectId, setProjectId] = useState(''); const [empIds, setEmpIds] = useState<string[]>([])
  function addDispatch() {
    if (!date || !projectId || empIds.length === 0) { alert('請選日期、工地與人員'); return }
    const proj = db.projects.find(p => p.id === projectId)
    update({ ...db, dispatches: [...db.dispatches, { id: uid(), date, projectId, projectName: proj?.name || '', employeeIds: empIds, note: '' }] })
  }
  return (
    <div>
      <h2 className="font-black text-2xl">出勤及派工管理</h2>
      <p className="text-sm text-gray-600">派工只是事先安排，不代表實際出勤，不得直接計算薪資。審核完成後員工不得自行修改。</p>
      <div className="bg-white rounded-xl p-4 mt-3">
        <h3 className="font-bold">預先派工</h3>
        <input className="w-full border rounded-lg p-3 mt-2" type="date" value={date} onChange={e => setDate(e.target.value)} />
        <select className="w-full border rounded-lg p-3 mt-2" value={projectId} onChange={e => setProjectId(e.target.value)}><option value="">選工地</option>{db.projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        <div className="flex flex-wrap gap-2 mt-2">{db.employees.filter(e => e.status === '在職').map(e => <button key={e.id} className={`px-3 py-2 rounded-lg border ${empIds.includes(e.id) ? 'bg-yellow-400' : 'bg-white'}`} onClick={() => setEmpIds(empIds.includes(e.id) ? empIds.filter(x => x !== e.id) : [...empIds, e.id])}>{e.name}</button>)}</div>
        <button className="w-full bg-yellow-400 font-bold rounded-lg py-3 mt-3" onClick={addDispatch}>新增派工</button>
      </div>
      <h3 className="font-bold mt-4">出勤審核（待審核 {db.attendances.filter(a => a.status === '待審核').length} 筆）</h3>
      {db.attendances.map(a => {
        const dayTotal = db.attendances.filter(x => x.employeeId === a.employeeId && x.date === a.date).reduce((s, x) => s + workDays(x), 0)
        return (
          <div key={a.id} className="bg-white rounded-xl p-4 mt-2">
            <div>{a.date} · {a.employeeName} · {a.projectName} · {typeLabel(a.type)}{a.overtimeHours ? ` · 加班 ${a.overtimeHours} 小時` : ''} · {a.status}</div>
            {dayTotal > 1 && <div className="text-red-600 font-bold">異常提醒：同一天正常工數 {dayTotal} 工，超過 1 工</div>}
            {a.note && <div className="text-sm">備註：{a.note}</div>}
            <div className="flex gap-2 mt-2">
              <button className="bg-green-500 text-white rounded-lg px-3 py-2" onClick={() => update({ ...db, attendances: db.attendances.map(x => x.id === a.id ? { ...x, status: '已審核' } : x) })}>審核通過</button>
              <button className="bg-red-500 text-white rounded-lg px-3 py-2" onClick={() => update({ ...db, attendances: db.attendances.map(x => x.id === a.id ? { ...x, status: '已退回' } : x) })}>退回</button>
              <button className="border rounded-lg px-3 py-2" onClick={() => update({ ...db, attendances: db.attendances.filter(x => x.id !== a.id) })}>刪除（管理員）</button>
            </div>
          </div>
        )
      })}
    </div>
  )
}

function SalaryAdmin({ db, update, unpaidFor, salarySummaries }: { db: DB; update: (d: DB) => void; unpaidFor: (id: string) => number; salarySummaries: EmployeeSalarySummaryRow[] }) {
  const today = todayTW(); const [periodKey, setPeriodKey] = useState(periodForDate(today).key)
  const periods = useMemo(() => listPeriods(today, 3, 3), [today])
  const period = periods.find(p => p.key === periodKey) || periodForDate(today)
  const [empId, setEmpId] = useState(''); const [amount, setAmount] = useState(0); const [method, setMethod] = useState<'現金' | '銀行轉帳'>('現金'); const [note, setNote] = useState(''); const [sig, setSig] = useState('')
  const emp = db.employees.find(e => e.id === empId)
  const inPeriod = emp ? db.attendances.filter(a => a.employeeId === emp.id && a.date >= period.start && a.date <= period.end && a.status === '已審核') : []
  const br = emp ? calcSalary(emp, inPeriod) : null
  const paidTotal = emp ? db.payments.filter(p => p.employeeId === emp.id).reduce((s, p) => s + p.amount, 0) : 0
  const unpaid = emp ? unpaidFor(emp.id) : 0
  function pay() {
    if (!emp || !amount || !sig) { alert('請選員工、輸入金額並請員工簽名'); return }
    const rec: SalaryPayment = { id: uid(), employeeId: emp.id, employeeName: emp.name, date: today, amount, method, note, signatureData: sig, signedAt: new Date().toISOString() }
    update({ ...db, payments: [...db.payments, rec] }); setAmount(0); setNote(''); setSig(''); alert('已儲存付款紀錄，簽名與付款永久關聯')
  }
  return (
    <div>
      <h2 className="font-black text-2xl">薪資管理與發放簽收</h2>
      <p className="text-sm text-gray-600">沒有固定發薪日，可隨時發薪、全額／部分／預支、同日多次。已簽收紀錄不得直接覆蓋或任意刪除。</p>
      <select className="w-full border rounded-lg p-3 mt-3" value={periodKey} onChange={e => setPeriodKey(e.target.value)}>{periods.map(p => <option key={p.key} value={p.key}>{p.label}（{fmtTW(p.start)}–{fmtTW(p.end)}）</option>)}</select>
      <div className="bg-white rounded-xl p-4 mt-3 space-y-2">
        <select className="w-full border rounded-lg p-3" value={empId} onChange={e => setEmpId(e.target.value)}><option value="">選員工</option>{db.employees.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}</select>
        {emp && br && <div className="bg-yellow-100 rounded-lg p-3">本期 {period.label}：共 {br.days} 天（全天 {br.fullCount}、半天 {br.halfCount}、加班 {br.overtimeHours} 小時）· 應付 {ntd(br.total)}<br />累計應付（全部已審核）{ntd(br.total + 0)} · 累計已付 {ntd(paidTotal)} · 剩餘未付 {ntd(unpaid)}</div>}
        <input className="w-full border rounded-lg p-3" type="number" placeholder="本次發放金額" value={amount || ''} onChange={e => setAmount(Number(e.target.value))} />
        <select className="w-full border rounded-lg p-3" value={method} onChange={e => setMethod(e.target.value as any)}><option>現金</option><option>銀行轉帳</option></select>
        <input className="w-full border rounded-lg p-3" placeholder="付款備註" value={note} onChange={e => setNote(e.target.value)} />
        <h3 className="font-bold">員工手寫簽名（在老闆手機上簽）</h3>
        {sig ? <img src={sig} alt="簽名" className="border bg-white w-full" /> : <SignaturePad onDone={setSig} />}
        <button className="w-full bg-yellow-400 font-black rounded-lg py-3" onClick={pay}>儲存付款紀錄</button>
      </div>
      <h3 className="font-bold mt-4">簽名紀錄（僅老闆可見）</h3>
      {salarySummaries && salarySummaries.length > 0 && (
        <div className="bg-white rounded-xl p-4 mt-2">
          <h4 className="font-bold">雲端薪資總數（employee_salary_summary 檢視，不在前端重算）</h4>
          {salarySummaries.map(s => (
            <div key={s.employee_id} className="flex justify-between border-t py-2 text-sm">
              <span>{s.employee_name} · 共 {s.total_work_days} 天 · 加班 {s.total_overtime_hours} 小時</span>
              <span>應付 {ntd(s.total_salary)} · 已付 {ntd(s.total_paid)} · 未付 {ntd(s.unpaid_salary)}</span>
            </div>
          ))}
        </div>
      )}
      {db.payments.map(p => (
        <div key={p.id} className="bg-white rounded-xl p-4 mt-2"><div>{p.date} · {p.employeeName} · {ntd(p.amount)} · {p.method} · {p.note}</div>{p.signatureData && <img src={p.signatureData} alt="簽名" className="border bg-white mt-2 w-64" />}<div className="text-xs text-gray-500">簽收時間 {new Date(p.signedAt).toLocaleString('zh-TW')}</div></div>
      ))}
      <h3 className="font-bold mt-4">各員工未付薪資</h3>
      {db.employees.map(e => <div key={e.id} className="bg-white rounded-lg p-3 mt-2 flex justify-between"><span>{e.name}</span><b>{ntd(unpaidFor(e.id))}</b></div>)}
    </div>
  )
}

function Quotes({ db, update }: { db: DB; update: (d: DB) => void }) {
  const [projectId, setProjectId] = useState(''); const [items, setItems] = useState<QuoteItem[]>([{ name: '油漆施工', spec: '', qty: 1, unit: '坪', price: 1000 }]); const [tax, setTax] = useState<0 | 0.05>(0.05)
  const subtotal = items.reduce((s, i) => s + i.qty * i.price, 0); const total = Math.round(subtotal * (1 + tax))
  function save() {
    const proj = db.projects.find(p => p.id === projectId)
    const q: Quote = { id: uid(), code: nextCode('Q', db.quotes.length + 1), date: todayTW(), client: proj?.client || '', projectId, projectName: proj?.name || '', address: proj?.address || '', items, taxRate: tax, note: '', paymentTerms: '', version: 1, status: '草稿' }
    update({ ...db, quotes: [...db.quotes, q] })
  }
  return (
    <div>
      <h2 className="font-black text-2xl">工程報價</h2>
      <div className="bg-white rounded-xl p-4 mt-3 space-y-2">
        <select className="w-full border rounded-lg p-3" value={projectId} onChange={e => setProjectId(e.target.value)}><option value="">選工程</option>{db.projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        {items.map((it, i) => (
          <div key={i} className="border rounded-lg p-2 grid grid-cols-2 gap-2">
            <input className="border rounded p-2" placeholder="項目" value={it.name} onChange={e => setItems(items.map((x, j) => j === i ? { ...x, name: e.target.value } : x))} />
            <input className="border rounded p-2" placeholder="規格" value={it.spec} onChange={e => setItems(items.map((x, j) => j === i ? { ...x, spec: e.target.value } : x))} />
            <input className="border rounded p-2" type="number" placeholder="數量" value={it.qty} onChange={e => setItems(items.map((x, j) => j === i ? { ...x, qty: Number(e.target.value) } : x))} />
            <select className="border rounded p-2" value={it.unit} onChange={e => setItems(items.map((x, j) => j === i ? { ...x, unit: e.target.value } : x))}>{['坪', '才', '平方公尺', '工', '式', '米', '組'].map(u => <option key={u}>{u}</option>)}</select>
            <input className="border rounded p-2 col-span-2" type="number" placeholder="單價" value={it.price} onChange={e => setItems(items.map((x, j) => j === i ? { ...x, price: Number(e.target.value) } : x))} />
            <div className="col-span-2 font-bold">小計 {ntd(it.qty * it.price)}</div>
          </div>
        ))}
        <button className="border rounded-lg px-3 py-2" onClick={() => setItems([...items, { name: '', spec: '', qty: 1, unit: '坪', price: 0 }])}>＋新增項目</button>
        <div className="flex gap-2"><label>營業稅</label><select className="border rounded p-2" value={tax} onChange={e => setTax(Number(e.target.value) as any)}><option value={0.05}>5%</option><option value={0}>不另加稅</option></select></div>
        <div className="font-black text-xl">未稅 {ntd(subtotal)} · 含稅 {ntd(total)}</div>
        <button className="w-full bg-yellow-400 font-bold rounded-lg py-3" onClick={save}>儲存報價單</button>
        <button className="w-full border rounded-lg py-3" onClick={() => window.print()}>列印 / 匯出 PDF（瀏覽器列印）</button>
      </div>
      {db.quotes.map(q => <div key={q.id} className="bg-white rounded-xl p-4 mt-2"><b>{q.code}</b> · {q.projectName} · {q.date} · 含稅 {ntd(q.items.reduce((s, i) => s + i.qty * i.price, 0) * (1 + q.taxRate))} · {q.status}</div>)}
      <p className="text-sm text-gray-500 mt-2">LINE 傳送：請用瀏覽器列印存 PDF 後再以 LINE 傳送，App 內不直接串 LINE（需 LINE 官方帳號另行申請）。</p>
    </div>
  )
}

function Measurements({ db, update }: { db: DB; update: (d: DB) => void }) {
  const [projectId, setProjectId] = useState(''); const [itemType, setItemType] = useState<'矽酸蓋板' | '牆壁'>('矽酸蓋板'); const [wallFinish, setWallFinish] = useState<'有批土' | '沒批土'>('有批土')
  const [length, setLength] = useState(0); const [height, setHeight] = useState(0); const [faces, setFaces] = useState(1); const [deduct, setDeduct] = useState(0); const [unitPrice, setUnitPrice] = useState(0)
  const areaM2 = Math.max(0, length * height * faces - deduct); const areaPing = m2ToPing(areaM2); const areaCai = pingToCai(areaPing)
  function save() {
    const proj = db.projects.find(p => p.id === projectId)
    const m: Measurement = { id: uid(), projectId, projectName: proj?.name || '', date: todayTW(), itemType, wallFinish: itemType === '牆壁' ? wallFinish : undefined, length, height, width: 0, faces, deduct, areaM2, areaPing, areaCai, unitPrice, amount: Math.round(areaPing * unitPrice), note: '' }
    update({ ...db, measurements: [...db.measurements, m] })
  }
  return (
    <div>
      <h2 className="font-black text-2xl">工程丈量</h2>
      <div className="bg-white rounded-xl p-4 mt-3 space-y-2">
        <select className="w-full border rounded-lg p-3" value={projectId} onChange={e => setProjectId(e.target.value)}><option value="">選工程</option>{db.projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        <div className="flex gap-2">
          <button className={`flex-1 py-3 rounded-xl font-bold ${itemType === '矽酸蓋板' ? 'bg-yellow-400' : 'bg-gray-100 border'}`} onClick={() => setItemType('矽酸蓋板')}>矽酸蓋板</button>
          <button className={`flex-1 py-3 rounded-xl font-bold ${itemType === '牆壁' ? 'bg-yellow-400' : 'bg-gray-100 border'}`} onClick={() => setItemType('牆壁')}>牆壁</button>
        </div>
        {itemType === '牆壁' && <div className="flex gap-2"><button className={`flex-1 py-3 rounded-xl font-bold ${wallFinish === '有批土' ? 'bg-yellow-400' : 'bg-gray-100 border'}`} onClick={() => setWallFinish('有批土')}>有批土</button><button className={`flex-1 py-3 rounded-xl font-bold ${wallFinish === '沒批土' ? 'bg-yellow-400' : 'bg-gray-100 border'}`} onClick={() => setWallFinish('沒批土')}>沒批土</button></div>}
        <div className="grid grid-cols-2 gap-2">
          <input className="border rounded-lg p-3" type="number" placeholder="長度（m）" value={length || ''} onChange={e => setLength(Number(e.target.value))} />
          <input className="border rounded-lg p-3" type="number" placeholder="高度（m）" value={height || ''} onChange={e => setHeight(Number(e.target.value))} />
          <input className="border rounded-lg p-3" type="number" placeholder="面數" value={faces} onChange={e => setFaces(Number(e.target.value))} />
          <input className="border rounded-lg p-3" type="number" placeholder="門窗扣除（m²）" value={deduct || ''} onChange={e => setDeduct(Number(e.target.value))} />
          <input className="border rounded-lg p-3 col-span-2" type="number" placeholder="施工單價（每坪）" value={unitPrice || ''} onChange={e => setUnitPrice(Number(e.target.value))} />
        </div>
        <div className="bg-yellow-100 rounded-lg p-3 font-bold">面積 {areaM2.toFixed(2)} m² ＝ {areaPing.toFixed(2)} 坪 ＝ {areaCai.toFixed(1)} 才 · 金額 {ntd(areaPing * unitPrice)}</div>
        <p className="text-sm">換算：m² ÷ 3.305785 ＝ 坪；坪 × 3.305785 ＝ m²；坪 × 36 ＝ 才；才 ÷ 36 ＝ 坪。</p>
        <button className="w-full bg-yellow-400 font-bold rounded-lg py-3" onClick={save}>儲存丈量</button>
        <button className="w-full border rounded-lg py-3" onClick={() => { if (!projectId) return; const q: Quote = { id: uid(), code: nextCode('Q', db.quotes.length + 1), date: todayTW(), client: '', projectId, projectName: db.projects.find(p => p.id === projectId)?.name || '', address: '', items: [{ name: itemType + (itemType === '牆壁' ? `（${wallFinish}）` : ''), spec: '', qty: Number(areaPing.toFixed(2)), unit: '坪', price: unitPrice }], taxRate: 0.05, note: '由丈量帶入', paymentTerms: '', version: 1, status: '草稿' }; update({ ...db, quotes: [...db.quotes, q] }); alert('已帶入報價單，請到報價頁確認') }}>帶入報價單</button>
      </div>
      {db.measurements.map(m => <div key={m.id} className="bg-white rounded-xl p-4 mt-2">{m.date} · {m.projectName} · {m.itemType}{m.wallFinish ? `（${m.wallFinish}）` : ''} · {m.areaM2.toFixed(2)} m² / {m.areaPing.toFixed(2)} 坪 · {ntd(m.amount)}</div>)}
    </div>
  )
}

function Expenses({ db, update }: { db: DB; update: (d: DB) => void }) {
  const [projectId, setProjectId] = useState(''); const [category, setCategory] = useState<Expense['category']>('油漆材料'); const [item, setItem] = useState(''); const [amount, setAmount] = useState(0)
  function add() { if (!item || !amount) { alert('請填品項與金額'); return }; const proj = db.projects.find(p => p.id === projectId); update({ ...db, expenses: [...db.expenses, { id: uid(), date: todayTW(), projectId, projectName: proj?.name || '', category, item, qty: 1, price: amount, amount, supplier: '', paid: true, note: '' }] }); setItem(''); setAmount(0) }
  return (
    <div><h2 className="font-black text-2xl">材料及支出</h2>
      <div className="bg-white rounded-xl p-4 mt-3 space-y-2">
        <select className="w-full border rounded-lg p-3" value={projectId} onChange={e => setProjectId(e.target.value)}><option value="">選工程</option>{db.projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        <select className="w-full border rounded-lg p-3" value={category} onChange={e => setCategory(e.target.value as any)}>{['油漆材料', '批土材料', '消耗品', '工具設備', '交通費', '外包費用', '其他支出'].map(c => <option key={c}>{c}</option>)}</select>
        <input className="w-full border rounded-lg p-3" placeholder="品項名稱（如 乳膠漆、黑土、砂紙）" value={item} onChange={e => setItem(e.target.value)} />
        <input className="w-full border rounded-lg p-3" type="number" placeholder="總金額" value={amount || ''} onChange={e => setAmount(Number(e.target.value))} />
        <button className="w-full bg-yellow-400 font-bold rounded-lg py-3" onClick={add}>新增支出</button>
      </div>
      {db.expenses.map(e => <div key={e.id} className="bg-white rounded-xl p-3 mt-2 flex justify-between"><span>{e.date} · {e.projectName} · {e.category} · {e.item}</span><b>{ntd(e.amount)}</b></div>)}
      <p className="text-sm text-gray-500 mt-2">人工成本由出勤薪資自動計算，不在此重複登記，避免工程成本重複計算。</p>
    </div>
  )
}

function Receipts({ db, update }: { db: DB; update: (d: DB) => void }) {
  const [projectId, setProjectId] = useState(''); const [amount, setAmount] = useState(0); const [stage, setStage] = useState('訂金')
  function add() { const proj = db.projects.find(p => p.id === projectId); if (!proj || !amount) { alert('請選工程與金額'); return }; update({ ...db, receipts: [...db.receipts, { id: uid(), projectId, projectName: proj.name, date: todayTW(), expectedDate: '', amount, method: '轉帳', stage, status: '已收款', note: '' }] }); setAmount(0) }
  return (
    <div><h2 className="font-black text-2xl">工程請款及收款</h2>
      <p className="text-sm text-gray-600">已請款不代表已收款，兩者分開記錄；同一工程可多次請款、多次收款。</p>
      <div className="bg-white rounded-xl p-4 mt-3 space-y-2">
        <select className="w-full border rounded-lg p-3" value={projectId} onChange={e => setProjectId(e.target.value)}><option value="">選工程</option>{db.projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        <select className="w-full border rounded-lg p-3" value={stage} onChange={e => setStage(e.target.value)}>{['訂金', '第一階段工程款', '第二階段工程款', '追加工程款', '尾款'].map(s => <option key={s}>{s}</option>)}</select>
        <input className="w-full border rounded-lg p-3" type="number" placeholder="本次收款金額" value={amount || ''} onChange={e => setAmount(Number(e.target.value))} />
        <button className="w-full bg-yellow-400 font-bold rounded-lg py-3" onClick={add}>新增收款</button>
      </div>
      {db.projects.map(p => { const got = db.receipts.filter(r => r.projectId === p.id).reduce((s, r) => s + r.amount, 0); return <div key={p.id} className="bg-white rounded-xl p-3 mt-2 flex justify-between"><span>{p.name} · 合約 {ntd(p.contractAmount + p.extraAmount)}</span><b>已收 {ntd(got)} · 未收 {ntd(Math.max(0, p.contractAmount + p.extraAmount - got))}</b></div> })}
    </div>
  )
}

function Finance({ db }: { db: DB }) {
  const [from, setFrom] = useState(''); const [to, setTo] = useState('')
  const inRange = (d: string) => (!from || d >= from) && (!to || d <= to)
  const income = db.receipts.filter(r => inRange(r.date)).reduce((s, r) => s + r.amount, 0)
  const out = db.expenses.filter(e => inRange(e.date)).reduce((s, e) => s + e.amount, 0)
  const labor = db.attendances.filter(a => inRange(a.date) && a.status === '已審核').reduce((s, a) => { const e = db.employees.find(x => x.id === a.employeeId); return s + (e ? calcSalary(e, [a]).total : 0) }, 0)
  const paidSalary = db.payments.filter(p => inRange(p.date)).reduce((s, p) => s + p.amount, 0)
  return (
    <div><h2 className="font-black text-2xl">財務統計</h2>
      <div className="flex gap-2 mt-3"><input className="border rounded-lg p-3" type="date" value={from} onChange={e => setFrom(e.target.value)} /><input className="border rounded-lg p-3" type="date" value={to} onChange={e => setTo(e.target.value)} /></div>
      <div className="grid grid-cols-2 gap-3 mt-3">
        {[['工程收入（已收款）', income], ['支出（材料等）', out], ['人工成本（已審核出勤）', labor], ['實際發薪', paidSalary], ['現金流（收款－付款）', income - out - paidSalary], ['預估利潤（收入－總成本）', income - out - labor]].map(([k, v]) => <div key={k as string} className="bg-white rounded-xl p-4"><div className="text-gray-500">{k}</div><div className="text-xl font-black">{ntd(v as number)}</div></div>)}
      </div>
      <p className="text-sm text-gray-500 mt-3">實際現金流與工程損益分開計算。完整圖表與 Excel 匯出請用備份頁匯出 CSV 後在 Excel 製圖。</p>
      <h3 className="font-bold mt-4">各工程利潤比較</h3>
      {db.projects.map(p => { const inc = p.contractAmount + p.extraAmount; const cost = db.attendances.filter(a => a.projectId === p.id && a.status === '已審核').reduce((s, a) => { const e = db.employees.find(x => x.id === a.employeeId); return s + (e ? calcSalary(e, [a]).total : 0) }, 0) + db.expenses.filter(e => e.projectId === p.id).reduce((s, e) => s + e.amount, 0); return <div key={p.id} className="bg-white rounded-lg p-3 mt-2 flex justify-between"><span>{p.name}</span><b>{ntd(inc - cost)}（{inc ? ((inc - cost) / inc * 100).toFixed(1) + '%' : '—'}）</b></div> })}
    </div>
  )
}

function Photos({ db }: { db: DB }) {
  const [projectId, setProjectId] = useState(db.projects[0]?.id || '')
  const list = db.attendances.filter(a => a.projectId === projectId && a.photoDataUrl)
  return (
    <div><h2 className="font-black text-2xl">工程照片</h2>
      <select className="w-full border rounded-lg p-3 mt-3" value={projectId} onChange={e => setProjectId(e.target.value)}>{db.projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
      <p className="text-sm text-gray-600 mt-2">施工照片由師傅出勤回報時上傳，依工程與日期歸檔。正式 Supabase 上線後請改用 Storage 儲存桶。</p>
      <div className="grid grid-cols-2 gap-2 mt-3">{list.map(a => <figure key={a.id} className="bg-white rounded-lg p-2"><img src={a.photoDataUrl} alt="施工照片" className="w-full" /><figcaption className="text-xs">{a.date} · {a.employeeName}</figcaption></figure>)}{list.length === 0 && <p className="text-gray-500 col-span-2">此工程尚無照片</p>}</div>
    </div>
  )
}

function SettingsView({ db, update, syncError }: { db: DB; update: (d: DB) => void; syncError: string }) {
  const [s, setS] = useState(db.settings)
  return (
    <div><h2 className="font-black text-2xl">系統設定</h2>
      <div className="bg-white rounded-xl p-4 mt-3 space-y-2">
        <p className="text-sm font-bold">Supabase 狀態：{supabaseStatus()}。{isSupabaseConfigured ? '已連接既有專案 hjqhwdbptxlweauqebof，資料寫入雲端（owner_id 隔離）。' : '未設定，本機模式。'}</p>
        {syncError && <p className="text-sm text-red-600 font-bold">{syncError}</p>}
        {!isSupabaseConfigured && <p className="text-sm text-gray-500">正式使用請在 .env 填 VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY（不要把 service_role key 放進前端）。</p>}
        <input className="w-full border rounded-lg p-3" placeholder="公司名稱" value={s.companyName} onChange={e => setS({ ...s, companyName: e.target.value })} />
        <input className="w-full border rounded-lg p-3" placeholder="統編" value={s.taxId} onChange={e => setS({ ...s, taxId: e.target.value })} />
        <input className="w-full border rounded-lg p-3" placeholder="地址" value={s.address} onChange={e => setS({ ...s, address: e.target.value })} />
        <input className="w-full border rounded-lg p-3" placeholder="電話" value={s.phone} onChange={e => setS({ ...s, phone: e.target.value })} />
        <input className="w-full border rounded-lg p-3" placeholder="銀行" value={s.bank} onChange={e => setS({ ...s, bank: e.target.value })} />
        <input className="w-full border rounded-lg p-3" placeholder="分行" value={s.bankBranch} onChange={e => setS({ ...s, bankBranch: e.target.value })} />
        <input className="w-full border rounded-lg p-3" placeholder="戶名" value={s.bankAccountName} onChange={e => setS({ ...s, bankAccountName: e.target.value })} />
        <input className="w-full border rounded-lg p-3" placeholder="帳號" value={s.bankAccount} onChange={e => setS({ ...s, bankAccount: e.target.value })} />
        <label className="block">預設加班費率（每小時）<input className="w-full border rounded-lg p-3" type="number" value={s.defaultOvertimeRate} onChange={e => setS({ ...s, defaultOvertimeRate: Number(e.target.value) })} /></label>
        <button className="w-full bg-yellow-400 font-bold rounded-lg py-3" onClick={() => update({ ...db, settings: s })}>儲存設定</button>
      </div>
      <p className="text-sm text-gray-500 mt-2">常用施工項目與報價單價請在報價頁直接輸入，系統會保留在報價紀錄中。已知限制見 README 第 3 階段狀態。</p>
    </div>
  )
}

function Backup({ db, update }: { db: DB; update: (d: DB) => void }) {
  function download(name: string, text: string, type = 'application/json') { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click() }
  function exportCSV() {
    const rows = [['日期', '員工', '工地', '類型', '加班時數', '狀態'], ...db.attendances.map(a => [a.date, a.employeeName, a.projectName, typeLabel(a.type), String(a.overtimeHours || 0), a.status])]
    download('long-cheng-attendance.csv', rows.map(r => r.join(',')).join('\n'), 'text/csv')
  }
  async function importFile(f: File) {
    const text = await f.text(); try { const parsed = JSON.parse(text) as DB; update(parsed); alert('已還原備份') } catch { alert('備份檔格式錯誤') }
  }
  return (
    <div><h2 className="font-black text-2xl">備份</h2>
      <div className="space-y-2 mt-3">
        <button className="w-full bg-yellow-400 font-bold rounded-lg py-3" onClick={() => download(`long-cheng-backup-${todayTW()}.json`, JSON.stringify(db, null, 2))}>匯出完整備份 JSON</button>
        <button className="w-full border rounded-lg py-3 bg-white" onClick={exportCSV}>匯出出勤 CSV（Excel 可開）</button>
        <label className="block bg-white border rounded-lg py-3 text-center">匯入備份 JSON<input type="file" accept="application/json" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) importFile(f) }} /></label>
      </div>
      <p className="text-sm text-gray-500 mt-3">請定期匯出備份。更換手機、重裝 App 或清除瀏覽器資料前務必先匯出；正式 Supabase 上線後資料在雲端，不會因清瀏覽器遺失。</p>
    </div>
  )
}
