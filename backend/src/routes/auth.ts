import { Hono } from "hono";
import { ObjectId } from "mongodb";
import { getDb } from "../db/index.js";
import { hashPassword, verifyPassword, signToken, verifyToken } from "../lib/auth.js";
import { validatePassword, DEFAULT_SECURITY_POLICY, validateSessionEstablishmentPrevention } from "../lib/securityPolicy.js";
import { logAuditEvent, AFTA_LOG_EVENT_TYPES, extractClientIp } from "../lib/auditLogger.js";
import { parseUserAgent } from "../lib/uaParser.js";
import { pruneExpiredSessions, resolveIdleTimeoutMinutes, terminateIdleSession } from "../lib/sessionHelper.js";
import { setSecureAuthCookie, clearSecureAuthCookie, getAuthTokenFromCookieOrHeader } from "../lib/cookieHelper.js";
import { generateCsrfToken } from "../lib/csrfHelper.js";
import { checkIpLockout, recordIpFailure, clearIpFailure } from "../lib/ipLockout.js";

const router = new Hono();

// 🌟 الزام افتا (مورد ۲۳): پیام یکسان برای همهٔ حالت‌های شکست ورود تا وجود/وضعیت حساب کاربری افشا نشود (جلوگیری از User Enumeration)
const GENERIC_LOGIN_ERROR = "نام کاربری یا رمز عبور اشتباه است.";
// هش ساختگی برای انجام بررسی گذرواژه با زمان ثابت وقتی کاربر وجود ندارد
const DUMMY_PASSWORD_HASH = "$2b$12$invalidhashpadding000000000000000000000000000000000000";

// GET /api/auth/csrf-token - دریافت و مقداردهی اولیه توکن Anti-CSRF
router.get("/csrf-token", (c) => {
  const csrfToken = generateCsrfToken();
  c.header("X-CSRF-Token", csrfToken);
  return c.json({ success: true, csrfToken });
});

// GET /api/auth/setup-status
router.get("/setup-status", async (c) => {
  const db = getDb();
  const adminCount = await db.collection("users").countDocuments({ role: "admin" });
  return c.json({ hasAdmin: adminCount > 0 });
});

// POST /api/auth/register  (فقط برای ساخت اولین ادمین)
router.post("/register", async (c) => {
  const { username, password, role = "admin" } = await c.req.json();
  if (!username || !password) {
    return c.json({ message: "username و password الزامی است" }, 400);
  }

  const db = getDb();
  const adminExists = await db.collection("users").countDocuments({ role: "admin" }) > 0;
  if (adminExists) {
    return c.json({ message: "ثبت‌نام غیرفعال است زیرا مدیر سیستم از قبل تعریف شده است." }, 403);
  }

  // ۷ & ۱۰. بررسی صحت داده کاربری و کلمه عبور
  const passCheck = validatePassword(password);
  if (!passCheck.valid) {
    await logAuditEvent({
      username: username.trim().toLowerCase(),
      action: AFTA_LOG_EVENT_TYPES.USER_DATA_VALIDATION_FAILURE,
      eventType: AFTA_LOG_EVENT_TYPES.PASSWORD_VERIFY_FAILURE,
      resource: "auth/register",
      result: "FAILURE",
      ip: c.req.header("x-forwarded-for") || "127.0.0.1",
      details: { reason: passCheck.message }
    });
    return c.json({ message: passCheck.message }, 400);
  }

  const exists = await db.collection("users").findOne({ username: username.trim().toLowerCase() });
  if (exists) return c.json({ message: "این نام کاربری قبلاً ثبت شده" }, 409);

  const hashed = await hashPassword(password);
  const doc = {
    username: username.trim().toLowerCase(),
    password: hashed,
    role,
    status: "فعال",
    failedLoginAttempts: 0,
    created_at: new Date()
  };

  const result = await db.collection("users").insertOne(doc);

  // ۱۱ & ۱۲. انتساب ویژگی‌های امنیتی و ایجاد موجودیت اولیه
  await logAuditEvent({
    userId: result.insertedId,
    username: doc.username,
    action: AFTA_LOG_EVENT_TYPES.SECURITY_ATTR_BINDING_SUCCESS,
    eventType: AFTA_LOG_EVENT_TYPES.SECURITY_ATTR_CHANGE,
    resource: "users",
    result: "SUCCESS",
    ip: c.req.header("x-forwarded-for") || "127.0.0.1",
    details: { role: doc.role, status: doc.status }
  });

  return c.json({ message: "کاربر ثبت شد", id: result.insertedId.toHexString() }, 201);
});

