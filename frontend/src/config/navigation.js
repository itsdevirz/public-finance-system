// ─── اطلاعات پایه ────────────────────────────────────────────────────────────
export const BASIC_INFO_SUB = [
  { to: "/basic-info/account-heads", label: "سرفصل حساب‌ها" },
  {
    to: "/basic-info/definitions",
    label: "تعاریف",
    children: [
      { to: "/basic-info/definitions/departments", label: "تعریف سازمان/اداره" },
      { to: "/basic-info/definitions/fiscal-year", label: "تعریف دوره مالی" },
      { to: "/basic-info/definitions/persons", label: "تعریف اشخاص" },
      { to: "/basic-info/definitions/bank", label: "تعریف بانک" },
      { to: "/basic-info/definitions/credit", label: "تعریف اعتبار" },
      { to: "/basic-info/definitions/check", label: "تعریف چک" },
      { to: "/basic-info/definitions/contract-types", label: "تعریف انواع قرارداد" },
      { to: "/basic-info/definitions/deduction-types", label: "تعریف انواع کسور" },
      { to: "/basic-info/definitions/guarantee-types", label: "تعریف نوع ضمانتنامه" },
      { to: "/basic-info/definitions/parties", label: "تعریف طرف قرارداد" },
      { to: "/basic-info/definitions/assignment-methods", label: "تعریف روش واگذاری" },
      { to: "/basic-info/definitions/purchase-power-rate", label: "تعریف نرخ حفظ قدرت خرید" },
      { to: "/basic-info/definitions/penalty-rate", label: "تعریف نرخ جرائم" },
    ],
  },
  {
    to: "/basic-info/document-setup",
    label: "تنظیم اسناد",
    children: [
      { to: "/basic-info/document-setup/document-types", label: "تعریف انواع سند" },
      { to: "/basic-info/document-setup/payment-types", label: "تعریف انواع پرداخت" },
    ],
  },
  {
    to: "/basic-info/contracts",
    label: "قراردادها",
    children: [
      { to: "/basic-info/contracts/register", label: "ثبت قرارداد" },
      { to: "/basic-info/contracts/addendum", label: "ثبت الحاقیه" },
      { to: "/basic-info/contracts/supplement", label: "ثبت متمم" },
      { to: "/basic-info/contracts/card", label: "کارت قرارداد" },
      { to: "/basic-info/contracts/progress-billing", label: "ثبت صورت وضعیت" },
      { to: "/basic-info/contracts/payment", label: "پرداخت قرارداد" },
      { to: "/basic-info/contracts/guarantee", label: "ثبت ضمانتنامه" },
      { to: "/basic-info/contracts/change-25", label: "ثبت افزایش و کاهش ۲۵ درصد" },
      { to: "/basic-info/contracts/termination", label: "خاتمه قرارداد" },
      { to: "/basic-info/contracts/cancellation", label: "فسخ قرارداد" },
    ],
  },
];

// ─── تنظیم اسناد ─────────────────────────────────────────────────────────────
export const DOCUMENT_SETUP_TOP = [
  { to: "/document-setup/calc-form", label: "فرم محاسبه" },
  { to: "/document-setup/manual-doc", label: "صدور سند دستی" },
  { to: "/document-setup/auto-doc", label: "صدور سند اتوماتیک" },
  { to: "/document-setup/copy-doc", label: "کپی سند" },
  { to: "/document-setup/docs-list", label: "لیست اسناد" },
];

