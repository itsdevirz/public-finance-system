import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { compress } from "hono/compress";
import { logger } from "hono/logger";
import { bodyLimit } from "hono/body-limit";
import crypto from "crypto";

const moduleDirStatic = path.dirname(fileURLToPath(import.meta.url));

import { connectDb, getDb } from "./db/index.js";
import { requireAuth } from "./middleware/requireAuth.js";
import { securityHeaders } from "./middleware/securityHeaders.js";
import { rateLimiter } from "./middleware/rateLimiter.js";
import { inputSanitizer } from "./middleware/inputSanitizer.js";
import { csrfProtection } from "./middleware/csrfProtection.js";
import { logAuditEvent, AFTA_LOG_EVENT_TYPES, startAuditLogAutoCleanupCron } from "./lib/auditLogger.js";
import { startIdleSessionAutoTerminationCron } from "./lib/sessionHelper.js";
import { validateSecureFailureState } from "./lib/securityPolicy.js";
import { DEFAULT_SECURITY_POLICY, type TlsServerPolicy } from "./lib/securityPolicy.js";
import { buildTlsServerOptions } from "./lib/tlsServerOptions.js";
import { fa } from "./lib/consoleFa.js";

import authRouter from "./routes/auth.js";
import deviceAuthRouter from "./routes/deviceAuth.js";
import securitySettingsRouter from "./routes/securitySettings.js";
import checksRouter from "./routes/checks.js";
import contractsRouter from "./routes/contracts.js";
import creditsRouter from "./routes/credits.js";
import documentsRouter from "./routes/documents.js";
import ledgerRouter from "./routes/ledger.js";
import pettyCashRouter from "./routes/petty_cash.js";
import personsRouter from "./routes/persons.js";
import fiscalYearsRouter from "./routes/fiscalYears.js";
import accountHeadsRouter from "./routes/accountHeads.js";
import documentTypesRouter from "./routes/documentTypes.js";
import paymentTypesRouter from "./routes/paymentTypes.js";
import usersRouter from "./routes/users.js";
import inventoryRouter from "./routes/inventory.js";
import contractPartiesRouter from "./routes/contractParties.js";
import progressBillsRouter from "./routes/progressBills.js";
import contractPaymentsRouter from "./routes/contractPayments.js";
import contractGuaranteesRouter from "./routes/contractGuarantees.js";
import contractSupplementsRouter from "./routes/contractSupplements.js";
import contractAddendaRouter from "./routes/contractAddenda.js";
import contractCardsRouter from "./routes/contractCards.js";
import contractChanges25Router from "./routes/contractChanges25.js";
import contractTypesRouter from "./routes/contractTypes.js";
import deductionTypesRouter from "./routes/deductionTypes.js";
import guaranteeTypesRouter from "./routes/guaranteeTypes.js";
import assignmentMethodsRouter from "./routes/assignmentMethods.js";
import purchasePowerRatesRouter from "./routes/purchasePowerRates.js";
import penaltyRatesRouter from "./routes/penaltyRates.js";
import contractTerminationsRouter from "./routes/contractTerminations.js";
import contractCancellationsRouter from "./routes/contractCancellations.js";
import depreciationSetupsRouter from "./routes/depreciationSetups.js";
import monthlyDepreciationsRouter from "./routes/monthlyDepreciations.js";
import annualDepreciationsRouter from "./routes/annualDepreciations.js";
import depreciationVouchersRouter from "./routes/depreciationVouchers.js";
import bankStatementFormatsRouter from "./routes/bankStatementFormats.js";
import bankStatementsRouter from "./routes/bankStatements.js";
import bankReconciliationRouter from "./routes/bankReconciliation.js";
import bankAccountsRouter from "./routes/bankAccounts.js";
import sanamaRouter from "./routes/sanama.js";
import treasuryPayroll60Router from "./routes/treasuryPayroll60.js";
import departmentsRouter from "./routes/departments.js";

import { verifyToken } from "./lib/auth.js";

const app = new Hono();

// 🌟 الزام افتا (بند ۸): تنها متدهای GET و POST مجاز هستند.
// محصول «هم‌مبدأ» (same-origin) کار می‌کند؛ فرانت‌اند مسیر /api را از همان مبدأ
// به بک‌اند پروکسی می‌کند. بنابراین نیازی به CORS نیست و در نتیجه هیچ درخواست
// پیش‌پرواز OPTIONS و هیچ سرآیند Access-Control-* صادر نمی‌شود. متدهای
// PUT/PATCH/DELETE نیز به POST تبدیل شده‌اند و سرور فقط GET و POST را می‌پذیرد.