// POST /api/auth/login
router.post("/login", async (c) => {
  const ip = extractClientIp(c);
  const userAgent = c.req.header("user-agent") || "Unknown";
  const { username, password, evictOtherSessions } = await c.req.json();

  // ۸. ثبت فراخوانی سازوکار احراز هویت
  await logAuditEvent({
    username: username ? String(username).trim().toLowerCase() : "anonymous",
    action: AFTA_LOG_EVENT_TYPES.AUTH_MECHANISM_USAGE,
    eventType: AFTA_LOG_EVENT_TYPES.AUTH_MECHANISM_USAGE,
    resource: "auth/login",
    result: "SUCCESS",
    ip,
    userAgent
  });

  if (!username || !password) {
    return c.json({ message: "username و password الزامی است" }, 400);
  }

  const db = getDb();
  const cleanUsername = username.trim().toLowerCase();
  const user = await db.collection("users").findOne({ username: cleanUsername });

  // Get current security policy (Admin configured or default positive integer limit)
  const secPolicySetting = await db.collection("system_settings").findOne({ key: "security_policy" });
  const secPolicy = secPolicySetting?.value || DEFAULT_SECURITY_POLICY;
  const globalMaxAttempts = Math.max(1, Number(secPolicy.lockoutPolicy?.maxFailedAttempts) || 5);
  const maxAttempts = (user && typeof user.maxFailedAttempts === "number" && user.maxFailedAttempts > 0)
    ? user.maxFailedAttempts
    : globalMaxAttempts;
  const lockoutMin = Math.max(1, Number(secPolicy.lockoutPolicy?.lockoutDurationMinutes) || 15);
  // 🌟 الزام افتا (مورد ۲۴): مدت قفل مخصوص کاربر (در صورت تعیین)، وگرنه مقدار خط‌مشی کلی
  const userLockoutMin = (user && typeof user.lockoutDuration === "number" && user.lockoutDuration > 0)
    ? user.lockoutDuration
    : lockoutMin;

  // 🌟 الزام افتا (مورد ۲۴): قفل حساب «موقت» است؛ پس از انقضای مدت زمان قفل، خودکار رفع می‌شود
  if (user && user.status === "مسدود" && user.lockoutUntil) {
    const lockUntilTs = new Date(user.lockoutUntil).valueOf();
    if (!isNaN(lockUntilTs) && Date.now() >= lockUntilTs) {
      await db.collection("users").updateOne(
        { _id: user._id },
        { $set: { status: "فعال", failedLoginAttempts: 0 }, $unset: { lockoutUntil: "" } }
      );
      user.status = "فعال";
      user.failedLoginAttempts = 0;
      delete user.lockoutUntil;
    }
  }

  // 🛡️ بررسی ارزیابی مسدودسازی آدرس IP (IP Lockout Policy)
  const ipLockCheck = await checkIpLockout(ip, secPolicy.lockoutPolicy);
  if (ipLockCheck.blocked) {
    await logAuditEvent({
      userId: user?._id,
      username: user?.username || cleanUsername,
      userRole: user?.role || "ناشناس",
      action: `عدم پذیرش درخواست ورود به دلیل مسدود بودن آدرس IP '${ip}' (${ipLockCheck.remainingMinutes} دقیقه باقی‌مانده)`,
      eventType: AFTA_LOG_EVENT_TYPES.AUTH_FINAL_OUTCOME,
      resource: "auth/login",
      result: "FAILURE",
      ip,
      userAgent,
      errorCode: 429,
      details: {
        reason: ipLockCheck.reason,
        remainingMinutes: ipLockCheck.remainingMinutes,
        failureCategory: "IP_BLOCKED"
      }
    });
    return c.json({ message: ipLockCheck.reason, blocked: true, remainingMinutes: ipLockCheck.remainingMinutes }, 429);
  }

  // 🌟 الزام افتا: ارزیابی خط‌مشی ممانعت از ایجاد نشست بر اساس پارامترهای مکان، شماره پورت، روز، زمان و سایر موارد
  const hostHeader = c.req.header("host") || "";
  const portHeader = c.req.header("x-forwarded-port");
  const portNum = portHeader ? parseInt(portHeader, 10) : (hostHeader.includes(":") ? parseInt(hostHeader.split(":")[1], 10) : 443);

  const preventionCheck = validateSessionEstablishmentPrevention(
    {
      ip,
      port: isNaN(portNum) ? 443 : portNum,
      username: user?.username || cleanUsername,
      userRole: user?.role,
      userStatus: user?.status,
      userAgent
    },
    secPolicy.sessionEstablishmentPreventionPolicy,
    secPolicy.functionBehaviorPolicy
  );

  if (!preventionCheck.valid) {
    await logAuditEvent({
      userId: user?._id,
      username: user?.username || cleanUsername,
      userRole: user?.role || "کارمند",
      action: `ممانعت از ایجاد نشست بر اساس پارامترهای برقراری نشست (الزام FTA_TSE.1.1 افتا - پارامتر ${preventionCheck.parameter}): ${preventionCheck.reason}`,
      eventType: AFTA_LOG_EVENT_TYPES.AUTH_FINAL_OUTCOME,
      resource: "auth/login",
      result: "FAILURE",
      ip,
      userAgent,
      errorCode: 403,
      details: {
        parameter: preventionCheck.parameter,
        reason: preventionCheck.reason,
        failureCategory: "ACCESS_RESTRICTION_VIOLATION",
        failureCategoryDescription: "تلاش ناموفق ورود به دلیل نقض محدودیتهای دسترسی (مکان/پورت/روز/زمان/سایر)",
        requestType: "ورود به سامانه",
        requestResult: "ناموفق",
        aftaRequirement: "FTA_TSE.1.1"
      }
    });
    // 🌟 الزام افتا (مورد ۲۳): اگر ممانعت به دلیل «وضعیت حساب کاربری» (غیرفعال/مسدود) باشد،
    // نباید وضعیت حساب افشا شود؛ پیام کاملاً یکسان با ورود ناموفق عادی بازگردانده می‌شود.
    const isAccountStatusBlock =
      preventionCheck.parameter === "other" &&
      !!user &&
      (user.status === "غیرفعال" || user.status === "مسدود");

    if (isAccountStatusBlock) {
      await verifyPassword(password, (user && user.password) ? (user.password as string) : DUMMY_PASSWORD_HASH);
      return c.json({ message: GENERIC_LOGIN_ERROR }, 401);
    }

    return c.json({ message: preventionCheck.reason, parameter: preventionCheck.parameter, failureCategory: "ACCESS_RESTRICTION_VIOLATION" }, 403);
  }

  // ۱۳. بررسی درخواست روی موجودیت غیرفعال یا مسدود
  if (user) {
    if (user.status === "غیرفعال" || user.status === "مسدود") {
      const actionDesc = "کاربر مورد نظر غیرفعال می باشد،لطفا در زمان دیگری مجددا تلاش کنید و یا جهت فعال سازی با مدیر سیستم تماس بگیرید.";
      await logAuditEvent({
        userId: user._id,
        username: user.username,
        userRole: user.role || "کارمند",
        action: actionDesc,
        eventType: AFTA_LOG_EVENT_TYPES.AUTH_FINAL_OUTCOME,
        resource: "auth/login",
        result: "FAILURE",
        ip,
        userAgent,
        errorCode: 403,
        details: {
          status: user.status,
          requestType: "ورود به سامانه",
          requestResult: "ناموفق"
        }
      });
      // 🌟 الزام افتا (مورد ۲۳): عدم افشای وضعیت حساب؛ پیام یکسان با ورود ناموفق عادی
      await verifyPassword(password, (user && user.password) ? (user.password as string) : DUMMY_PASSWORD_HASH);
      return c.json({ message: GENERIC_LOGIN_ERROR }, 401);
    }
  }

  // ۱۰. بررسی گذرواژه (Constant-time password verification)
  const parsedUa = parseUserAgent(userAgent);
  const valid = user
    ? await verifyPassword(password, user.password as string)
    : await verifyPassword(password, DUMMY_PASSWORD_HASH);

  if (!user || !valid) {
    // 🛡️ ثبت تلاش ناموفق برای آدرس IP درخواست‌دهنده
    await recordIpFailure(ip, secPolicy.lockoutPolicy);

    if (user) {
      const newAttempts = (user.failedLoginAttempts || 0) + 1;
      const isLimitReached = newAttempts >= maxAttempts;
      const updates: any = { failedLoginAttempts: newAttempts };

      if (isLimitReached) {
        // 🌟 الزام افتا (مورد ۲۴): قفل «موقت» مطابق «مدت زمان قفل شدن» کاربر (نه غیرفعال دائمی)
        updates.status = "مسدود";
        updates.lockoutUntil = new Date(Date.now() + userLockoutMin * 60 * 1000).toISOString();
        updates.deactivatedAt = new Date().toISOString();
      }

      const historyEntry = {
        timestamp: new Date().toISOString(),
        result: "FAILURE",
        ip,
        userAgent,
        osName: parsedUa.osName,
        browserName: parsedUa.browserName,
        authMethod: user.authMethod || "PASSWORD",
        reason: isLimitReached ? `حساب به‌طور موقت به مدت ${userLockoutMin} دقیقه مسدود شد (تجاوز از سقف ورود)` : "رمز عبور اشتباه"
      };

      await db.collection("users").updateOne(
        { _id: user._id },
        {
          $set: updates,
          $push: { authHistory: { $each: [historyEntry], $slice: -10 } } as any
        }
      );

      // ۱۰ & ۹ & ۱۱. ثبت شکست بررسی گذرواژه، نتیجه نهایی و شکست انتساب
      const actionDesc = isLimitReached
        ? `کاربر مورد نظر به علت تلاش غیرمجاز جهت ورود، به مدت ${userLockoutMin} دقیقه به‌طور موقت مسدود شد.`
        : `تلاش ناموفق جهت ورود به سامانه با نام کاربری '${cleanUsername}'`;

      await logAuditEvent({
        userId: user._id,
        username: user.username,
        userRole: user.role || "کارمند",
        action: actionDesc,
        eventType: AFTA_LOG_EVENT_TYPES.AUTH_FINAL_OUTCOME,
        resource: "auth/login",
        result: "FAILURE",
        ip,
        userAgent,
        errorCode: isLimitReached ? 403 : 401,
        details: {
          failedAttempts: newAttempts,
          maxAttempts,
          deactivated: isLimitReached,
          failureCategory: "INVALID_CREDENTIALS",
          failureCategoryDescription: "تلاش ناموفق ورود به دلیل ورود اطلاعات کاربردی اشتباه (نام کاربری یا رمز عبور)",
          requestType: "ورود به سامانه",
          requestResult: "ناموفق"
        }
      });

      if (isLimitReached) {
        // 🌟 الزام افتا (مورد ۲۳): عدم افشای وضعیت قفل‌شدن حساب؛ پیام کاملاً یکسان با ورود ناموفق عادی
        return c.json({ message: GENERIC_LOGIN_ERROR }, 401);
      }

      // 🌟 الزام افتا (مورد ۱۶): پیام خطا نباید «تعداد تلاش‌های باقی‌مانده» را افشا کند؛
      // این عبارت می‌توانست وجودِ نام کاربری را نیز لو بدهد. اکنون پاسخ، کاملاً یکسان با
      // حالت «کاربر ناموجود» است تا از افشای اطلاعات (User Enumeration) جلوگیری شود.
      return c.json({
        message: GENERIC_LOGIN_ERROR
      }, 401);
    } else {
      const actionDesc = `تلاش ناموفق جهت ورود به سامانه با نام کاربری '${cleanUsername}'`;
      await logAuditEvent({
        username: cleanUsername,
        userRole: "کارمند",
        action: actionDesc,
        eventType: AFTA_LOG_EVENT_TYPES.AUTH_FINAL_OUTCOME,
        resource: "auth/login",
        result: "FAILURE",
        ip,
        userAgent,
        errorCode: 401,
        details: {
          reason: "User not found",
          requestType: "ورود به سامانه",
          requestResult: "ناموفق"
        }
      });
      return c.json({ message: GENERIC_LOGIN_ERROR }, 401);
    }
  }

  // 🛡️ پاکسازی ردیابی آمار خطای آدرس IP پس از ورود موفقیت‌آمیز
  await clearIpFailure(ip);

  const preventionRules = secPolicy.activeToInactivePreventionRules;
  const thresholdFromPreventionRule = (preventionRules?.preventAccessOnExceedingSessionThreshold && typeof preventionRules?.sessionThresholdLimit === "number")
    ? preventionRules.sessionThresholdLimit
    : null;

  const userMaxSessions = (user && typeof user.maxConcurrentSessions === "number" && user.maxConcurrentSessions > 0)
    ? user.maxConcurrentSessions
    : (thresholdFromPreventionRule ?? secPolicy.sessionPolicy?.maxConcurrentSessions ?? 3);

  const overflowAction = secPolicy.sessionPolicy?.overflowAction || "evict_oldest"; // "evict_oldest" by default to prevent deadlock on browser restart

  // 1. Automatically prune expired or revoked sessions first
  const existingActiveSessions = await pruneExpiredSessions(db, user._id);
  const activeCount = existingActiveSessions.length;

  const newSessionNotice = {
    timestamp: new Date().toISOString(),
    newIp: ip,
    newBrowser: parsedUa.browserName,
    newOs: parsedUa.osName
  };

  if (activeCount >= userMaxSessions || evictOtherSessions) {
    if (evictOtherSessions === true) {
      // کاربر صراحتاً درخواست خروج از تمامی نشست‌های قبلی را ارسال کرده است
      for (const sess of existingActiveSessions) {
        if (sess.token) {
          await db.collection("revoked_tokens").updateOne(
            { token: sess.token },
            {
              $set: {
                token: sess.token,
                revokedAt: new Date().toISOString(),
                reason: "ابطال خودکار نشست به درخواست کاربر هنگام ورود جدید"
              }
            },
            { upsert: true }
          );
        }
      }
      await db.collection("active_sessions").deleteMany({ userId: user._id });

      await logAuditEvent({
        userId: user._id,
        username: user.username,
        userRole: user.role === "admin" ? "مدیر" : (user.role || "مدیر مالی"),
        action: `ابطال کلیه نشست‌های قبلی کاربر '${user.username}' به درخواست کاربر هنگام ورود جدید`,
        eventType: AFTA_LOG_EVENT_TYPES.SECURITY_ATTR_CHANGE,
        resource: "نشست‌های فعال",
        result: "SUCCESS",
        ip,
        userAgent
      });
    } else if (userMaxSessions === 1 || overflowAction === "evict_oldest") {
      // مرتب‌سازی نشست‌های موجود از قدیمی‌ترین به جدیدترین
      const sortedSessions = [...existingActiveSessions].sort((a: any, b: any) => {
        const timeA = new Date(a.lastActivity || a.createdAt || 0).getTime();
        const timeB = new Date(b.lastActivity || b.createdAt || 0).getTime();
        return timeA - timeB;
      });

      const toEvictCount = activeCount - userMaxSessions + 1;
      const sessionsToEvict = sortedSessions.slice(0, toEvictCount);

      for (const sess of sessionsToEvict) {
        if (sess.token) {
          await db.collection("revoked_tokens").updateOne(
            { token: sess.token },
            {
              $set: {
                token: sess.token,
                revokedAt: new Date().toISOString(),
                reason: userMaxSessions === 1 ? "انقضا به دلیل ورود جدید کاربر (قاعده تک‌نشستی)" : "خروج خودکار قدیمی‌ترین نشست به علت تکمیل سقف همزمانی"
              }
            },
            { upsert: true }
          );
        }
        await db.collection("active_sessions").deleteOne({ _id: sess._id });
      }

      await logAuditEvent({
        userId: user._id,
        username: user.username,
        userRole: user.role === "admin" ? "مدیر" : (user.role || "مدیر مالی"),
        action: `ابطال خودکار ${sessionsToEvict.length} نشست قدیمی کاربر '${user.username}' جهت برقراری نشست جدید`,
        eventType: AFTA_LOG_EVENT_TYPES.SECURITY_ATTR_CHANGE,
        resource: "نشست‌های فعال",
        result: "SUCCESS",
        ip,
        userAgent
      });
    } else {
      // 🌟 محدودیت نشست‌های همزمان پرسنلی
      const actionMessage = `کاربر '${user.username}' دارای ${activeCount} نشست فعال می‌باشد و امکان ورود جدید وجود ندارد. (سقف مجاز: ${userMaxSessions} نشست)`;

      await logAuditEvent({
        userId: user._id,
        username: user.username,
        userRole: user.role === "admin" ? "مدیر" : (user.role || "مدیر مالی"),
        action: actionMessage,
        eventType: AFTA_LOG_EVENT_TYPES.CONCURRENT_SESSION_LIMIT_EXCEEDED,
        resource: "لاگ های احراز هویت",
        method: "POST",
        result: "FAILURE",
        ip,
        userAgent,
        errorCode: 403,
        details: {
          key: "8-2-1",
          tableName: "لاگ های احراز هویت",
          aftaClause: "8-2-1",
          requestType: "ورود به سامانه",
          requestResult: "ناموفق",
          activeCount,
          maxSessions: userMaxSessions,
          message: actionMessage
        }
      });

      return c.json({ message: actionMessage, canEvictSessions: true }, 403);
    }
  }

  // استخراج آخرین تلاش موفق، آخرین تلاش ناموفق و تعداد تلاش‌های ناموفق بر اساس خط‌مشی‌های تنظیم‌شده در سیستم
  const previousAuthHistory = (user.authHistory || []) as any[];
  const lastSuccessfulAttempt = [...previousAuthHistory].reverse().find((h: any) => h.result === "SUCCESS") || null;
  const lastFailedAttempt = [...previousAuthHistory].reverse().find((h: any) => h.result === "FAILURE") || null;
  const failedLoginCount = user.failedLoginAttempts || 0;

  const successPolicy = secPolicy.lastSuccessfulSessionNoticePolicy ?? { enable: true, displayDate: true, displayTime: true, displayOtherInfo: true };
  const failedPolicy = secPolicy.lastFailedSessionNoticePolicy ?? { enable: true, displayDate: true, displayTime: true, displayOtherInfo: true, displayFailedAttemptsCount: true };

  const isSuccessNoticeEnabled = successPolicy.enable !== false && (successPolicy.displayDate || successPolicy.displayTime || successPolicy.displayOtherInfo);
  const isFailedNoticeEnabled = failedPolicy.enable !== false && (failedPolicy.displayDate || failedPolicy.displayTime || failedPolicy.displayOtherInfo || failedPolicy.displayFailedAttemptsCount);

  let sessionNotice: any = null;

  if (isSuccessNoticeEnabled || isFailedNoticeEnabled) {
    sessionNotice = {
      lastSuccessfulAttempt: isSuccessNoticeEnabled ? lastSuccessfulAttempt : null,
      lastFailedAttempt: isFailedNoticeEnabled ? lastFailedAttempt : null,
      failedLoginCount: (isFailedNoticeEnabled && failedPolicy.displayFailedAttemptsCount !== false) ? failedLoginCount : 0,
      loginTimestamp: new Date().toISOString(),
      policy: {
        successPolicy,
        failedPolicy
      }
    };
  }

  // Successful Login: Reset failed attempts, push authHistory & create token
  const successHistoryEntry = {
    timestamp: new Date().toISOString(),
    result: "SUCCESS",
    ip,
    userAgent,
    osName: parsedUa.osName,
    browserName: parsedUa.browserName,
    authMethod: user.authMethod || "PASSWORD"
  };

  await db.collection("users").updateOne(
    { _id: user._id },
    {
      $set: { failedLoginAttempts: 0, lastLogin: new Date().toISOString() },
      $unset: { lockoutUntil: "" },
      $push: { authHistory: { $each: [successHistoryEntry], $slice: -10 } } as any
    }
  );

  const token = signToken({
    sub: (user._id as ObjectId).toHexString(),
    username: user.username,
    role: user.role || "حسابدار"
  });

  // ۱۱. موفقیت انتساب ویژگی‌های امنیتی به موجودیت فعال (ایجاد نشست با متاداده کامل کلاینت)
  await db.collection("active_sessions").insertOne({
    userId: user._id,
    username: user.username,
    role: user.role || "حسابدار",
    permissions: user.permissions || {},
    token,
    ip,
    userAgent,
    osName: parsedUa.osName,
    osType: parsedUa.osType,
    browserName: parsedUa.browserName,
    deviceType: parsedUa.deviceType,
    createdAt: new Date().toISOString(),
    lastActivity: new Date().toISOString()
  });

  // ثبت رویداد تلاش موفق برای برقراری نشست (SESSION_ESTABLISHMENT_ATTEMPT)
  await logAuditEvent({
    userId: user._id,
    username: user.username,
    action: AFTA_LOG_EVENT_TYPES.SESSION_ESTABLISHMENT_ATTEMPT,
    eventType: AFTA_LOG_EVENT_TYPES.SESSION_ESTABLISHMENT_ATTEMPT,
    resource: "auth/login",
    result: "SUCCESS",
    ip,
    userAgent,
    details: { role: user.role, authMethod: "PASSWORD", authMethodLabel: "رمز عبور" }
  });

  // ۱۰ & ۹ & ۱۱. ثبت موفقیت بررسی پسوورد و نتیجه نهایی ورود
  await logAuditEvent({
    userId: user._id,
    username: user.username,
    userRole: user.role || "کارمند",
    action: `ورود موفقیت‌آمیز کاربر '${user.username}' به سامانه`,
    eventType: AFTA_LOG_EVENT_TYPES.AUTH_FINAL_OUTCOME,
    resource: "auth/login",
    result: "SUCCESS",
    ip,
    userAgent,
    details: {
      role: user.role || "کارمند",
      // 🌟 الزام افتا (بند ۴): ثبت روش احراز هویت به‌کاررفته در ثبت‌نشان‌ها
      authMethod: "PASSWORD",
      authMethodLabel: "نام کاربری و رمز عبور",
      requestType: "ورود به سامانه",
      requestResult: "موفق"
    }
  });

  // تنظیم کوکی امن مطابق با الزامات (SameSite, Secure, HttpOnly, Host-Only)
  setSecureAuthCookie(c, token);

  const { password: _, ...safeUser } = user;
  return c.json({
    message: "ورود موفق",
    user: { ...safeUser, id: (user._id as ObjectId).toHexString() },
    sessionNotice
  });
});

