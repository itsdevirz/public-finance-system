import { Hono } from "hono";
import { ObjectId } from "mongodb";
import crypto from "node:crypto";
import { getDb } from "../db/index.js";
import { signToken } from "../lib/auth.js";
import { setSecureAuthCookie } from "../lib/cookieHelper.js";
import { logAuditEvent, AFTA_LOG_EVENT_TYPES } from "../lib/auditLogger.js";
import { parseUserAgent } from "../lib/uaParser.js";
import {
  getVendorPublicKey,
  b64urlDecode,
  parseDeviceCode,
  deviceIdFromCode,
  verifyVendorSignature,
  verifyDeviceSignature,
  activationProofMessage,
  loginSignatureMessage,
} from "../lib/deviceActivation.js";

// 🌟 مورد ۱۸: ورود با «کلید دستگاه» + فعال‌سازی با «کد فعال‌ساز» صادرشده توسط شما.
const router = new Hono();

function clientIp(c: any): string {
  return c.req.header("x-forwarded-for") || c.req.header("x-real-ip") || "127.0.0.1";
}

// POST /api/auth/device/activate — فعال‌سازی دستگاه با کد فعال‌ساز
router.post("/activate", async (c) => {
  const vendorPub = getVendorPublicKey();
  if (!vendorPub) {
    return c.json({ success: false, message: "قابلیت فعال‌سازی دستگاه روی سرور تنظیم نشده است." }, 503 as any);
  }

  const db = getDb();
  const ip = clientIp(c);
  const userAgent = c.req.header("user-agent") || "Unknown";

  let body: any = {};
  try { body = await c.req.json(); } catch { /* ignore */ }
  const activatorCode = typeof body?.activatorCode === "string" ? body.activatorCode.trim() : "";
  const proof = typeof body?.proof === "string" ? body.proof : "";

  const deny = async (status: number, message: string) => {
    await logAuditEvent({
      userId: "anonymous", username: "anonymous", userRole: "ناشناس",
      action: `تلاش ناموفق فعال‌سازی دستگاه: ${message}`,
      eventType: AFTA_LOG_EVENT_TYPES.AUTH_FINAL_OUTCOME,
      resource: "auth/device/activate", result: "FAILURE", ip, userAgent, errorCode: status,
      details: { requestType: "فعال‌سازی دستگاه", requestResult: "ناموفق", reason: message },
    });
    return c.json({ success: false, message }, status as any);
  };

  if (!activatorCode) return deny(400, "کد فعال‌ساز الزامی است.");

  let payload: any;
  try {
    payload = JSON.parse(b64urlDecode(activatorCode).toString("utf8"));
  } catch {
    return deny(400, "ساختار کد فعال‌ساز نامعتبر است.");
  }

  if (!payload || payload.v !== 1 || typeof payload.d !== "string") {
    return deny(400, "نسخهٔ کد فعال‌ساز پشتیبانی نمی‌شود.");
  }
  if (!verifyVendorSignature(payload, vendorPub)) {
    return deny(400, "امضای کد فعال‌ساز نامعتبر است.");
  }
  if (payload.exp && Date.now() > Number(payload.exp)) {
    return deny(400, "کد فعال‌ساز منقضی شده است.");
  }

  const deviceCode = String(payload.d);
  const deviceJwk = parseDeviceCode(deviceCode);
  if (!deviceJwk) return deny(400, "کد دستگاه داخل کد فعال‌ساز نامعتبر است.");

  // اثبات مالکیت کلید خصوصی توسط همین دستگاه (جلوگیری از استفادهٔ کد روی دستگاه دیگر)
  if (!proof || !verifyDeviceSignature(activationProofMessage(activatorCode), proof, deviceJwk)) {
    return deny(400, "اثبات مالکیت کلید دستگاه نامعتبر است؛ کد فعال‌ساز فقط روی همان دستگاه کار می‌کند.");
  }

  const deviceId = deviceIdFromCode(deviceCode);

  // کد فعال‌ساز فقط یک‌بار قابل استفاده است
  const alreadyUsed = await db.collection("device_activations").findOne({ jti: payload.jti });
  if (alreadyUsed) return deny(409, "این کد فعال‌ساز قبلاً استفاده شده است.");

  const user = await db.collection("users").findOne({ username: payload.u });
  if (!user) return deny(404, "کاربری که کد فعال‌ساز برای او صادر شده یافت نشد.");
  if (user.status === "غیرفعال" || user.status === "مسدود") return deny(403, "حساب کاربری غیرفعال یا مسدود است.");

  await db.collection("device_activations").insertOne({
    jti: payload.jti || crypto.randomUUID(),
    deviceId, username: payload.u, usedAt: new Date().toISOString(),
  });

  await db.collection("devices").updateOne(
    { deviceId },
    {
      $set: {
        deviceId,
        publicKey: { kty: deviceJwk.kty, crv: deviceJwk.crv, x: deviceJwk.x, y: deviceJwk.y },
        userId: user._id,
        username: user.username,
        label: payload.label || deviceJwk.label || "",
        status: "active",
        activatedAt: new Date().toISOString(),
        expiresAt: payload.exp ? new Date(Number(payload.exp)).toISOString() : null,
      },
      $setOnInsert: { createdAt: new Date().toISOString() },
    },
    { upsert: true }
  );

  await logAuditEvent({
    userId: user._id, username: user.username, userRole: user.role || "کارمند",
    action: `فعال‌سازی موفق دستگاه با کلید دستگاه برای کاربر '${user.username}'`,
    eventType: AFTA_LOG_EVENT_TYPES.AUTH_FINAL_OUTCOME,
    resource: "auth/device/activate", result: "SUCCESS", ip, userAgent,
    details: { requestType: "فعال‌سازی دستگاه", requestResult: "موفق", deviceId, label: payload.label },
  });

  return c.json({ success: true, message: "دستگاه با موفقیت فعال شد. اکنون می‌توانید با کلید دستگاه وارد شوید.", deviceId });
});

