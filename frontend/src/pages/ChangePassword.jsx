import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { KeyRound, Eye, EyeOff, ShieldCheck } from "lucide-react";
import api from "@/api";
import { useAuth } from "@/context/AuthContext";
import { PageShell, PageHeader } from "@/components/layout/PageShell";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

// 🌟 الزام افتا (مورد ۱۷): بخش تغییر رمز عبور توسط خودِ کاربر
export default function ChangePassword() {
  const { user, updateUser } = useAuth();
  const navigate = useNavigate();

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPasswords, setShowPasswords] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [loading, setLoading] = useState(false);

  const forced = !!user?.mustChangePassword;

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    setSuccess("");

    if (!currentPassword) { setError("لطفاً رمز عبور فعلی را وارد کنید."); return; }
    if (!newPassword) { setError("لطفاً رمز عبور جدید را وارد کنید."); return; }
    if (newPassword !== confirmPassword) { setError("رمز عبور جدید با تکرار آن یکسان نیست."); return; }
    if (newPassword === currentPassword) { setError("رمز عبور جدید باید با رمز عبور فعلی متفاوت باشد."); return; }

    setLoading(true);
    try {
      const res = await api.post("/api/auth/change-password", { currentPassword, newPassword });
      setSuccess(res.data?.message || "رمز عبور با موفقیت تغییر یافت.");
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      // برداشتن الزام تغییر رمز در نشست جاری
      if (updateUser) updateUser({ mustChangePassword: false });
      setTimeout(() => navigate("/"), 1200);
    } catch (err) {
      setError(err.response?.data?.message || "خطا در تغییر رمز عبور.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <PageShell>
      <PageHeader
        title="تغییر رمز عبور"
        description="تغییر رمز عبور حساب کاربری توسط خود کاربر"
      />

      <Card className="max-w-xl animate-in fade-in zoom-in-95 duration-300">
        <CardContent className="pt-6">
          {forced && (
            <div className="mb-4 flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 text-amber-800 text-xs font-semibold p-3 leading-relaxed">
              <ShieldCheck className="h-4 w-4 mt-0.5 shrink-0" />
              <span>برای ادامهٔ استفاده از سامانه، باید در اولین ورود رمز عبور خود را تغییر دهید.</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4" dir="rtl">
            <div>
              <Label className="text-xs font-semibold">رمز عبور فعلی <span className="text-rose-600 font-bold">*</span></Label>
              <Input
                type={showPasswords ? "text" : "password"}
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="h-9 text-sm mt-1"
                placeholder="رمز عبور فعلی"
                autoComplete="current-password"
              />
            </div>

            <div>
              <Label className="text-xs font-semibold">رمز عبور جدید <span className="text-rose-600 font-bold">*</span></Label>
              <Input
                type={showPasswords ? "text" : "password"}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="h-9 text-sm mt-1"
                placeholder="رمز عبور جدید"
                autoComplete="new-password"
              />
            </div>

            <div>
              <Label className="text-xs font-semibold">تکرار رمز عبور جدید <span className="text-rose-600 font-bold">*</span></Label>
              <Input
                type={showPasswords ? "text" : "password"}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="h-9 text-sm mt-1"
                placeholder="تکرار رمز عبور جدید"
                autoComplete="new-password"
              />
            </div>

            <button
              type="button"
              onClick={() => setShowPasswords((s) => !s)}
              className="flex items-center gap-1.5 text-[11px] font-semibold text-muted-foreground hover:text-foreground"
            >
              {showPasswords ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              {showPasswords ? "پنهان‌کردن رمزها" : "نمایش رمزها"}
            </button>

            {error && (
              <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs font-semibold text-destructive">
                {error}
              </div>
            )}
            {success && (
              <div className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700">
                ✓ {success}
              </div>
            )}

            <div className="flex items-center gap-2 pt-1">
              <Button
                type="submit"
                disabled={loading || !currentPassword || !newPassword || !confirmPassword}
                className="bg-blue-600 hover:bg-blue-700 text-white gap-1"
              >
                <KeyRound className="h-4 w-4" />
                {loading ? "در حال ذخیره..." : "تغییر رمز عبور"}
              </Button>
              <span className="text-[11px] text-muted-foreground flex items-center gap-1">
                <span className="text-rose-600 font-bold">*</span> فیلدهای الزامی
              </span>
            </div>
          </form>
        </CardContent>
      </Card>
    </PageShell>
  );
}