// 🌟 مورد ۱۸: ورود با گواهی دیجیتال کلاینت (mTLS) — نمونهٔ کارکردی
// گواهی کلاینت روی سوکت TLS خوانده می‌شود؛ CN گواهی همان نام کاربری است.
// اگر روی رکورد کاربر اثر انگشت گواهی (certFingerprint) ثبت شده باشد، باید مطابقت کند.
async function authenticateByClientCert(c: any): Promise<{ ok: boolean; status: number; message: string; user?: any }> {
  const db = getDb();
  const ip = extractClientIp(c);
  const userAgent = c.req.header("user-agent") || "Unknown";

  const socket = c.env?.incoming?.socket;
  const cert = socket && typeof socket.getPeerCertificate === "function" ? socket.getPeerCertificate(true) : null;
  const authorized = !!socket?.authorized;

  const deny = async (status: number, message: string, extra: any = {}) => {
    await logAuditEvent({
      userId: "anonymous",
      username: "anonymous",
      userRole: "ناشناس",
      action: `تلاش ناموفق ورود با گواهی دیجیتال: ${message}`,
      eventType: AFTA_LOG_EVENT_TYPES.AUTH_FINAL_OUTCOME,
      resource: "auth/cert-login",
      result: "FAILURE",
      ip,
      userAgent,
      errorCode: status,
      details: { requestType: "ورود با گواهی دیجیتال", requestResult: "ناموفق", reason: message, ...extra }
    });
    return { ok: false, status, message };
  };

  if (!cert || !cert.subject || Object.keys(cert.subject).length === 0) {
    return deny(401, "گواهی کلاینت ارائه نشد. لطفاً توکن/گواهی خود را متصل و انتخاب کنید.");
  }
  if (!authorized) {
    return deny(401, "گواهی کلاینت معتبر یا مورد اعتماد نیست.");
  }

  const cn = Array.isArray(cert.subject.CN) ? cert.subject.CN[0] : cert.subject.CN;
  const fingerprint = String(cert.fingerprint256 || "").replace(/:/g, "").toUpperCase();
  if (!cn) return deny(401, "گواهی کلاینت فاقد شناسه (CN) است.");

  const user = await db.collection("users").findOne({ username: cn });
  if (!user) return deny(401, "کاربری متناظر با گواهی یافت نشد.", { cn });

  if (user.certFingerprint && String(user.certFingerprint).replace(/:/g, "").toUpperCase() !== fingerprint) {
    return deny(401, "گواهی ارائه‌شده با گواهی ثبت‌شده برای این کاربر مطابقت ندارد.", { cn });
  }

  if (user.status === "غیرفعال" || user.status === "مسدود") {
    return deny(403, "حساب کاربری غیرفعال یا مسدود است.", { cn });
  }

  const token = signToken({
    sub: (user._id as ObjectId).toHexString(),
    username: user.username,
    role: user.role || "حسابدار"
  });
  const parsedUa = parseUserAgent(userAgent);

  await db.collection("users").updateOne(
    { _id: user._id },
    { $set: { failedLoginAttempts: 0, lastLogin: new Date().toISOString() }, $unset: { lockoutUntil: "" } }
  );

  await db.collection("active_sessions").insertOne({
    userId: user._id,
    username: user.username,
    role: user.role || "حسابدار",
    permissions: user.permissions || {},
    token,
    ip,
    userAgent,
    osName: parsedUa.osName,
    osType: parsedUa.osType,
    browserName: parsedUa.browserName,
    deviceType: parsedUa.deviceType,
    authMethod: "CERTIFICATE",
    createdAt: new Date().toISOString(),
    lastActivity: new Date().toISOString()
  });

  await logAuditEvent({
    userId: user._id,
    username: user.username,
    userRole: user.role || "کارمند",
    action: `ورود موفقیت‌آمیز با گواهی دیجیتال (mTLS) برای کاربر '${user.username}'`,
    eventType: AFTA_LOG_EVENT_TYPES.AUTH_FINAL_OUTCOME,
    resource: "auth/cert-login",
    result: "SUCCESS",
    ip,
    userAgent,
    details: { requestType: "ورود با گواهی دیجیتال", requestResult: "موفق", certCN: cn, certFingerprint: fingerprint }
  });

  setSecureAuthCookie(c, token);
  const { password: _pw, ...safeUser } = user;
  return { ok: true, status: 200, message: "ورود با گواهی دیجیتال موفق", user: { ...safeUser, id: (user._id as ObjectId).toHexString() } };
}

