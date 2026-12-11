// staff-auth Edge Function（隆誠工程行）。
// 來源：2026-12-11 第 0 階段盤點時下載的版本，另加 2026-12-11 17:22
// 已部署的 CORS 雙來源寫法（只允許以下兩個完整網域，不設 *），以及
// 2026-12-11 新增的師傅資料端點 my_data / submit_attendance。
// 部署方式：把本檔整檔貼到 Supabase Dashboard → Edge Functions →
// staff-auth → Code，按 Deploy。部署前請先比對 diff，確認 CORS 雙來源
// 還在、既有 login / manage_account / validate_session 邏輯未動。
// 本檔不含任何密鑰；SUPABASE_URL、SUPABASE_SERVICE_ROLE_KEY、
// STAFF_PASSWORD_PEPPER、STAFF_LOGIN_ENABLED 皆由 Edge Function Secrets 提供。
import { createClient } from "npm:@supabase/supabase-js@2";

// CORS：只允許舊版與新版兩個完整網域，不設 *。其他來源一律回 403。
const ALLOWED_ORIGINS = [
  "https://longcheng-app.a95889060.workers.dev",
  "https://longcheng-v2.pages.dev",
];

const corsBase = {
  "Access-Control-Allow-Headers":
    "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-store",
  "Vary": "Origin",
};

// 依請求來源產生 CORS 標頭：通過檢查的來源回傳其完整網域，
// 其餘情況回傳預設的第一個允許來源。
function corsHeaders(origin: string | null) {
  return {
    ...corsBase,
    "Access-Control-Allow-Origin":
      origin && ALLOWED_ORIGINS.includes(origin)
        ? origin
        : ALLOWED_ORIGINS[0],
  };
}

const encoder = new TextEncoder();

function reply(data: unknown, status = 200, origin: string | null = null) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders(origin),
      "Content-Type": "application/json",
    },
  });
}

function hex(bytes: Uint8Array) {
  return Array.from(bytes)
    .map(b => b.toString(16).padStart(2, "0"))
    .join("");
}

async function sha256(value: string) {
  const result = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(value)
  );
  return hex(new Uint8Array(result));
}

async function protectPassword(pin: string) {
  const pepper = Deno.env.get(
    "STAFF_PASSWORD_PEPPER"
  );

  if (!pepper) {
    throw new Error("Missing configuration");
  }

  const raw = Uint8Array.from(
    atob(pepper),
    c => c.charCodeAt(0)
  );

  if (raw.length !== 32) {
    throw new Error("Invalid configuration");
  }

  const key = await crypto.subtle.importKey(
    "raw",
    raw,
    {
      name: "HMAC",
      hash: "SHA-256",
    },
    false,
    ["sign"]
  );

  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(pin)
  );

  return hex(new Uint8Array(signature));
}

// ── 師傅打卡上雲端（2026-12-11 新增）─────────────────────
// 師傅沒有直接讀寫業務表的 RLS 政策，因此用 staff session token
// （login 回傳的 64 字元 hex，存在師傅手機 localStorage）驗證身分，
// 再以 service_role 從後端讀寫。絕不信任前端傳來的 owner_id /
// employee_id，一律以 staff_validate_session 回傳的 session 為準。

interface StaffIdentity {
  employeeId: string;
  ownerId: string;
  name: string;
}

// 以 Bearer staff token 驗證師傅身分。回傳 null 時呼叫端依 reason 回應。
async function validateStaffToken(
  db: ReturnType<typeof createClient>,
  req: Request,
): Promise<{ identity: StaffIdentity } | { status: number; message: string }> {
  const authorization = req.headers.get("authorization") || "";
  const token = authorization.startsWith("Bearer ")
    ? authorization.slice(7)
    : "";

  if (!/^[0-9a-f]{64}$/.test(token)) {
    return { status: 401, message: "登入憑證無效" };
  }

  const tokenHash = await sha256(token);
  const { data, error } = await db.rpc(
    "staff_validate_session",
    { p_token_hash: tokenHash },
  );

  if (error) {
    return { status: 500, message: "驗證服務暫時無法使用" };
  }

  if (!data?.success || !data.employee_id) {
    return { status: 401, message: "登入已失效，請重新登入" };
  }

  // RPC 會回 owner_id；若未回傳，之後再以 employees 表補查。
  return {
    identity: {
      employeeId: String(data.employee_id),
      ownerId: String(data.owner_id || ""),
      name: String(data.name || ""),
    },
  };
}