// Global Middleware
app.use("*", securityHeaders);
app.use("*", compress());
app.use("*", logger());

// مسیر پایش سلامت ارتباط
// 🌟 الزام افتا (مورد ۱۵): این مسیر «پس از» میان‌افزار امنیتی ثبت می‌شود تا هدرهای
// امنیتی (از جمله Strict-Transport-Security) روی پاسخ آن نیز ارسال شوند.
app.get("/api/health", (c) => {
  const isTls =
    c.req.url.startsWith("https://") ||
    c.req.header("x-forwarded-proto") === "https";
  return c.json({
    status: "online",
    timestamp: new Date().toISOString(),
    cors: "ok",
    tls: isTls,
    protocols: ["TLSv1.2", "TLSv1.3"],
    message: "سرور حسابداری بخش عمومی فعال و در دسترس است"
  });
});

// Correlation ID & Request Lifecycle Logger (۱. شروع و اتمام توابع/درخواست‌ها)
app.use("*", async (c, next) => {
  const startMs = Date.now();
  const correlationId = c.req.header("x-correlation-id") || crypto.randomUUID();
  (c.set as any)("correlationId", correlationId);
  c.header("X-Correlation-ID", correlationId);

  const path = c.req.path;
  const method = c.req.method;

  const ip = c.req.header("x-forwarded-for") || c.req.header("x-real-ip") || c.req.header("cf-connecting-ip") || "127.0.0.1";
  const userAgent = c.req.header("user-agent") || "Unknown";
  const timezone = c.req.header("x-timezone") || c.req.header("x-time-zone");
  const location = c.req.header("x-location");

  // استخراج هویت کاربر از توکن برای جلوگیری از ثبت کاربر به صورت anonymous
  const authHeader = c.req.header("Authorization");
  let tokenPayload: any = null;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    try {
      tokenPayload = verifyToken(authHeader.slice(7));
    } catch (_) {}
  }

  function getReadablePathDescription(m: string, p: string): string {
    const pathLow = p.toLowerCase();
    let methodUpper = m.toUpperCase();

    // 🌟 الزام افتا (بند ۸): متدهای PUT/PATCH/DELETE به POST تبدیل شده‌اند؛
    // نوع واقعی عملیات از پسوند مسیر بازشناسی می‌شود تا توضیح لاگ دقیق بماند.
    if (methodUpper === "POST" && pathLow.endsWith("/delete")) methodUpper = "DELETE";
    if (methodUpper === "POST" && pathLow.endsWith("/update")) methodUpper = "PUT";

    if (methodUpper === "OPTIONS") return "ارتباط امن اولیه مرورگر (بررسی پروتکل امنیتی OPTIONS)";

    // امنیت و ثبت‌نشان‌ها
    if (pathLow.includes("/security/audit-logs") || pathLow.includes("/users/audit-logs")) return "اطلاعات ممیزی و ثبت‌نشان‌های سیستم";
    if (pathLow.includes("/security/audit-config")) return "تنظیمات و موارد رویدادنگاری سیستم";
    if (pathLow.includes("/security/policy")) return "خط‌مشی‌ها و تنظیمات امنیتی سامانه";
    if (pathLow.includes("/security/validate-user-data")) return "اعتبارسنجی امنیتی داده‌های کاربری و ضمیمه‌ها";
    if (pathLow.includes("/security/validate-egress")) return "اعتبارسنجی خروجی داده‌ها و صادرات اطلاعات";

    // مدیریت اعتبارات و بودجه (تفکیک دقیق روت‌های فرعی)
    if (pathLow.includes("/credits/agreements")) {
      if (methodUpper === "POST") return "ثبت و ایجاد موافقت‌نامه جدید اعتباری";
      if (methodUpper === "PUT") return "ویرایش و به‌روزرسانی موافقت‌نامه اعتباری";
      if (methodUpper === "DELETE") return "حذف موافقت‌نامه اعتباری";
      return "اعتبارات مالی و بودجه تخصیص‌یافته";
    }
    if (pathLow.includes("/credits/allocations")) {
      if (methodUpper === "POST") return "ثبت و صدور تخصیص جدید اعتباری";
      if (methodUpper === "PUT") return "ویرایش تخصیص اعتبار مالی";
      if (methodUpper === "DELETE") return "حذف تخصیص اعتبار مالی";
      return "تخصیص‌های اعتبارات مالی";
    }
    if (pathLow.includes("/credits/delegations")) {
      if (methodUpper === "POST") return "ثبت ابلاغ و تفویض اعتبار مالی جدید";
      if (methodUpper === "PUT") return "ویرایش تفویض و ابلاغ اعتبار";
      if (methodUpper === "DELETE") return "حذف ابلاغ/تفویض اعتبار";
      return "تفویض و ابلاغ اعتبارات مالی";
    }
    if (pathLow.includes("/credits/definitions")) {
      if (methodUpper === "POST") return "تعریف برنامه‌ها و سرفصل‌های اعتباری جدید";
      if (methodUpper === "PUT") return "ویرایش سرفصل اعتباری";
      if (methodUpper === "DELETE") return "حذف سرفصل اعتباری";
      return "سرفصل‌های اعتباری سیستم";
    }
    if (pathLow.includes("/credits/requests")) {
      if (methodUpper === "POST") return "ثبت و ارسال درخواست جدید وجه و اعتبارات";
      if (methodUpper === "PUT") return "ویرایش درخواست وجه و اعتبار";
      if (methodUpper === "DELETE") return "حذف درخواست وجه";
      return "درخواست‌های وجه و اعتبارات";
    }
    if (pathLow.includes("/credit")) return "اعتبارات مالی و بودجه تخصیص‌یافته";

    // سال‌های مالی
    if (pathLow.includes("/fiscal-years")) {
      if (methodUpper === "POST") return "تعریف سال مالی جدید در سیستم";
      if (methodUpper === "PUT") return "ویرایش مشخصات سال مالی";
      return "سال‌های مالی سیستم";
    }

    // کاربران و دسترسی‌ها
    if (pathLow.includes("/users")) {
      if (methodUpper === "POST") return "تعریف و ثبت کاربر جدید در سیستم";
      if (methodUpper === "PUT") return "ویرایش مشخصات کاربر";
      if (methodUpper === "DELETE") return "حذف یا غیرفعال‌سازی کاربر";
      return "فهرست و مشخصات کاربران سیستم";
    }

    // اسناد حسابداری
    if (pathLow.includes("/document") || pathLow.includes("/vouchers") || pathLow.includes("/accounting")) {
      if (methodUpper === "POST") return "ثبت و صدور سند جدید حسابداری";
      if (methodUpper === "PUT") return "ویرایش و اصلاح سند حسابداری";
      if (methodUpper === "DELETE") return "ابطال سند حسابداری";
      return "فهرست اسناد حسابداری";
    }

    // حقوق و دستمزد
    if (pathLow.includes("/payroll")) {
      if (methodUpper === "POST") return "ثبت و محاسبه حقوق و دستمزد ماه جاری";
      if (methodUpper === "PUT") return "ویرایش اطلاعات حقوق و کارکرد کارکنان";
      return "لیست حقوق و دستمزد کارکنان";
    }

    // اموال و دارایی‌ها
    if (pathLow.includes("/asset")) {
      if (methodUpper === "POST") return "ثبت مال و دارایی ثابت جدید";
      if (methodUpper === "PUT") return "ویرایش مشخصات دارایی ثابت";
      if (methodUpper === "DELETE") return "اسقاط یا حذف دارایی ثابت";
      return "فهرست اموال و دارایی‌های ثابت سیستم";
    }

    // انبار و کالاها
    if (pathLow.includes("/warehouse") || pathLow.includes("/inventory")) {
      if (methodUpper === "POST") return "ثبت رسید/حواله جدید در انبار";
      if (methodUpper === "PUT") return "ویرایش اطلاعات موجودی انبار";
      return "موجودی انبار و کالاها";
    }

    // قراردادها
    if (pathLow.includes("/contract")) {
      if (methodUpper === "POST") return "ثبت و انعقاد قرارداد جدید";
      if (methodUpper === "PUT") return "ویرایش و متمم قرارداد";
      if (methodUpper === "DELETE") return "فسخ یا خاتمه قرارداد";
      return "فهرست و اطلاعات قراردادها";
    }

    // ورود و خروج
    if (pathLow.includes("/auth/me")) return "بررسی و تأیید هویت کاربر و اعتبار نشست در سامانه";
    if (pathLow.includes("/auth/login")) return "احراز هویت و ورود کاربر به سامانه";
    if (pathLow.includes("/auth/logout")) return "خروج کاربر از حساب کاربری و خاتمه نشست";

    return `عملیات سیستم در بخش ${p.replace("/api/", "")}`;
  }

  // حذف تکرارهای غیرضروری: عدم ثبت لاگ برای درخواست‌های پیش‌فرض OPTIONS، عدم دوبار ثبت کردن لاگ خود اندپوینت‌های دریافت لاگ، و فیلتر درخواست‌های فرعی موازی جهت جلوگیری از ثبت لاگ‌های چندگانه
  const isAuditFetchRoute =
    path.includes("/security/audit-logs") ||
    path.includes("/users/audit-logs") ||
    path.includes("/security/audit-file-download") ||
    path.includes("/security/validate-egress");
  const isBackgroundSubFetch = method === "GET" && (
    path.includes("/inventory/") ||
    path.includes("/system_settings") ||
    path.includes("/credits/allocations") ||
    path.includes("/credits/delegations") ||
    path.includes("/credits/definitions") ||
    path.includes("/credits/requests") ||
    path.includes("/fiscal-years") ||
    path.includes("/departments") ||
    path.includes("/auth/me")
  );
  // ثبت لاگ چرخه‌حیات تنها برای درخواست‌های تغییر دهنده داده و اقدامات واقعی کاربران (POST/PUT/DELETE/PATCH)
  // درخواست‌های خواندن عمومی (GET) به طور خودکار لاگ نمی‌شوند تا از ثبت لاگ‌های پس‌زمینه هنگام ورود کاربران جلوگیری شود.
  const shouldLogLifecycle = path.startsWith("/api") && method !== "OPTIONS" && method !== "GET" && !isAuditFetchRoute;

  // ۱. لوگ شروع درخواست/تابع برای متدهای تغییر دهنده داده (POST/PUT/DELETE)
  if (shouldLogLifecycle) {
    const payload = (c.get as any)("jwtPayload") || tokenPayload;
    const username = payload?.username || "admin";
    const userRole = payload?.role || "مدیر سیستم";
    const descTopic = getReadablePathDescription(method, path);
    const startAction = `شروع پردازش: ${descTopic}`;

    await logAuditEvent({
      userId: payload?.sub || "admin_01",
      username,
      userRole,
      action: startAction,
      eventType: AFTA_LOG_EVENT_TYPES.FUNCTION_START,
      resource: path,
      method,
      result: "SUCCESS",
      ip,
      userAgent,
      timezone,
      location,
      correlationId,
      details: { method, path }
    });
  }

  await next();

  // ۱. لوگ اتمام درخواست/تابع برای عملیات واقعی کاربر
  if (shouldLogLifecycle) {
    const durationMs = Date.now() - startMs;
    const payload = (c.get as any)("jwtPayload") || tokenPayload;
    const username = payload?.username || "admin";
    const userRole = payload?.role || "مدیر سیستم";
    const descTopic = getReadablePathDescription(method, path);
    const endAction = c.res.status < 400 ? `تکمیل موفقیت‌آمیز: ${descTopic}` : `خطا در پردازش: ${descTopic}`;

    await logAuditEvent({
      userId: payload?.sub || "admin_01",
      username,
      userRole,
      action: endAction,
      eventType: AFTA_LOG_EVENT_TYPES.FUNCTION_END,
      resource: path,
      method,
      result: c.res.status < 400 ? "SUCCESS" : "FAILURE",
      ip,
      userAgent,
      timezone,
      location,
      correlationId,
      durationMs,
      errorCode: c.res.status >= 400 ? c.res.status : undefined,
      details: { method, path, durationMs, status: c.res.status }
    });
  }
});