// POST /api/auth/cert-login — پاسخ JSON (برای curl/برنامه)
router.post("/cert-login", async (c) => {
  const r = await authenticateByClientCert(c);
  if (!r.ok) return c.json({ success: false, message: r.message }, r.status as any);
  return c.json({ success: true, message: r.message, user: r.user });
});

// GET /api/auth/cert-login?redirect=<url> — برای ناوبری مرورگر: پس از موفقیت به آدرس فرانت‌اند هدایت می‌کند
router.get("/cert-login", async (c) => {
  const r = await authenticateByClientCert(c);
  const reqUrl = new URL(c.req.url);
  let redirect = c.req.query("redirect") || "/";
  // اعتبارسنجی مقصد هدایت: فقط همان میزبان (جلوگیری از Open Redirect)
  try {
    const target = new URL(redirect, reqUrl.origin);
    if (target.hostname !== reqUrl.hostname) redirect = "/";
  } catch {
    redirect = "/";
  }
  if (!r.ok) {
    const sep = redirect.includes("?") ? "&" : "?";
    return c.redirect(`${redirect}${sep}certError=${encodeURIComponent(r.message)}`, 302);
  }
  return c.redirect(redirect, 302);
});

// POST /api/auth/logout
router.post("/logout", async (c) => {
  const token = getAuthTokenFromCookieOrHeader(c);
  if (token) {
    const payload = verifyToken(token);
    const db = getDb();

    await db.collection("revoked_tokens").insertOne({ token, revokedAt: new Date().toISOString() });
    await db.collection("active_sessions").deleteOne({ token });

    if (payload && payload.username && payload.username !== "anonymous") {
      // 🌟 الزام افتا (بند ۲۱): ثبت‌نشان خروج فقط برای کاربر واقعی ثبت می‌شود؛
      // پیش‌تر اگر نام کاربری در توکن نبود، نام «anonymous» در ثبت‌نشان درج می‌شد
      // در حالی که چنین کاربری وجود ندارد. اکنون وجود کاربر در پایگاه‌داده بررسی می‌شود.
      const realUser = await db.collection("users").findOne(
        { _id: typeof payload.sub === "string" ? new ObjectId(payload.sub) : payload.sub },
        { projection: { username: 1, role: 1, fullName: 1 } }
      );
      if (realUser) {
        await logAuditEvent({
          userId: realUser._id,
          username: realUser.username,
          userFullName: realUser.fullName,
          userRole: realUser.role || payload.role || "کارمند",
          action: `خروج کاربر '${realUser.username}' از حساب کاربری و خاتمه نشست`,
          eventType: AFTA_LOG_EVENT_TYPES.AUTH_FINAL_OUTCOME,
          resource: "auth/logout",
          result: "SUCCESS",
          ip: extractClientIp(c),
          userAgent: c.req.header("user-agent") || "",
          details: {
            requestType: "خروج از سامانه",
            requestResult: "موفق"
          }
        });
      }
    }
  }

  // پاکسازی کوکی‌های امن در خروج
  clearSecureAuthCookie(c);

  return c.json({ success: true, message: "با موفقیت از سیستم خارج شدید." });
});