// ─── TOP_NAV ─────────────────────────────────────────────────────────────────
export const TOP_NAV = [
  // ۳ — گزارشات
  {
    to: "/reports",
    label: "گزارشات",
    num: 3,
    subItems: [
      // ۱. گزارش‌های درون‌سازمانی
      {
        to: "/reports/internal",
        label: "۱. گزارش‌های درون‌سازمانی",
        children: [
          {
            to: "/reports/accounts",
            label: "۱-۱. گزارش‌های حساب",
            children: [
              { to: "/reports/documents/journal", label: "دفاتر روزنامه" },
              { to: "/reports/documents/general-ledger", label: "دفتر کل" },
              { to: "/reports/documents/moein-ledger", label: "دفتر معین" },
              { to: "/reports/accounts/detail-turnover", label: "دفتر تفصیلی" },
              { to: "/reports/accounts/turnover", label: "گردش حساب‌ها" },
              { to: "/bookkeeping/bank-reconciliation/account-reconciliation", label: "مغایرت‌گیری" },
            ],
          },
          {
            to: "/reports/budget",
            label: "۱-۲. گزارش‌های بودجه",
            children: [
              { to: "/credits/control", label: "کنترل اعتبارات" },
              { to: "/credits/allocations", label: "تخصیص‌ها" },
              { to: "/reports/budget/remaining", label: "مانده اعتبارات ابلاغی/استانی" },
              { to: "/reports/budget/performance", label: "تفریغ بودجه داخلی" },
            ],
          },
          {
            to: "/reports/payments",
            label: "۱-۳. گزارش‌های دریافت و پرداخت",
            children: [
              { to: "/reports/payments/cash-turnover", label: "گردش صندوق" },
              { to: "/reports/payments/bank-turnover", label: "گردش بانک" },
              { to: "/reports/payments/checks", label: "چک‌های دریافتی/پرداختی" },
              { to: "/reports/payments/summary", label: "صورت خلاصه واریزی‌ها و پرداختی‌ها" },
            ],
          },
          {
            to: "/reports/financial",
            label: "۱-۴. گزارش‌های مالی",
            children: [
              { to: "/reports/financial/balance-sheet", label: "صورت‌های مالی پایه درون‌سازمانی" },
              { to: "/reports/financial/ratios", label: "نسبت‌های مالی" },
              { to: "/reports/financial/cost-accounting", label: "بهای تمام‌شده" },
              { to: "/reports/financial/debtors-creditors", label: "وضعیت بدهکاران/بستانکاران" },
            ],
          },
          {
            to: "/reports/management",
            label: "۱-۵. گزارش‌های مدیریتی",
            children: [
              { to: "/reports/management/dashboard", label: "داشبوردهای تحلیلی" },
              { to: "/reports/management/period-compare", label: "گزارش‌های مقایسه‌ای دوره‌ای" },
              { to: "/reports/management/variance", label: "انحرافات عملکرد" },
              { to: "/reports/management/kpi", label: "شاخص‌های کلیدی عملکرد (KPI)" },
            ],
          },
          {
            to: "/reports/contracts",
            label: "۱-۶. گزارش‌های قراردادی",
            children: [
              { to: "/reports/contracts/dashboard", label: "وضعیت پیشرفت مالی پیمان‌ها" },
              { to: "/reports/contracts/list", label: "صورت‌وضعیت‌ها" },
              { to: "/reports/contracts/payments", label: "پیش‌پرداخت‌ها و علی‌الحساب‌ها" },
              { to: "/reports/contracts/guarantees", label: "ضمانت‌نامه‌ها" },
            ],
          },
        ],
      },
      // ۲. گزارش‌های برون‌سازمانی
      {
        to: "/reports/external",
        label: "۲. گزارش‌های برون‌سازمانی",
        children: [
          {
            to: "/reports/balance",
            label: "۲-۱. گزارش‌های تراز",
            children: [
              { to: "/bookkeeping/operations-balance/4-column", label: "تراز ۴ ستونی" },
              { to: "/bookkeeping/operations-balance/6-column", label: "تراز ۶ ستونی" },
              { to: "/bookkeeping/operations-balance/8-column", label: "تراز ۸ ستونی" },
              { to: "/bookkeeping/operations-balance/10-column", label: "تراز ۱۰ ستونی" },
            ],
          },
          {
            to: "/reports/sanama",
            label: "۲-۲. گزارش‌های سناما (سنما)",
            children: [
              { to: "/reports/sanama-export", label: "خروجی سناما (فایل/اکسل استاندارد سامانه)" },
              { to: "/reports/sanama-forms", label: "فرم‌های عملکرد" },
              { to: "/reports/performance-statements-4way", label: "صورتحساب‌های ۴گانه عملکرد (دریافت و پرداخت)" },
            ],
          },
          {
            to: "/reports/audit-legal",
            label: "۲-۳. گزارش‌های ممیزی و فرم‌های عملکرد قانونی",
            children: [
              { to: "/system-management/sanama-file-check/expense", label: "فرم‌های نظارتی ۱ - هزینه" },
              { to: "/system-management/sanama-file-check/capital", label: "فرم‌های نظارتی ۲ - تملک" },
              { to: "/system-management/sanama-file-check/financial-statements", label: "فرم‌های نظارتی ۳ - صورت‌های مالی" },
            ],
          },
        ],
      },
    ],
  },

  // ۴ — امکانات
  {
    to: "/system-management", label: "امکانات", num: 4, subItems: [
      { to: "/system-management/users", label: "تعریف کاربر" },
      { to: "/system-management/change-password", label: "تغییر رمز عبور" },
      { to: "/system-management/audit-logs", label: "ثبت نشان‌ها" },
      { to: "/system-management/financial-details", label: "مشخصات ذیحسابی" },
      { to: "/system-management/settings", label: "تنظیمات" },
      {
        to: "/bookkeeping/bank-reconciliation", label: "مغایرت بانکی", children: [
          { to: "/bookkeeping/bank-reconciliation/account-format-setup", label: "تنظیم فرمت صورت حساب بانک" },
          { to: "/bookkeeping/bank-reconciliation/account-info-read", label: "خواندن اطلاعات حساب‌ها" },
          { to: "/bookkeeping/bank-reconciliation/account-reconciliation", label: "مغایرت حساب‌ها" },
        ]
      },
      { to: "/bookkeeping/account-setup", label: "تنظیم حساب" },
      { to: "/system-management/report-signature", label: "تنظیم امضای گزارشات" },
    ],
  },

  // ۵ — حسابداری
  {
    to: "/accounting",
    label: "حسابداری",
    num: 5,
    subItems: [
      { to: "/system-management/document-templates/current-operations", label: "حسابداری عملیات جاری" },
      { to: "/system-management/document-templates/payroll", label: "حسابداری حقوق و مزایای مستمر کارکنان" },
      { to: "/system-management/document-templates/capital-operations", label: "حسابداری عملیات سرمایه‌ای" },
      { to: "/system-management/document-templates/revenues", label: "حسابداری درآمدها" },
      { to: "/system-management/document-templates/deposits", label: "حسابداری وجوه سپرده" },
      { to: "/system-management/document-templates/special-cases", label: "حسابداری موارد خاص" },
    ],
  },

  // ۶ — مدیریت اعتبارات
  {
    to: "/credits",
    label: "مدیریت اعتبارات",
    num: 6,
    subItems: [
      { to: "/credits", label: "📊 داشبورد اعتبارات" },
      {
        to: "/credits/agreements",
        label: "موافقتنامه",
        children: [
          { to: "/credits/agreements", label: "ثبت موافقتنامه" },
        ],
      },
      { to: "/credits/allocations", label: "تخصیص" },
      { to: "/credits/verification-realization", label: "دریافت اعتبارات" },
      {
        to: "/credits/commitments-funding",
        label: "تأمین اعتبار",
        children: [
          { to: "/credits/commitments-funding/request", label: "درخواست تأمین اعتبار" },
          { to: "/credits/commitments-funding/review", label: "مرور تأمین اعتبار" },
        ],
      },
      { to: "/credits/payments", label: "پرداخت" },
      {
        to: "/credits/accounts-review",
        label: "مرور حساب‌ها",
        children: [
          { to: "/bookkeeping/ledger-reports/account-review", label: "مرور حساب" },
          { to: "/credits/card", label: "کارت اعتبار" },
        ],
      },
    ]
  },

  // ۷ — سیستم حقوق و دستمزد
  {
    to: "/payroll", label: "سیستم حقوق و دستمزد", num: 7, subItems: [
      {
        to: "/payroll/administrative", label: "واحد اداری (امور اداری و پرسنلی)", children: [
          { to: "/payroll/dashboard", label: "داشبورد اداری حقوق" },
          {
            to: "/payroll/employees", label: "اطلاعات پرسنلی و کارگزینی", children: [
              { to: "/payroll/employees/new", label: "ثبت کارمند جدید" },
              { to: "/payroll/employees/list", label: "لیست پرسنل" },
              { to: "/payroll/employees/decrees", label: "احکام حقوقی و کارگزینی" },
              { to: "/payroll/employees/contracts", label: "قراردادهای پرسنل" },
            ]
          },
          {
            to: "/payroll/attendance", label: "حضور و غیاب و کارکرد", children: [
              { to: "/payroll/attendance/register", label: "ثبت کارکرد ماهانه" },
              { to: "/payroll/attendance/list", label: "لیست کارکرد پرسنل" },
              { to: "/payroll/attendance/leave", label: "مرخصی‌ها" },
              { to: "/payroll/attendance/mission", label: "مأموریت‌ها" },
            ]
          },
        ]
      },
      {
        to: "/payroll/financial", label: "واحد مالی (امور مالی و حسابداری)", children: [
          { to: "/payroll/dashboard", label: "داشبورد مالی حقوق" },
          {
            to: "/payroll/calculate", label: "محاسبه و پردازش حقوق", children: [
              { to: "/payroll/calculate/monthly", label: "محاسبه حقوق ماهانه" },
              { to: "/payroll/calculate/settings", label: "تنظیمات کارگاه و حقوق" },
              { to: "/payroll/calculate/tax-table", label: "جدول مالیات حقوق" },
              { to: "/payroll/calculate/insurance", label: "تنظیمات و نرخ‌های بیمه" },
            ]
          },
          { to: "/payroll/payslip", label: "فیش حقوقی" },
          {
            to: "/payroll/loans", label: "وام و مساعده", children: [
              { to: "/payroll/loans/list", label: "لیست وام‌ها" },
              { to: "/payroll/loans/new", label: "ثبت وام جدید" },
              { to: "/payroll/loans/advance", label: "ثبت و کسر مساعده" },
            ]
          },
          { to: "/payroll/reports", label: "گزارش‌ها و دیسکت‌های مالی" },
        ]
      },
    ],
  },

  // ۸ — سیستم انبار
  {
    to: "/warehouse", label: "سیستم انبار", num: 8, subItems: [
      { to: "/warehouse/dashboard", label: "داشبورد انبار" },
      { to: "/warehouse/items", label: "مدیریت کالاها" },
      { to: "/warehouse/stores", label: "مدیریت انبارها" },
      { to: "/warehouse/receipts", label: "ورود کالا (رسید)" },
      { to: "/warehouse/issues", label: "خروج کالا (حواله)" },
      { to: "/warehouse/requests", label: "درخواست کالا" },
      { to: "/warehouse/transfers", label: "انتقال بین انبارها" },
      { to: "/warehouse/inventory", label: "انبارگردانی" },
      { to: "/warehouse/suppliers", label: "تامین‌کنندگان" },
      { to: "/warehouse/employees", label: "تعریف کارکنان" },
      { to: "/warehouse/reports", label: "گزارش‌ها" },
    ],
  },

  // ۹ — سیستم اموال
  {
    to: "/assets", label: "سیستم اموال", num: 9, subItems: [
      { to: "/assets/dashboard", label: "داشبورد اموال" },
      {
        to: "/assets/basic-info", label: "اطلاعات پایه", children: [
          { to: "/assets/basic-info/asset-groups", label: "تعریف گروه اموال" },
          { to: "/assets/basic-info/asset-subgroups", label: "تعریف زیرگروه اموال" },
          { to: "/assets/basic-info/asset-types", label: "تعریف نوع مال (مصرفی/غیرمصرفی)" },
          { to: "/assets/basic-info/asset-nature", label: "تعریف ماهیت مال (منقول/غیرمنقول)" },
          { to: "/assets/basic-info/units", label: "تعریف واحد اندازه‌گیری" },
          { to: "/assets/basic-info/locations", label: "تعریف مکان‌ها (ساختمان/طبقه/اتاق)" },
          { to: "/assets/basic-info/suppliers", label: "تعریف تامین‌کنندگان" },
          { to: "/assets/basic-info/depreciation-methods", label: "روش‌های استهلاک" },
        ]
      },
      {
        to: "/assets/register", label: "ثبت اموال", children: [
          { to: "/assets/register/new", label: "ثبت مال جدید" },
          { to: "/assets/register/delivery", label: "تحویل به پرسنل" },
          { to: "/assets/register/scrap", label: "اسقاط مال" },
          { to: "/assets/register/sale", label: "فروش مال" },
          { to: "/assets/register/lost", label: "ثبت مفقودی" },
          { to: "/assets/register/repair", label: "تعمیر اموال" },
          { to: "/assets/register/transfer", label: "انتقال اموال" },
        ]
      },
      {
        to: "/assets/depreciation", label: "استهلاک", children: [
          { to: "/assets/depreciation/setup", label: "تنظیم استهلاک" },
          { to: "/assets/depreciation/monthly", label: "محاسبه استهلاک ماهانه" },
          { to: "/assets/depreciation/annual", label: "محاسبه استهلاک سالانه" },
          { to: "/assets/depreciation/document", label: "صدور سند استهلاک" },
        ]
      },
      {
        to: "/assets/warehouse", label: "انبار و موجودی", children: [
          { to: "/assets/warehouse/receipt", label: "رسید انبار (اموال مصرفی)" },
          { to: "/assets/warehouse/issue", label: "حواله انبار" },
          { to: "/assets/warehouse/balance", label: "موجودی انبار" },
          { to: "/assets/warehouse/min-stock", label: "هشدار حداقل موجودی" },
        ]
      },
      { to: "/assets/reports", label: "گزارش‌ها" },
    ],
  },
];