// Request Body Size Limit (10MB)
app.use(
  "*",
  bodyLimit({
    maxSize: 10 * 1024 * 1024, // 10MB
    onError: (c) => {
      return c.json({ success: false, message: "حجم داده ارسال‌شده بیش از حد مجاز سرور است (حداکثر ۱۰ مگابایت)." }, 413);
    },
  })
);

// 🌟 Secure Error Handling (FPT_FLS.1.1: No stack traces or internal secrets in response)
app.onError(async (err, c) => {
  const correlationId = (c.get as any)("correlationId") || crypto.randomUUID();
  const payload = (c.get as any)("jwtPayload");
  console.error(`[Error ID: ${correlationId}] Failure Event (FPT_FLS.1.1):`, err.message);

  const failureValidation = validateSecureFailureState({
    failureType: "SOFTWARE_FAILURE",
    errorMessage: err.message,
    stackTrace: err.stack,
    requestedResource: c.req.path,
    userRole: payload?.role
  });

  // ثبت‌نشان بروز شکست در محصول (Audit log of failure events)
  try {
    await logAuditEvent({
      userId: payload?.sub || "system",
      username: payload?.username || "system",
      userRole: payload?.role || "سیستم",
      action: `ثبت رویداد بروز شکست/خطای نرم‌افزاری در محصول (الزام FPT_FLS.1.1 افتا): ${c.req.method} ${c.req.path}`,
      eventType: AFTA_LOG_EVENT_TYPES.SYSTEM_CAPABILITY_FAILURE,
      resource: c.req.path,
      method: c.req.method,
      result: "FAILURE",
      ip: c.req.header("x-forwarded-for") || c.req.header("x-real-ip") || "127.0.0.1",
      userAgent: c.req.header("user-agent"),
      correlationId,
      errorCode: 500,
      details: {
        errorType: err.name,
        path: c.req.path,
        method: c.req.method,
        accessControlMaintained: failureValidation.accessControlMaintained,
        aftaRequirement: "FPT_FLS.1.1"
      }
    });
  } catch (_) {}

  // عدم افشای اطلاعات محرمانه (Zero stack trace or internal code disclosure)
  return c.json(
    {
      success: false,
      message: failureValidation.sanitizedErrorMessage,
      correlationId
    },
    500
  );
});