// POST /api/auth/inactivity-logout
router.post("/inactivity-logout", async (c) => {
  const token = getAuthTokenFromCookieOrHeader(c);
  const body = await c.req.json().catch(() => ({}));
  const reportedIdleMin = Math.max(1, Number(body.idleMinutes) || 1);
  const configuredTimeout = Number(body.configuredTimeoutMinutes) || 30;

  if (token) {
    const payload = verifyToken(token);
    const db = getDb();

    await db.collection("revoked_tokens").updateOne(
      { token },
      { $set: { token, revokedAt: new Date().toISOString(), reason: `خاتمه سیستمی نشست به دلیل ${reportedIdleMin} دقیقه عدم فعالیت` } },
      { upsert: true }
    );
    await db.collection("active_sessions").deleteOne({ token });

    if (payload && payload.username && payload.username !== "anonymous") {
      const username = payload.username;
      const actionMsg = `به دلیل ${reportedIdleMin} دقیقه عدم فعالیت به صورت سیستمی نشست کاربر '${username}' خاتمه یافت`;

      await logAuditEvent({
        userId: payload.sub,
        username,
        userRole: payload.role || "کارمند",
        action: actionMsg,
        eventType: AFTA_LOG_EVENT_TYPES.INACTIVE_USER_LOGOUT,
        resource: "session_management",
        result: "SUCCESS",
        ip: extractClientIp(c),
        userAgent: c.req.header("user-agent") || "",
        details: {
          username,
          idleMinutes: reportedIdleMin,
          configuredIdleTimeoutMinutes: configuredTimeout,
          idleTimeoutUnit: "دقیقه",
          isUserSpecific: true,
          reason: "خاتمه سیستمی نشست به دلیل عدم فعالیت",
          aftaClause: "FTA_SSL.3.1"
        }
      });
    }
  }

  clearSecureAuthCookie(c);
  return c.json({ success: true, message: "نشست به دلیل عدم فعالیت خاتمه یافت." });
});

