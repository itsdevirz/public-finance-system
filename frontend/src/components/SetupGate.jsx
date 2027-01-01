import React, { useEffect, useMemo, useState } from "react";
import {
  Building2, CalendarDays, Users, CheckCircle2,
  Loader2, ShieldCheck, AlertCircle, Landmark, ArrowLeft,
} from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAuth } from "@/context/AuthContext";
import { useDepartment } from "@/context/DepartmentContext";
import { useFiscalYear } from "@/context/FiscalYearContext";
import api from "@/api";
import { cn } from "@/lib/utils";
import personTypesData from "@/data/sanamaTypes.json";

// ─── نوع‌های دومرحله‌ای (بدون ریزطبقه) و نوع‌های بدون نیاز به کد ملی ──────────
const TWO_LEVEL_KINDS = ["C", "D"];
const NO_NATIONAL_ID_KINDS = ["C", "D"];

function getSectionByKind(kind) {
  return personTypesData.personTypes.find((s) => s.type === kind) ?? null;
}
function getClasses(kind) {
  const section = getSectionByKind(kind);
  if (!section) return [];
  return (section.children || []).map((c) => ({ value: c.code, label: `${c.code} - ${c.title}` }));
}
function getSubClasses(kind, classCode) {
  if (!classCode || TWO_LEVEL_KINDS.includes(kind)) return [];
  const section = getSectionByKind(kind);
  if (!section) return [];
  for (const c of section.children || []) {
    if (c.code === classCode) {
      return (c.children || []).map((s) => ({ value: s.code, label: `${s.code} - ${s.title}` }));
    }
  }
  return [];
}
function getDetailClasses(kind, classCode, subCode) {
  if (!classCode) return [];
  const section = getSectionByKind(kind);
  if (!section) return [];
  if (TWO_LEVEL_KINDS.includes(kind)) {
    for (const c of section.children || []) {
      if (c.code === classCode) {
        return (c.children || []).map((d) => ({ value: d.code, label: `${d.code} - ${d.title}` }));
      }
    }
    return [];
  }
  if (!subCode) return [];
  for (const c of section.children || []) {
    if (c.code !== classCode) continue;
    for (const s of c.children || []) {
      if (s.code === subCode) {
        return (s.children || []).map((d) => ({ value: d.code, label: `${d.code} - ${d.title}` }));
      }
    }
  }
  return [];
}

const selectCls =
  "h-9 w-full rounded-md border border-input bg-background px-2 text-xs text-right focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

/**
 * دروازهٔ راه‌اندازی اولیه: تا «سازمان/اداره»، «دورهٔ مالی» و «اشخاص» هرکدام حداقل
 * یک رکورد نداشته باشند، بقیهٔ برنامه مات و غیرفعال می‌ماند و این ویزارد مرحله‌به‌مرحله
 * اطلاعات را می‌گیرد. به‌محض تکمیل هر سه، برنامه به‌حالت عادی برمی‌گردد.
 */