// ─── کنترل دسترسی منوها ──────────────────────────────────────────────────────
// ★ الزام بازرسی افتا (مورد ۱۲): گزینه‌ای که کاربر مجاز به دیدنش نیست، نباید
// حتی در فهرست منوی رابط کاربری (UI) ظاهر شود؛ نه اینکه پس از کلیک، «عدم دسترسی» بدهد.

// دسترسی به بخش «ثبت نشان‌ها» (لاگ‌های ممیزی): فقط مدیر سیستم یا دارندهٔ مجوز اختصاصی
export function canViewAuditLogs(user) {
  if (!user) return false;
  const role = user.role;
  const permissions = user.permissions || {};
  return (
    role === "admin" ||
    role === "مدیر سیستم" ||
    permissions["audit.view"] === true ||
    permissions["audit.read"] === true ||
    permissions["audit_logs"] === true
  );
}

// ★ الزام بازرسی افتا (مورد ۲۳): کاربر غیرمدیر نباید به تنظیمات مدیریتی دسترسی داشته باشد.
export function isSystemAdmin(user) {
  if (!user) return false;
  return user.role === "admin" || user.role === "مدیر سیستم";
}

// نگاشت مسیر → تابع بررسی دسترسی؛ هر مسیری که اینجا نباشد برای همه قابل دیدن است.
const MENU_ACCESS_RULES = {
  "/system-management/audit-logs": (user) => canViewAuditLogs(user),
  "/system-management/settings": (user) => isSystemAdmin(user),
  "/system-management/users": (user) => isSystemAdmin(user),
};