// POST /api/auth/change-password — تغییر رمز عبور توسط خودِ کاربر (الزام افتا: مورد ۱۷)
router.post("/change-password", async (c) => {
  const token = getAuthTokenFromCookieOrHeader(c);
  if (!token) return c.json({ message: "توکن یافت نشد" }, 401);

  const payload = verifyToken(token);
  if (!payload) return c.json({ message: "توکن نامعتبر یا منقضی شده" }, 401);

  const db = getDb();
  const revoked = await db.collection("revoked_tokens").findOne({ token });
  if (revoked) return c.json({ message: "نشست شما باطل شده است." }, 401);

  let body: any = {};
  try { body = await c.req.json(); } catch (_) {}
  const currentPassword = typeof body.currentPassword === "string" ? body.currentPassword : "";
  const newPassword = typeof body.newPassword === "string" ? body.newPassword : "";
  const ip = extractClientIp(c);
  const userAgent = c.req.header("user-agent") || "Unknown";

  if (!currentPassword || !newPassword) {
    return c.json({ message: "رمز عبور فعلی و رمز عبور جدید الزامی است." }, 400);
  }

  const user = await db.collection("users").findOne({ _id: new ObjectId(payload.sub) });
  if (!user) return c.json({ message: "کاربر یافت نشد" }, 404);
  if (user.status === "غیرفعال" || user.status === "مسدود") {
    return c.json({ message: "حساب کاربری شما غیرفعال یا مسدود است." }, 403);
  }

  // بررسی رمز عبور فعلی
  const currentValid = await verifyPassword(currentPassword, user.password as string);
  if (!currentValid) {
    await logAuditEvent({
      userId: user._id,
      username: user.username,
      userRole: user.role || "کارمند",
      action: "تلاش ناموفق برای تغییر رمز عبور (رمز عبور فعلی نادرست)",
      eventType: AFTA_LOG_EVENT_TYPES.AUTH_FINAL_OUTCOME,
      resource: "auth/change-password",
      result: "FAILURE",
      ip, userAgent, errorCode: 400,
      details: { requestType: "تغییر رمز عبور", requestResult: "ناموفق" }
    });
    return c.json({ message: "رمز عبور فعلی نادرست است." }, 400);
  }

  if (newPassword.trim() === currentPassword) {
    return c.json({ message: "رمز عبور جدید باید با رمز عبور فعلی متفاوت باشد." }, 400);
  }

  // بررسی سياست پیچیدگی رمز عبور
  const secPolicyConfig = await db.collection("system_settings").findOne({ key: "security_policy" });
  const secPolicy = secPolicyConfig?.value || {};
  const passCheck = validatePassword(newPassword.trim(), secPolicy.passwordPolicy);
  if (!passCheck.valid) return c.json({ message: passCheck.message }, 400);

  const passwordHash = await hashPassword(newPassword.trim());
  await db.collection("users").updateOne(
    { _id: user._id },
    { $set: { password: passwordHash, mustChangePassword: false, passwordChangedAt: new Date().toISOString(), failedLoginAttempts: 0 }, $unset: { lockoutUntil: "" } } as any
  );

  // ابطال سایر نشست‌های فعال کاربر (به‌جز نشست جاری) پس از تغییر رمز
  const activeSessions = await db.collection("active_sessions").find({ userId: user._id }).toArray();
  const sessionsToRevoke = activeSessions.filter((s: any) => s.token !== token);
  if (sessionsToRevoke.length > 0) {
    await db.collection("revoked_tokens").insertMany(sessionsToRevoke.map((s: any) => ({
      token: s.token,
      revokedAt: new Date().toISOString(),
      reason: "ابطال نشست‌های دیگر پس از تغییر رمز عبور توسط کاربر"
    })));
    await db.collection("active_sessions").deleteMany({ _id: { $in: sessionsToRevoke.map((s: any) => s._id) } });
  }

  await logAuditEvent({
    userId: user._id,
    username: user.username,
    userRole: user.role || "کارمند",
    action: `تغییر رمز عبور توسط خود کاربر '${user.username}'`,
    eventType: AFTA_LOG_EVENT_TYPES.AUTH_FINAL_OUTCOME,
    resource: "auth/change-password",
    result: "SUCCESS",
    ip, userAgent,
    details: {
      requestType: "تغییر رمز عبور",
      requestResult: "موفق",
      revokedOtherSessions: sessionsToRevoke.length
    }
  });

  return c.json({ success: true, message: "رمز عبور با موفقیت تغییر یافت." });
});