export default function SetupGate({ children }) {
  const { user } = useAuth();
  const {
    departments, loading: depLoading,
    refreshDepartments, setSelectedDepartmentId,
  } = useDepartment();
  const {
    fiscalYears, loading: fyLoading,
    refreshFiscalYears, setSelectedFiscalYear,
  } = useFiscalYear();

  const [persons, setPersons] = useState([]);
  const [personsLoading, setPersonsLoading] = useState(true);

  const loadPersons = async () => {
    try {
      const res = await api.get("/api/persons");
      setPersons(Array.isArray(res.data?.data) ? res.data.data : []);
    } catch {
      setPersons([]);
    } finally {
      setPersonsLoading(false);
    }
  };

  useEffect(() => {
    if (!user) { setPersonsLoading(false); return; }
    let mounted = true;
    (async () => {
      try {
        const res = await api.get("/api/persons");
        if (mounted) setPersons(Array.isArray(res.data?.data) ? res.data.data : []);
      } catch {
        if (mounted) setPersons([]);
      } finally {
        if (mounted) setPersonsLoading(false);
      }
    })();
    return () => { mounted = false; };
  }, [user]);

  const [activeKey, setActiveKey] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  // فرم‌ها
  const [org, setOrg] = useState({ code: "", name: "", managerName: "", phone: "", nationalId: "" });
  const [fy, setFy] = useState({ year: "", title: "" });
  const [person, setPerson] = useState({
    personKind: "A", personClass: "", subClass: "", detailClass: "",
    title: "", nationalId: "", exclusiveCode: "",
  });

  const steps = useMemo(() => ([
    { key: "org", label: "تعریف سازمان / اداره", icon: Building2, done: (departments?.length || 0) > 0 },
    { key: "fiscal", label: "تعریف دورهٔ مالی", icon: CalendarDays, done: (fiscalYears?.length || 0) > 0 },
    { key: "person", label: "تعریف اشخاص", icon: Users, done: (persons?.length || 0) > 0 },
  ]), [departments, fiscalYears, persons]);

  const allDone = steps.every((s) => s.done);
  const loading = depLoading || fyLoading || personsLoading;

  const pending = steps.filter((s) => !s.done);
  const currentKey = pending.some((s) => s.key === activeKey) ? activeKey : (pending[0]?.key ?? null);

  // اگر همه تعریف شده باشند، برنامه عادی و بدون هیچ پوششی نمایش داده می‌شود
  if (allDone) return <>{children}</>;

  const classes = getClasses(person.personKind);
  const subClasses = getSubClasses(person.personKind, person.personClass);
  const detailClasses = getDetailClasses(person.personKind, person.personClass, person.subClass);

  const handleCreateOrg = async () => {
    if (!org.code.trim() || !org.name.trim()) {
      setError("کد و نام سازمان/اداره الزامی است.");
      return;
    }
    setSaving(true); setError("");
    try {
      const res = await api.post("/api/departments", {
        code: org.code.trim(),
        name: org.name.trim(),
        managerName: org.managerName.trim(),
        phone: org.phone.trim(),
        nationalId: org.nationalId.trim(),
        isDefault: true,
        isActive: true,
      });
      const created = res.data?.data;
      if (created) setSelectedDepartmentId(created._id || created.code);
      await refreshDepartments?.();
      setOrg({ code: "", name: "", managerName: "", phone: "", nationalId: "" });
      setActiveKey(null);
    } catch (err) {
      setError(err.response?.data?.message || "خطا در ثبت سازمان/اداره.");
    } finally {
      setSaving(false);
    }
  };

  const handleCreateFiscal = async () => {
    const y = String(fy.year).trim();
    if (!/^\d{4}$/.test(y)) { setError("سال مالی باید عدد ۴ رقمی باشد، مثلاً ۱۴۰۵."); return; }
    if (!fy.title.trim()) { setError("عنوان دورهٔ مالی الزامی است."); return; }
    setSaving(true); setError("");
    try {
      await api.post("/api/fiscal-years", { year: Number(y), title: fy.title.trim() });
      await refreshFiscalYears?.();
      setSelectedFiscalYear(y);
      setFy({ year: "", title: "" });
      setActiveKey(null);
    } catch (err) {
      setError(err.response?.data?.message || "خطا در ثبت دورهٔ مالی.");
    } finally {
      setSaving(false);
    }
  };

  const handleCreatePerson = async () => {
    const kind = person.personKind;
    if (!person.personClass || !person.detailClass) { setError("طبقه و جزءطبقه را انتخاب کنید."); return; }
    if (!TWO_LEVEL_KINDS.includes(kind) && !person.subClass) { setError("ریزطبقه را انتخاب کنید."); return; }
    if (!person.title.trim()) { setError("عنوان شخص الزامی است."); return; }
    if (NO_NATIONAL_ID_KINDS.includes(kind)) {
      if (!person.exclusiveCode.trim()) { setError("کد اختصاصی/پیشنهادی الزامی است."); return; }
    } else if (!person.nationalId.trim()) {
      setError("شناسه ملی الزامی است."); return;
    }
    const detailClass = person.detailClass;
    const payload = {
      personKind: kind,
      personClass: detailClass.substring(0, 2),
      subClass: TWO_LEVEL_KINDS.includes(kind) ? "" : detailClass.substring(0, 3),
      detailClass,
      title: person.title.trim(),
      nationalId: NO_NATIONAL_ID_KINDS.includes(kind) ? "" : person.nationalId.trim(),
      ...(NO_NATIONAL_ID_KINDS.includes(kind) ? { exclusiveCode: person.exclusiveCode.trim() } : {}),
    };
    setSaving(true); setError("");
    try {
      await api.post("/api/persons", payload);
      await loadPersons();
      setPerson({ personKind: "A", personClass: "", subClass: "", detailClass: "", title: "", nationalId: "", exclusiveCode: "" });
      setActiveKey(null);
    } catch (err) {
      setError(err.response?.data?.message || "خطا در ثبت شخص.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      {/* برنامهٔ اصلی: مات، غیرفعال و غیرقابل‌کلیک تا تکمیل راه‌اندازی */}
      <div
        aria-hidden={!loading}
        className={cn(
          "transition-all duration-500",
          "pointer-events-none select-none blur-[2px] opacity-50",
        )}
      >
        {children}
      </div>

      <div className="fixed inset-0 z-[120] overflow-y-auto bg-slate-950/75 backdrop-blur-[3px]" dir="rtl">
        <div className="min-h-full flex items-start sm:items-center justify-center p-3 sm:p-6">
          <Card className="w-full max-w-3xl border-primary/20 shadow-2xl my-4 overflow-hidden">
            <div className="bg-gradient-to-l from-slate-900 via-slate-900 to-teal-900 text-white p-4 sm:p-5">
              <div className="flex items-center gap-3">
                <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-amber-400/15 border border-amber-300/30 shrink-0">
                  <Landmark className="h-6 w-6 text-amber-300" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-lg font-black">راه‌اندازی اولیهٔ سامانه</h2>
                  <p className="text-[11px] text-slate-300 mt-0.5 leading-relaxed">
                    برای شروع به‌کار، این سه تعریف پایه الزامی است. تا تکمیل نشوند بقیهٔ برنامه مات و غیرفعال می‌ماند.
                  </p>
                </div>
              </div>
            </div>

            <CardContent className="p-4 sm:p-6 space-y-5">
              {loading ? (
                <div className="flex flex-col items-center justify-center gap-3 py-10 text-sm text-muted-foreground">
                  <Loader2 className="h-7 w-7 animate-spin text-primary" />
                  در حال بررسی وضعیت راه‌اندازی سامانه...
                </div>
              ) : (
                <>
                  {/* فهرست سه مرحله */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    {steps.map((s, idx) => {
                      const Icon = s.icon;
                      const isCurrent = s.key === currentKey;
                      return (
                        <button
                          key={s.key}
                          type="button"
                          onClick={() => { if (!s.done) { setActiveKey(s.key); setError(""); } }}
                          disabled={s.done}
                          className={cn(
                            "flex items-center gap-2.5 rounded-xl border p-3 text-right transition-all",
                            s.done
                              ? "border-emerald-200 bg-emerald-50/70 cursor-default"
                              : isCurrent
                                ? "border-amber-400 bg-amber-50 ring-2 ring-amber-400/60 shadow-md"
                                : "border-amber-200 bg-amber-50/50 hover:bg-amber-100/60 cursor-pointer",
                          )}
                        >
                          <span
                            className={cn(
                              "flex h-8 w-8 items-center justify-center rounded-lg shrink-0 text-xs font-black",
                              s.done ? "bg-emerald-500 text-white" : "bg-amber-500 text-white",
                            )}
                          >
                            {s.done ? <CheckCircle2 className="h-4.5 w-4.5" /> : idx + 1}
                          </span>
                          <span className="min-w-0">
                            <span className="flex items-center gap-1 text-xs font-bold text-foreground">
                              <Icon className="h-3.5 w-3.5 text-muted-foreground" />
                              {s.label}
                            </span>
                            <span className={cn("text-[10px] font-semibold", s.done ? "text-emerald-700" : "text-amber-700")}>
                              {s.done ? "تعریف شده" : "نیاز به تعریف"}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {error && (
                    <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2.5 text-xs text-rose-700">
                      <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
                      <span>{error}</span>
                    </div>
                  )}

                  {/* فرم مرحلهٔ جاری */}
                  {currentKey === "org" && (
                    <div className="space-y-3">
                      <div className="flex items-center gap-2 text-sm font-bold text-foreground">
                        <Building2 className="h-4 w-4 text-primary" />
                        مرحلهٔ ۱: سازمان / اداره را تعریف کنید
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div className="space-y-1">
                          <Label className="text-xs font-semibold">کد سازمان/اداره <span className="text-rose-500">*</span></Label>
                          <Input value={org.code} onChange={(e) => setOrg((p) => ({ ...p, code: e.target.value }))} placeholder="مثال: 01" className="h-9 text-xs" />
                        </div>
                        <div className="space-y-1">
                          <Label className="text-xs font-semibold">نام سازمان/اداره <span className="text-rose-500">*</span></Label>
                          <Input value={org.name} onChange={(e) => setOrg((p) => ({ ...p, name: e.target.value }))} placeholder="مثال: اداره کل امور مالی" className="h-9 text-xs" />
                        </div>
                        <div className="space-y-1">
                          <Label className="text-xs font-semibold">نام مدیر (اختیاری)</Label>
                          <Input value={org.managerName} onChange={(e) => setOrg((p) => ({ ...p, managerName: e.target.value }))} className="h-9 text-xs" />
                        </div>
                        <div className="space-y-1">
                          <Label className="text-xs font-semibold">تلفن (اختیاری)</Label>
                          <Input value={org.phone} onChange={(e) => setOrg((p) => ({ ...p, phone: e.target.value }))} dir="ltr" className="h-9 text-xs" />
                        </div>
                        <div className="space-y-1 sm:col-span-2">
                          <Label className="text-xs font-semibold">شناسه ملی سازمان (اختیاری)</Label>
                          <Input value={org.nationalId} onChange={(e) => setOrg((p) => ({ ...p, nationalId: e.target.value }))} dir="ltr" className="h-9 text-xs" />
                        </div>
                      </div>
                    </div>
                  )}

                  {currentKey === "fiscal" && (
                    <div className="space-y-3">
                      <div className="flex items-center gap-2 text-sm font-bold text-foreground">
                        <CalendarDays className="h-4 w-4 text-primary" />
                        مرحلهٔ ۲: دورهٔ مالی را تعریف کنید
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div className="space-y-1">
                          <Label className="text-xs font-semibold">سال مالی (۴ رقمی) <span className="text-rose-500">*</span></Label>
                          <Input value={fy.year} onChange={(e) => setFy((p) => ({ ...p, year: e.target.value }))} placeholder="مثال: 1405" inputMode="numeric" dir="ltr" className="h-9 text-xs" />
                        </div>
                        <div className="space-y-1">
                          <Label className="text-xs font-semibold">عنوان دورهٔ مالی <span className="text-rose-500">*</span></Label>
                          <Input value={fy.title} onChange={(e) => setFy((p) => ({ ...p, title: e.target.value }))} placeholder="مثال: سال مالی ۱۴۰۵" className="h-9 text-xs" />
                        </div>
                      </div>
                    </div>
                  )}

                  {currentKey === "person" && (
                    <div className="space-y-3">
                      <div className="flex items-center gap-2 text-sm font-bold text-foreground">
                        <Users className="h-4 w-4 text-primary" />
                        مرحلهٔ ۳: حداقل یک شخص تعریف کنید
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div className="space-y-1">
                          <Label className="text-xs font-semibold">نوع شخص <span className="text-rose-500">*</span></Label>
                          <select
                            className={selectCls}
                            value={person.personKind}
                            onChange={(e) => setPerson((p) => ({ ...p, personKind: e.target.value, personClass: "", subClass: "", detailClass: "" }))}
                          >
                            {personTypesData.personTypes.map((t) => (
                              <option key={t.type} value={t.type}>{t.type} - {t.title}</option>
                            ))}
                          </select>
                        </div>
                        <div className="space-y-1">
                          <Label className="text-xs font-semibold">طبقه <span className="text-rose-500">*</span></Label>
                          <select
                            className={selectCls}
                            value={person.personClass}
                            onChange={(e) => setPerson((p) => ({ ...p, personClass: e.target.value, subClass: "", detailClass: "" }))}
                          >
                            <option value="">انتخاب طبقه...</option>
                            {classes.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                          </select>
                        </div>
                        {!TWO_LEVEL_KINDS.includes(person.personKind) && (
                          <div className="space-y-1">
                            <Label className="text-xs font-semibold">ریزطبقه <span className="text-rose-500">*</span></Label>
                            <select
                              className={selectCls}
                              value={person.subClass}
                              onChange={(e) => setPerson((p) => ({ ...p, subClass: e.target.value, detailClass: "" }))}
                              disabled={!person.personClass}
                            >
                              <option value="">انتخاب ریزطبقه...</option>
                              {subClasses.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                            </select>
                          </div>
                        )}
                        <div className="space-y-1">
                          <Label className="text-xs font-semibold">جزءطبقه <span className="text-rose-500">*</span></Label>
                          <select
                            className={selectCls}
                            value={person.detailClass}
                            onChange={(e) => setPerson((p) => ({ ...p, detailClass: e.target.value }))}
                            disabled={!person.personClass || (!TWO_LEVEL_KINDS.includes(person.personKind) && !person.subClass)}
                          >
                            <option value="">انتخاب جزءطبقه...</option>
                            {detailClasses.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
                          </select>
                        </div>
                        <div className="space-y-1">
                          <Label className="text-xs font-semibold">عنوان / نام شخص <span className="text-rose-500">*</span></Label>
                          <Input value={person.title} onChange={(e) => setPerson((p) => ({ ...p, title: e.target.value }))} placeholder="نام شخص حقیقی یا عنوان شخص حقوقی" className="h-9 text-xs" />
                        </div>
                        {NO_NATIONAL_ID_KINDS.includes(person.personKind) ? (
                          <div className="space-y-1">
                            <Label className="text-xs font-semibold">کد اختصاصی/پیشنهادی <span className="text-rose-500">*</span></Label>
                            <Input value={person.exclusiveCode} onChange={(e) => setPerson((p) => ({ ...p, exclusiveCode: e.target.value }))} dir="ltr" className="h-9 text-xs" />
                          </div>
                        ) : (
                          <div className="space-y-1">
                            <Label className="text-xs font-semibold">شناسه ملی <span className="text-rose-500">*</span></Label>
                            <Input value={person.nationalId} onChange={(e) => setPerson((p) => ({ ...p, nationalId: e.target.value }))} dir="ltr" className="h-9 text-xs" />
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* دکمهٔ ثبت و ادامه */}
                  <div className="flex items-center justify-between gap-3 border-t pt-4">
                    <span className="text-[11px] text-muted-foreground flex items-center gap-1.5">
                      <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                      پس از ثبت، این مورد به‌صورت خودکار فعال و انتخاب می‌شود.
                    </span>
                    <Button
                      onClick={
                        currentKey === "org" ? handleCreateOrg
                          : currentKey === "fiscal" ? handleCreateFiscal
                            : handleCreatePerson
                      }
                      disabled={saving}
                      className="gap-2 bg-primary hover:bg-primary/90 text-primary-foreground font-bold"
                    >
                      {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowLeft className="h-4 w-4" />}
                      {saving ? "در حال ثبت..." : "ثبت و ادامه"}
                    </Button>
                  </div>
                </>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </>
  );
}
