import { Db, ObjectId } from "mongodb";
import { DEFAULT_SECURITY_POLICY } from "./securityPolicy.js";
import { logAuditEvent, AFTA_LOG_EVENT_TYPES } from "./auditLogger.js";

/**
 * آستانه عدم فعالیت مؤثر برای یک کاربر را تعیین می‌کند:
 * مقدار اختصاصی کاربر (در صورت تنظیم) و در غیر این صورت سیاست عمومی سیستم.
 * @param db اتصال پایگاه‌داده
 * @param user سند کاربر
 * @param globalIdleTimeout مقدار عمومی (در صورت وجود؛ برای پرهیز از خواندن مجدد)
 */
export async function resolveIdleTimeoutMinutes(
  db: Db,
  user: any,
  globalIdleTimeout?: number
): Promise<number> {
  let global: number;
  if (typeof globalIdleTimeout === "number" && !Number.isNaN(globalIdleTimeout)) {
    global = globalIdleTimeout;
  } else {
    const config = await db.collection("system_settings").findOne({ key: "security_policy" });
    global = config?.value?.sessionPolicy?.idleTimeoutMinutes || 30;
  }
  return (typeof user?.idleTimeoutMinutes === "number" && user.idleTimeoutMinutes > 0)
    ? user.idleTimeoutMinutes
    : global;
}

/**
 * خاتمه دادن به یک نشست غیرفعال: ابطال توکن، حذف نشست فعال و ثبت لاگ افتا.
 * @returns مدت عدم فعالیت گزارش‌شده بر حسب دقیقه
 */
export async function terminateIdleSession(
  db: Db,
  params: {
    token: string;
    user: { _id?: any; username?: string; role?: string; idleTimeoutMinutes?: number | null };
    idleMinutes: number;
    idleTimeoutMin: number;
    ip?: string;
    userAgent?: string;
    eventType?: string;
    aftaClause?: string;
  }
): Promise<number> {
  const { token, user, idleMinutes, idleTimeoutMin, ip, userAgent } = params;
  const reportMin = Math.max(1, Math.round(idleMinutes));

  await db.collection("revoked_tokens").updateOne(
    { token },
    {
      $set: {
        token,
        revokedAt: new Date().toISOString(),
        reason: `خاتمه خودکار نشست غیرفعال کاربر '${user.username}' پس از ${reportMin} دقیقه عدم فعالیت (حد مجاز: ${idleTimeoutMin} دقیقه)`
      }
    },
    { upsert: true }
  );
  await db.collection("active_sessions").deleteOne({ token });

  await logAuditEvent({
    userId: user._id || "system",
    username: user.username || "کاربر",
    userRole: user.role,
    action: `به دلیل ${reportMin} دقیقه عدم فعالیت به صورت سیستمی نشست کاربر '${user.username}' خاتمه یافت`,
    eventType: params.eventType || AFTA_LOG_EVENT_TYPES.INACTIVE_SESSION_TERMINATED_BY_LOCK,
    resource: "active_sessions",
    result: "FAILURE",
    ip: ip || "127.0.0.1",
    userAgent,
    errorCode: 401,
    details: {
      username: user.username,
      idleMinutes: reportMin,
      configuredIdleTimeoutMinutes: idleTimeoutMin,
      idleTimeoutUnit: "دقیقه",
      isUserSpecific: typeof user.idleTimeoutMinutes === "number" && user.idleTimeoutMinutes > 0,
      aftaClause: params.aftaClause || "8-2-3"
    }
  });

  return reportMin;
}

/**
 * Prunes expired or revoked sessions from active_sessions collection.
 * @param db MongoDB database connection instance
 * @param userId Optional userId filter to prune sessions for a specific user
 * @returns Array of remaining valid active sessions
 */