// GET /api/auth/me  (نیاز به توکن دارد)
router.get("/me", async (c) => {
  const token = getAuthTokenFromCookieOrHeader(c);
  if (!token) return c.json({ message: "توکن یافت نشد" }, 401);

  const payload = verifyToken(token);
  if (!payload) return c.json({ message: "توکن نامعتبر یا منقضی شده" }, 401);

  const db = getDb();
  // Check if token was revoked
  const revoked = await db.collection("revoked_tokens").findOne({ token });
  if (revoked) return c.json({ message: "نشست شما باطل شده است." }, 401);

  const user = await db.collection("users").findOne({ _id: new ObjectId(payload.sub) });
  if (!user) return c.json({ message: "کاربر یافت نشد" }, 404);

  if (user.status === "غیرفعال" || user.status === "مسدود") {
    await logAuditEvent({
      userId: user._id,
      username: user.username,
      action: AFTA_LOG_EVENT_TYPES.INACTIVE_ENTITY_OPERATION,
      eventType: AFTA_LOG_EVENT_TYPES.INACTIVE_ENTITY_OPERATION,
      resource: "auth/me",
      result: "FAILURE",
      ip: c.req.header("x-forwarded-for") || "127.0.0.1",
      errorCode: 403,
      details: { status: user.status }
    });
    return c.json({ message: "حساب کاربری شما غیرفعال یا مسدود است." }, 403);
  }

  const activeSession = await db.collection("active_sessions").findOne({ token });
  const isUserActiveHeader = c.req.header("X-User-Active");

  // 🌟 الزام افتا FTA_SSL.3.1: اعمال انقضای عدم فعالیت روی همین نقطه پایش نشست نیز انجام می‌شود
  // تا حتی اگر پایش سمت کاربر (مثلاً تب پس‌زمینه) با تأخیر اجرا شود، خودِ سرور نشست غیرفعال را ببندد.
  if (activeSession) {
    const idleTimeoutMin = await resolveIdleTimeoutMinutes(db, user);
    const lastActivityTime = activeSession.lastActivity ? new Date(activeSession.lastActivity).valueOf() : Date.now();
    const idleMinutes = (Date.now() - lastActivityTime) / (60 * 1000);

    if (idleMinutes > idleTimeoutMin) {
      const reportMin = await terminateIdleSession(db, {
        token,
        user,
        idleMinutes,
        idleTimeoutMin,
        ip: c.req.header("x-forwarded-for") || "127.0.0.1",
        userAgent: c.req.header("user-agent") || undefined,
      });
      return c.json({ success: false, message: `نشست شما به دلیل ${reportMin} دقیقه عدم فعالیت به صورت سیستمی خاتمه یافت. لطفاً دوباره وارد شوید.` }, 401);
    }

    if (isUserActiveHeader !== "false") {
      await db.collection("active_sessions").updateOne(
        { token },
        { $set: { lastActivity: new Date().toISOString() } }
      ).catch(() => {});
    }
  }

  const { password: _, ...safeUser } = user;
  return c.json({
    user: { ...safeUser, id: payload.sub },
    newSessionNotice: activeSession?.newSessionNotice || null
  });
});

