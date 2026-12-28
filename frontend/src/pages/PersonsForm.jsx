import { useState, useMemo, useEffect, useRef } from "react";
import {
  Search, Plus, Printer, FileDown, Upload, Trash2, Save
} from "lucide-react";
import { printTable } from "@/lib/printUtils";
import { PageShell, PageHeader } from "@/components/layout/PageShell";
import api from "@/api";
import { validateAndLogFileUpload } from "@/lib/fileUploadLogger";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import ShebaInput, { formatShebaDigits, getBankFromSheba, BankLogoIcon } from "@/components/ui/sheba-input";
import { Badge } from "@/components/ui/badge";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";
import personTypesData from "@/data/sanamaTypes.json";
import { PersianDatePicker } from "@/components/ui/persian-date-picker";

// ─── ساختار سلسله‌مراتبی از sanamaTypes.json ───────────────────────────────
// personTypesData.personTypes => آرایه‌ای از بخش‌های اصلی (A,B,C,D,E)
// نوع A و B: طبقه (2رقم) → ریزطبقه (3رقم) → جزءطبقه (4رقم)
// نوع C و D: طبقه (2/3رقم) → جزءطبقه (4رقم) — بدون ریزطبقه

// نوع شخص (بخش اول NomineeCode) - طبق استاندارد سناما
const PERSON_KIND_OPTIONS = [
  { value: "A", label: "A - اشخاص حقوقی" },
  { value: "B", label: "B - اشخاص حقیقی (ایرانی با اهمیت)" },
  { value: "C", label: "C - اشخاص حقیقی ایرانی سایر" },
  { value: "D", label: "D - اشخاص حقیقی خارجی سایر" },
];

function normalizePersianText(str) {
  if (!str) return "";
  return String(str)
    .replace(/[\u064B-\u0652]/g, "")   // Remove Arabic diacritics/harakat
    .replace(/[\u064A\u0649]/g, "ی")   // Arabic Yeh / Alef Maksura -> Persian Yeh
    .replace(/\u0643/g, "ک")           // Arabic Keh -> Persian Keh
    .replace(/[\u200c\u00a0]/g, " ")    // ZWNJ and non-breaking space -> space
    .replace(/\s+/g, " ")              // Multiple spaces -> single space
    .replace(/[٠۰]/g, "0")
    .replace(/[١۱]/g, "1")
    .replace(/[٢۲]/g, "2")
    .replace(/[٣۳]/g, "3")
    .replace(/[٤۴]/g, "4")
    .replace(/[٥۵]/g, "5")
    .replace(/[٦۶]/g, "6")
    .replace(/[٧۷]/g, "7")
    .replace(/[٨۸]/g, "8")
    .replace(/[٩۹]/g, "9")
    .trim()
    .toLowerCase();
}

// نوع‌هایی که حقیقی هستند
const NATURAL_PERSON_KINDS = ["B", "C", "D"];
// نوع‌هایی که ساختار دو سطحی دارند (طبقه ← جزءطبقه، بدون ریزطبقه)
const TWO_LEVEL_KINDS = ["C", "D"];
// نوع‌هایی که نیاز به کد ملی ندارند (از کد پیشنهادی استفاده می‌کنند)
const NO_NATIONAL_ID_KINDS = ["C", "D"];

// استخراج بخش مربوط به personKind از sanamaTypes.json
function getSectionByKind(personKind) {
  return personTypesData.personTypes.find((s) => s.type === personKind) ?? null;
}

// استخراج طبقات بر اساس نوع شخص
// برای A/B: کدهای 2رقمی (31، 32، ...)
// برای C/D: کدهای مستقیم از children اول
function getClasses(personKind) {
  const section = getSectionByKind(personKind);
  if (!section) return [];
  return (section.children || []).map((cls) => ({
    value: cls.code,
    label: `${cls.code} - ${cls.title}`,
  }));
}

// استخراج ریزطبقه‌ها (3 رقم) — فقط برای A و B
// برای C و D این تابع آرایه خالی برمی‌گرداند (ریزطبقه ندارند)
function getSubClasses(personKind, classCode) {
  if (!classCode) return [];
  if (TWO_LEVEL_KINDS.includes(personKind)) return []; // C و D ریزطبقه ندارند
  const section = getSectionByKind(personKind);
  if (!section) return [];
  for (const cls of section.children || []) {
    if (cls.code === classCode) {
      return (cls.children || []).map((s) => ({ value: s.code, label: `${s.code} - ${s.title}` }));
    }
  }
  return [];
}

// استخراج جزءطبقه‌ها (4 رقم)
// برای A/B: سه سطح (طبقه → ریزطبقه → جزءطبقه)
// برای C/D: دو سطح (طبقه → جزءطبقه مستقیم)
function getDetailClasses(personKind, classCode, subCode) {
  if (!classCode) return [];
  const section = getSectionByKind(personKind);
  if (!section) return [];

  if (TWO_LEVEL_KINDS.includes(personKind)) {
    // C و D: children مستقیم طبقه = جزءطبقه‌ها
    for (const cls of section.children || []) {
      if (cls.code === classCode) {
        return (cls.children || []).map((d) => ({ value: d.code, label: `${d.code} - ${d.title}` }));
      }
    }
    return [];
  }

  // A و B: سه سطح
  if (!subCode) return [];
  for (const cls of section.children || []) {
    if (cls.code !== classCode) continue;
    for (const sub of cls.children || []) {
      if (sub.code === subCode) {
        return (sub.children || []).map((d) => ({ value: d.code, label: `${d.code} - ${d.title}` }));
      }
    }
  }
  return [];
}

