import { createMiddleware } from "hono/factory";
import { verifyToken } from "../lib/auth.js";
import { getDb } from "../db/index.js";
import { ObjectId, type Db } from "mongodb";
import { getAuthTokenFromCookieOrHeader } from "../lib/cookieHelper.js";
import { resolveIdleTimeoutMinutes, terminateIdleSession } from "../lib/sessionHelper.js";
import { resolveRolePermissions } from "../lib/rolePermissions.js";

/**
 * Performance: cache the global session idle-timeout policy for a short window.
 * It changes rarely, yet it used to be read from system_settings on every
 * authenticated request that had an active session.
 */
let _idlePolicyCache: { value: number; expiresAt: number } | null = null;
const IDLE_POLICY_CACHE_TTL_MS = 30 * 1000;

async function getGlobalIdleTimeoutMinutes(db: Db): Promise<number> {
  const now = Date.now();
  if (_idlePolicyCache && now < _idlePolicyCache.expiresAt) {
    return _idlePolicyCache.value;
  }
  const setting = await db.collection("system_settings").findOne({ key: "security_policy" });
  const value = setting?.value?.sessionPolicy?.idleTimeoutMinutes || 30;
  _idlePolicyCache = { value, expiresAt: now + IDLE_POLICY_CACHE_TTL_MS };
  return value;
}

/**
 * Performance: do not write the session's lastActivity timestamp on every
 * single request. Refreshing it at most once per window keeps the idle-timeout
 * logic accurate (the client keep-alive runs every 30s) while removing a
 * database write from the vast majority of requests.
 */
const ACTIVITY_WRITE_THROTTLE_MS = 15 * 1000;