// فیلتر بازگشتی فهرست منوها بر اساس دسترسی کاربر؛ آیتم‌های غیرمجاز کاملاً حذف می‌شوند.
export function filterMenuItemsByAccess(items, user) {
  if (!Array.isArray(items)) return items;
  return items
    .filter((item) => {
      const check = MENU_ACCESS_RULES[item.to];
      return !check || check(user);
    })
    .map((item) => {
      if (item.children?.length) {
        return { ...item, children: filterMenuItemsByAccess(item.children, user) };
      }
      if (item.subItems?.length) {
        return { ...item, subItems: filterMenuItemsByAccess(item.subItems, user) };
      }
      return item;
    });
}

// ─── helper functions ────────────────────────────────────────────────────────
export function flattenMenuItems(items, acc = []) {
  for (const item of items) {
    acc.push({ path: item.to, label: item.label });
    if (item.children?.length) flattenMenuItems(item.children, acc);
    if (item.subItems?.length) flattenMenuItems(item.subItems, acc);
  }
  return acc;
}

export function getAllMenuRoutes() {
  const routes = [
    { path: "/document-setup", label: "تنظیم اسناد" },
    { path: "/basic-info", label: "اطلاعات پایه" }
  ];
  flattenMenuItems(DOCUMENT_SETUP_TOP, routes);
  flattenMenuItems(BASIC_INFO_SUB, routes);

  for (const item of TOP_NAV) {
    routes.push({ path: item.to, label: item.label });
    if (item.subItems) flattenMenuItems(item.subItems, routes);
  }

  const unique = new Map();
  for (const route of routes) unique.set(route.path, route.label);
  return Array.from(unique, ([path, label]) => ({ path, label }));
}
