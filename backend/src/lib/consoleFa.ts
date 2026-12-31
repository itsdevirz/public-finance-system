/**
 * نمایش درست متن فارسی در کنسول ویندوز (cmd / Windows Terminal).
 *
 * برخی ترمینال‌های ویندوز موتور «دوجهته» (BiDi) ندارند؛ یعنی کاراکترها را دقیقاً به
 * ترتیب منطقی و از چپ به راست رسم می‌کنند و در نتیجه متن فارسی «برعکس» دیده می‌شود.
 * این تابع هر خط را به «ترتیب بصری» برمی‌گرداند تا همان‌طور که در یک ترمینال استاندارد
 * دیده می‌شود، اینجا هم درست خوانده شود.
 *
 * - خطوطی که هیچ حرف فارسی/عربی ندارند (مثل پیام‌های انگلیسی) دست‌نخورده می‌مانند.
 * - روی سامانه‌هایی که BiDi را درست پشتیبانی می‌کنند (لینوکس/مک) هیچ تغییری اعمال نمی‌شود.
 * - فاصلهٔ ابتدای هر خط (تورفتگی) حفظ می‌شود.
 */

const RTL_RE = /[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const LTR_RE = /[0-9A-Za-z\u0660-\u0669\u06F0-\u06F9]/;

function convertLine(line: string): string {
  if (!RTL_RE.test(line)) return line;

  const lead = (line.match(/^[ \t]+/) || [""])[0];
  const body = line.slice(lead.length);

  const runs: { cls: "R" | "L" | "N"; t: string }[] = [];
  for (const ch of body) {
    const cls: "R" | "L" | "N" = RTL_RE.test(ch) ? "R" : LTR_RE.test(ch) ? "L" : "N";
    const last = runs[runs.length - 1];
    // کاراکترهای خنثی (فاصله، نقطه‌گذاری، ایموجی) به «رَن» قبلی می‌چسبند تا ترتیب کلمات
    // لاتین (مثل پیام خطا یا URL) یا کلمات فارسی به‌هم نریزد.
    if (last && (cls === "N" || last.cls === cls)) last.t += ch;
    else runs.push({ cls, t: ch });
  }

  runs.reverse();
  const visual = runs
    .map((r) => (r.cls === "R" ? Array.from(r.t).reverse().join("") : r.t))
    .join("");

  return lead + visual;
}

/** متن چندخطی را خط‌به‌خط به ترتیب بصری فارسی تبدیل می‌کند. */
export function fa(message: string): string {
  if (process.platform !== "win32") return message;
  // فقط وقتی واقعاً به کنسول وصل هستیم (نه هنگام نوشتن در فایل/لوله) تبدیل اعمال شود.
  if (!process.stdout.isTTY && !process.stderr.isTTY) return message;
  return message.split("\n").map(convertLine).join("\n");
}
