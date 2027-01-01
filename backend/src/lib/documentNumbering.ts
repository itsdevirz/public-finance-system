import { ObjectId } from "mongodb";
import { getDb } from "../db/index.js";
import type { JournalDocument } from "../db/types.js";

/**
 * شماره‌گذاری واحد اسناد حسابداری (دفتر روزنامه)
 *
 * قاعدهٔ سازمانی: «لیست اسناد» یک ترتیب پیوسته دارد و هر سندی که در هر بخش برنامه
 * تولید می‌شود — دستی، اتوماتیک (الگوهای ثبت)، موافقتنامه/اعتبارات، اصلاحیه، تخصیص،
 * رسید و چک — باید همان شمارهٔ بعدی این ترتیب را بگیرد تا در لیست اسناد با ترتیب
 * درست نمایش داده شود.
 *
 * شماره‌ها به تفکیک «سال مالی» شمرده می‌شوند (روال استاندارد دفاتر) و در صورت
 * مشخص بودن اداره، ترتیب همان اداره ادامه داده می‌شود.
 */

/** شمارهٔ صحیح و خالص (فقط رقم) را برمی‌گرداند؛ در غیر این صورت null. */
function parseSequentialNumber(value: unknown): number | null {
  const raw = String(value ?? "").trim();
  if (!/^\d+$/.test(raw)) return null;
  const n = parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 && n < 100000000 ? n : null;
}

/**
 * فیلتر «اداره» برای اسناد.
 *
 * قاعده: سند از لیست یک اداره پنهان می‌شود فقط اگر صریحاً به ادارهٔ دیگری که هنوز
 * وجود دارد تعلق داشته باشد. سندهای بدون اداره و سندهایی که اداره‌شان حذف شده است
 * نمایش داده می‌شوند تا هیچ سندی از «لیست اسناد» گم نشود.
 */
export async function buildDocumentDepartmentFilter(requestedDeptId?: string) {
  if (!requestedDeptId || requestedDeptId === "all") return null;
  const db = getDb();

  let dept: any = null;
  try {
    dept = ObjectId.isValid(requestedDeptId)
      ? await db.collection("departments").findOne({ _id: new ObjectId(requestedDeptId) })
      : await db.collection("departments").findOne({ code: requestedDeptId });
  } catch (_) {}

  const known: string[] = [];
  try {
    const all = await db.collection("departments").find().project({ code: 1 }).toArray();
    for (const d of all as any[]) {
      known.push(String(d._id));
      if (d.code) known.push(String(d.code));
    }
  } catch (_) {}

  const clauses: any[] = [{ departmentId: requestedDeptId }];
  if (dept?.code) clauses.push({ departmentId: String(dept.code) });
  clauses.push({ departmentId: { $nin: known } });

  return { $or: clauses };
}

export async function getNextDocumentNumber(fiscalYear: number | string, departmentId?: string): Promise<string> {
  const db = getDb();
  const fyNum = Number(fiscalYear) || 1405;
  const fyStr = String(fyNum);

  const query: any = {
    $or: [
      { fiscal_year: fyNum },
      { "rawHeader.fiscalYear": fyStr }
    ]
  };

  if (departmentId && departmentId !== "all") {
    const deptFilter = await buildDocumentDepartmentFilter(departmentId);
    if (deptFilter) query.$and = [deptFilter];
  }

  const docs = await db
    .collection<JournalDocument>("journal_documents")
    .find(query)
    .project({ document_number: 1, rawHeader: 1 })
    .toArray();

  let maxNo = 0;
  for (const d of docs) {
    const num = parseSequentialNumber(d.document_number) ?? parseSequentialNumber(d.rawHeader?.docNo);
    if (num !== null && num > maxNo) {
      maxNo = num;
    }
  }

  return String(maxNo + 1);
}

/**
 * اصلاح شماره‌های قدیمی: سندهایی که شمارهٔ ترتیبی معتبر ندارند (مثلاً `DOC-AGR-000001`)
 * شمارهٔ بعدی خالی همان سال مالی را می‌گیرند. سندهایی که شمارهٔ درست دارند دست‌نخورده می‌مانند.
 */