export async function pruneExpiredSessions(db: Db, userId?: ObjectId | string) {
  try {
    const config = await db.collection("system_settings").findOne({ key: "security_policy" });
    const policy = config?.value || DEFAULT_SECURITY_POLICY;
    const idleTimeoutMin = policy.sessionPolicy?.idleTimeoutMinutes || 30;
    const tokenExpiresHours = policy.sessionPolicy?.tokenExpiresInHours || 8;

    const query: any = {};
    if (userId) {
      query.userId = typeof userId === "string" ? new ObjectId(userId) : userId;
    }

    const allSessions = await db.collection("active_sessions").find(query).toArray();
    if (allSessions.length === 0) return [];

    const now = Date.now();
    const expiredIds: ObjectId[] = [];
    const validSessions: any[] = [];

    for (const session of allSessions) {
      // 1. Check if token is in revoked_tokens
      const revoked = await db.collection("revoked_tokens").findOne({ token: session.token });
      if (revoked) {
        expiredIds.push(session._id);
        continue;
      }

      // 🌟 Check for user-specific inactivity timeout
      let effectiveIdleTimeout = idleTimeoutMin;
      if (session.userId) {
        const uId = typeof session.userId === "string" ? new ObjectId(session.userId) : session.userId;
        const userDoc = await db.collection("users").findOne({ _id: uId });
        if (userDoc && typeof userDoc.idleTimeoutMinutes === "number" && userDoc.idleTimeoutMinutes > 0) {
          effectiveIdleTimeout = userDoc.idleTimeoutMinutes;
        }
      }

      // 2. Check idle timeout
      const lastActivityTime = session.lastActivity ? new Date(session.lastActivity).valueOf() : (session.createdAt ? new Date(session.createdAt).valueOf() : now);
      const idleMinutes = (now - lastActivityTime) / (60 * 1000);

      // 3. Check absolute token expiration
      const createdAtTime = session.createdAt ? new Date(session.createdAt).valueOf() : lastActivityTime;
      const ageHours = (now - createdAtTime) / (3600 * 1000);

      const isIdleTimeout = idleMinutes > effectiveIdleTimeout;
      const isAbsoluteExpiration = ageHours > tokenExpiresHours;

      if (isIdleTimeout || isAbsoluteExpiration) {
        expiredIds.push(session._id);
        const logoutReason = isIdleTimeout ? "غیرفعال بودن" : "انقضای سقف زمانی نشست";
        if (session.token) {
          await db.collection("revoked_tokens").updateOne(
            { token: session.token },
            { $set: { token: session.token, revokedAt: new Date().toISOString(), reason: `انقضای خودکار نشست به دلیل ${logoutReason} (آستانه ${effectiveIdleTimeout} دقیقه)` } },
            { upsert: true }
          );
        }

        // 🌟 ثبت‌نشان خروج کاربر غیرفعال (با ذکر علت خروج: غیرفعال بودن) - الزام FTA_SSL.3.1 افتا
        try {
          await logAuditEvent({
            userId: session.userId || "system",
            username: session.username || "کاربر ناشناس",
            userRole: session.userRole || "کاربر",
            action: `خاتمه دادن به نشست غیرفعال کاربر (علت خروج: ${logoutReason} - آستانه عدم فعالیت ${effectiveIdleTimeout} دقیقه - الزام FTA_SSL.3.1 افتا)`,
            eventType: AFTA_LOG_EVENT_TYPES.INACTIVE_USER_LOGOUT,
            resource: "session_management",
            result: "SUCCESS",
            ip: session.ip || "127.0.0.1",
            userAgent: session.userAgent,
            details: {
              sessionId: String(session._id),
              logoutReason,
              idleMinutes: Math.round(idleMinutes),
              configuredIdleTimeoutMinutes: effectiveIdleTimeout,
              aftaRequirement: "FTA_SSL.3.1"
            }
          });
        } catch (_) {}
      } else {
        validSessions.push(session);
      }
    }

    if (expiredIds.length > 0) {
      await db.collection("active_sessions").deleteMany({ _id: { $in: expiredIds } });
    }

    return validSessions;
  } catch (error) {
    console.error("Error in pruneExpiredSessions:", error);
    const query: any = {};
    if (userId) {
      query.userId = typeof userId === "string" ? new ObjectId(userId) : userId;
    }
    return await db.collection("active_sessions").find(query).toArray();
  }
}
