/**
 * چرخه گردش کار اسناد حسابداری (الزام سازمانی نگاران سیستم)
 *
 *   حسابدار (ثبت سند)  →  تنظیم حساب  →  رئیس امور مالی  →  مدیر مالی و ذیحساب  →  رئیس دستگاه (صدور قطعی)
 *
 * قواعد:
 *  - هر سند حسابداری، صرف‌نظر از منبع تولید (دستی، اتوماتیک، اعتبارات/موافقتنامه، چک)،
 *    از ابتدای همین چرخه آغاز می‌شود و باید تمام مراحل تأیید را طی کند.
 *  - تنها «رئیس دستگاه اجرایی» سند را صدور قطعی می‌کند.
 *  - در هر مرحله، رد سند به «مرحله قبلی» برمی‌گردد؛ در مرحله حسابدار (ابتدای چرخه) رد معنا ندارد
 *    و سند نزد خود حسابدار می‌ماند.
 *
 * این ماژول تنها منبع حقیقت برای شناسه مراحل، تشخیص نقش و مقداردهی اولیه گردش کار است تا
 * بک‌اند و فرانت‌اند و همه نقاط تولید سند یکسان عمل کنند.
 */

export const WORKFLOW_STEPS = {
  ACCOUNTANT: "ACCOUNTANT",
  REGULATOR: "REGULATOR",
  FIN_HEAD: "FIN_HEAD",
  FIN_DIRECTOR: "FIN_DIRECTOR",
  AGENCY_HEAD: "AGENCY_HEAD",
  FINAL: "FINAL",
  PERMANENTLY_REJECTED: "PERMANENTLY_REJECTED",
} as const;

export const STEP_ROLE_LABEL: Record<string, string> = {
  ACCOUNTANT: "حسابدار",
  DRAFT: "حسابدار",
  REGULATOR: "تنظیم حساب",
  FIN_HEAD: "رئیس امور مالی",
  FIN_DIRECTOR: "مدیر مالی و ذیحساب",
  AGENCY_HEAD: "رئیس دستگاه اجرایی",
  FINAL: "تکمیل شده",
  PERMANENTLY_REJECTED: "ابطال‌شده",
};

export const INITIAL_STATUS = "ثبت اولیه";
export const INITIAL_STEP = "REGULATOR";
export const INITIAL_ROLE = "تنظیم حساب";

/** وضعیت‌هایی که فقط در پایان چرخه (توسط رئیس دستگاه) مجاز هستند. */
export const FINAL_STATUSES = ["CONFIRMED", "FINAL", "صدور سند قطعی", "تأییدشده"];

export interface WorkflowActor {
  position?: string;
  role?: string;
  userGroup?: string;
  workflowLevel?: string;
  username?: string;
  isAdmin?: boolean;
}

/**
 * تشخیص نقش‌ها بر اساس همان رشته ترکیبی که فرانت‌اند استفاده می‌کند
 * (position + role + userGroup + workflowLevel + username) تا اگر نقش در هر کدام
 * از این فیلدها ثبت شده باشد، شناسایی شود.
 */
export function getRoleFlags(actor: WorkflowActor | null | undefined) {
  const uStr = `${actor?.position || ""} ${actor?.role || ""} ${actor?.userGroup || ""} ${actor?.workflowLevel || ""} ${actor?.username || ""}`.toLowerCase();
  return {
    uStr,
    isAdmin: actor?.isAdmin === true || actor?.role === "admin" || uStr.includes("admin") || uStr.includes("مدیر سیستم") || uStr.includes("مدیرکل"),
    isAccountant: uStr.includes("حسابدار") || uStr.includes("accountant"),
    isRegulator: uStr.includes("تنظیم") || uStr.includes("regulator") || uStr.includes("drafter"),
    isFinHead: uStr.includes("رئیس امور مالی") || uStr.includes("fin_head"),
    isFinDirector: uStr.includes("مدیر مالی") || uStr.includes("ذیحساب") || uStr.includes("fin_director"),
    isAgencyHead: uStr.includes("رئیس دستگاه") || uStr.includes("agency_head"),
  };
}

/** آیا این کاربر مجاز به «ثبت و صدور سند جدید» است؟ (تنها حسابدار یا مدیر سیستم) */
export function canCreateDocument(actor: WorkflowActor | null | undefined): boolean {
  const f = getRoleFlags(actor);
  return f.isAdmin || f.isAccountant;
}

/** آیا این کاربر در «این مرحله» مجاز به تأیید یا رد سند است؟ */
export function canActOnWorkflowStep(actor: WorkflowActor | null | undefined, step?: string): boolean {
  const f = getRoleFlags(actor);
  if (f.isAdmin) return true;
  const s = step || INITIAL_STEP;
  if (s === "ACCOUNTANT" || s === "DRAFT") return f.isAccountant || f.isRegulator;
  if (s === "REGULATOR") return f.isRegulator;
  if (s === "FIN_HEAD") return f.isFinHead;
  if (s === "FIN_DIRECTOR") return f.isFinDirector;
  if (s === "AGENCY_HEAD") return f.isAgencyHead;
  return false;
}

/** مرحله قبلی برای برگشت سند در صورت رد (حسابدار کف چرخه است). */
export function previousStepFor(step?: string): { step: string; role: string } {
  const s = step || INITIAL_STEP;
  if (s === "FIN_HEAD") return { step: "REGULATOR", role: "تنظیم حساب" };
  if (s === "FIN_DIRECTOR") return { step: "FIN_HEAD", role: "رئیس امور مالی" };
  if (s === "AGENCY_HEAD") return { step: "FIN_DIRECTOR", role: "مدیر مالی و ذیحساب" };
  return { step: "ACCOUNTANT", role: "حسابدار" };
}

/**
 * فیلدهای اولیه گردش کار برای هر سند تازه‌ای که باید وارد چرخه تأیید شود.
 * برای اسناد دستی، اتوماتیک، اعتبارات/موافقتنامه و چک یکسان استفاده می‌شود.
 */
export function buildInitialWorkflowFields(opts: { createdBy?: string; departmentId?: string; step?: string } = {}) {
  const now = new Date().toISOString();
  const step = opts.step === "ACCOUNTANT" || opts.step === "DRAFT" ? opts.step : INITIAL_STEP;
  const role = step === "ACCOUNTANT" || step === "DRAFT" ? "حسابدار" : INITIAL_ROLE;
  return {
    status: INITIAL_STATUS,
    workflowStep: step,
    currentAssigneeRole: role,
    rejectionCount: 0,
    isPermanentlyRejected: false,
    workflowHistory: [{ action: "CREATE", user: opts.createdBy || "نامشخص", date: now, toStep: step }],
    createdBy: opts.createdBy || undefined,
    createdAt: now,
    updatedAt: now,
    ...(opts.departmentId ? { departmentId: opts.departmentId } : {}),
  };
}

/** خواندن شناسه اداره فعال از هدر درخواست. */
export function departmentIdFromRequest(c: any, fallback?: string): string {
  try {
    return (c?.req?.header?.("x-department-id") as string) || fallback || "";
  } catch (_) {
    return fallback || "";
  }
}