export const requireAuth = createMiddleware(async (c, next) => {
  const isAuditFailureEndpoint = c.req.path.includes("/security/audit-failure");
  const rawToken = getAuthTokenFromCookieOrHeader(c);

  if (!rawToken) {
    if (isAuditFailureEndpoint) {
      return next();
    }
    return c.json({ success: false, message: "احراز هویت الزامی است" }, 401);
  }

  const payload = verifyToken(rawToken);
  if (!payload) {
    if (isAuditFailureEndpoint) {
      return next();
    }
    return c.json({ success: false, message: "توکن نامعتبر یا منقضی شده است" }, 401);
  }

  try {
    const db = getDb();

    let userId: ObjectId;
    try {
      userId = new ObjectId(payload.sub);
    } catch (_) {
      return c.json({ success: false, message: "توکن نامعتبر یا منقضی شده است" }, 401);
    }

    // 🌟 Performance: the user, revocation and active-session lookups are
    // independent, so run them concurrently instead of one after another.
    const [user, revokedSession, activeSession] = await Promise.all([
      db.collection("users").findOne({ _id: userId }),
      db.collection("revoked_tokens").findOne({ token: rawToken }),
      db.collection("active_sessions").findOne({ token: rawToken }),
    ]);

    if (!user) {
      return c.json({ success: false, message: "کاربر یافت نشد" }, 401);
    }

    // Account Status check (Active / Disabled / Locked)
    if (user.status === "غیرفعال") {
      return c.json({ success: false, message: "حساب کاربری شما غیرفعال شده است." }, 403);
    }

    if (user.status === "مسدود") {
      const lockUntil = user.lockoutUntil ? new Date(user.lockoutUntil).valueOf() : 0;
      if (lockUntil && Date.now() < lockUntil) {
        const remainingMin = Math.ceil((lockUntil - Date.now()) / (60 * 1000));
        return c.json({
          success: false,
          message: `حساب کاربری شما به دلیل تلاش‌های ناموفق مکرر مسدود است. لطفاً ${remainingMin} دقیقه دیگر دوباره تلاش کنید.`
        }, 403);
      } else if (lockUntil && Date.now() >= lockUntil) {
        // Automatically unlock after duration expires
        await db.collection("users").updateOne(
          { _id: userId },
          { $set: { status: "فعال", failedLoginAttempts: 0 }, $unset: { lockoutUntil: "" } }
        );
      } else {
        return c.json({ success: false, message: "حساب کاربری شما توسط مدیر سیستم مسدود شده است." }, 403);
      }
    }

    // 🌟 الزام افتا (مورد ۵): تا زمانی که کاربر «اجبار تغییر گذرواژه در اولین ورود» را
    // انجام نداده باشد، دسترسی به سایر کارکردهای محصول در سمت سرور نیز مسدود است.
    // (پیش‌تر این اجبار فقط در رابط کاربری بود و با درخواست مستقیم قابل دور زدن بود.)
    if (user.mustChangePassword === true) {
      const path = c.req.path;
      const allowedWhilePasswordChangeRequired = [
        "/api/auth/change-password",
        "/api/auth/logout",
        "/api/auth/inactivity-logout",
        "/api/auth/me",
        "/api/security/audit-failure",
      ];
      if (!allowedWhilePasswordChangeRequired.some((p) => path.startsWith(p))) {
        return c.json({
          success: false,
          code: "PASSWORD_CHANGE_REQUIRED",
          message: "برای ادامهٔ کار با سامانه باید گذرواژهٔ خود را تغییر دهید."
        }, 403);
      }
    }

    // Token Revocation check
    if (revokedSession) {
      return c.json({ success: false, message: "نشست شما باطل شده است. لطفاً دوباره وارد شوید." }, 401);
    }

    // Active Session Idle Timeout check
    if (activeSession) {
      const globalIdleTimeout = await getGlobalIdleTimeoutMinutes(db);

      // 🌟 الزام افتا: تعیین زمان غیرفعال بودن برای کاربر مشخص یا پیش‌فرض سیستم
      const idleTimeoutMin = await resolveIdleTimeoutMinutes(db, user, globalIdleTimeout);

      const lastActivityTime = activeSession.lastActivity ? new Date(activeSession.lastActivity).valueOf() : Date.now();
      const idleMinutes = (Date.now() - lastActivityTime) / (60 * 1000);

      if (idleMinutes > idleTimeoutMin) {
        const reportMin = await terminateIdleSession(db, {
          token: rawToken,
          user,
          idleMinutes,
          idleTimeoutMin,
          ip: c.req.header("x-forwarded-for") || "127.0.0.1",
          userAgent: c.req.header("user-agent"),
        });

        return c.json({
          success: false,
          message: `نشست شما به دلیل ${reportMin} دقیقه عدم فعالیت به صورت سیستمی خاتمه یافت. لطفاً دوباره وارد شوید.`
        }, 401);
      } else {
        // Update last activity timestamp ONLY if user interaction occurred (X-User-Active is not "false")
        const isUserActiveHeader = c.req.header("X-User-Active");
        if (isUserActiveHeader !== "false" && (Date.now() - lastActivityTime) > ACTIVITY_WRITE_THROTTLE_MS) {
          await db.collection("active_sessions").updateOne(
            { token: rawToken },
            { $set: { lastActivity: new Date().toISOString() } }
          );
        }
      }
    }

    // Attach enriched user information and permissions to Hono context
    // 🌟 الزام افتا (مورد ۱۶): کاربرانی که پیش‌تر بدون فهرست مجوز ذخیره شده‌اند،
    // مجوزهای پیش‌فرض نقش خود را دریافت می‌کنند تا در فرم‌های ایجاد داده خطا نگیرند.
    const effectivePermissions = (user.permissions && Object.keys(user.permissions).length > 0)
      ? user.permissions
      : resolveRolePermissions(user.role);

    (c.set as any)("jwtPayload", {
      ...payload,
      role: user.role || payload.role || "حسابدار",
      permissions: effectivePermissions,
    });

    await next();
  } catch (err) {
    return c.json({ success: false, message: "خطا در احراز هویت سرور" }, 500);
  }
});
