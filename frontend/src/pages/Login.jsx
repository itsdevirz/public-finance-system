import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { motion, AnimatePresence } from "framer-motion";
import { Landmark, Loader2, Sparkles, ShieldCheck, User, Lock, Eye, EyeOff, LogIn, LogOut, Fingerprint, KeyRound, Headset, PieChart, Layers, Globe, HelpCircle, FileQuestion, Headphones, CheckCircle2, X, Shield, ChevronDown, Copy } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { logFailureOccurrence } from "@/lib/clientAuditLogger";
import { getDeviceCode, getDeviceId, signWithDevice, activationProofMessage, loginSignatureMessage } from "@/lib/deviceKey";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import api, { checkBackendHealth } from "../api";

export default function Login() {
  const { login, user, loading: authLoading, applySession } = useAuth();
  const navigate = useNavigate();

  // Form states
  const [username, setUsername] = useState(() => localStorage.getItem("rememberedUsername") || "");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [error, setError] = useState("");
  const [canEvict, setCanEvict] = useState(false);
  const [loading, setLoading] = useState(false);

  // Setup mode states
  const [isSetupMode, setIsSetupMode] = useState(false);
  const [checkingSetup, setCheckingSetup] = useState(true);

  // Interactive modals & UI states
  const [lang, setLang] = useState("fa");
  const [isLangDropdownOpen, setIsLangDropdownOpen] = useState(false);
  const [activeModal, setActiveModal] = useState(null); // 'cert' | 'device' | 'help' | 'faq' | 'support' | null

  // 🌟 مورد ۱۸ (کلید دستگاه): حالت‌های فعال‌سازی و ورود با کلید دستگاه
  const [deviceCode, setDeviceCode] = useState("");
  const [activatorInput, setActivatorInput] = useState("");
  const [deviceLoading, setDeviceLoading] = useState(false);
  const [deviceError, setDeviceError] = useState("");
  const [deviceSuccess, setDeviceSuccess] = useState("");
  const [deviceCopied, setDeviceCopied] = useState(false);

  // Redirect if logged in
  // اگر نشست به صورت سیستمی (عدم فعالیت یا ابطال توسط مدیر) پایان یافته باشد،
  // کاربر نباید بی‌سروصدا دوباره به سامانه هدایت شود و باید فرم ورود را ببیند.
  useEffect(() => {
    const sessionEnded = sessionStorage.getItem("sessionEnded");
    if (!authLoading && user && !sessionEnded) {
      navigate("/", { replace: true });
    }
  }, [user, authLoading, navigate]);

  // Check admin setup status on load
  useEffect(() => {
    api.get("/api/auth/setup-status")
      .then((res) => {
        if (res?.data && res.data.hasAdmin === false) {
          setIsSetupMode(true);
          setUsername("admin");
        }
      })
      .catch((err) => {
        console.error("Error checking system setup status:", err);
      })
      .finally(() => {
        setCheckingSetup(false);
      });
  }, []);

  // 🌟 مورد ۱۸: نمایش خطای ورود با گواهی دیجیتال (برگشتی از پورت mTLS)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const certError = params.get("certError");
    if (certError) {
      setError(certError);
      params.delete("certError");
      const clean = window.location.pathname + (params.toString() ? `?${params.toString()}` : "");
      window.history.replaceState({}, "", clean);
    }
  }, []);

  // 🌟 مورد ۱۸: آدرس ورود با گواهی دیجیتال (پورت اختصاصی mTLS)
  const certLoginUrl = (() => {
    const explicit = import.meta.env.VITE_CERT_LOGIN_URL;
    if (explicit) return explicit;
    if (typeof window === "undefined") return "";
    const redirect = encodeURIComponent(`${window.location.origin}/`);
    return `https://${window.location.hostname}:8443/api/auth/cert-login?redirect=${redirect}`;
  })();

  async function handleSubmit(e, forceEvict = false) {
    if (e) e.preventDefault();
    setError("");
    setCanEvict(false);
    setLoading(true);
    const targetUsername = isSetupMode ? "admin" : username;
    try {
      if (isSetupMode) {
        await api.post("/api/auth/register", { username: "admin", password, role: "admin" });
        await login("admin", password, rememberMe, forceEvict);
      } else {
        await login(targetUsername, password, rememberMe, forceEvict);
      }
    } catch (err) {
      const isNetworkOrCorsError = err?.message === "Network Error" || !err?.response;
      const fallbackMessage = isNetworkOrCorsError
        ? "خطا در ارتباط با سرور. لطفاً از روشن بودن سرور و اتصال شبکه مطمئن شوید."
        : (isSetupMode
          ? "خطا در تعریف مدیر سیستم. لطفاً مجدداً تلاش کنید."
          : "خطا در ورود به سامانه. لطفاً نام کاربری و رمز عبور را بررسی کنید.");

      const displayedError = err?.response?.data?.message ?? fallbackMessage;
      setError(displayedError);
      if (err?.response?.data?.canEvictSessions || (displayedError && displayedError.includes("نشست فعال"))) {
        setCanEvict(true);
      }
      setLoading(false);

      logFailureOccurrence({
        userMessage: displayedError,
        action: isSetupMode ? "ثبت مدیر اولیه سیستم" : `تلاش ناموفق جهت ورود به سامانه برای کاربر '${targetUsername}'`,
        resource: isSetupMode ? "/api/auth/register" : "/api/auth/login",
        method: "POST",
        errorCode: err?.response?.status || 0,
        errorType: isNetworkOrCorsError ? "NETWORK_ERROR" : "LOGIN_FAILURE",
        rawError: err,
        username: targetUsername || "anonymous"
      });
    }
  }

  // 🌟 مورد ۱۸ (کلید دستگاه): باز کردن پنجرهٔ ورود/فعال‌سازی با کلید دستگاه
  async function openDeviceModal() {
    setActiveModal("device");
    setDeviceError("");
    setDeviceSuccess("");
    setActivatorInput("");
    setDeviceCopied(false);
    try {
      const code = await getDeviceCode();
      setDeviceCode(code);
    } catch (_) {
      setDeviceError("خطا در ساخت کلید دستگاه روی این مرورگر.");
    }
  }

  async function handleCopyDeviceCode() {
    try {
      await navigator.clipboard.writeText(deviceCode);
      setDeviceCopied(true);
      setTimeout(() => setDeviceCopied(false), 1500);
    } catch (_) {
      setDeviceError("کپی خودکار ممکن نشد؛ کد را دستی انتخاب و کپی کنید.");
    }
  }

  async function handleActivateDevice() {
    setDeviceError("");
    setDeviceSuccess("");
    const code = activatorInput.trim();
    if (!code) {
      setDeviceError("کد فعال‌ساز را وارد کنید.");
      return;
    }
    setDeviceLoading(true);
    try {
      const proof = await signWithDevice(activationProofMessage(code));
      const res = await api.post("/api/auth/device/activate", { activatorCode: code, proof });
      setDeviceSuccess(res.data?.message || "دستگاه با موفقیت فعال شد.");
    } catch (e) {
      setDeviceError(e?.response?.data?.message || "فعال‌سازی ناموفق بود.");
    } finally {
      setDeviceLoading(false);
    }
  }

  async function handleDeviceLogin() {
    setDeviceError("");
    setDeviceSuccess("");
    setDeviceLoading(true);
    try {
      const deviceId = await getDeviceId();
      const ch = await api.post("/api/auth/device/challenge", { deviceId });
      const nonce = ch.data?.nonce;
      if (!nonce) throw new Error("no-nonce");
      const signature = await signWithDevice(loginSignatureMessage(deviceId, nonce));
      const res = await api.post("/api/auth/device/login", { deviceId, nonce, signature });
      if (applySession && res.data?.user) applySession(res.data.user);
      navigate("/", { replace: true });
    } catch (e) {
      setDeviceError(e?.response?.data?.message || "ورود ناموفق بود. اگر دستگاه فعال نیست، ابتدا آن را فعال کنید.");
    } finally {
      setDeviceLoading(false);
    }
  }

  if (checkingSetup || authLoading) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-slate-900 text-white p-4">
        <div className="relative flex h-20 w-20 items-center justify-center rounded-3xl bg-emerald-500/10 text-emerald-400 shadow-2xl border border-emerald-500/20 backdrop-blur-md">
          <Landmark className="h-10 w-10 animate-pulse text-emerald-400" />
        </div>
        <div className="flex items-center gap-3 text-sm font-bold text-slate-300 bg-slate-800/80 px-5 py-2.5 rounded-full border border-slate-700/60 shadow-lg">
          <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
          <span>در حال بررسی ایمن وضعیت سامانه...</span>
        </div>
      </div>
    );
  }

  return (
    <div className="relative min-h-screen w-full flex flex-col justify-between bg-[#f2f5f7] text-slate-800 font-sans selection:bg-emerald-500/20 selection:text-emerald-800 overflow-x-hidden">
      
      {/* Background Decor - Subtle Ambient Light Glows */}
      <div className="pointer-events-none fixed inset-0 z-0 overflow-hidden">
        <div className="absolute -top-[20%] -left-[10%] w-[50%] h-[50%] rounded-full bg-emerald-500/10 blur-[130px]" />
        <div className="absolute -bottom-[20%] -right-[10%] w-[50%] h-[50%] rounded-full bg-teal-600/10 blur-[150px]" />
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-full h-full bg-[radial-gradient(#094843_0.5px,transparent_0.5px)] [background-size:24px_24px] opacity-[0.03]" />
      </div>

      {/* Top Navbar / Language Switcher */}
      <header className="relative z-20 w-full max-w-7xl mx-auto px-6 py-4 flex items-center justify-between">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-500 bg-white/70 backdrop-blur-sm px-3.5 py-1.5 rounded-full border border-slate-200 shadow-sm">
          <Shield className="w-3.5 h-3.5 text-emerald-600" />
          <span>ارتباط امن 256 بیت SSL</span>
        </div>

        {/* Language selector dropdown */}
        <div className="relative">
          <button
            onClick={() => setIsLangDropdownOpen(!isLangDropdownOpen)}
            className="flex items-center gap-2 text-xs font-bold text-slate-700 bg-white hover:bg-slate-50 px-4 py-2 rounded-xl border border-slate-200 shadow-sm transition-all duration-200"
          >
            <Globe className="w-4 h-4 text-emerald-600" />
            <span>{lang === "fa" ? "فارسی" : "English"}</span>
            <ChevronDown className={`w-3.5 h-3.5 text-slate-400 transition-transform duration-200 ${isLangDropdownOpen ? "rotate-180" : ""}`} />
          </button>

          <AnimatePresence>
            {isLangDropdownOpen && (
              <motion.div
                initial={{ opacity: 0, y: 8, scale: 0.95 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 8, scale: 0.95 }}
                className="absolute left-0 mt-2 w-36 bg-white rounded-xl shadow-xl border border-slate-100 py-1.5 z-50 overflow-hidden"
              >
                <button
                  onClick={() => { setLang("fa"); setIsLangDropdownOpen(false); }}
                  className={`w-full flex items-center justify-between px-3.5 py-2 text-xs font-semibold ${lang === "fa" ? "text-emerald-700 bg-emerald-50/80 font-bold" : "text-slate-600 hover:bg-slate-50"}`}
                >
                  <span>فارسی (FA)</span>
                  {lang === "fa" && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />}
                </button>
                <button
                  onClick={() => { setLang("en"); setIsLangDropdownOpen(false); }}
                  className={`w-full flex items-center justify-between px-3.5 py-2 text-xs font-semibold ${lang === "en" ? "text-emerald-700 bg-emerald-50/80 font-bold" : "text-slate-600 hover:bg-slate-50"}`}
                >
                  <span>English (EN)</span>
                  {lang === "en" && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />}
                </button>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </header>

      {/* Main Login Split Box Container */}
      <main className="relative z-10 flex-1 flex items-center justify-center p-4 sm:p-6 lg:p-8">
        <motion.div
          initial={{ opacity: 0, y: 35, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
          className="w-full max-w-[1140px] bg-white rounded-[32px] shadow-[0_25px_70px_-15px_rgba(0,0,0,0.12)] border border-slate-200/80 overflow-hidden grid grid-cols-1 lg:grid-cols-12 min-h-[620px]"
        >

          {/* LEFT SIDE PANEL - Deep Emerald Banner with 3D Illustration & Features */}
          <div className="lg:col-span-5 bg-gradient-to-b from-[#063b36] via-[#094843] to-[#042d29] text-white p-7 sm:p-9 lg:p-10 flex flex-col justify-between relative overflow-hidden">
            
            {/* Background Glows & Linework */}
            <div className="absolute top-0 right-0 w-96 h-96 bg-emerald-400/10 rounded-full blur-3xl pointer-events-none" />
            <div className="absolute bottom-0 left-0 w-96 h-96 bg-teal-500/10 rounded-full blur-3xl pointer-events-none" />

            {/* Top Brand Header */}
            <div className="relative z-10 space-y-4">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-white/10 backdrop-blur-md border border-white/20 flex items-center justify-center shadow-lg group hover:scale-105 transition-transform duration-300">
                  <Landmark className="w-6 h-6 text-amber-300" />
                </div>
                <div>
                  <h1 className="text-lg sm:text-xl font-black text-white tracking-tight leading-tight">
                    سامانه جامع حسابداری
                  </h1>
                  <p className="text-xs font-semibold text-emerald-200/90 tracking-wide">
                    بخش عمومی
                  </p>
                </div>
              </div>
            </div>

            {/* Center High-Res 3D Hero Illustration */}
            <div className="relative z-10 my-6 sm:my-8 flex items-center justify-center">
              <motion.div
                animate={{ y: [0, -8, 0] }}
                transition={{ duration: 6, repeat: Infinity, ease: "easeInOut" }}
                className="relative w-full max-w-[340px] aspect-4/3 rounded-2xl overflow-hidden shadow-2xl border border-white/15 bg-white/5 backdrop-blur-sm group"
              >
                <img
                  src="/login_hero.png"
                  alt="داشبورد مالی و حسابداری بخش عمومی"
                  className="w-full h-full object-cover rounded-2xl transition-transform duration-700 group-hover:scale-105"
                  onError={(e) => {
                    // Fallback visually if image loading encounters local issue
                    e.currentTarget.style.display = 'none';
                  }}
                />
                <div className="absolute inset-0 bg-gradient-to-t from-[#042d29]/80 via-transparent to-transparent opacity-60" />
                
                {/* Floating Glass Badges on Illustration */}
                <div className="absolute bottom-3 right-3 bg-white/15 backdrop-blur-md border border-white/20 px-3 py-1.5 rounded-xl text-[11px] font-bold text-white flex items-center gap-1.5 shadow-lg">
                  <span className="w-2 h-2 rounded-full bg-amber-400 animate-ping" />
                  <span>سامانه هوشمند مالی و سناما</span>
                </div>
              </motion.div>
            </div>

            {/* Bottom 4 Feature Cards */}
            <div className="relative z-10 grid grid-cols-2 gap-3 pt-2">
              <div className="bg-white/10 backdrop-blur-md rounded-2xl p-3 border border-white/15 hover:bg-white/15 transition-colors duration-200">
                <div className="w-8 h-8 rounded-xl bg-amber-400/20 text-amber-300 flex items-center justify-center mb-2">
                  <Headset className="w-4 h-4" />
                </div>
                <h4 className="text-xs font-bold text-white mb-0.5">پشتیبانی حرفه‌ای</h4>
                <p className="text-[10px] text-emerald-100/70 font-medium leading-relaxed">پاسخگویی سریع و مستمر</p>
              </div>

              <div className="bg-white/10 backdrop-blur-md rounded-2xl p-3 border border-white/15 hover:bg-white/15 transition-colors duration-200">
                <div className="w-8 h-8 rounded-xl bg-emerald-400/20 text-emerald-300 flex items-center justify-center mb-2">
                  <PieChart className="w-4 h-4" />
                </div>
                <h4 className="text-xs font-bold text-white mb-0.5">گزارش‌دهی دقیق</h4>
                <p className="text-[10px] text-emerald-100/70 font-medium leading-relaxed">گزارش‌های تحلیلی و مدیریتی</p>
              </div>

              <div className="bg-white/10 backdrop-blur-md rounded-2xl p-3 border border-white/15 hover:bg-white/15 transition-colors duration-200">
                <div className="w-8 h-8 rounded-xl bg-blue-400/20 text-blue-300 flex items-center justify-center mb-2">
                  <Layers className="w-4 h-4" />
                </div>
                <h4 className="text-xs font-bold text-white mb-0.5">یکپارچه و جامع</h4>
                <p className="text-[10px] text-emerald-100/70 font-medium leading-relaxed">تمام فرآیندها در یک سیستم</p>
              </div>

              <div className="bg-white/10 backdrop-blur-md rounded-2xl p-3 border border-white/15 hover:bg-white/15 transition-colors duration-200">
                <div className="w-8 h-8 rounded-xl bg-teal-400/20 text-teal-300 flex items-center justify-center mb-2">
                  <ShieldCheck className="w-4 h-4" />
                </div>
                <h4 className="text-xs font-bold text-white mb-0.5">امن و قابل اعتماد</h4>
                <p className="text-[10px] text-emerald-100/70 font-medium leading-relaxed">استناد به استانداردهای روز</p>
              </div>
            </div>
          </div>

          {/* RIGHT SIDE PANEL - White Elegant Form Column */}
          <div className="lg:col-span-7 bg-white p-7 sm:p-10 lg:p-12 flex flex-col justify-between">
            <div className="w-full max-w-md mx-auto space-y-6">
              
              {/* Form Emblem Logo & Header */}
              <div className="text-center space-y-3">
                <motion.div
                  initial={{ scale: 0.8 }}
                  animate={{ scale: 1 }}
                  className="mx-auto w-16 h-16 rounded-3xl bg-gradient-to-tr from-[#063b36] to-[#0a5c54] text-amber-300 p-0.5 shadow-xl flex items-center justify-center ring-4 ring-emerald-500/10"
                >
                  <div className="w-full h-full bg-[#063b36] rounded-[22px] flex items-center justify-center">
                    <Landmark className="w-8 h-8 text-amber-400" />
                  </div>
                </motion.div>

                <div>
                  <h2 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">
                    سامانه جامع حسابداری بخش عمومی
                  </h2>
                  <p className="text-xs sm:text-sm font-semibold text-slate-500 mt-1">
                    راهکار جامع مدیریت مالی و حسابداری در بخش عمومی
                  </p>
                </div>

                {/* Initial Setup Mode Alert Banner */}
                {isSetupMode && (
                  <motion.div
                    initial={{ opacity: 0, y: -10 }}
                    animate={{ opacity: 1, y: 0 }}
                    className="p-4 rounded-2xl bg-amber-50 border border-amber-300 text-amber-900 text-xs font-bold flex items-start gap-3 text-right shadow-sm"
                  >
                    <Sparkles className="w-5 h-5 text-amber-600 shrink-0 mt-0.5 animate-pulse" />
                    <div>
                      <p className="font-extrabold text-amber-950 text-sm">پیکربندی اولیه سیستم (تعریف مدیر ارشد)</p>
                      <p className="text-xs font-medium text-amber-800 mt-1 leading-relaxed">
                        چون هیچ کاربری در سامانه تعریف نشده است، ابتدا باید حساب مدیر ارشد سیستم (<code className="font-mono bg-amber-200/80 px-1.5 py-0.5 rounded text-amber-950 font-bold">admin</code>) ایجاد شود. لطفاً رمز عبور دلخواه برای حساب مدیر را تعیین کنید.
                      </p>
                    </div>
                  </motion.div>
                )}

                {/* Error Banner */}
                {error && (
                  <motion.div
                    initial={{ opacity: 0, y: -10 }}
                    animate={{ opacity: 1, y: 0 }}
                    className="p-3.5 rounded-2xl bg-red-50 border border-red-200 text-red-700 text-xs font-bold flex flex-col gap-2.5 text-right shadow-sm"
                  >
                    <div className="flex items-center gap-2">
                      <X className="w-4 h-4 text-red-500 shrink-0" />
                      <span>{error}</span>
                    </div>

                    {canEvict && (
                      <button
                        type="button"
                        onClick={(e) => handleSubmit(e, true)}
                        className="mt-1 w-full py-2.5 px-3 rounded-xl bg-red-600 hover:bg-red-700 active:bg-red-800 text-white font-extrabold text-xs transition-all shadow-md flex items-center justify-center gap-2 cursor-pointer"
                      >
                        <LogOut className="w-4 h-4" />
                        <span>خروج از تمامی نشست‌های قبلی و ورود به سامانه</span>
                      </button>
                    )}
                  </motion.div>
                )}
              </div>

              {/* Login Form */}
              <form onSubmit={handleSubmit} className="space-y-4">
                
                {/* Username Input Field */}
                <div className="space-y-1.5 text-right">
                  <Label htmlFor="username" className="text-xs font-bold text-slate-700 flex items-center justify-between">
                    <span>{isSetupMode ? "نام کاربری مدیر ارشد سیستم" : "نام کاربری"}</span>
                    {isSetupMode && (
                      <span className="text-[11px] text-amber-800 bg-amber-100 px-2 py-0.5 rounded-md font-bold">غیرقابل تغییر (admin)</span>
                    )}
                  </Label>
                  <div className="relative">
                    <div className="absolute inset-y-0 right-0 pr-3.5 flex items-center pointer-events-none text-slate-400">
                      <User className="w-4 h-4 text-slate-400" />
                    </div>
                    <Input
                      id="username"
                      type="text"
                      value={isSetupMode ? "admin" : username}
                      onChange={(e) => !isSetupMode && setUsername(e.target.value)}
                      placeholder="نام کاربری خود را وارد کنید"
                      required
                      readOnly={isSetupMode}
                      disabled={loading}
                      className={`h-12 pr-10 pl-4 rounded-xl border-slate-200 text-slate-800 placeholder:text-slate-400 text-sm font-medium focus:bg-white focus:border-[#094843] focus:ring-2 focus:ring-[#094843]/15 transition-all shadow-sm ${
                        isSetupMode ? "bg-slate-100/90 text-slate-600 font-bold select-none cursor-not-allowed" : "bg-slate-50/50"
                      }`}
                    />
                  </div>
                </div>

                {/* Password Input Field */}
                <div className="space-y-1.5 text-right">
                  <Label htmlFor="password" className="text-xs font-bold text-slate-700">
                    {isSetupMode ? "رمز عبور مدیر" : "رمز عبور"}
                  </Label>
                  <div className="relative">
                    <div className="absolute inset-y-0 right-0 pr-3.5 flex items-center pointer-events-none text-slate-400">
                      <Lock className="w-4 h-4 text-slate-400" />
                    </div>
                    <Input
                      id="password"
                      type={showPassword ? "text" : "password"}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="رمز عبور خود را وارد کنید"
                      required
                      disabled={loading}
                      dir="ltr"
                      className="h-12 pr-10 pl-10 rounded-xl border-slate-200 bg-slate-50/50 text-slate-800 placeholder:text-slate-400 text-sm font-medium focus:bg-white focus:border-[#094843] focus:ring-2 focus:ring-[#094843]/15 transition-all shadow-sm text-left font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute inset-y-0 left-0 pl-3.5 flex items-center text-slate-400 hover:text-slate-600 transition-colors"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                {/* Remember Me Row */}
                <div className="flex items-center justify-between pt-1 text-xs">
                  <label className="flex items-center gap-2 cursor-pointer select-none font-semibold text-slate-600">
                    <input
                      type="checkbox"
                      checked={rememberMe}
                      onChange={(e) => setRememberMe(e.target.checked)}
                      className="w-4 h-4 rounded border-slate-300 text-[#094843] focus:ring-[#094843] accent-[#094843] cursor-pointer"
                    />
                    <span>مرا به خاطر بسپار</span>
                  </label>
                </div>

                {/* Primary Action Button */}
                <div className="pt-2">
                  <Button
                    type="submit"
                    disabled={loading}
                    className="w-full h-12 rounded-xl bg-gradient-to-r from-[#063b36] to-[#094843] hover:from-[#042d29] hover:to-[#063b36] text-white font-bold text-sm sm:text-base shadow-lg shadow-emerald-950/20 hover:shadow-xl transition-all duration-200 flex items-center justify-center gap-2 group"
                  >
                    {loading ? (
                      <>
                        <Loader2 className="w-5 h-5 animate-spin text-amber-300" />
                        <span>{isSetupMode ? "در حال ایجاد حساب..." : "در حال احراز هویت..."}</span>
                      </>
                    ) : (
                      <>
                        <span>{isSetupMode ? "ایجاد حساب مدیر و ورود" : "ورود به سامانه"}</span>
                        <LogIn className="w-5 h-5 text-amber-300 group-hover:-translate-x-1 transition-transform duration-200" />
                      </>
                    )}
                  </Button>
                </div>
              </form>

              {/* 🌟 مورد ۱۸: ورود با گواهی دیجیتال (mTLS) — گواهی کلاینت روی پورت اختصاصی */}
              <div className="relative flex items-center justify-center my-4">
                <div className="border-t border-slate-200 w-full" />
                <span className="bg-white px-3 text-xs font-bold text-slate-400 absolute">یا</span>
              </div>

              <button
                type="button"
                onClick={() => { window.location.href = certLoginUrl; }}
                className="w-full h-12 rounded-xl border border-slate-200 hover:border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-bold text-xs sm:text-sm shadow-sm transition-all duration-200 flex items-center justify-center gap-2.5 group"
              >
                <Fingerprint className="w-5 h-5 text-[#094843] group-hover:scale-110 transition-transform duration-200" />
                <span>ورود با گواهی دیجیتال (توکن)</span>
              </button>

              {/* 🌟 مورد ۱۸: ورود/فعال‌سازی با «کلید دستگاه» */}
              <button
                type="button"
                onClick={openDeviceModal}
                className="w-full h-12 mt-2 rounded-xl border border-slate-200 hover:border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-bold text-xs sm:text-sm shadow-sm transition-all duration-200 flex items-center justify-center gap-2.5 group"
              >
                <KeyRound className="w-5 h-5 text-[#094843] group-hover:scale-110 transition-transform duration-200" />
                <span>ورود با کلید دستگاه</span>
              </button>

            </div>

            {/* Bottom Footer Info inside panel */}
            <div className="mt-8 pt-4 border-t border-slate-100 flex flex-col sm:flex-row items-center justify-between gap-3 text-[11px] font-semibold text-slate-400">
              <div className="flex items-center gap-4">
                <button
                  onClick={() => setActiveModal("help")}
                  className="hover:text-slate-700 flex items-center gap-1 transition-colors"
                >
                  <HelpCircle className="w-3.5 h-3.5 text-slate-400" />
                  <span>راهنما</span>
                </button>
                <button
                  onClick={() => setActiveModal("faq")}
                  className="hover:text-slate-700 flex items-center gap-1 transition-colors"
                >
                  <FileQuestion className="w-3.5 h-3.5 text-slate-400" />
                  <span>سوالات متداول</span>
                </button>
                <button
                  onClick={() => setActiveModal("support")}
                  className="hover:text-slate-700 flex items-center gap-1 transition-colors"
                >
                  <Headphones className="w-3.5 h-3.5 text-slate-400" />
                  <span>پشتیبانی</span>
                </button>
              </div>

              <div>
                <span>نسخه 1.0.0</span>
              </div>
            </div>

          </div>

        </motion.div>
      </main>

      {/* Global Page Footer */}
      <footer className="relative z-10 w-full max-w-7xl mx-auto px-6 py-3 text-center text-[11px] font-medium text-slate-400">
        <p>© تمامی حقوق برای سامانه جامع حسابداری بخش عمومی محفوظ است.</p>
      </footer>

      {/* INTERACTIVE MODALS */}
      <AnimatePresence>
        {/* 🌟 مورد ۱۸: مودال ورود/فعال‌سازی با کلید دستگاه */}
        {activeModal === "device" && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4"
          >
            <motion.div
              initial={{ scale: 0.95, y: 20 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.95, y: 20 }}
              className="bg-white rounded-3xl p-6 sm:p-8 max-w-lg w-full shadow-2xl border border-slate-100 text-right space-y-4 max-h-[90vh] overflow-y-auto"
            >
              <div className="flex items-center justify-between border-b border-slate-100 pb-4">
                <div className="flex items-center gap-2.5">
                  <div className="w-10 h-10 rounded-2xl bg-emerald-50 text-emerald-700 flex items-center justify-center">
                    <KeyRound className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-base font-bold text-slate-800">ورود با کلید دستگاه</h3>
                    <p className="text-xs text-slate-400">فعال‌سازی یک‌بارهٔ همین دستگاه، سپس ورود بدون رمز</p>
                  </div>
                </div>
                <button
                  onClick={() => setActiveModal(null)}
                  className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-500 flex items-center justify-center transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="space-y-2">
                <p className="text-xs font-bold text-slate-700">۱) این «کد دستگاه» را برای پشتیبانی بفرستید تا «کد فعال‌ساز» بگیرید:</p>
                <textarea
                  readOnly
                  value={deviceCode}
                  dir="ltr"
                  rows={3}
                  className="w-full text-[11px] font-mono rounded-xl border border-slate-200 p-2 bg-slate-50 break-all resize-none"
                />
                <button
                  type="button"
                  onClick={handleCopyDeviceCode}
                  className="text-[11px] font-bold text-[#094843] flex items-center gap-1 hover:opacity-80"
                >
                  <Copy className="w-3.5 h-3.5" /> {deviceCopied ? "کپی شد" : "کپی کد دستگاه"}
                </button>
              </div>

              <div className="space-y-2">
                <p className="text-xs font-bold text-slate-700">۲) «کد فعال‌ساز» دریافتی را اینجا وارد کنید:</p>
                <Input
                  value={activatorInput}
                  onChange={(e) => setActivatorInput(e.target.value)}
                  dir="ltr"
                  placeholder="کد فعال‌ساز"
                  className="h-10 text-xs font-mono rounded-xl border-slate-200"
                />
                <Button
                  type="button"
                  onClick={handleActivateDevice}
                  disabled={deviceLoading}
                  className="h-10 rounded-xl bg-[#094843] hover:bg-[#063b36] text-white font-bold text-xs w-full"
                >
                  {deviceLoading ? <Loader2 className="w-4 h-4 animate-spin mx-auto" /> : "فعال‌سازی دستگاه"}
                </Button>
              </div>

              {deviceError && (
                <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs font-semibold text-destructive leading-relaxed">{deviceError}</div>
              )}
              {deviceSuccess && (
                <div className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700">✓ {deviceSuccess}</div>
              )}

              <div className="pt-2 border-t border-slate-100 space-y-2">
                <p className="text-xs font-bold text-slate-700">۳) پس از فعال‌سازی، با کلید همین دستگاه وارد شوید:</p>
                <Button
                  type="button"
                  onClick={handleDeviceLogin}
                  disabled={deviceLoading}
                  className="w-full h-11 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-bold text-xs"
                >
                  {deviceLoading ? <Loader2 className="w-4 h-4 animate-spin mx-auto" /> : "ورود با کلید دستگاه"}
                </Button>
              </div>
            </motion.div>
          </motion.div>
        )}

        {/* Help & Info Modal */}
        {(activeModal === "help" || activeModal === "faq" || activeModal === "support") && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4"
          >
            <motion.div
              initial={{ scale: 0.95, y: 20 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.95, y: 20 }}
              className="bg-white rounded-3xl p-6 sm:p-8 max-w-lg w-full shadow-2xl border border-slate-100 text-right space-y-5"
            >
              <div className="flex items-center justify-between border-b border-slate-100 pb-4">
                <div className="flex items-center gap-2.5">
                  <div className="w-10 h-10 rounded-2xl bg-emerald-50 text-emerald-700 flex items-center justify-center">
                    {activeModal === "help" && <HelpCircle className="w-5 h-5" />}
                    {activeModal === "faq" && <FileQuestion className="w-5 h-5" />}
                    {activeModal === "support" && <Headphones className="w-5 h-5" />}
                  </div>
                  <div>
                    <h3 className="text-base font-bold text-slate-800">
                      {activeModal === "help" && "راهنمای استفاده از سامانه"}
                      {activeModal === "faq" && "سوالات متداول ورود به سامانه"}
                      {activeModal === "support" && "پشتیبانی فنی و ارتباط با کارشناسان"}
                    </h3>
                    <p className="text-xs text-slate-400">سامانه جامع حسابداری بخش عمومی</p>
                  </div>
                </div>
                <button
                  onClick={() => setActiveModal(null)}
                  className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-500 flex items-center justify-center transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="space-y-3 text-xs text-slate-600 leading-relaxed max-h-72 overflow-y-auto pr-1">
                {activeModal === "help" && (
                  <>
                    <p className="font-semibold text-slate-800">راهنمای ورود به سیستم:</p>
                    <ul className="list-disc list-inside space-y-1.5 text-slate-600">
                      <li>جهت ورود، نام کاربری و رمز عبور تخصیص داده شده توسط راهبر سیستم را وارد کنید.</li>
                      <li>جهت امنیت بیشتر، حتماً پس از اتمام کار از حساب کاربری خود خارج (Logout) شوید.</li>
                    </ul>
                  </>
                )}

                {activeModal === "faq" && (
                  <div className="space-y-3">
                    <div className="bg-slate-50 p-3 rounded-xl border border-slate-200">
                      <p className="font-bold text-slate-800 mb-1">رمز عبور خود را فراموش کرده‌ام، چه کنم؟</p>
                      <p className="text-slate-600">لطفاً مستقیماً با راهبر یا مدیر ارشد سیستم جهت بازنشانی رمز عبور خود تماس بگیرید.</p>
                    </div>
                    <div className="bg-slate-50 p-3 rounded-xl border border-slate-200">
                      <p className="font-bold text-slate-800 mb-1">خطای عدم تطابق نام کاربری نمایش داده می‌شود؟</p>
                      <p className="text-slate-600">لطفاً از خاموش بودن Caps Lock و درست بودن زبان کیبورد (انگلیسی) اطمینان حاصل فرمایید.</p>
                    </div>
                  </div>
                )}

                {activeModal === "support" && (
                  <div className="space-y-3">
                    <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-950 font-medium">
                      <p className="font-bold text-emerald-900 mb-1">مرکز پشتیبانی فنی و پاسخگویی 24/7:</p>
                      <p className="text-xs">تلفن پشتیبانی: ۰۲۱-۸۸۸۸۰۰۰۰</p>
                      <p className="text-xs mt-1">پست الکترونیک: support@publicfinance.gov.ir</p>
                    </div>
                  </div>
                )}
              </div>

              <div className="pt-2 text-left">
                <Button
                  onClick={() => setActiveModal(null)}
                  className="h-10 px-6 rounded-xl bg-[#094843] hover:bg-[#063b36] text-white text-xs font-bold"
                >
                  بستن
                </Button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

    </div>
  );
}