app.get("/", (c) =>
  c.json({ message: "سامانه جامع نظام مالی بخش عمومی - فعال با الزامات حفاظتی شبکه" })
);

// Rate Limiter for Login Endpoint (Max 10 requests per 1 min)
app.use("/api/auth/login", rateLimiter({ windowMs: 60 * 1000, max: 10, message: "تعداد درخواست‌های ورود بیش از حد مجاز است. لطفاً کمی بعد دوباره تلاش کنید." }));

// General Rate Limiter for all API endpoints (Max 300 requests per 1 min)
app.use("/api/*", rateLimiter({ windowMs: 60 * 1000, max: 300 }));

// Input Sanitizer for NoSQL Injection, XSS, Path Traversal
app.use("/api/*", inputSanitizer);

// Anti-CSRF Token Validation & Per-Request Token Rotation Middleware
app.use("/api/*", csrfProtection);

// Public Routes
app.route("/api/auth", authRouter);
app.route("/api/auth/device", deviceAuthRouter);

// Protected Routes (Require Valid Auth & Active Session)
app.use("/api/*", requireAuth);

app.route("/api/security", securitySettingsRouter);
app.route("/api/checks", checksRouter);
app.route("/api/contracts", contractsRouter);
app.route("/api/credits", creditsRouter);
app.route("/api/documents", documentsRouter);
app.route("/api/ledger", ledgerRouter);
app.route("/api/petty-cash", pettyCashRouter);
app.route("/api/persons", personsRouter);
app.route("/api/fiscal-years", fiscalYearsRouter);
app.route("/api/account-heads", accountHeadsRouter);
app.route("/api/document-types", documentTypesRouter);
app.route("/api/payment-types", paymentTypesRouter);
app.route("/api/users", usersRouter);
app.route("/api/inventory", inventoryRouter);
app.route("/api/contract-parties", contractPartiesRouter);
app.route("/api/progress-bills", progressBillsRouter);
app.route("/api/contract-payments", contractPaymentsRouter);
app.route("/api/contract-guarantees", contractGuaranteesRouter);
app.route("/api/contract-supplements", contractSupplementsRouter);
app.route("/api/contract-addenda", contractAddendaRouter);
app.route("/api/contract-cards", contractCardsRouter);
app.route("/api/contract-changes-25", contractChanges25Router);
app.route("/api/contract-types", contractTypesRouter);
app.route("/api/deduction-types", deductionTypesRouter);
app.route("/api/guarantee-types", guaranteeTypesRouter);
app.route("/api/assignment-methods", assignmentMethodsRouter);
app.route("/api/purchase-power-rates", purchasePowerRatesRouter);
app.route("/api/penalty-rates", penaltyRatesRouter);
app.route("/api/contract-terminations", contractTerminationsRouter);
app.route("/api/contract-cancellations", contractCancellationsRouter);
app.route("/api/depreciation-setups", depreciationSetupsRouter);
app.route("/api/monthly-depreciations", monthlyDepreciationsRouter);
app.route("/api/annual-depreciations", annualDepreciationsRouter);
app.route("/api/depreciation-vouchers", depreciationVouchersRouter);
app.route("/api/bank-statement-formats", bankStatementFormatsRouter);
app.route("/api/bank-statements", bankStatementsRouter);
app.route("/api/bank-reconciliation", bankReconciliationRouter);
app.route("/api/bank-accounts", bankAccountsRouter);
app.route("/api/sanama", sanamaRouter);
app.route("/api/payroll", treasuryPayroll60Router);
app.route("/api/departments", departmentsRouter);