export async function fixAndMigrateDocumentNumbers(): Promise<{ updated: number }> {
  const db = getDb();
  const docs = await db
    .collection<JournalDocument>("journal_documents")
    .find()
    .sort({ _id: 1 })
    .toArray();

  const fyGroups = new Map<string, JournalDocument[]>();
  for (const doc of docs) {
    const fy = String(doc.fiscal_year || "1405");
    if (!fyGroups.has(fy)) fyGroups.set(fy, []);
    fyGroups.get(fy)!.push(doc);
  }

  let updatedCount = 0;

  for (const [, groupDocs] of fyGroups.entries()) {
    const used = new Set<number>();
    for (const doc of groupDocs) {
      const n = parseSequentialNumber(doc.document_number);
      if (n !== null) used.add(n);
    }

    let candidate = 1;
    for (const doc of groupDocs) {
      if (parseSequentialNumber(doc.document_number) !== null) continue;
      while (used.has(candidate)) candidate++;
      used.add(candidate);
      await db.collection<JournalDocument>("journal_documents").updateOne(
        { _id: doc._id },
        { $set: { document_number: String(candidate) } }
      );
      updatedCount++;
    }
  }

  // ارتقای وضعیت اسناد نهایی شده به «صدور سند قطعی»
  await db.collection<JournalDocument>("journal_documents").updateMany(
    {
      $or: [
        { workflowStep: "FINAL" },
        { status: "تأییدشده" },
        { status: "CONFIRMED" },
        { status: "FINAL" },
      ]
    },
    {
      $set: {
        status: "صدور سند قطعی",
        workflowStep: "FINAL",
        currentAssigneeRole: "تکمیل شده"
      }
    }
  );

  return { updated: updatedCount };
}

/**
 * موافقتنامه‌های تأییدشده‌ای که سند حسابداری‌شان ثبت نشده است را به «لیست اسناد» برمی‌گرداند.
 * فقط برای موافقتنامه‌های قطعی و دارای مبلغ اجرا می‌شود؛ پیش‌نویس‌ها دست‌نخورده می‌مانند.
 */
export async function backfillMissingAgreementDocuments(): Promise<{ created: number }> {
  const db = getDb();
  const agreements = await db
    .collection("agreements")
    .find({ status: "confirmed" })
    .toArray();

  if (!agreements.length) return { created: 0 };

  const ids = agreements.map((a: any) => a._id?.toHexString()).filter(Boolean);
  const existing = await db
    .collection("journal_documents")
    .find({ agreement_id: { $in: ids } })
    .project({ agreement_id: 1 })
    .toArray();
  const have = new Set(existing.map((d: any) => String(d.agreement_id)));

  let created = 0;
  for (const agr of agreements as any[]) {
    const key = agr._id?.toHexString();
    if (!key || have.has(key)) continue;

    const amount = Number(agr.total_amount) || 0;
    if (amount <= 0) continue;

    const isCapital = agr.credit_category === "capital";
    const debtorCode = isCapital ? "92002" : "92001";
    const creditorCode = isCapital ? "91002" : "91001";
    const debtorName = isCapital ? "اعتبارات تملک دارایی‌های سرمایه‌ای" : "اعتبارات هزینه‌ای";
    const creditorName = isCapital ? "طرف اعتبارات تملک دارایی‌های سرمایه‌ای" : "طرف اعتبارات هزینه‌ای";
    const sourceType = String(agr.source_type || "1");
    const sourceTitle = sourceType === "2" ? "منبع اختصاصی" : "منبع عمومی";
    const fiscalYear = Number(agr.fiscal_year) || 1405;

    try {
      const document_number = await getNextDocumentNumber(fiscalYear, agr.departmentId);
      await db.collection("journal_documents").insertOne({
        document_number,
        document_type: "BUDGET_AGREEMENT",
        fiscal_year: fiscalYear,
        status: "ثبت اولیه",
        workflowStep: "REGULATOR",
        currentAssigneeRole: "تنظیم حساب",
        rejectionCount: 0,
        isPermanentlyRejected: false,
        workflowHistory: [{ action: "CREATE", user: agr.createdBy || "سیستم", date: new Date().toISOString(), toStep: "REGULATOR" }],
        ...(agr.departmentId ? { departmentId: agr.departmentId } : {}),
        document_date: new Date().toLocaleDateString("fa-IR"),
        description: `سند حسابداری خودکار موافقتنامه بودجه (${sourceTitle}): ${agr.title || agr.agreement_number}`,
        agreement_id: key,
        base_code: agr.base_code || "",
        source_type: sourceType,
        credit_category: agr.credit_category || "expense",
        lines: [
          {
            account_code: debtorCode,
            account_name: `${debtorName} (${sourceTitle})`,
            debit: amount,
            credit: 0,
            is_budgetary: true,
            source_type: sourceType,
            source_title: sourceTitle
          },
          {
            account_code: creditorCode,
            account_name: `${creditorName} (${sourceTitle})`,
            debit: 0,
            credit: amount,
            is_budgetary: true,
            source_type: sourceType,
            source_title: sourceTitle
          }
        ],
        created_at: new Date().toISOString()
      });
      created++;
    } catch (err) {
      console.error("Agreement document backfill error:", err);
    }
  }

  return { created };
}