// ─── مقادیر پیش‌فرض فرم ────────────────────────────────────────────────────
const INITIAL_FORM = {
  // بخش اول NomineeCode
  personKind: "A",         // A=حقوقی، B=حقیقی ایرانی باهمیت، C=حقیقی ایرانی سایر، D=حقیقی خارجی سایر
  // طبقه‌بندی (بخش دوم NomineeCode - ۴ رقم)
  personClass: "31",       // طبقه اشخاص (2 رقم): اولین طبقه موجود برای نوع A
  subClass: "311",         // ریزطبقه (3 رقم) — فقط برای A و B
  detailClass: "3111",     // جزءطبقه (4 رقم)
  // کدهای شناسایی
  exclusiveCode: "",       // کد شناسایی انحصاری (5 رقم) - برای A و B
  suggestedCode: "",       // کد پیشنهادی (2 رقم) - برای C و D
  inactive: false,
  // اطلاعات اصلی
  title: "",               // نام / عنوان (حقوقی)
  nationalId: "",          // کد / شناسه ملی (10 رقم) - برای A و B
  economicCode: "",        // کد اقتصادی
  // اطلاعات حقیقی (برای B, C, D)
  firstName: "",
  lastName: "",
  fatherName: "",
  birthDate: "",
  gender: "male",
  // آدرس و موقعیت
  province: "",
  city: "",
  address: "",
  postalCode: "",
  phone: "",
  // بانکی
  sheba: "",
  bankName: "",
  bankBranch: "",
  accountNumber: "",
  // مالیاتی
  taxRegStartDate: "",
  taxRegEndDate: "",
  vatRegistered: false,
  vatBase: "",
  // پرداخت
  paymentLimitationType: "none",
  maxPaymentAmount: "",
  // نام دوم / سمت
  altTitle: "",
  position: "",
};

const TABS = [
  { key: "main",     label: "اطلاعات اصلی" },
  { key: "bank",     label: "اطلاعات بانکی و مالیاتی" },
  { key: "agent",    label: "تعریف عامل ذیحساب" },
  { key: "contract", label: "تعریف طرف قرارداد" },
];

// ─── کامپوننت‌های کمکی ──────────────────────────────────────────────────────
function StyledSelect({ id, value, onChange, options, placeholder, disabled, className }) {
  return (
    <select
      id={id}
      value={value}
      onChange={onChange}
      disabled={disabled}
      className={cn(
        "rounded-lg border border-input bg-background px-3 py-1.5 text-sm w-full",
        "focus:outline-none focus:ring-2 focus:ring-ring/30 focus:border-primary transition-all",
        "disabled:opacity-50 disabled:cursor-not-allowed",
        className
      )}
    >
      {placeholder && <option value="">{placeholder}</option>}
      {options.map((o) => (
        <option key={o.value} value={o.value}>{o.label}</option>
      ))}
    </select>
  );
}

function Field({ label, children, required, col = 1 }) {
  return (
    <div className={cn("flex flex-col gap-1", col === 2 && "col-span-2")}>
      <Label className="text-xs font-medium text-muted-foreground">
        {label}
        {required && <span className="text-destructive mr-0.5">*</span>}
      </Label>
      {children}
    </div>
  );
}

function SectionTitle({ children }) {
  return (
    <div className="col-span-full flex items-center gap-2 pb-1 border-b">
      <span className="text-xs font-bold text-primary uppercase tracking-wide">{children}</span>
    </div>
  );
}

function formatNationalId11(personKind, nationalId) {
  const kind = (personKind || "A").trim().substring(0, 1).toUpperCase();
  const cleanId = String(nationalId || "").replace(/\D/g, "").trim();
  if (!cleanId) return "";
  if (kind === "A") {
    return cleanId.length >= 11 ? cleanId.slice(0, 11) : cleanId.padStart(11, "0");
  } else {
    // حقیقی (B, C, D): طبق پروتکل، با قرار گرفتن عدد ۹ قبل از کد ملی ۱۰ رقمی، به ۱۱ رقم تبدیل می‌شود
    if (cleanId.length === 10 && !cleanId.startsWith("9")) {
      return `9${cleanId}`;
    }
    if (cleanId.length >= 11) {
      return cleanId.slice(0, 11);
    }
    return cleanId;
  }
}

// ─── تابع ساخت NomineeCode (الگوریتم ۱۶ کاراکتری سناما) ───
function buildNomineeCode(personKind, detailClass, nationalId, exclusiveCode, suggestedCode) {
  const kind = (personKind || "A").trim().substring(0, 1).toUpperCase();
  const cls4 = String(detailClass || "").replace(/\D/g, "").padStart(4, "0").substring(0, 4);

  const rawId = String(nationalId || exclusiveCode || suggestedCode || "").replace(/\D/g, "").trim();
  const id11 = formatNationalId11(kind, rawId);

  return `${kind}${cls4}${id11}`;
}