// POST /api/auth/device/challenge — صدور چالش (nonce) برای ورود
router.post("/challenge", async (c) => {
  const db = getDb();
  let body: any = {};
  try { body = await c.req.json(); } catch { /* ignore */ }
  const deviceId = typeof body?.deviceId === "string" ? body.deviceId.trim() : "";

  const device = deviceId ? await db.collection("devices").findOne({ deviceId, status: "active" }) : null;
  const nonce = crypto.randomBytes(24).toString("hex");

  await db.collection("device_challenges").insertOne({
    deviceId: deviceId || "",
    nonce,
    usedAt: null,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 2 * 60 * 1000).toISOString(),
  });

  // برای عدم افشای وجود/عدم وجود دستگاه، همیشه یک nonce برمی‌گردانیم
  return c.json({ success: true, nonce, registered: !!device });
});

// POST /api/auth/device/login — ورود با امضای چالش توسط کلید خصوصی دستگاه
router.post("/login", async (c) => {
  const db = getDb();
  const ip = clientIp(c);
  const userAgent = c.req.header("user-agent") || "Unknown";

  let body: any = {};
  try { body = await c.req.json(); } catch { /* ignore */ }
  const deviceId = String(body?.deviceId || "").trim();
  const nonce = String(body?.nonce || "").trim();
  const signature = String(body?.signature || "");

  if (!deviceId || !nonce || !signature) {
    return c.json({ success: false, message: "اطلاعات ورود ناقص است." }, 400 as any);
  }

  const challenge = await db.collection("device_challenges").findOne({ deviceId, nonce });
  if (!challenge) return c.json({ success: false, message: "چالش نامعتبر است؛ دوباره تلاش کنید." }, 400 as any);
  if (challenge.usedAt) return c.json({ success: false, message: "این چالش قبلاً استفاده شده است." }, 400 as any);
  if (challenge.expiresAt && Date.now() > new Date(challenge.expiresAt).getTime()) {
    return c.json({ success: false, message: "چالش منقضی شده است؛ دوباره تلاش کنید." }, 400 as any);
  }
  await db.collection("device_challenges").updateOne({ _id: challenge._id }, { $set: { usedAt: new Date().toISOString() } });

  const device = await db.collection("devices").findOne({ deviceId, status: "active" });
  if (!device) return c.json({ success: false, message: "این دستگاه فعال نیست." }, 404 as any);
  if (device.expiresAt && Date.now() > new Date(device.expiresAt).getTime()) {
    return c.json({ success: false, message: "فعال‌سازی این دستگاه منقضی شده است." }, 403 as any);
  }

  if (!verifyDeviceSignature(loginSignatureMessage(deviceId, nonce), signature, device.publicKey)) {
    await logAuditEvent({
      userId: device.userId, username: device.username || "unknown", userRole: "نامشخص",
      action: "تلاش ناموفق ورود با کلید دستگاه (امضای نامعتبر)",
      eventType: AFTA_LOG_EVENT_TYPES.AUTH_FINAL_OUTCOME,
      resource: "auth/device/login", result: "FAILURE", ip, userAgent, errorCode: 401,
      details: { requestType: "ورود با کلید دستگاه", requestResult: "ناموفق" },
    });
    return c.json({ success: false, message: "امضای دستگاه نامعتبر است." }, 401 as any);
  }

  const user = await db.collection("users").findOne({ _id: device.userId });
  if (!user) return c.json({ success: false, message: "کاربر دستگاه یافت نشد." }, 404 as any);
  if (user.status === "غیرفعال" || user.status === "مسدود") {
    return c.json({ success: false, message: "حساب کاربری غیرفعال یا مسدود است." }, 403 as any);
  }

  const token = signToken({
    sub: (user._id as ObjectId).toHexString(),
    username: user.username,
    role: user.role || "حسابدار",
  });
  const parsedUa = parseUserAgent(userAgent);

  await db.collection("users").updateOne(
    { _id: user._id },
    { $set: { failedLoginAttempts: 0, lastLogin: new Date().toISOString() }, $unset: { lockoutUntil: "" } }
  );

  await db.collection("active_sessions").insertOne({
    userId: user._id, username: user.username, role: user.role || "حسابدار",
    permissions: user.permissions || {}, token, ip, userAgent,
    osName: parsedUa.osName, osType: parsedUa.osType, browserName: parsedUa.browserName, deviceType: parsedUa.deviceType,
    authMethod: "DEVICE_KEY",
    createdAt: new Date().toISOString(), lastActivity: new Date().toISOString(),
  });

  await db.collection("devices").updateOne({ _id: device._id }, { $set: { lastLoginAt: new Date().toISOString() } });

  await logAuditEvent({
    userId: user._id, username: user.username, userRole: user.role || "کارمند",
    action: `ورود موفقیت‌آمیز با کلید دستگاه برای کاربر '${user.username}'`,
    eventType: AFTA_LOG_EVENT_TYPES.AUTH_FINAL_OUTCOME,
    resource: "auth/device/login", result: "SUCCESS", ip, userAgent,
    details: { requestType: "ورود با کلید دستگاه", requestResult: "موفق", deviceId },
  });

  setSecureAuthCookie(c, token);
  const { password: _pw, ...safeUser } = user as any;
  return c.json({
    success: true,
    message: "ورود با کلید دستگاه موفق",
    user: { ...safeUser, id: (user._id as ObjectId).toHexString() },
  });
});

export default router;