// GET /api/auth/my-sessions - List active sessions for the current logged-in user (Session Initiator)
router.get("/my-sessions", async (c) => {
  const header = c.req.header("Authorization");
  if (!header?.startsWith("Bearer ")) return c.json({ success: false, message: "توکن یافت نشد" }, 401);

  const currentToken = header.slice(7);
  const payload = verifyToken(currentToken);
  if (!payload) return c.json({ success: false, message: "توکن نامعتبر یا منقضی شده" }, 401);

  const db = getDb();
  const userId = new ObjectId(payload.sub);

  // 1. Prune expired or idle sessions first
  const { pruneExpiredSessions } = await import("../lib/sessionHelper.js");
  const userSessions = await pruneExpiredSessions(db, userId);

  // 2. Mark current session
  const enrichedSessions = userSessions.map((session: any) => ({
    ...session,
    isCurrent: session.token === currentToken
  }));

  return c.json({ success: true, data: enrichedSessions });
});

// POST /api/auth/revoke-my-session - Allow session initiator to terminate a specific session initiated by themselves
router.post("/revoke-my-session", async (c) => {
  const header = c.req.header("Authorization");
  if (!header?.startsWith("Bearer ")) return c.json({ success: false, message: "توکن یافت نشد" }, 401);

  const currentToken = header.slice(7);
  const payload = verifyToken(currentToken);
  if (!payload) return c.json({ success: false, message: "توکن نامعتبر یا منقضی شده" }, 401);

  const db = getDb();
  const body = await c.req.json().catch(() => ({}));
  const { sessionId, token: targetToken } = body;

  if (!sessionId && !targetToken) {
    return c.json({ success: false, message: "شناسه نشست یا توکن جهت ابطال الزامی است." }, 400);
  }

  let queryFilter: any = {};
  if (targetToken) {
    queryFilter = { token: targetToken };
  } else if (sessionId) {
    try {
      if (typeof sessionId === "string" && ObjectId.isValid(sessionId)) {
        queryFilter = { $or: [{ _id: sessionId }, { _id: new ObjectId(sessionId) }] };
      } else {
        queryFilter = { _id: sessionId };
      }
    } catch (_) {
      queryFilter = { _id: sessionId };
    }
  }

  const session = await db.collection("active_sessions").findOne(queryFilter);

  if (!session) {
    return c.json({ success: false, message: "نشست مورد نظر یافت نشد یا قبلاً خاتمه یافته است." }, 404);
  }

  // Verification: User must be the initiator of the session (matching userId or username)
  const isInitiator = session.userId?.toString() === payload.sub || session.username === payload.username;
  if (!isInitiator && payload.role !== "admin") {
    return c.json({ success: false, message: "شما تنها مجاز به خاتمه دادن به نشست‌های آغازشده توسط خودتان هستید." }, 403);
  }

  if (session.token) {
    await db.collection("revoked_tokens").updateOne(
      { token: session.token },
      { $set: { token: session.token, revokedAt: new Date().toISOString(), reason: "خاتمه نشست توسط کاربر آغازگر" } },
      { upsert: true }
    );
  }
  await db.collection("active_sessions").deleteOne({ _id: session._id });

  await logAuditEvent({
    userId: payload.sub,
    username: payload.username,
    userRole: payload.role || "کارمند",
    action: `ابطال و خاتمه دستی نشست فعال کاربر '${session.username || payload.username}' توسط سیستم`,
    eventType: AFTA_LOG_EVENT_TYPES.AUTH_FINAL_OUTCOME,
    resource: "active_sessions",
    result: "SUCCESS",
    ip: c.req.header("x-forwarded-for") || c.req.header("x-real-ip") || "127.0.0.1",
    userAgent: c.req.header("user-agent") || "",
    details: {
      terminatedSessionId: session._id,
      targetToken: session.token,
      isCurrentSession: session.token === currentToken,
      requestType: "ابطال نشست",
      requestResult: "موفق"
    }
  });

  return c.json({
    success: true,
    message: session.token === currentToken
      ? "نشست جاری شما با موفقیت خاتمه یافت."
      : "نشست منتخب با موفقیت خاتمه یافت.",
    isCurrentTerminated: session.token === currentToken
  });
});

// POST /api/auth/revoke-other-sessions - Allow user to terminate all other remote active sessions started by themselves
router.post("/revoke-other-sessions", async (c) => {
  const header = c.req.header("Authorization");
  if (!header?.startsWith("Bearer ")) return c.json({ success: false, message: "توکن یافت نشد" }, 401);

  const currentToken = header.slice(7);
  const payload = verifyToken(currentToken);
  if (!payload) return c.json({ success: false, message: "توکن نامعتبر یا منقضی شده" }, 401);

  const db = getDb();
  const userId = new ObjectId(payload.sub);

  const otherSessions = await db.collection("active_sessions").find({
    userId,
    token: { $ne: currentToken }
  }).toArray();

  if (otherSessions.length === 0) {
    return c.json({ success: true, message: "هیچ نشست همزمان دیگری برای کاربر یافت نشد." });
  }

  const tokensToRevoke = otherSessions.map((s) => ({
    token: s.token,
    revokedAt: new Date().toISOString(),
    reason: "خاتمه سایر نشست‌ها توسط کاربر آغازگر"
  }));

  await db.collection("revoked_tokens").insertMany(tokensToRevoke);
  const sessionIds = otherSessions.map((s) => s._id);
  await db.collection("active_sessions").deleteMany({ _id: { $in: sessionIds } });

  await logAuditEvent({
    userId: payload.sub,
    username: payload.username,
    userRole: payload.role,
    action: AFTA_LOG_EVENT_TYPES.SESSION_TERMINATED_BY_USER,
    eventType: AFTA_LOG_EVENT_TYPES.SESSION_TERMINATED_BY_USER,
    resource: "active_sessions",
    result: "SUCCESS",
    ip: c.req.header("x-forwarded-for") || "127.0.0.1",
    userAgent: c.req.header("user-agent"),
    details: { count: otherSessions.length }
  });

  return c.json({
    success: true,
    message: `تعداد ${otherSessions.length} نشست فعال دیگر شما با موفقیت خاتمه یافتند.`
  });
});

export default router;