export default function PersonsForm() {
  const [form, setForm]           = useState(INITIAL_FORM);
  const [activeTab, setActiveTab] = useState("main");
  const [list, setList]           = useState([]);
  const [loading, setLoading]     = useState(false);
  const [search, setSearch]       = useState("");
  const [selected, setSelected]   = useState(null);
  const [saved, setSaved]         = useState(false);
  const [toastMsg, setToastMsg]   = useState("");

  const importRef = useRef(null);

  const fetchPersons = async () => {
    setLoading(true);
    try {
      const res = await api.get("/api/persons");
      if (res.data?.success) {
        setList(res.data.data || []);
      }
    } catch (err) {
      console.error("Error loading persons:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchPersons();
  }, []);

  const handleFileUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // 🌟 مورد ۱۰ (افتا): فقط فایل Excel (xlsx/xls/xlsm) مجاز است.
    const nameLower = (file.name || "").toLowerCase();
    if (![".xlsx", ".xls", ".xlsm"].some((ext) => nameLower.endsWith(ext))) {
      alert("فقط فایل Excel (xlsx یا xls) قابل وارد کردن است.");
      if (e.target) e.target.value = "";
      return;
    }

    // 🌟 مورد ۱۰ (افتا): بررسی حجم فایل و ثبت‌نشان کامل بارگذاری/رد فایل اشخاص
    try {
      await validateAndLogFileUpload({
        file,
        operation: "IMPORT",
        dataType: "2",
        allowedExtensions: [".xlsx", ".xls", ".xlsm"],
        maxSizeMb: 10,
        label: "فایل Excel اشخاص"
      });
    } catch (err) {
      alert(err.message || "فایل انتخاب‌شده مجاز نیست.");
      if (e.target) e.target.value = "";
      return;
    }

    try {
      setLoading(true);
      const data = await file.arrayBuffer();
      // 🌟 Performance: load xlsx (~420KB) only when a file is actually imported.
      const XLSX = await import("xlsx");
      const workbook = XLSX.read(data, { type: "array" });
      const firstSheetName = workbook.SheetNames[0];
      const worksheet = workbook.Sheets[firstSheetName];
      const jsonData = XLSX.utils.sheet_to_json(worksheet, { raw: false });

      if (!jsonData || jsonData.length === 0) {
        alert("فایل اکسل خالی یا فاقد داده معتبر است.");
        return;
      }

      const itemsToImport = jsonData.map((row) => {
        const keys = Object.keys(row);

        // 1. کلید شناسه ملی (مانند: شناسه ملی طرف حساب، کد ملی)
        const nationalIdKey = keys.find((k) =>
          /شناسه\s*ملی|کد\s*ملی|national/i.test(k)
        );

        // 2. کلید عنوان / طرف حساب (مانند: طرف حساب، عنوان شخصیت حقوقی، عنوان)
        // اولویت با مطابقت دقیق "طرف حساب" یا "عنوان" است تا با "شناسه ملی طرف حساب" اشتباه نشود
        const exactTitleKey = keys.find((k) =>
          /^(طرف\s*حساب|عنوان|عنوان\s*شخصیت\s*حقوقی|نام|نام\s*شخص)$/i.test(k.trim())
        );

        const titleKey = exactTitleKey || keys.find((k) =>
          k !== nationalIdKey && !/شناسه|کد\s*ملی|کد\s*طبقه/i.test(k) && /طرف\s*حساب|عنوان|نام|شخص|person|title|name/i.test(k)
        );

        // 3. کلید طبقه / جزءطبقه (مانند: جزء طبقه، کد طبقه، detailClass)
        const classKey = keys.find((k) =>
          /جزء\s*طبقه|کد\s*طبقه|detailClass|classKey/i.test(k) || (/طبقه/i.test(k) && k !== titleKey && k !== nationalIdKey)
        );

        // 4. کلید نوع شخص (مانند: نوع شخص، personKind)
        const kindKey = keys.find((k) => /نوع\s*شخص|personKind/i.test(k));

        const title = titleKey ? normalizePersianText(row[titleKey]) : "";
        const rawNatId = nationalIdKey ? normalizePersianText(row[nationalIdKey]) : "";
        const detailClass = classKey ? normalizePersianText(row[classKey]) : "3237";
        
        let personKind = kindKey ? String(row[kindKey]).trim().toUpperCase() : "";
        if (!personKind || !["A", "B", "C", "D"].includes(personKind)) {
          const cleanId = rawNatId.replace(/\D/g, "");
          personKind = cleanId.length === 10 ? "B" : "A";
        }

        const nationalId = formatNationalId11(personKind, rawNatId);
        const nomineeCode = buildNomineeCode(personKind, detailClass, nationalId);

        return {
          personKind,
          personClass: detailClass.substring(0, 2) || "32",
          subClass: detailClass.substring(0, 3) || "323",
          detailClass: detailClass || "3237",
          title,
          nationalId,
          nomineeCode,
        };
      }).filter((item) => item.title || item.nationalId);

      if (itemsToImport.length === 0) {
        alert("هیچ ستون مشخصاتی (شناسه ملی، طرف حساب) در فایل یافت نشد.");
        return;
      }

      const res = await api.post("/api/persons/import", { items: itemsToImport });
      if (res.data?.success) {
        setToastMsg(res.data.message || "اطلاعات اکسل با موفقیت آپلود و ثبت شد.");
        setTimeout(() => setToastMsg(""), 5000);
        await fetchPersons();
      } else {
        alert(res.data?.message || "خطا در پردازش فایل اکسل");
      }
    } catch (err) {
      console.error("Excel import error:", err);
      alert("خطا در خواندن فایل اکسل: " + (err.message || err));
    } finally {
      setLoading(false);
      if (e.target) e.target.value = "";
    }
  };

  const handleClearAll = async () => {
    if (!window.confirm("آیا از حذف تمامی رکوردهای اشخاص اطمینان دارید؟")) return;
    try {
      setLoading(true);
      const res = await api.post("/api/persons/clear-all" + "/delete");
      if (res.data?.success) {
        setToastMsg("تمامی رکوردهای اشخاص با موفقیت حذف شدند.");
        setTimeout(() => setToastMsg(""), 5000);
        await fetchPersons();
      }
    } catch (err) {
      console.error("Clear persons error:", err);
    } finally {
      setLoading(false);
    }
  };

  const handleExportExcel = async () => {
    if (!list || list.length === 0) {
      alert("لیستی برای دریافت خروجی اکسل وجود ندارد.");
      return;
    }
    const exportData = list.map((item, idx) => ({
      "ردیف": idx + 1,
      "کد طبقه بندی شخص بدهکار/بستانکار": item.detailClass || "3237",
      "شناسه ملی طرف حساب": item.nationalId || "",
      "طرف حساب": item.title || `${item.firstName || ""} ${item.lastName || ""}`.trim(),
      "NomineeCode": item.nomineeCode || "",
      "نوع شخص": item.personKind || "A",
      "کد اقتصادی": item.economicCode || "",
      "شماره شبا": item.sheba || "",
    }));

    // 🌟 Performance: load xlsx only on demand.
    const XLSX = await import("xlsx");
    const worksheet = XLSX.utils.json_to_sheet(exportData);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "تعاریف اشخاص");
    XLSX.writeFile(workbook, "Person_Definitions.xlsx");
  };

  // گزینه‌های وابسته — فیلتر شده بر اساس نوع شخص انتخاب‌شده
  const isTwoLevel     = TWO_LEVEL_KINDS.includes(form.personKind);
  const classOptions    = useMemo(() => getClasses(form.personKind), [form.personKind]);
  const subClassOptions = useMemo(
    () => isTwoLevel ? [] : getSubClasses(form.personKind, form.personClass),
    [form.personKind, form.personClass, isTwoLevel]
  );
  const detailOptions   = useMemo(
    () => isTwoLevel
      ? getDetailClasses(form.personKind, form.personClass, "")
      : getDetailClasses(form.personKind, form.personClass, form.subClass),
    [form.personKind, form.personClass, form.subClass, isTwoLevel]
  );

  // NomineeCode پیش‌نمایش
  const nomineeCode = buildNomineeCode(form.personKind, form.detailClass, form.nationalId, form.exclusiveCode, form.suggestedCode);

  const isLegal   = form.personKind === "A";
  const isNatural = NATURAL_PERSON_KINDS.includes(form.personKind);
  const needsNationalId = !NO_NATIONAL_ID_KINDS.includes(form.personKind);

  function set(field) {
    return (e) => {
      const val = e.target.type === "checkbox" ? e.target.checked : e.target.value;
      setForm((f) => {
        const next = { ...f, [field]: val };
        // ریست کامل طبقه‌بندی وقتی نوع شخص عوض شد
        if (field === "personKind") {
          const classes = getClasses(val);
          next.personClass = classes[0]?.value ?? "";
          const isTwoLevel = TWO_LEVEL_KINDS.includes(val);
          if (isTwoLevel) {
            // C و D: ریزطبقه ندارند، جزءطبقه مستقیم از طبقه
            next.subClass = "";
            const details = getDetailClasses(val, next.personClass, "");
            next.detailClass = details[0]?.value ?? "";
          } else {
            const subs = getSubClasses(val, next.personClass);
            next.subClass = subs[0]?.value ?? "";
            const details = getDetailClasses(val, next.personClass, next.subClass);
            next.detailClass = details[0]?.value ?? "";
          }
        }
        // ریست ریزطبقه و جزءطبقه وقتی طبقه عوض شد
        if (field === "personClass") {
          const isTwoLevel = TWO_LEVEL_KINDS.includes(f.personKind);
          if (isTwoLevel) {
            next.subClass = "";
            const details = getDetailClasses(f.personKind, val, "");
            next.detailClass = details[0]?.value ?? "";
          } else {
            const subs = getSubClasses(f.personKind, val);
            next.subClass    = subs[0]?.value ?? "";
            const details    = getDetailClasses(f.personKind, val, subs[0]?.value ?? "");
            next.detailClass = details[0]?.value ?? "";
          }
        }
        // ریست جزءطبقه وقتی ریزطبقه عوض شد (فقط برای A و B)
        if (field === "subClass") {
          const details    = getDetailClasses(f.personKind, f.personClass, val);
          next.detailClass = details[0]?.value ?? "";
        }
        return next;
      });
      setSaved(false);
    };
  }

  function handleNew() {
    setForm(INITIAL_FORM);
    setSelected(null);
    setSaved(false);
    setActiveTab("main");
  }

  async function handleSave() {
    if (isLegal ? !form.title.trim() : !form.firstName.trim()) return;
    const formattedNatId = formatNationalId11(form.personKind, form.nationalId);
    const displayTitle = isLegal
      ? form.title
      : `${form.firstName} ${form.lastName}`.trim();
    const record = {
      ...form,
      nationalId: formattedNatId,
      nomineeCode,
      title: displayTitle,
    };
    try {
      if (selected !== null) {
        const res = await api.post(`/api/persons/${selected}`, record);
        if (res.data.success) {
          setList((l) => l.map((r) => r._id === selected ? res.data.data : r));
          setSaved(true);
        }
      } else {
        const res = await api.post("/api/persons", record);
        if (res.data.success) {
          setList((l) => [...l, res.data.data]);
          setSaved(true);
          setSelected(res.data.data._id);
        }
      }
    } catch (err) {
      console.error(err);
      alert(err.response?.data?.message || "خطا در ذخیره‌سازی اطلاعات شخص");
    }
  }

  async function handleDelete() {
    if (selected === null) return;
    if (!confirm("آیا از حذف این شخص مطمئن هستید؟")) return;
    try {
      const res = await api.post(`/api/persons/${selected}` + "/delete");
      if (res.data.success) {
        setList((l) => l.filter((r) => r._id !== selected));
        handleNew();
      }
    } catch (err) {
      console.error(err);
      alert(err.response?.data?.message || "خطا در حذف شخص");
    }
  }

  function handleRowClick(row) {
    setSelected(row._id);
    const kind = row.personKind ?? "A";
    const isTwoLevelRow = TWO_LEVEL_KINDS.includes(kind);
    setForm({
      personKind: kind,
      personClass: row.personClass ?? "31",
      subClass: isTwoLevelRow ? "" : (row.subClass ?? "311"),
      detailClass: row.detailClass ?? "3111",
      exclusiveCode: row.exclusiveCode ?? "",
      suggestedCode: row.suggestedCode ?? "",
      inactive: row.inactive ?? false,
      title: row.title ?? "",
      nationalId: row.nationalId ?? "",
      economicCode: row.economicCode ?? "",
      firstName: row.firstName ?? "",
      lastName: row.lastName ?? "",
      fatherName: row.fatherName ?? "",
      birthDate: row.birthDate ?? "",
      gender: row.gender ?? "male",
      province: row.province ?? "",
      city: row.city ?? "",
      address: row.address ?? "",
      postalCode: row.postalCode ?? "",
      phone: row.phone ?? "",
      sheba: row.sheba ?? "",
      bankName: row.bankName ?? "",
      bankBranch: row.bankBranch ?? "",
      accountNumber: row.accountNumber ?? "",
      taxRegStartDate: row.taxRegStartDate ?? "",
      taxRegEndDate: row.taxRegEndDate ?? "",
      vatRegistered: row.vatRegistered ?? false,
      vatBase: row.vatBase ?? "",
      paymentLimitationType: row.paymentLimitationType ?? "none",
      maxPaymentAmount: row.maxPaymentAmount ?? "",
      altTitle: row.altTitle ?? "",
      position: row.position ?? "",
    });
    setSaved(false);
    setActiveTab("main");
  }

  const filtered = useMemo(() => {
    if (!search || !search.trim()) return list;
    const q = normalizePersianText(search);
    return list.filter((r) => {
      const title = normalizePersianText(r.title);
      const firstName = normalizePersianText(r.firstName);
      const lastName = normalizePersianText(r.lastName);
      const fullName = normalizePersianText(`${r.firstName || ""} ${r.lastName || ""}`);
      const nationalId = normalizePersianText(r.nationalId);
      const nomineeCode = normalizePersianText(r.nomineeCode);
      const economicCode = normalizePersianText(r.economicCode);
      const detailClass = normalizePersianText(r.detailClass);
      const sheba = normalizePersianText(r.sheba);

      return (
        title.includes(q) ||
        firstName.includes(q) ||
        lastName.includes(q) ||
        fullName.includes(q) ||
        nationalId.includes(q) ||
        nomineeCode.includes(q) ||
        economicCode.includes(q) ||
        detailClass.includes(q) ||
        sheba.includes(q)
      );
    });
  }, [list, search]);

  return (
    <PageShell>
      <PageHeader title="تعریف اشخاص" description="تعریف اشخاص حقیقی و حقوقی">
        {saved && <span className="text-sm font-medium text-emerald-600 animate-in fade-in">✓ ثبت شد</span>}
      </PageHeader>

      {/* تب‌ها */}
      <div className="flex border-b mb-0 gap-0">
        {TABS.map((t) => (
          <button key={t.key} onClick={() => setActiveTab(t.key)}
            className={cn(
              "px-4 py-2 text-sm font-medium transition-colors border-b-2 -mb-px",
              activeTab === t.key
                ? "border-primary text-primary"
                : "border-transparent text-muted-foreground hover:text-foreground"
            )}>
            {t.label}
          </button>
        ))}
      </div>

      <Card className="rounded-tl-none rounded-tr-none border-t-0">
        <CardContent className="pt-5">

          {/* ══════════ تب اطلاعات اصلی ══════════ */}
          {activeTab === "main" && (
            <div className="space-y-5">

              {/* ── بخش طبقه‌بندی NomineeCode ── */}
              <div className="rounded-xl border bg-muted/20 p-4">
                <p className="text-xs font-bold text-primary mb-3 uppercase tracking-wide">طبقه‌بندی اشخاص (NomineeCode)</p>
                <div className="grid grid-cols-2 gap-x-6 gap-y-3 md:grid-cols-4">

                  <Field label="نوع شخص" required>
                    <StyledSelect
                      value={form.personKind}
                      onChange={set("personKind")}
                      options={PERSON_KIND_OPTIONS}
                    />
                  </Field>

                  <Field label="طبقه اشخاص" required>
                    <StyledSelect
                      value={form.personClass}
                      onChange={set("personClass")}
                      options={classOptions}
                    />
                  </Field>

                  {!isTwoLevel && (
                    <Field label="ریزطبقه" required>
                      <StyledSelect
                        value={form.subClass}
                        onChange={set("subClass")}
                        options={subClassOptions}
                        disabled={!subClassOptions.length}
                      />
                    </Field>
                  )}

                  <Field label="جزءطبقه" required={!isTwoLevel}>
                    <StyledSelect
                      value={form.detailClass}
                      onChange={set("detailClass")}
                      options={detailOptions}
                      disabled={!detailOptions.length}
                    />
                  </Field>

                  <Field label="کد / شناسه ملی" required>
                    <Input
                      value={form.nationalId}
                      onChange={set("nationalId")}
                      className="h-8 text-sm font-mono"
                      dir="ltr"
                      maxLength={11}
                      placeholder="۱۰ رقم"
                    />
                  </Field>

                  <Field label="کد اقتصادی">
                    <Input
                      value={form.economicCode}
                      onChange={set("economicCode")}
                      className="h-8 text-sm font-mono"
                      dir="ltr"
                      placeholder="12 رقم"
                    />
                  </Field>

                  <Field label="عنوان سرفصل / کد">
                    <Input
                      value={form.altTitle}
                      onChange={set("altTitle")}
                      className="h-8 text-sm"
                    />
                  </Field>
                </div>
              </div>

              {/* ── اطلاعات هویتی ── */}
              <div className="rounded-xl border bg-muted/20 p-4">
                <p className="text-xs font-bold text-primary mb-3 uppercase tracking-wide">
                  {isLegal ? "اطلاعات هویتی - شخص حقوقی" : `اطلاعات هویتی - شخص حقیقی (نوع ${form.personKind})`}
                </p>
                <div className="grid grid-cols-2 gap-x-6 gap-y-3 md:grid-cols-4">
                  {isLegal ? (
                    <>
                      <Field label="نام / عنوان شرکت یا سازمان" required col={2}>
                        <Input value={form.title} onChange={set("title")} className="h-8 text-sm" placeholder="نام کامل شخص حقوقی" />
                      </Field>
                      <Field label="نام مخفف / برند">
                        <Input value={form.altTitle} onChange={set("altTitle")} className="h-8 text-sm" />
                      </Field>
                      <Field label="سمت نماینده">
                        <Input value={form.position} onChange={set("position")} className="h-8 text-sm" />
                      </Field>
                    </>
                  ) : (
                    <>
                      <Field label="نام" required>
                        <Input value={form.firstName} onChange={set("firstName")} className="h-8 text-sm" />
                      </Field>
                      <Field label="نام خانوادگی" required>
                        <Input value={form.lastName} onChange={set("lastName")} className="h-8 text-sm" />
                      </Field>
                      <Field label="نام پدر">
                        <Input value={form.fatherName} onChange={set("fatherName")} className="h-8 text-sm" />
                      </Field>
                      <Field label="تاریخ تولد">
                        <PersianDatePicker value={form.birthDate} onChange={set("birthDate")} className="h-8" placeholder="۱۳۶۰/۰۱/۰۱" />
                      </Field>
                      <Field label="جنسیت">
                        <StyledSelect
                          value={form.gender}
                          onChange={set("gender")}
                          options={[{ value: "male", label: "مرد" }, { value: "female", label: "زن" }]}
                        />
                      </Field>
                      <Field label="سمت / شغل">
                        <Input value={form.position} onChange={set("position")} className="h-8 text-sm" />
                      </Field>
                    </>
                  )}
                </div>
              </div>

              {/* ── آدرس و تماس ── */}
              <div className="rounded-xl border bg-muted/20 p-4">
                <p className="text-xs font-bold text-primary mb-3 uppercase tracking-wide">آدرس و اطلاعات تماس</p>
                <div className="grid grid-cols-2 gap-x-6 gap-y-3 md:grid-cols-4">
                  <Field label="استان">
                    <Input value={form.province} onChange={set("province")} className="h-8 text-sm" />
                  </Field>
                  <Field label="شهر">
                    <Input value={form.city} onChange={set("city")} className="h-8 text-sm" />
                  </Field>
                  <Field label="کد پستی">
                    <Input value={form.postalCode} onChange={set("postalCode")} className="h-8 text-sm font-mono" dir="ltr" maxLength={10} />
                  </Field>
                  <Field label="تلفن">
                    <Input value={form.phone} onChange={set("phone")} className="h-8 text-sm font-mono" dir="ltr" />
                  </Field>
                  <Field label="آدرس کامل" col={2}>
                    <Input value={form.address} onChange={set("address")} className="h-8 text-sm" />
                  </Field>
                </div>
              </div>

              {/* ── محدودیت پرداخت ── */}
              <div className="rounded-xl border bg-muted/20 p-4">
                <p className="text-xs font-bold text-primary mb-3 uppercase tracking-wide">محدودیت پرداخت</p>
                <div className="flex flex-wrap items-center gap-6">
                  {[
                    { v: "none", label: "ندارد" },
                    { v: "has",  label: "دارد" },
                    { v: "exempt", label: "معاف" },
                  ].map(({ v, label }) => (
                    <label key={v} className="flex items-center gap-2 text-sm cursor-pointer">
                      <input
                        type="radio" name="payLimit" value={v}
                        checked={form.paymentLimitationType === v}
                        onChange={set("paymentLimitationType")}
                        className="accent-primary"
                      />
                      {label}
                    </label>
                  ))}
                  {form.paymentLimitationType === "has" && (
                    <Field label="حداکثر مبلغ پرداخت (ریال)">
                      <Input
                        value={form.maxPaymentAmount}
                        onChange={set("maxPaymentAmount")}
                        className="h-8 text-sm font-mono w-40"
                        dir="ltr"
                      />
                    </Field>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* ══════════ تب اطلاعات بانکی و مالیاتی ══════════ */}
          {activeTab === "bank" && (
            <div className="space-y-5">
              {/* بانکی */}
              <div className="rounded-xl border bg-muted/20 p-4">
                <p className="text-xs font-bold text-primary mb-3 uppercase tracking-wide">اطلاعات بانکی</p>
                <div className="grid grid-cols-2 gap-x-6 gap-y-3 md:grid-cols-4">
                  <Field label="شماره شبا (IBAN)">
                    <ShebaInput
                      value={form.sheba}
                      onChange={set("sheba")}
                    />
                  </Field>
                  <Field label="نام بانک">
                    <Input value={form.bankName} onChange={set("bankName")} className="h-8 text-sm" />
                  </Field>
                  <Field label="نام شعبه">
                    <Input value={form.bankBranch} onChange={set("bankBranch")} className="h-8 text-sm" />
                  </Field>
                  <Field label="شماره حساب">
                    <Input value={form.accountNumber} onChange={set("accountNumber")} className="h-8 text-sm font-mono" dir="ltr" />
                  </Field>
                </div>
              </div>

              {/* مالیاتی */}
              <div className="rounded-xl border bg-muted/20 p-4">
                <p className="text-xs font-bold text-primary mb-3 uppercase tracking-wide">اطلاعات مالیاتی</p>
                <div className="grid grid-cols-2 gap-x-6 gap-y-3 md:grid-cols-4">
                  <Field label="تاریخ شروع ثبت‌نام مالیاتی">
                    <PersianDatePicker
                      value={form.taxRegStartDate}
                      onChange={set("taxRegStartDate")}
                      className="h-8"
                      placeholder="۱۴۰۳/۰۱/۰۱"
                    />
                  </Field>
                  <Field label="تاریخ پایان ثبت‌نام مالیاتی">
                    <PersianDatePicker
                      value={form.taxRegEndDate}
                      onChange={set("taxRegEndDate")}
                      className="h-8"
                      placeholder="۱۴۰۳/۱۲/۲۹"
                    />
                  </Field>
                  <Field label="مشمول ارزش افزوده">
                    <label className="flex items-center gap-2 text-sm cursor-pointer pt-1">
                      <input
                        type="checkbox"
                        checked={form.vatRegistered}
                        onChange={set("vatRegistered")}
                        className="rounded accent-primary"
                      />
                      بله
                    </label>
                  </Field>
                  {form.vatRegistered && (
                    <Field label="مبنای ارزش افزوده (%)">
                      <Input
                        value={form.vatBase}
                        onChange={set("vatBase")}
                        className="h-8 text-sm"
                        placeholder="۹"
                        dir="ltr"
                      />
                    </Field>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* ══════════ تب عامل ذیحساب ══════════ */}
          {activeTab === "agent" && (
            <div className="flex flex-col items-center justify-center py-16 text-sm text-muted-foreground gap-3">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-muted">
                <Save className="h-5 w-5 text-muted-foreground" />
              </div>
              <p>ابتدا شخص را ثبت کنید، سپس اطلاعات عامل ذیحساب را تکمیل نمایید.</p>
            </div>
          )}

          {/* ══════════ تب طرف قرارداد ══════════ */}
          {activeTab === "contract" && (
            <div className="flex flex-col items-center justify-center py-16 text-sm text-muted-foreground gap-3">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-muted">
                <Save className="h-5 w-5 text-muted-foreground" />
              </div>
              <p>ابتدا شخص را ثبت کنید، سپس اطلاعات طرف قرارداد را تکمیل نمایید.</p>
            </div>
          )}

          {/* ── دکمه‌های عملیاتی ── */}
          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t pt-4">
            <div className="flex gap-2 flex-wrap">
              <Button variant="outline" size="sm" disabled={selected === null}>انتخاب عامل پرداخت</Button>
              <Button variant="outline" size="sm" disabled={selected === null}>انتخاب عامل روی فرم و جزء فصل</Button>
              <Button variant="outline" size="sm" disabled={selected === null}>جایگزینی اشخاص</Button>
            </div>
            <div className="flex gap-2">
              <input
                ref={importRef}
                type="file"
                accept=".xlsx,.xls,.xlsm"
                className="hidden"
                onChange={handleFileUpload}
              />
              <Button
                variant="outline"
                size="sm"
                className="gap-1 bg-emerald-50 text-emerald-700 border-emerald-300 hover:bg-emerald-100 font-medium"
                onClick={() => importRef.current?.click()}
                disabled={loading}
              >
                <Upload className="h-4 w-4 ml-1" /> آپلود اکسل
              </Button>
              <Button variant="outline" size="sm" onClick={() => printTable("#persons-print-area", "لیست اشخاص")}>
                <Printer className="h-4 w-4 ml-1" /> چاپ
              </Button>
              <Button variant="outline" size="sm" onClick={handleExportExcel}>
                <FileDown className="h-4 w-4 ml-1" /> اکسل
              </Button>
              <Button variant="outline" size="sm" onClick={handleDelete} disabled={selected === null}>
                <Trash2 className="h-4 w-4 ml-1" /> حذف
              </Button>
              {list.length > 0 && (
                <Button variant="outline" size="sm" className="text-destructive hover:bg-destructive/10 border-destructive/30" onClick={handleClearAll}>
                  <Trash2 className="h-4 w-4 ml-1" /> حذف همه
                </Button>
              )}
              <Button variant="outline" size="sm" onClick={handleNew}>
                <Plus className="h-4 w-4 ml-1" /> جدید
              </Button>
              <Button size="sm" onClick={handleSave}
                disabled={isLegal ? !form.title.trim() : !form.firstName.trim()}>
                <Save className="h-4 w-4 ml-1" /> ثبت
              </Button>
            </div>
          </div>
          {toastMsg && (
            <div className="mt-3 p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-lg text-xs font-semibold">
              ✓ {toastMsg}
            </div>
          )}
        </CardContent>
      </Card>

      {/* ─── جدول جستجو و لیست ─────────────────────────────────────────── */}
      <Card className="mt-4">
        <CardContent className="pt-4">
          <div className="mb-3 flex items-center gap-2">
            <div className="relative flex-1 max-w-md">
              <Search className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                placeholder="جستجو بر اساس نام، کد ملی، کد اقتصادی، NomineeCode..."
                className="pr-9 h-8 text-sm"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <Button variant="outline" size="sm" onClick={() => setSearch("")}>پاک کردن</Button>
            <span className="text-xs text-muted-foreground mr-auto">{filtered.length} رکورد</span>
          </div>

          <div className="overflow-x-auto rounded-lg border" id="persons-print-area">
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/50">
                  <TableHead className="text-xs font-bold whitespace-nowrap">NomineeCode (16 کاراکتر)</TableHead>
                  <TableHead className="text-xs font-bold">نوع</TableHead>
                  <TableHead className="text-xs font-bold">جزءطبقه</TableHead>
                  <TableHead className="text-xs font-bold">نام / عنوان</TableHead>
                  <TableHead className="text-xs font-bold">کد / شناسه ملی</TableHead>
                  <TableHead className="text-xs font-bold">کد اقتصادی</TableHead>
                  <TableHead className="text-xs font-bold">شماره شبا</TableHead>
                  <TableHead className="text-xs font-bold">استان</TableHead>
                  <TableHead className="text-xs font-bold">شهر</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={9} className="py-8 text-center text-muted-foreground text-sm">
                      رکوردی یافت نشد
                    </TableCell>
                  </TableRow>
                ) : filtered.map((row) => (
                  <TableRow
                    key={row._id}
                    onClick={() => handleRowClick(row)}
                    className={cn(
                      "cursor-pointer transition-colors",
                      selected === row._id
                        ? "bg-primary/10 hover:bg-primary/15"
                        : "hover:bg-muted/40"
                    )}
                  >
                    <TableCell className="font-mono text-xs whitespace-nowrap">{row.nomineeCode}</TableCell>
                    <TableCell>
                      <Badge
                        variant={row.personKind === "A" ? "default" : "secondary"}
                        className="text-xs"
                      >
                        {row.personKind === "A" ? "حقوقی"
                          : row.personKind === "B" ? "حقیقی"
                          : row.personKind === "C" ? "حقیقی ایرانی"
                          : row.personKind === "D" ? "حقیقی خارجی"
                          : row.personKind}
                      </Badge>
                    </TableCell>
                    <TableCell className="font-mono text-xs">{row.detailClass}</TableCell>
                    <TableCell className="text-sm font-medium max-w-[200px] truncate">{row.title}</TableCell>
                    <TableCell className="font-mono text-xs whitespace-nowrap">{row.nationalId || "—"}</TableCell>
                    <TableCell className="font-mono text-xs whitespace-nowrap">{row.economicCode || "—"}</TableCell>
                    <TableCell className="font-mono text-xs dir-ltr text-left" title={row.sheba ? `IR ${formatShebaDigits(row.sheba)}` : ""}>
                      {row.sheba ? (
                        <div className="flex items-center gap-1.5">
                          <span className="text-[10px] font-bold text-primary/80">IR</span>
                          <span className="font-mono text-xs">{formatShebaDigits(row.sheba)}</span>
                        </div>
                      ) : "—"}
                    </TableCell>
                    <TableCell className="text-xs whitespace-nowrap">{row.province || "—"}</TableCell>
                    <TableCell className="text-xs whitespace-nowrap">{row.city || "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
    </PageShell>
  );
}