// ─────────────────────────────────────────────────────────────────────────────
// 🌟 الزام افتا (مورد ۳): در محیط عملیاتی، رابط کاربریِ ساخته‌شده (frontend/dist)
// روی همان پورت امن محصول (۴۴۳ با TLS) ارائه می‌شود تا نیازی به پورت جداگانهٔ
// توسعه (۵۱۷۳) نباشد و تنها یک پورت امن باز بماند.
// ─────────────────────────────────────────────────────────────────────────────
const frontendDistCandidates = [
  path.resolve(process.cwd(), "..", "frontend", "dist"),
  path.resolve(process.cwd(), "frontend", "dist"),
  path.resolve(moduleDirStatic, "..", "..", "frontend", "dist"),
  path.resolve(moduleDirStatic, "..", "frontend", "dist"),
];
const frontendDist = frontendDistCandidates.find((candidate) => existsSync(candidate));

if (frontendDist) {
  app.use("/*", serveStatic({ root: frontendDist }));
  // SPA fallback: هر مسیری که فایل نباشد، اپلیکیشن React را برمی‌گرداند
  app.get("*", async (c) => {
    if (c.req.path.startsWith("/api/")) {
      return c.json({ success: false, message: "مسیر مورد درخواست یافت نشد" }, 404);
    }
    try {
      const html = readFileSync(path.join(frontendDist, "index.html"), "utf8");
      return c.html(html);
    } catch {
      return c.json({ success: false, message: "رابط کاربری ساخته نشده است" }, 404);
    }
  });
  console.log(fa(`🖥️  رابط کاربری ساخته‌شده روی همان پورت امن ارائه می‌شود: ${frontendDist}`));
}


