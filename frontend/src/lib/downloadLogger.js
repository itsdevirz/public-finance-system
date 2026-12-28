import api from "@/api";

/**
 * 🌟 الزام افتا (بند ۱۵): ثبت‌نشان دریافت خروجی (PDF / CSV / Excel)
 *
 * هر بار که کاربر از سامانه «خروجی» می‌گیرد (فایل CSV، PDF یا چاپ گزارش)،
 * این تابع یک رویداد «دریافت اطلاعات از محصول» را در ثبت‌نشان‌ها درج می‌کند.
 * پیام‌رسانی به سرور بی‌صدا انجام می‌شود تا تجربهٔ کاربر کند نشود.
 */
export async function logDataDownload({ format = "CSV", reportName = "گزارش", recordCount = 0, fileName } = {}) {
  try {
    await api.post("/api/security/log-download", {
      format,
      reportName,
      recordCount,
      fileName
    });
  } catch (_err) {
    // اگر ثبت لاگ ناموفق بود، دریافت فایل کاربر متوقف نمی‌شود.
  }
}

/**
 * نصب ردیاب سراسری دریافت خروجی.
 * ۱. کلیک روی هر لینک دانلود (`<a download="...">`) را می‌گیرد.
 * ۲. فراخوانی `window.print()` (خروجی PDF/چاپ گزارش) را می‌گیرد.
 */
export function installDownloadTracking() {
  if (typeof window === "undefined" || window.__aftaDownloadTrackingInstalled) return;
  window.__aftaDownloadTrackingInstalled = true;

  // ۱. ردیابی لینک‌های دانلود
  document.addEventListener(
    "click",
    (event) => {
      const target = event.target;
      const anchor = target instanceof Element ? target.closest("a[download]") : null;
      if (!anchor) return;

      const fileName = anchor.getAttribute("download") || "";
      const ext = fileName.includes(".") ? fileName.substring(fileName.lastIndexOf(".") + 1).toLowerCase() : "";
      const format = ext === "pdf" ? "PDF" : ext === "xlsx" || ext === "xls" ? "EXCEL" : "CSV";

      logDataDownload({
        format,
        reportName: fileName.replace(/\.[^.]+$/, "") || "گزارش سامانه",
        fileName
      });
    },
    true
  );

  // ۲. ردیابی چاپ / خروجی PDF
  const originalPrint = window.print?.bind(window);
  if (originalPrint) {
    window.print = function trackedPrint(...args) {
      logDataDownload({
        format: "PDF",
        reportName: document.title || "چاپ گزارش",
        fileName: `${document.title || "report"}.pdf`
      });
      return originalPrint(...args);
    };
  }
}
