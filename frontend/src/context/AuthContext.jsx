import { createContext, useContext, useState, useEffect, useRef, useCallback } from "react";
import api, { checkBackendHealth } from "../api";

const AuthContext = createContext(null);

// کلید پرچم «پایان نشست»: اگر نشست به صورت سیستمی (عدم فعالیت یا ابطال توسط مدیر)
// پایان یابد، این پرچم در sessionStorage ثبت می‌شود تا هیچ بارگذاری مجدد یا بررسی
// مجدد /api/auth/me نتواند کاربر را بی‌سروصدا دوباره وارد سامانه کند.
const SESSION_ENDED_KEY = "sessionEnded";

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  // جلوگیری از ورود مجدد کاربر در حین/بعد از خروج اجباری
  const isLoggingOutRef = useRef(false);
  // آخرین زمان تعامل واقعی کاربر (در ref نگه داشته می‌شود تا با هر رندر بازنشانی نشود)
  const lastUserActivityRef = useRef(Date.now());
  // 🌟 تضمین می‌کند منطق «الزام ورود دستی» فقط یک‌بار در شروع به‌کار اجرا شود
  const didInitRef = useRef(false);

  /**
   * پایان دادن امن به نشست.
   * نکته کلیدی: ابتدا درخواست باطل‌سازی نشست سمت سرور «کامل» می‌شود و سپس
   * کاربر به صفحه ورود هدایت می‌شود. در نسخه قبلی این درخواست به صورت
   * «ارسال و فراموش» بود و رفرش صفحه ممکن بود پیش از باطل‌سازی انجام شود؛
   * در نتیجه صفحه ورود دوباره کاربر را وارد سامانه می‌کرد (ایراد گزارش‌شده).
   */
  const terminateSession = useCallback(async ({ message, idleMinutes, configuredTimeoutMinutes, reason = "inactivity", revoke = true }) => {
    if (isLoggingOutRef.current) return;
    isLoggingOutRef.current = true;

    try { sessionStorage.setItem(SESSION_ENDED_KEY, reason); } catch (_) {}

    if (revoke) {
      try {
        // انتظار برای تأیید باطل‌سازی نشست (با سقف زمانی تا در صورت قطعی شبکه قفل نشود)
        await Promise.race([
          api.post("/api/auth/inactivity-logout", { idleMinutes, configuredTimeoutMinutes }),
          new Promise((resolve) => setTimeout(resolve, 5000)),
        ]);
      } catch (_) {
        // ادامه خروج حتی در صورت خطای شبکه
      }
    }

    sessionStorage.removeItem("sessionNotice");
    localStorage.removeItem("sessionNotice");
    setUser(null);

    if (message) alert(message);

    if (window.location.pathname !== "/login") {
      // replace به جای href تا با دکمه بازگشت، کاربر به نشست پایان‌یافته برنگردد
      window.location.replace("/login");
    }
  }, []);

  // پایش مستمر تعامل واقعی کاربر (ماوس، کیبورد، اسکرول، لمس) جهت اعمال آستانه عدم فعالیت
  useEffect(() => {
    let isMounted = true;
    lastUserActivityRef.current = Date.now();

    const handleUserActivity = () => {
      lastUserActivityRef.current = Date.now();
    };

    const activityEvents = ["mousemove", "keydown", "mousedown", "touchstart", "scroll", "wheel"];
    activityEvents.forEach((evt) => window.addEventListener(evt, handleUserActivity, { passive: true }));

    // 🌟 الزام: نام کاربری و رمز عبور تحت هر شرایطی الزامی است.
    // هیچ نشستی به‌صورت خودکار از کوکی هنگام بارگذاری بازیابی نمی‌شود؛ بنابراین در هر بار
    // باز شدن برنامه، صفحهٔ ورود نمایش داده می‌شود و کاربر باید مجدداً احراز هویت کند.
    if (!didInitRef.current) {
      didInitRef.current = true;
      isLoggingOutRef.current = false;
      sessionStorage.removeItem(SESSION_ENDED_KEY);
      sessionStorage.removeItem("isOfflineMode");
      if (isMounted) {
        setUser(null);
        setLoading(false);
      }
    }

    // پایش غیرهمزمان وضعیت سلامت نشست در فواصل زمانی مشخص (۳۰ ثانیه)
    const intervalId = setInterval(() => {
      const currentIsOffline = sessionStorage.getItem("isOfflineMode") === "true";
      if (currentIsOffline || !user) return;

      const now = Date.now();
      const idleMs = now - lastUserActivityRef.current;
      const idleMinutes = idleMs / (60 * 1000);

      // دریافت آستانه عدم فعالیت اختصاصی کاربر (بر حسب دقیقه)
      const currentUserIdleTimeout = (user && typeof user.idleTimeoutMinutes === "number" && user.idleTimeoutMinutes > 0)
        ? user.idleTimeoutMinutes
        : 30;

      // اگر کاربر به میزان آستانه تعیین‌شده دچار عدم فعالیت شده باشد
      if (idleMinutes >= currentUserIdleTimeout) {
        const roundedIdleMin = Math.max(1, Math.round(idleMinutes));
        terminateSession({
          message: `به دلیل ${roundedIdleMin} دقیقه عدم فعالیت به صورت سیستمی نشست شما خاتمه یافت.`,
          idleMinutes: roundedIdleMin,
          configuredTimeoutMinutes: currentUserIdleTimeout,
          reason: "inactivity",
        });
        return;
      }

      // ارسال پایش سلامت نشست فقط با نشان‌دهنده فعالیت تعاملی کاربر
      const wasActiveRecently = (now - lastUserActivityRef.current) < 30000;
      api.get("/api/auth/me", {
        headers: { "X-User-Active": wasActiveRecently ? "true" : "false" }
      })
        .catch((err) => {
          if (err.response?.status === 401) {
            // سرور نشست را باطل کرده است (ابطال توسط مدیر، مسدودی یا انقضای عدم فعالیت)
            const msg = err.response?.data?.message || "نشست شما توسط مدیر سیستم خاتمه یافت.";
            terminateSession({ message: msg, reason: "server", revoke: false });
          }
        });
    }, 30000);

    return () => {
      isMounted = false;
      clearInterval(intervalId);
      activityEvents.forEach((evt) => window.removeEventListener(evt, handleUserActivity));
    };
  }, [user?.id, terminateSession]);

  async function login(username, password, rememberMe = true, evictOtherSessions = false) {
    const res = await api.post("/api/auth/login", { username, password, evictOtherSessions });

    sessionStorage.removeItem("isOfflineMode");
    sessionStorage.removeItem(SESSION_ENDED_KEY);
    // 🌟 الزام افتا (مورد ۲۳): زبانه‌های باز کاربر قبلی پاک می‌شوند تا کاربر جدید
    // هیچ زبانهٔ مدیریتیِ نشست پیشین را در نوار زبانه‌ها نبیند.
    sessionStorage.removeItem("pfs_open_tabs_v2");
    sessionStorage.removeItem("pfs_active_tab_v2");
    isLoggingOutRef.current = false;

    if (rememberMe) {
      localStorage.setItem("rememberedUsername", username);
    } else {
      localStorage.removeItem("rememberedUsername");
    }

    if (res.data.sessionNotice) {
      sessionStorage.setItem("sessionNotice", JSON.stringify(res.data.sessionNotice));
    } else {
      sessionStorage.removeItem("sessionNotice");
    }
    localStorage.removeItem("sessionNotice");

    setUser(res.data.user);
    return res.data.user;
  }

  async function logout() {
    try {
      await api.post("/api/auth/logout");
    } catch {
      // ادامه خروج حتی در صورت خطای شبکه
    } finally {
      sessionStorage.removeItem("sessionNotice");
      localStorage.removeItem("sessionNotice");
      sessionStorage.removeItem(SESSION_ENDED_KEY);
      // 🌟 الزام افتا (مورد ۲۰/۲۳): با خاتمهٔ نشست، زبانه‌های باز نیز پاک می‌شوند.
      sessionStorage.removeItem("pfs_open_tabs_v2");
      sessionStorage.removeItem("pfs_active_tab_v2");
      isLoggingOutRef.current = false;
      setUser(null);
      // 🌟 الزام افتا (مورد ۲۰): پس از خاتمهٔ نشست، کاربر بی‌درنگ به صفحهٔ ورود
      // هدایت می‌شود و با دکمهٔ «بازگشت» مرورگر به نشست پایان‌یافته برنمی‌گردد.
      if (typeof window !== "undefined" && window.location.pathname !== "/login") {
        window.location.replace("/login");
      }
    }
  }

  function updateUser(updatedUserData) {
    setUser((prev) => (prev ? { ...prev, ...updatedUserData } : updatedUserData));
  }

  // 🌟 مورد ۱۸ (کلید دستگاه): اعمال نشست پس از ورود بدون رمز (کلید دستگاه / گواهی)
  // بدون بازیابی خودکار از کوکی؛ فقط کاربرِ بازگشتی از خود اندپوینت ورود اعمال می‌شود.
  function applySession(sessionUser) {
    try {
      sessionStorage.removeItem("isOfflineMode");
      sessionStorage.removeItem(SESSION_ENDED_KEY);
    } catch (_) {}
    isLoggingOutRef.current = false;
    setUser(sessionUser);
  }

  return (
    <AuthContext.Provider value={{ user, loading, login, logout, updateUser, applySession }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    return { user: null, loading: false, login: async () => {}, logout: async () => {}, updateUser: () => {} };
  }
  return context;
}
