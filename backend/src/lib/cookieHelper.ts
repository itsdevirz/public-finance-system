import { Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";

// نام کوکی امن با رعایت پیشوند استاندارد W3C برای Host-Only Cookie
export const SECURE_COOKIE_NAME = "__Host-auth_token";
export const FALLBACK_COOKIE_NAME = "auth_token";

export interface CookieOptions {
  httpOnly: boolean;
  secure: boolean;
  sameSite: "Strict" | "Lax" | "None";
  path: string;
  maxAge: number;
  domain?: undefined; // عدم وجود domain برای برقراری ویژگی Host-Only
}

/**
 * پیکربندی سرآیند کوکی امن مطابق با الزامات امنیتی (HttpOnly, Secure, SameSite, Host-Only)
 */
export function setSecureAuthCookie(c: Context, token: string, maxAgeSeconds?: number) {
  // 🌟 مورد ۱۹ (افتا): ویژگی Secure باید همیشه فعال باشد.
  // چون محصول فقط روی HTTPS سرو می‌شود، کوکی احراز هویت در هر حالت Secure علامت می‌خورد.
  // تشخیص HTTPS با در نظر گرفتن سرآیند پراکسی (x-forwarded-proto) انجام می‌شود تا وقتی
  // درخواست از پراکسی فرانت‌اند به بک‌اند می‌رسد هم بستر امن به‌درستی شناسایی شود.
  const forwardedProto = (c.req.header("x-forwarded-proto") || "").split(",")[0].trim().toLowerCase();
  const isHttps =
    c.req.url.startsWith("https://") ||
    forwardedProto === "https" ||
    process.env.NODE_ENV === "production";

  const options: any = {
    path: "/",
    httpOnly: true,
    secure: true, // همیشه Secure
    sameSite: "Strict",
  };
  if (maxAgeSeconds !== undefined) {
    options.maxAge = maxAgeSeconds;
  }

  // ۱. کوکی اصلی Host-Only (با پیشوند __Host-) روی بستر امن
  if (isHttps) {
    setCookie(c, SECURE_COOKIE_NAME, token, options);
  }

  // ۲. کوکی نام‌دار (برای سازگاری مسیرهای خواندن)؛ آن هم همیشه Secure
  setCookie(c, FALLBACK_COOKIE_NAME, token, options);
}

/**
 * دریافت توکن احراز هویت از کوکی یا هدر Authorization
 */
export function getAuthTokenFromCookieOrHeader(c: Context): string | null {
  // اولویت ۱: هدر Authorization
  const authHeader = c.req.header("Authorization");
  if (authHeader && authHeader.startsWith("Bearer ")) {
    return authHeader.slice(7);
  }

  // اولویت ۲: کوکی امن Host-Only
  const secureCookie = getCookie(c, SECURE_COOKIE_NAME);
  if (secureCookie) {
    return secureCookie;
  }

  // اولویت ۳: کوکی پشتیبان
  const fallbackCookie = getCookie(c, FALLBACK_COOKIE_NAME);
  if (fallbackCookie) {
    return fallbackCookie;
  }

  return null;
}

/**
 * پاکسازی و ابطال کوکی امن در هنگام خروج (Logout)
 */
export function clearSecureAuthCookie(c: Context) {
  deleteCookie(c, SECURE_COOKIE_NAME, { path: "/", secure: true });
  deleteCookie(c, FALLBACK_COOKIE_NAME, { path: "/", secure: true });
}