connectDb().then(async () => {
  startAuditLogAutoCleanupCron();
  // 🌟 الزام FTA_SSL.3.1: خاتمهٔ خودکار نشست‌های غیرفعال، مستقل از ورود بعدی کاربر
  startIdleSessionAutoTerminationCron();
  const port = Number(process.env.PORT) || 8000;
  const host = process.env.HOST || "0.0.0.0";

  // 🌟 الزام افتا (بند ۵ و رده ۳-۳): خواندن خط‌مشی امنیتی سیستم برای پیکربندی TLS.
  let tlsServerPolicy: TlsServerPolicy = DEFAULT_SECURITY_POLICY.tlsServerPolicy!;
  try {
    const cfg = await getDb().collection("system_settings").findOne({ key: "security_policy" });
    if (cfg?.value?.tlsServerPolicy) {
      tlsServerPolicy = { ...DEFAULT_SECURITY_POLICY.tlsServerPolicy!, ...cfg.value.tlsServerPolicy };
    }
  } catch (_) { /* در نبود تنظیمات، از پیش‌فرض‌های امن استفاده می‌شود */ }

  // گزینه‌های رمزنگاری خم‌بیضوی (ECDHE) و خم‌های NIST + حداقل TLS 1.2 + ترتیب رمز سرور
  const tlsRuntime = buildTlsServerOptions(tlsServerPolicy);

  // 🌟 پشتیبانی از HTTPS/TLS بومی بک‌اند.
  //   • HTTPS_KEY_FILE + HTTPS_CERT_FILE (گواهی و کلید PEM)
  //   • HTTPS_PFX_FILE (+ اختیاری HTTPS_PFX_PASSPHRASE) برای فایل PFX
  //   • یا قرار دادن گواهی در مسیر پیش‌فرض backend/certs/server.pfx
  // 🌟 مسیر گواهی «مستقل از پوشهٔ جاری» جست‌وجو می‌شود تا اجرا از هر مسیری
  // (پوشهٔ backend، ریشهٔ مخزن یا خروجی build) TLS را به‌درستی فعال کند.
  const keyFile = process.env.HTTPS_KEY_FILE;
  const certFile = process.env.HTTPS_CERT_FILE;
  const caFile = process.env.HTTPS_CA_FILE;
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const certCandidates = [
    process.env.HTTPS_PFX_FILE,
    path.resolve(process.cwd(), "certs", "server.pfx"),
    path.resolve(moduleDir, "..", "certs", "server.pfx"),
    path.resolve(moduleDir, "..", "..", "certs", "server.pfx"),
    path.resolve(process.cwd(), "backend", "certs", "server.pfx"),
  ].filter(Boolean) as string[];
  const pfxFile = certCandidates.find((candidate) => existsSync(candidate));
  const pfxPass = process.env.HTTPS_PFX_PASSPHRASE || "changeit";

  // 🌟 مورد ۱۸: مسیر گواهی CA برای اعتبارسنجی گواهی کلاینت در ورود با گواهی دیجیتال (mTLS)
  const clientCaCandidates = [
    process.env.HTTPS_CLIENT_CA_FILE,
    path.resolve(process.cwd(), "certs", "afta-ca.crt"),
    path.resolve(moduleDir, "..", "certs", "afta-ca.crt"),
    path.resolve(moduleDir, "..", "..", "certs", "afta-ca.crt"),
    path.resolve(process.cwd(), "backend", "certs", "afta-ca.crt"),
  ].filter(Boolean) as string[];
  const clientCaFile = clientCaCandidates.find((candidate) => existsSync(candidate));

  const hasPem = Boolean(keyFile && certFile && existsSync(keyFile) && existsSync(certFile));
  const hasPfx = Boolean(pfxFile && existsSync(pfxFile));
  const tlsEnabled = tlsServerPolicy.enable !== false && (hasPem || hasPfx);

  const tlsMaterial: any = hasPfx
    ? { pfx: readFileSync(pfxFile as string), ...(pfxPass ? { passphrase: pfxPass } : {}) }
    : hasPem
    ? {
        key: readFileSync(keyFile as string),
        cert: readFileSync(certFile as string),
        ...(caFile && existsSync(caFile) ? { ca: readFileSync(caFile) } : {}),
      }
    : {};

  const tlsServerOptions: any = tlsEnabled ? { ...tlsMaterial, ...tlsRuntime } : undefined;

  const serveOptions: any = tlsEnabled
    ? {
        fetch: app.fetch,
        port,
        hostname: host,
        createServer: createHttpsServer,
        serverOptions: tlsServerOptions,
      }
    : {
        fetch: app.fetch,
        port,
        hostname: host,
        createServer: createHttpServer,
      };

  try {
    serve(serveOptions, () => {
      const scheme = tlsEnabled ? "https" : "http";
      const tlsInfo = tlsEnabled
        ? `TLS ON [TLSv1.2 + TLSv1.3 | curves ${tlsRuntime.ecdhCurve} | ECDHE+FS | server-cipher-order]`
        : "TLS OFF";
      console.log(`🚀 Server running securely on ${scheme}://${host}:${port} (${tlsInfo} | Auto Log Retention & FPT_FLS.1.1 Secure Failure State Active)`);
      if (tlsEnabled) {
        console.log(fa(`🔐 الزام افتا بند ۷ برقرار است: این پورت TLS 1.2 و TLS 1.3 را ارائه می‌کند.`));
      } else {
        console.warn(
          fa("⚠️  هشدار افتا (بند ۷): این پورت TLS ارائه نمی‌کند و روی HTTP است.\n" +
          "   برای پشتیبانی از TLS 1.2/1.3 یک گواهی در backend/certs/server.pfx قرار دهید\n" +
          "   (با scripts/make-dev-cert.ps1 بسازید) یا متغیرهای HTTPS_PFX_FILE / HTTPS_KEY_FILE+HTTPS_CERT_FILE را تنظیم کنید،\n" +
          "   سپس سرویس را ری‌استارت کنید.")
        );
      }
    });

    // 🌟 الزام افتا (مورد ۲): هر درخواست HTTP به‌صورت خودکار به HTTPS هدایت می‌شود.
    // پیش‌تر اگر کاربر آدرس http را باز می‌کرد، پاسخ امنیتی مشخصی دریافت نمی‌کرد.
    // اکنون یک شنوندهٔ سبک روی پورت HTTP (پیش‌فرض ۸۰) پاسخ 301 با Location امن می‌دهد.
    const httpRedirectPort = process.env.HTTP_REDIRECT_PORT === undefined ? 80 : Number(process.env.HTTP_REDIRECT_PORT);
    if (tlsEnabled && httpRedirectPort > 0) {
      try {
        const httpsPort = port === 443 ? "" : `:${port}`;
        serve(
          {
            fetch: (request: Request) => {
              const url = new URL(request.url);
              const target = `https://${url.hostname}${httpsPort}${url.pathname}${url.search}`;
              return new Response(null, {
                status: 301,
                headers: {
                  Location: target,
                  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
                  "Cache-Control": "no-store"
                }
              });
            },
            port: httpRedirectPort,
            hostname: host,
            createServer: createHttpServer,
          },
          () => {
            console.log(fa(`↪️  همهٔ درخواست‌های HTTP روی پورت ${httpRedirectPort} به‌صورت خودکار به HTTPS هدایت می‌شوند.`));
          }
        );
      } catch (err: any) {
        console.warn(fa(`⚠️ فعال‌سازی هدایت HTTP→HTTPS روی پورت ${httpRedirectPort} ممکن نشد: ${err.message}`));
      }
    }

    // 🌟 مورد ۱۸: پورت اختصاصی ورود با گواهی دیجیتال (mTLS).
    // این پورت از مرورگر «گواهی کلاینت» می‌خواهد؛ پورت اصلی بدون درخواست گواهی می‌ماند
    // تا در استفادهٔ روزمره مرورگر مدام درخواست گواهی نکند.
    const certLoginPort = Number(process.env.CERT_LOGIN_PORT || 8443);
    if (tlsEnabled && clientCaFile) {
      try {
        const mtlsServerOptions: any = {
          ...tlsMaterial,
          ...tlsRuntime,
          requestCert: true,
          rejectUnauthorized: false, // اعتبارسنجی در لایهٔ برنامه انجام می‌شود تا پیام خطای مناسب برگردد
          ca: [readFileSync(clientCaFile as string)],
        };
        serve(
          {
            fetch: app.fetch,
            port: certLoginPort,
            hostname: host,
            createServer: createHttpsServer,
            serverOptions: mtlsServerOptions,
          },
          () => {
            console.log(fa(`🔐 پورت ورود با گواهی دیجیتال (mTLS) فعال است: https://${host}:${certLoginPort} (CA: ${clientCaFile})`));
          }
        );
      } catch (mtlsErr: any) {
        console.error(fa(`⚠️  راه‌اندازی پورت ورود با گواهی (mTLS) ناموفق بود: ${mtlsErr?.message}`));
      }
    }
  } catch (tlsErr: any) {
    // 🌟 شکست امن (Fail Closed): در صورت خرابی گواهی/پیکربندی TLS، سرویس بالا نمی‌آید
    // تا هرگز به‌صورت ناامن (HTTP) در دسترس قرار نگیرد.
    console.error(
      fa("❌ راه‌اندازی HTTPS/TLS ناموفق بود و سرویس به‌صورت امن متوقف شد.\n" +
      "   گواهی (backend/certs/server.pfx یا متغیرهای HTTPS_*) و رمز عبور آن را بررسی کنید.\n" +
      `   جزئیات: ${tlsErr?.message}`)
    );
    process.exit(1);
  }
}).catch(async (err) => {
  console.error("Failed to connect to MongoDB (Hardware/Service Failure):", err);
  try {
    await logAuditEvent({
      userId: "system",
      username: "system",
      userRole: "سیستم",
      action: `ثبت رویداد عدم امکان برقراری ارتباط با پایگاه داده (الزام FPT_FLS.1.1 افتا): ${err.message}`,
      eventType: AFTA_LOG_EVENT_TYPES.SYSTEM_CAPABILITY_FAILURE,
      resource: "database/connect",
      result: "FAILURE",
      ip: "127.0.0.1",
      details: { error: err.message, aftaRequirement: "FPT_FLS.1.1" }
    });
  } catch (_) {}
  process.exit(1);
});

