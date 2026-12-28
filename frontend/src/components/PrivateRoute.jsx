import { Navigate, useLocation } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { useAuth } from "../context/AuthContext";

export default function PrivateRoute({ children }) {
  const { user, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-3 bg-background">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
        <p className="text-sm text-muted-foreground animate-pulse">در حال بارگذاری...</p>
      </div>
    );
  }

  if (!user) return <Navigate to="/login" replace />;

  // 🌟 الزام افتا (مورد ۱۷): اگر برای کاربر «اجبار تغییر رمز عبور در اولین ورود» فعال باشد،
  // تا زمانی که رمز را تغییر نداده، به‌اجبار به صفحهٔ تغییر رمز هدایت می‌شود.
  const mustChange = !!user.mustChangePassword;
  const onChangePasswordPage = location.pathname === "/system-management/change-password";
  if (mustChange && !onChangePasswordPage) {
    return <Navigate to="/system-management/change-password" replace />;
  }

  return children;
}
