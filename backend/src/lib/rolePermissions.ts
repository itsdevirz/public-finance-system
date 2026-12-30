/**
 * 🌟 الزام افتا (مورد ۱۶): پیش‌فرض مجوزهای هر نقش
 *
 * پیش‌تر اگر مدیر کاربری را با نقش «حسابدار» تعریف می‌کرد و فهرست مجوزها را
 * دستی ارسال نمی‌کرد، کاربر بدون هیچ مجوزی ذخیره می‌شد؛ در نتیجه در فرم‌هایی که
 * ظاهراً امکان ایجاد داده داشت (مثل «صدور سند دستی» و «حسابداری عملیات جاری»)
 * هنگام ثبت، خطای «دسترسی غیرمجاز» دریافت می‌کرد.
 *
 * اکنون در سمت سرور نیز برای هر نقش، مجموعهٔ مجوزهای پیش‌فرض همان نقش اعمال
 * می‌شود تا رفتار محصول با مجوزهای اعلام‌شده هم‌خوان باشد.
 */
export const ROLE_PERMISSION_PRESETS: Record<string, Record<string, boolean>> = {
  admin: {
    "doc.create": true, "doc.edit": true, "doc.delete": true, "doc.approve": true,
    "acct.view": true, "acct.create": true,
    "rep.trial": true, "rep.ledger": true, "rep.statement": true,
    "set.users": true, "set.year": true, "audit.view": true
  },
  "مدیر سیستم": {
    "doc.create": true, "doc.edit": true, "doc.delete": true, "doc.approve": true,
    "acct.view": true, "acct.create": true,
    "rep.trial": true, "rep.ledger": true, "rep.statement": true,
    "set.users": true, "set.year": true, "audit.view": true
  },
  "رئیس دستگاه اجرایی": {
    "doc.create": true, "doc.edit": true, "doc.delete": true, "doc.approve": true,
    "acct.view": true, "acct.create": true,
    "rep.trial": true, "rep.ledger": true, "rep.statement": true,
    "set.users": true, "set.year": false, "audit.view": true
  },
  "رئیس دستگاه": {
    "doc.create": true, "doc.edit": true, "doc.delete": true, "doc.approve": true,
    "acct.view": true, "acct.create": true,
    "rep.trial": true, "rep.ledger": true, "rep.statement": true,
    "set.users": true, "set.year": false, "audit.view": true
  },
  "مدیر مالی و ذیحساب": {
    "doc.create": true, "doc.edit": true, "doc.delete": true, "doc.approve": true,
    "acct.view": true, "acct.create": true,
    "rep.trial": true, "rep.ledger": true, "rep.statement": true,
    "set.users": true, "set.year": true, "audit.view": true
  },
  "رئیس امور مالی": {
    "doc.create": true, "doc.edit": true, "doc.delete": true, "doc.approve": true,
    "acct.view": true, "acct.create": true,
    "rep.trial": true, "rep.ledger": true, "rep.statement": true,
    "set.users": false, "set.year": false, "audit.view": true
  },
  "تنظیم حساب": {
    "doc.create": true, "doc.edit": true, "doc.delete": false, "doc.approve": false,
    "acct.view": true, "acct.create": true,
    "rep.trial": true, "rep.ledger": true, "rep.statement": false,
    "set.users": false, "set.year": false, "audit.view": false
  },
  "حسابدار": {
    "doc.create": true, "doc.edit": true, "doc.delete": false, "doc.approve": false,
    "acct.view": true, "acct.create": true,
    "rep.trial": true, "rep.ledger": true, "rep.statement": false,
    "set.users": false, "set.year": false, "audit.view": false
  },
  "انباردار": {
    "doc.create": true, "doc.edit": true, "doc.delete": false, "doc.approve": false,
    "acct.view": true, "acct.create": false,
    "rep.trial": false, "rep.ledger": false, "rep.statement": false,
    "set.users": false, "set.year": false, "audit.view": false
  },
  "کارشناس اموال": {
    "doc.create": true, "doc.edit": true, "doc.delete": false, "doc.approve": false,
    "acct.view": true, "acct.create": false,
    "rep.trial": false, "rep.ledger": false, "rep.statement": false,
    "set.users": false, "set.year": false, "audit.view": false
  },
  "کارشناس حقوق و دستمزد": {
    "doc.create": true, "doc.edit": true, "doc.delete": false, "doc.approve": false,
    "acct.view": true, "acct.create": false,
    "rep.trial": true, "rep.ledger": false, "rep.statement": false,
    "set.users": false, "set.year": false, "audit.view": false
  },
  "کارشناس اعتبارات جاری": {
    "doc.create": true, "doc.edit": true, "doc.delete": false, "doc.approve": false,
    "acct.view": true, "acct.create": false,
    "rep.trial": true, "rep.ledger": true, "rep.statement": false,
    "set.users": false, "set.year": false, "audit.view": false
  },
  "کارشناس اعتبارات تملک دارایی‌های سرمایه‌ای": {
    "doc.create": true, "doc.edit": true, "doc.delete": false, "doc.approve": false,
    "acct.view": true, "acct.create": false,
    "rep.trial": true, "rep.ledger": true, "rep.statement": false,
    "set.users": false, "set.year": false, "audit.view": false
  },
  "پشتیبانی / کاربر پیشرفته": {
    "doc.create": true, "doc.edit": true, "doc.delete": true, "doc.approve": true,
    "acct.view": true, "acct.create": true,
    "rep.trial": true, "rep.ledger": true, "rep.statement": true,
    "set.users": false, "set.year": false, "audit.view": true
  },
  "مدیر مالی": {
    "doc.create": true, "doc.edit": true, "doc.delete": true, "doc.approve": true,
    "acct.view": true, "acct.create": true,
    "rep.trial": true, "rep.ledger": true, "rep.statement": true,
    "set.users": true, "set.year": true, "audit.view": true
  },
  "کاربر عادی": {
    "doc.create": true, "doc.edit": false, "doc.delete": false, "doc.approve": false,
    "acct.view": true, "acct.create": false,
    "rep.trial": true, "rep.ledger": false, "rep.statement": false,
    "set.users": false, "set.year": false, "audit.view": false
  },
  "خزانه‌دار": {
    "doc.create": true, "doc.edit": true, "doc.delete": false, "doc.approve": false,
    "acct.view": true, "acct.create": false,
    "rep.trial": true, "rep.ledger": true, "rep.statement": false,
    "set.users": false, "set.year": false, "audit.view": false
  },
  "سایر موارد": {
    "doc.create": true, "doc.edit": false, "doc.delete": false, "doc.approve": false,
    "acct.view": true, "acct.create": false,
    "rep.trial": false, "rep.ledger": false, "rep.statement": false,
    "set.users": false, "set.year": false, "audit.view": false
  }
};

/**
 * مجوزهای پیش‌فرض یک نقش؛ اگر نقش ناشناخته باشد، دست‌کم اجازهٔ ایجاد/ویرایش سند
 * (رفتار پایهٔ محصول) داده می‌شود تا کاربر در فرم‌های فعال با خطای غیرمنتظره مواجه نشود.
 */
export function resolveRolePermissions(role: string | undefined, provided?: Record<string, boolean>) {
  if (provided && Object.keys(provided).length > 0) return provided;
  const preset = ROLE_PERMISSION_PRESETS[role || ""];
  if (preset) return { ...preset };
  return {
    "doc.create": true, "doc.edit": true, "doc.delete": false, "doc.approve": false,
    "acct.view": true, "acct.create": false,
    "rep.trial": true, "rep.ledger": true, "rep.statement": false,
    "set.users": false, "set.year": false, "audit.view": false
  };
}