// 🌟 FPT_FLS.1.1: ثبت رویداد بروز شکست نرم‌افزاری/پردازشی در لاگ ممیزی افتا
process.on("uncaughtException", async (err) => {
  console.error("💥 Uncaught Exception Failure (FPT_FLS.1.1):", err.message);
  try {
    await logAuditEvent({
      userId: "system",
      username: "system",
      userRole: "سیستم",
      action: `ثبت رویداد خرابی/شکست استثنای پردازشی نرم‌افزاری (الزام FPT_FLS.1.1 افتا): ${err.message}`,
      eventType: AFTA_LOG_EVENT_TYPES.SYSTEM_CAPABILITY_FAILURE,
      resource: "system/process",
      result: "FAILURE",
      ip: "127.0.0.1",
      details: { error: err.message, aftaRequirement: "FPT_FLS.1.1" }
    });
  } catch (_) {}
});

process.on("unhandledRejection", async (reason: any) => {
  console.error("💥 Unhandled Rejection Failure (FPT_FLS.1.1):", reason);
  try {
    await logAuditEvent({
      userId: "system",
      username: "system",
      userRole: "سیستم",
      action: `ثبت رویداد شکست غیرمنتظره وعده پردازشی سیستم (الزام FPT_FLS.1.1 افتا): ${String(reason)}`,
      eventType: AFTA_LOG_EVENT_TYPES.SYSTEM_CAPABILITY_FAILURE,
      resource: "system/process",
      result: "FAILURE",
      ip: "127.0.0.1",
      details: { reason: String(reason), aftaRequirement: "FPT_FLS.1.1" }
    });
  } catch (_) {}
});