function isUuid(v: unknown): v is string {
  return typeof v === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

// 台北今天（YYYY-MM-DD），只用日期，不用時間。
function todayTW(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

// 計薪期 key，與前端 src/lib/payPeriod.ts 的 periodForDate 完全一致：
// 每月 6–20 號為一期（key 為當月 6 號），21 號–隔月 5 號為一期
// （key 為當月 21 號），1–5 號歸屬上月 21 號起的那一期。
function periodKeyForDate(dateStr: string): string {
  const [y, m, day] = dateStr.split("-").map(Number);
  const pad = (n: number) => String(n).padStart(2, "0");
  if (day >= 6 && day <= 20) return `${y}-${pad(m)}-06`;
  if (day >= 21) return `${y}-${pad(m)}-21`;
  const pm = m === 1 ? 12 : m - 1;
  const py = m === 1 ? y - 1 : y;
  return `${py}-${pad(pm)}-21`;
}

const ATTENDANCE_TYPES = ["full", "am_half", "pm_half", "overtime"] as const;
type AttendanceType = (typeof ATTENDANCE_TYPES)[number];

// 出勤類型 → work_days：全天 1、上下午半天 0.5、加班 0（只計加班費）。
// 已知缺口：DB 沒有上午／下午半天之分，兩者都存 0.5，讀回一律視為上午半天。
function workDaysForType(type: AttendanceType): number {
  if (type === "full") return 1;
  if (type === "am_half" || type === "pm_half") return 0.5;
  return 0;
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin");

  // CORS：來源不在允許清單（含無 Origin 標頭）一律回 403，不設 *。
  if (!origin || !ALLOWED_ORIGINS.includes(origin)) {
    return reply({
      success: false,
      message: "來源不允許",
    }, 403, origin);
  }

  if (req.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: corsHeaders(origin),
    });
  }

  if (req.method !== "POST") {
    return reply({
      success: false,
      message: "不支援的操作",
    }, 405, origin);
  }

  try {
    const url = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get(
      "SUPABASE_SERVICE_ROLE_KEY"
    );

    if (!url || !serviceKey) {
      throw new Error("Missing configuration");
    }

    const db = createClient(url, serviceKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });

    const body = await req.json();

    if (!body || typeof body !== "object") {
      return reply({
        success: false,
        message: "資料格式錯誤",
      }, 400, origin);
    }

    if (
  body.action === "check" ||
  body.action === "account_status" ||
  body.action === "manage_account"
) {
      const authorization =
        req.headers.get("authorization") || "";

      if (!authorization.startsWith("Bearer ")) {
        return reply({
          success: false,
        }, 401, origin);
      }

      const token = authorization.slice(7);

      const { data, error } =
        await db.auth.getUser(token);

      if (error || !data.user) {
        return reply({
          success: false,
        }, 401, origin);
      }

      const admin = await db
        .from("admin_accounts")
        .select("user_id")
        .eq("user_id", data.user.id)
        .maybeSingle();

      if (admin.error) {
        throw new Error("Admin check failed");
      }

      if (!admin.data) {
        return reply({
          success: false,
        }, 403, origin);
      }

           if (
        body.action === "account_status" ||
        body.action === "manage_account"
      ) {
        const employeeId = body.employee_id;

        if (
          typeof employeeId !== "string" ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(employeeId)
        ) {
          return reply({
            success: false,
            message: "員工編號錯誤",
          }, 400, origin);
        }

        const employee = await db
          .from("employees")
          .select("id,name,active")
          .eq("id", employeeId)
          .eq("owner_id", data.user.id)
          .maybeSingle();

        if (employee.error) {
          throw new Error("Employee check failed");
        }

        if (!employee.data) {
          return reply({
            success: false,
            message: "找不到員工",
          }, 404, origin);
        }

        if (body.action === "account_status") {
          const account = await db
            .from("staff_credentials")
            .select(
              "employee_id,username,enabled,failed_attempts,locked_until,last_login_at,password_changed_at"
            )
            .eq("employee_id", employeeId)
            .maybeSingle();

          if (account.error) {
            throw new Error("Account query failed");
          }

          return reply({
            success: true,
            employee: employee.data,
            account: account.data,
          }, 200, origin);
        }

        const operation = body.operation;

        const allowed = [
          "create",
          "reset_password",
          "enable",
          "disable",
          "force_logout",
        ];

        if (!allowed.includes(operation)) {
          return reply({
            success: false,
            message: "不支援的帳號操作",
          }, 400, origin);
        }

        let username = null;
        let secret = null;

        if (operation === "create") {
          if (typeof body.username !== "string") {
            return reply({
              success: false,
              message: "請輸入登入帳號",
            }, 400, origin);
          }

          username = body.username.trim();

          if (
            username.length < 1 ||
            username.length > 50
          ) {
            return reply({
              success: false,
              message: "帳號長度錯誤",
            }, 400, origin);
          }
        }

        if (
          operation === "create" ||
          operation === "reset_password"
        ) {
          if (
            typeof body.password !== "string" ||
            !/^[0-9]{6}$/.test(body.password)
          ) {
            return reply({
              success: false,
              message: "密碼必須為六位數字",
            }, 400, origin);
          }

          secret = await protectPassword(
            body.password
          );
        }

        const result = await db.rpc(
          "staff_manage_account",
          {
            p_owner_id: data.user.id,
            p_employee_id: employeeId,
            p_action: operation,
            p_username: username,
            p_secret: secret,
          }
        );

        if (result.error) {
          throw new Error("Account operation failed");
        }

        const messages: Record<string, string> = {
          account_exists: "員工已有登入帳號",
          account_not_found: "尚未建立登入帳號",
          username_exists: "登入帳號已被使用",
          employee_inactive: "員工目前為停用狀態",
          employee_not_found: "找不到員工",
          forbidden: "沒有管理權限",
          invalid_password: "密碼格式錯誤",
          invalid_request: "輸入資料錯誤",
          invalid_action: "不支援的操作",
        };

        if (!result.data?.success) {
          return reply({
            success: false,
            message:
              messages[result.data?.status] ||
              "帳號操作失敗",
          }, 400, origin);
        }

        return reply({
          success: true,
          operation,
          message: "帳號操作成功",
        }, 200, origin);
      }


      const protectedValue =
        await protectPassword("000000");

      return reply({
        success: true,
        service: "staff-auth",
        pepper_ready:
          protectedValue.length === 64,
        login_enabled: false,
      }, 200, origin);
    }

    if (body.action === "login") {
  if (Deno.env.get("STAFF_LOGIN_ENABLED") !== "true") {
    return reply({
      success: false,
      message: "員工登入功能尚未開放",
    }, 503, origin);
  }
  const username =
    typeof body.username === "string"
      ? body.username.trim()
      : "";

  const password =
    typeof body.password === "string"
      ? body.password
      : "";

  if (
    !username ||
    username.length > 50 ||
    !/^[0-9]{6}$/.test(password)
  ) {
    return reply({
      success: false,
      message: "請輸入正確帳號及六位數字密碼",
    }, 400, origin);
  }

  const secret = await protectPassword(password);

  const sessionToken = hex(
    crypto.getRandomValues(new Uint8Array(32))
  );

  const tokenHash = await sha256(sessionToken);

  const { data, error } = await db.rpc(
    "staff_login",
    {
      p_username: username,
      p_secret: secret,
      p_token_hash: tokenHash,
      p_remember: body.remember === true,
    }
  );

  if (error) {
    return reply({
      success: false,
      message: "登入服務暫時無法使用",
    }, 500, origin);
  }

  if (!data?.success) {
    if (data?.status === "locked") {
      return reply({
        success: false,
        message: "帳號暫時鎖定，請稍後再試",
      }, 429, origin);
    }

    return reply({
      success: false,
      message: "帳號或密碼錯誤，或帳號無法使用",
    }, 401, origin);
  }

  return reply({
    success: true,
    role: "employee",
    token: sessionToken,
    employee_id: data.employee_id,
    expires_at: data.expires_at,
  }, 200, origin);
}

    // ── 師傅資料端點（2026-12-11 新增）─────────────────
    // 驗證方式與 validate_session 相同：Bearer staff token（64 字元 hex）。
    // 絕不回傳其他員工、營收、利潤、報價、請款、簽名等資料。
    if (body.action === "my_data" || body.action === "submit_attendance") {
      const checked = await validateStaffToken(db, req);
      if ("status" in checked) {
        return reply({
          success: false,
          message: checked.message,
        }, checked.status, origin);
      }
      let { employeeId, ownerId, name } = checked.identity;

      // 員工本檔：日薪／加班費率以 employees 表為準（登入時快照）。
      const empRes = await db
        .from("employees")
        .select(
          "id,code,name,phone,job_type,daily_wage,monthly_wage,overtime_rate,salary_type,hire_date,status,active,notes,owner_id"
        )
        .eq("id", employeeId)
        .maybeSingle();

      if (empRes.error) {
        throw new Error("讀取員工資料失敗：" + (empRes.error.message || "未知錯誤"));
      }
      if (!empRes.data) {
        return reply({
          success: false,
          message: "找不到員工",
        }, 404, origin);
      }
      // session 的 owner 與員工列的 owner 必須一致，否則拒絕。
      if (!ownerId) ownerId = String(empRes.data.owner_id || "");
      if (String(empRes.data.owner_id || "") !== ownerId) {
        return reply({
          success: false,
          message: "沒有管理權限",
        }, 403, origin);
      }
      name = String(empRes.data.name || name);

      if (body.action === "my_data") {
        // 工地：只回該老闆的施工中／未開工工地（師傅打卡選單用）。
        const projRes = await db
          .from("projects")
          .select("id,code,name,address,status,start_date,end_date")
          .eq("owner_id", ownerId)
          .in("status", ["施工中", "未開工"])
          .order("created_at", { ascending: true });

        if (projRes.error) {
          throw new Error("讀取工地失敗：" + (projRes.error.message || "未知錯誤"));
        }

        // 該老闆全部工地（只取 id＋名稱，供出勤紀錄的工地名稱對照，
        // 包含已暫停／已完工的舊工地；不回傳金額等欄位）。
        const allProjRes = await db
          .from("projects")
          .select("id,name")
          .eq("owner_id", ownerId);

        if (allProjRes.error) {
          throw new Error("讀取工地失敗：" + (allProjRes.error.message || "未知錯誤"));
        }
        const projName = new Map<string, string>(
          (allProjRes.data || []).map((p: any) => [String(p.id), String(p.name || "")]),
        );

        // 自己的出勤紀錄（只回自己的，最新 120 筆，約涵蓋前後數期）。
        const attRes = await db
          .from("attendance")
          .select(
            "id,employee_id,project_id,work_date,work_days,daily_wage,overtime_hours,overtime_pay,total_wage,notes,work_period,approval_status,created_at"
          )
          .eq("owner_id", ownerId)
          .eq("employee_id", employeeId)
          .order("work_date", { ascending: false })
          .order("created_at", { ascending: false })
          .limit(120);

        if (attRes.error) {
          throw new Error("讀取出勤紀錄失敗：" + (attRes.error.message || "未知錯誤"));
        }

        return reply({
          success: true,
          employee: empRes.data,
          projects: projRes.data || [],
          attendance: (attRes.data || []).map((r: any) => ({
            ...r,
            project_name: projName.get(String(r.project_id)) || "",
          })),
        }, 200, origin);
      }

      // ── submit_attendance：師傅打卡寫入雲端 ──
      const projectId = body.project_id;
      const workDate = body.work_date;
      const type = body.type as string;
      const overtimeHoursRaw = body.overtime_hours;
      const note = typeof body.note === "string" ? body.note.trim().slice(0, 500) : "";

      if (!isUuid(projectId)) {
        return reply({
          success: false,
          message: "工地編號錯誤",
        }, 400, origin);
      }
      if (
        typeof workDate !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(workDate) ||
        Number.isNaN(Date.parse(workDate + "T00:00:00+08:00"))
      ) {
        return reply({
          success: false,
          message: "打卡日期錯誤",
        }, 400, origin);
      }
      if (workDate > todayTW()) {
        return reply({
          success: false,
          message: "打卡日期不能是未來日期",
        }, 400, origin);
      }
      if (!ATTENDANCE_TYPES.includes(type as AttendanceType)) {
        return reply({
          success: false,
          message: "出勤類型錯誤",
        }, 400, origin);
      }
      const overtimeHours =
        typeof overtimeHoursRaw === "number" && Number.isFinite(overtimeHoursRaw)
          ? overtimeHoursRaw
          : 0;
      if (overtimeHours < 0 || overtimeHours > 24) {
        return reply({
          success: false,
          message: "加班時數錯誤",
        }, 400, origin);
      }

      // 工地必須屬於該老闆。
      const projRes = await db
        .from("projects")
        .select("id,name,owner_id")
        .eq("id", projectId)
        .maybeSingle();

      if (projRes.error) {
        throw new Error("讀取工地失敗：" + (projRes.error.message || "未知錯誤"));
      }
      if (!projRes.data) {
        return reply({
          success: false,
          message: "找不到工地",
        }, 404, origin);
      }
      if (String(projRes.data.owner_id || "") !== ownerId) {
        return reply({
          success: false,
          message: "工地不屬於該老闆",
        }, 403, origin);
      }

      // 防重複：同一員工、同一天、同一工地、同一工數（type 對照），
      // 已有 pending / approved 就回 409，不重複寫入。
      // 注意：上午／下午半天在 DB 都是 0.5，無法區分，因此同一天同一工地
      // 上午半天之後再送下午半天，也會被視為重複（與既有缺口一致）。
      const workDays = workDaysForType(type as AttendanceType);
      const dupRes = await db
        .from("attendance")
        .select("id,work_days,approval_status")
        .eq("employee_id", employeeId)
        .eq("work_date", workDate)
        .eq("project_id", projectId)
        .in("approval_status", ["pending", "approved"]);

      if (dupRes.error) {
        throw new Error("檢查重複打卡失敗：" + (dupRes.error.message || "未知錯誤"));
      }
      if ((dupRes.data || []).some((r: any) => Number(r.work_days) === workDays)) {
        return reply({
          success: false,
          message: "今天這個工地、這個類型已經回報過了",
          status: "duplicate",
        }, 409, origin);
      }

      // 薪資快照：以 employees 表當時的日薪／加班費率計算，寫入後不再隨調薪改變。
      const dailyWage = Number(empRes.data.daily_wage) || 0;
      const overtimeRate = Number(empRes.data.overtime_rate) || 0;
      const normalPay = Math.round(workDays * dailyWage);
      const overtimePay = Math.round(overtimeHours * overtimeRate);

      const insertRes = await db
        .from("attendance")
        .insert({
          id: crypto.randomUUID(),
          owner_id: ownerId,
          employee_id: employeeId,
          project_id: projectId,
          work_date: workDate,
          work_days: workDays,
          daily_wage: dailyWage,
          overtime_hours: overtimeHours,
          overtime_pay: overtimePay,
          total_wage: normalPay + overtimePay,
          notes: note,
          work_period: periodKeyForDate(workDate),
          approval_status: "pending",
          submitted_by: employeeId,
        })
        .select(
          "id,employee_id,project_id,work_date,work_days,daily_wage,overtime_hours,overtime_pay,total_wage,notes,work_period,approval_status,created_at"
        )
        .single();

      if (insertRes.error) {
        throw new Error("寫入出勤失敗：" + (insertRes.error.message || "未知錯誤"));
      }

      return reply({
        success: true,
        attendance: {
          ...insertRes.data,
          project_name: String(projRes.data.name || ""),
        },
      }, 200, origin);
    }

if (
  body.action === "validate_session" ||
  body.action === "logout"
) {
  const authorization =
    req.headers.get("authorization") || "";

  const token = authorization.startsWith("Bearer ")
    ? authorization.slice(7)
    : "";

  if (!/^[0-9a-f]{64}$/.test(token)) {
    return reply({
      success: false,
      message: "登入憑證無效",
    }, 401, origin);
  }

  const tokenHash = await sha256(token);

  if (body.action === "logout") {
    const { error } = await db.rpc(
      "staff_revoke_session",
      {
        p_token_hash: tokenHash,
      }
    );

    if (error) {
      return reply({
        success: false,
        message: "登出失敗，請稍後再試",
      }, 500, origin);
    }

    return reply({
      success: true,
      message: "已登出",
    }, 200, origin);
  }

  const { data, error } = await db.rpc(
    "staff_validate_session",
    {
      p_token_hash: tokenHash,
    }
  );

  if (error) {
    return reply({
      success: false,
      message: "驗證服務暫時無法使用",
    }, 500, origin);
  }

  if (!data?.success) {
    return reply({
      success: false,
      message: "登入已失效，請重新登入",
    }, 401, origin);
  }

  return reply({
    success: true,
    role: "employee",
    employee_id: data.employee_id,
    name: data.name,
  }, 200, origin);
}

return reply({
  success: false,
  message: "不支援的操作",
}, 400, origin);


  } catch (e) {
    // 除錯用：把實際錯誤原因印到 Edge Function 日誌並回傳，
    // 前端會顯示出來，方便對照定位是哪一步失敗。
    console.error("staff-auth error:", e instanceof Error ? e.message : e);
    return reply({
      success: false,
      message: e instanceof Error ? e.message : "系統暫時無法處理",
    }, 500, origin);
  }
});
