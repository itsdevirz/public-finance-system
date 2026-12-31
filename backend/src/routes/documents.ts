import { Hono } from "hono";
import { ObjectId } from "mongodb";
import { getDb } from "../db/index.js";
import { resolveRolePermissions } from "../lib/rolePermissions.js";
import type { JournalDocument, JournalLine } from "../db/types.js";
import { decryptDocument } from "../lib/crypto.js";
import { serialize } from "../lib/helpers.js";
import { canCreateDocument, getRoleFlags, previousStepFor, FINAL_STATUSES } from "../lib/documentWorkflow.js";

import sanamaCodes from "../data/sanamaCodes.json";

// ── نقشه ماهیت کدها — یک‌بار در startup ساخته می‌شود ─────────────────────────
const natureMap = new Map<string, "debit" | "credit" | "both">();
for (const group of sanamaCodes.groups ?? []) {
  for (const account of group.accounts ?? []) {
    for (const child of account.children ?? []) {
      if (child.code && child.nature) {
        natureMap.set(String(child.code), child.nature as "debit" | "credit" | "both");
      }
    }
  }
}

const CONTRA_ASSET_CODES = new Set(["14551", "15020", "15040", "15045", "15050", "16040", "16050"]);

function getAccountNature(code: string): "debit" | "credit" | "both" {
  const cleanCode = String(code).trim();
  if (CONTRA_ASSET_CODES.has(cleanCode)) return "credit";

  const explicit = natureMap.get(cleanCode);
  if (explicit) return explicit;

  const firstDigit = cleanCode.charAt(0);
  const first3 = cleanCode.substring(0, 3);

  if (firstDigit === "1") return "debit";
  if (firstDigit === "2") return "credit";
  if (firstDigit === "3") return "credit";
  if (firstDigit === "4") return "credit";
  if (firstDigit === "5" || firstDigit === "6") return "debit";
  if (firstDigit === "7") return "both";

  if (first3 === "810" || ["910", "915", "920", "925", "930", "935", "940", "950"].includes(first3)) {
    return "debit";
  }
  if (first3 === "820" || ["960", "970", "980", "990"].includes(first3)) {
    return "credit";
  }

  return "both";
}

const router = new Hono();

// ── تابع مشترک اعتبارسنجی مانده حساب — با MongoDB Aggregation ─────────────────
async function validateAccountBalances(
  newLines: JournalLine[],
  excludeId?: string
): Promise<{ valid: false; message: string; error_code: string; account_code: string; total_debit: number; total_credit: number; excess: number } | { valid: true }> {
  if (!newLines.length) return { valid: true };

  // فقط کدهایی که ماهیت محدود (debit یا credit) دارند بررسی می‌شوند
  const codesInDoc = [...new Set(newLines.map(l => String(l.account_code || (l as any).subAccount || "").trim()))].filter(Boolean);
  const restrictedCodes = codesInDoc.filter(c => {
    const n = getAccountNature(c);
    return n === "debit" || n === "credit";
  });

  if (!restrictedCodes.length) return { valid: true };

  const db = getDb();

  // یک Aggregation Pipeline برای همه کدها — یک query به MongoDB
  const matchStage: Record<string, unknown> = {
    status: { $ne: "CANCELLED" },
    "lines.account_code": { $in: restrictedCodes },
  };
  if (excludeId && ObjectId.isValid(excludeId)) {
    matchStage["_id"] = { $ne: new ObjectId(excludeId) };
  }

  const pipeline = [
    { $match: matchStage },
    { $unwind: "$lines" },
    {
      $match: {
        $expr: {
          $in: [
            { $ifNull: ["$lines.account_code", "$lines.subAccount"] },
            restrictedCodes
          ]
        }
      }
    },
    {
      $group: {
        _id: { $ifNull: ["$lines.account_code", "$lines.subAccount"] },
        histDebit: { $sum: "$lines.debit" },
        histCredit: { $sum: "$lines.credit" },
      },
    },
  ];

  const historyResult = await db
    .collection<JournalDocument>("journal_documents")
    .aggregate(pipeline)
    .toArray();

  // ساخت نقشه موجودی تاریخی
  const histMap = new Map<string, { debit: number; credit: number }>();
  for (const row of historyResult) {
    histMap.set(String(row._id), { debit: row.histDebit ?? 0, credit: row.histCredit ?? 0 });
  }

  for (const code of restrictedCodes) {
    const nature = getAccountNature(code);
    const hist = histMap.get(code) ?? { debit: 0, credit: 0 };

    const newDebit = newLines.filter(l => String(l.account_code || (l as any).subAccount) === code).reduce((s, l) => s + (Number(l.debit) || 0), 0);
    const newCredit = newLines.filter(l => String(l.account_code || (l as any).subAccount) === code).reduce((s, l) => s + (Number(l.credit) || 0), 0);

    const totalDebit = hist.debit + newDebit;
    const totalCredit = hist.credit + newCredit;

    if (nature === "debit" && totalCredit > totalDebit) {
      const excess = totalCredit - totalDebit;
      return {
        valid: false,
        message: `خطا: مانده حساب معین «${code}» دارای ماهیت بدهکار است. جمع بستانکارها (${totalCredit.toLocaleString("fa-IR")} ریال) از جمع بدهکارها (${totalDebit.toLocaleString("fa-IR")} ریال) بیشتر می‌شود. ثبت سند به دلیل ایجاد مانده بستانکار غیرمجاز متوقف شد. مازاد: ${excess.toLocaleString("fa-IR")} ریال`,
        error_code: "CREDIT_EXCEEDS_DEBIT",
        account_code: code,
        total_debit: totalDebit,
        total_credit: totalCredit,
        excess,
      };
    }

    if (nature === "credit" && totalDebit > totalCredit) {
      const excess = totalDebit - totalCredit;
      return {
        valid: false,
        message: `خطا: مانده حساب معین «${code}» دارای ماهیت بستانکار است. جمع بدهکارها (${totalDebit.toLocaleString("fa-IR")} ریال) از جمع بستانکارها (${totalCredit.toLocaleString("fa-IR")} ریال) بیشتر می‌شود. ثبت سند به دلیل ایجاد مانده بدهکار غیرمجاز متوقف شد. مازاد: ${excess.toLocaleString("fa-IR")} ریال`,
        error_code: "DEBIT_EXCEEDS_CREDIT",
        account_code: code,
        total_debit: totalDebit,
        total_credit: totalCredit,
        excess,
      };
    }
  }

  return { valid: true };
}

// POST /api/documents/migrate
router.post("/migrate", async (c) => {
  const db = getDb();
  const docs = await db.collection<JournalDocument>("journal_documents").find().toArray();
  let updated = 0;

  for (const rawDoc of docs) {
    const serialized = serialize(rawDoc as Record<string, unknown>);
    if (!serialized.ciphertext) continue;

    try {
      const decrypted = decryptDocument(serialized);
      const patch: Record<string, unknown> = {};

      if (!serialized.document_date && decrypted.document_date) {
        patch.document_date = decrypted.document_date;
      }

      if ((!serialized.lines || (serialized.lines as unknown[]).length === 0) && decrypted.lines?.length) {
        patch.lines = decrypted.lines;
      }

      if (Object.keys(patch).length > 0) {
        await db.collection<JournalDocument>("journal_documents").updateOne(
          { _id: rawDoc._id },
          { $set: patch }
        );
        updated++;
      }
    } catch { /* skip */ }
  }

  return c.json({ message: `${updated} سند به‌روزرسانی شد`, updated, total: docs.length });
});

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
    let isDef = false;
    let deptCode = "";
    try {
      let dept: any = null;
      if (ObjectId.isValid(departmentId)) {
        dept = await db.collection("departments").findOne({ _id: new ObjectId(departmentId) });
      } else {
        dept = await db.collection("departments").findOne({ code: departmentId });
      }
      if (dept) {
        isDef = Boolean(dept.isDefault);
        deptCode = dept.code;
      }
    } catch (_) {}

    const deptFilter = isDef
      ? {
          $or: [
            { departmentId },
            { departmentId: deptCode },
            { departmentId: { $exists: false } },
            { departmentId: null },
            { departmentId: "" }
          ]
        }
      : {
          $or: [
            { departmentId },
            { departmentId: deptCode }
          ]
        };

    query.$and = [deptFilter];
  }

  const docs = await db
    .collection<JournalDocument>("journal_documents")
    .find(query)
    .project({ document_number: 1, rawHeader: 1 })
    .toArray();

  let maxNo = 0;
  for (const d of docs) {
    const rawNo = String(d.document_number || d.rawHeader?.docNo || "").trim();
    const cleanNum = rawNo.replace(/\D/g, "");
    const num = parseInt(cleanNum, 10);
    if (!isNaN(num) && num > 0 && num < 100000000) {
      if (num > maxNo) {
        maxNo = num;
      }
    }
  }

  return String(maxNo + 1);
}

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
    if (!fyGroups.has(fy)) {
      fyGroups.set(fy, []);
    }
    fyGroups.get(fy)!.push(doc);
  }

  let updatedCount = 0;

  for (const [, groupDocs] of fyGroups.entries()) {
    let seq = 1;
    for (const doc of groupDocs) {
      const currentDocNo = String(doc.document_number || "");
      const targetDocNo = String(seq);

      if (currentDocNo !== targetDocNo || currentDocNo.startsWith("DOC-")) {
        await db.collection<JournalDocument>("journal_documents").updateOne(
          { _id: doc._id },
          { $set: { document_number: targetDocNo } }
        );
        updatedCount++;
      }
      seq++;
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

// GET /api/documents/next-number/:fiscalYear
router.get("/next-number/:fiscalYear", async (c) => {
  const fy = c.req.param("fiscalYear");
  const nextNo = await getNextDocumentNumber(fy);
  return c.json({ success: true, fiscalYear: fy, nextDocumentNumber: nextNo });
});

router.post("/fix-numbers", async (c) => {
  const res = await fixAndMigrateDocumentNumbers();
  return c.json({ success: true, message: `${res.updated} سند شماره‌گذاری شد`, ...res });
});

function syncDocumentWorkflowStep(doc: any) {
  if (!doc) return doc;
  const status = (doc.status || "").trim();
  const history = doc.workflowHistory || [];

  if (doc.isPermanentlyRejected || (doc.rejectionCount || 0) >= 3 || doc.workflowStep === "PERMANENTLY_REJECTED" || status.includes("رد دائم")) {
    doc.workflowStep = "PERMANENTLY_REJECTED";
    doc.currentAssigneeRole = "ابطال‌شده";
    doc.status = "CANCELLED";
    doc.isPermanentlyRejected = true;
  } else if (doc.workflowStep === "ACCOUNTANT" && (doc.rejectionCount || 0) > 0 && (status === "CANCELLED" || status === "ابطال‌شده")) {
    const userDisplay = doc.returnedUser || "تنظیم حساب";
    doc.status = `برگشت از ${userDisplay} (رد ${doc.rejectionCount} از ۳)`;
    doc.currentAssigneeRole = "حسابدار";
    doc.isPermanentlyRejected = false;
  } else if (status === "CONFIRMED" || status === "صدور سند قطعی" || status === "FINAL" || doc.workflowStep === "FINAL" || status === "تأییدشده") {
    doc.workflowStep = "FINAL";
    doc.currentAssigneeRole = "تکمیل شده";
    doc.status = "صدور سند قطعی";
  } else if (doc.workflowStep === "AGENCY_HEAD") {
    doc.status = "در انتظار تأیید رئیس دستگاه";
  } else if (!doc.workflowStep || (history.length === 0 && doc.workflowStep !== "ACCOUNTANT")) {
    doc.workflowStep = "REGULATOR";
    doc.currentAssigneeRole = "تنظیم حساب";
  }
  return doc;
}

let hasCheckedLegacyDocNumbers = false;

// GET /api/documents — با فیلتر اداره و سال مالی
router.get("/", async (c) => {
  const db = getDb();
  if (!hasCheckedLegacyDocNumbers) {
    try {
      const legacyDoc = await db.collection("journal_documents").findOne({ document_number: { $regex: /^DOC-/ } });
      if (legacyDoc) {
        await fixAndMigrateDocumentNumbers();
      }
    } catch (_) {}
    hasCheckedLegacyDocNumbers = true;
  }

  const requestedDeptId = c.req.query("departmentId") || c.req.header("x-department-id");
  const query: any = {};

  if (requestedDeptId && requestedDeptId !== "all") {
    let isDef = false;
    let deptCode = "";
    try {
      let dept: any = null;
      if (ObjectId.isValid(requestedDeptId)) {
        dept = await db.collection("departments").findOne({ _id: new ObjectId(requestedDeptId) });
      } else {
        dept = await db.collection("departments").findOne({ code: requestedDeptId });
      }
      if (dept) {
        isDef = Boolean(dept.isDefault);
        deptCode = dept.code;
      }
    } catch (_) {}

    if (isDef) {
      query.$or = [
        { departmentId: requestedDeptId },
        { departmentId: deptCode },
        { departmentId: { $exists: false } },
        { departmentId: null },
        { departmentId: "" }
      ];
    } else {
      query.$or = [
        { departmentId: requestedDeptId },
        { departmentId: deptCode }
      ];
    }
  }

  const data = await db
    .collection<JournalDocument>("journal_documents")
    .find(query)
    .sort({ _id: -1 })
    .toArray();
  const decrypted = data.map((d) => {
    const doc = decryptDocument(serialize(d as Record<string, unknown>));
    if (doc.document_date && doc.fiscal_year) {
      const fyStr = String(doc.fiscal_year);
      const dateClean = String(doc.document_date).replace(/[۰-۹]/g, ch => "۰۱۲۳۴۵۶۷۸۹".indexOf(ch).toString());
      const parts = dateClean.split("/");
      if (parts.length === 3 && parts[0] !== fyStr) {
        doc.document_date = `${fyStr}/${parts[1].padStart(2, "0")}/${parts[2].padStart(2, "0")}`;
      }
    }
    return syncDocumentWorkflowStep(doc);
  });
  return c.json({ data: decrypted, message: "لیست اسناد" });
});

// GET /api/documents/account-balance/:accountCode — با MongoDB Aggregation
router.get("/account-balance/:accountCode", async (c) => {
  const accountCode = c.req.param("accountCode");
  const excludeId = c.req.query("excludeId");

  const matchStage: Record<string, unknown> = {
    status: { $ne: "CANCELLED" },
    "lines.account_code": accountCode,
  };
  if (excludeId && ObjectId.isValid(excludeId)) {
    matchStage["_id"] = { $ne: new ObjectId(excludeId) };
  }

  const pipeline = [
    { $match: matchStage },
    { $unwind: "$lines" },
    { $match: { "lines.account_code": accountCode } },
    {
      $group: {
        _id: null,
        totalDebit: { $sum: "$lines.debit" },
        totalCredit: { $sum: "$lines.credit" },
      },
    },
  ];

  const result = await getDb()
    .collection<JournalDocument>("journal_documents")
    .aggregate(pipeline)
    .toArray();

  const totalDebit = result[0]?.totalDebit ?? 0;
  const totalCredit = result[0]?.totalCredit ?? 0;

  return c.json({
    accountCode,
    totalDebit,
    totalCredit,
    balance: totalDebit - totalCredit,
  });
});

router.get("/:id", async (c) => {
  const id = c.req.param("id");
  if (!ObjectId.isValid(id)) return c.json({ message: "شناسه نامعتبر" }, 400);
  const doc = await getDb()
    .collection<JournalDocument>("journal_documents")
    .findOne({ _id: new ObjectId(id) });
  if (!doc) return c.json({ message: "سند یافت نشد" }, 404);
  const decrypted = decryptDocument(serialize(doc as Record<string, unknown>));
  if (decrypted.document_date && decrypted.fiscal_year) {
    const fyStr = String(decrypted.fiscal_year);
    const dateClean = String(decrypted.document_date).replace(/[۰-۹]/g, ch => "۰۱۲۳۴۵۶۷۸۹".indexOf(ch).toString());
    const parts = dateClean.split("/");
    if (parts.length === 3 && parts[0] !== fyStr) {
      decrypted.document_date = `${fyStr}/${parts[1].padStart(2, "0")}/${parts[2].padStart(2, "0")}`;
    }
  }
  return c.json({ data: syncDocumentWorkflowStep(decrypted) });
});

router.post("/", async (c) => {
  const payload = (c.get as any)("jwtPayload") as any;
  const isAdmin = payload.role === "admin";
  const db = getDb();

  let user: any = null;
  let permissions: any = {};

  if (!isAdmin) {
    user = await db.collection("users").findOne({ _id: new ObjectId(payload.sub) });
    permissions = resolveRolePermissions(user?.role, user?.permissions);
    if (!permissions["doc.create"]) {
      return c.json({ message: "دسترسی غیرمجاز. شما مجوز ثبت سند جدید را ندارید." }, 403);
    }
    // الزام سازمانی: تنها «حسابدار» (یا مدیر سیستم) مجاز به ثبت و صدور سند جدید است
    if (!canCreateDocument({ ...(user || {}), username: user?.username || payload.username })) {
      return c.json({ message: "دسترسی غیرمجاز. تنها کاربر «حسابدار» مجاز به ثبت و صدور سند جدید است." }, 403);
    }
  }

  const body = await c.req.json();
  const { document_type, fiscal_year, ciphertext, lines = [] } = body;
  if (!document_type || !fiscal_year) {
    return c.json({ message: "document_type و fiscal_year الزامی است" }, 400);
  }

  let resolvedDate: string | undefined = body.document_date;
  let resolvedLines: unknown[] = ciphertext ? [] : lines;
  if (ciphertext) {
    try {
      const preview = decryptDocument({ ciphertext } as any);
      if (preview.document_date && !resolvedDate) resolvedDate = preview.document_date;
      if (preview.lines?.length) resolvedLines = preview.lines;
    } catch { /* ادامه بده */ }
  }

  if (resolvedDate && fiscal_year) {
    const fyStr = String(fiscal_year);
    const dateClean = String(resolvedDate).replace(/[۰-۹]/g, ch => "۰۱۲۳۴۵۶۷۸۹".indexOf(ch).toString());
    const parts = dateClean.split("/");
    if (parts.length === 3 && parts[0] !== fyStr) {
      resolvedDate = `${fyStr}/${parts[1].padStart(2, "0")}/${parts[2].padStart(2, "0")}`;
    }
  }

  // Always validate account nature balances for ALL document statuses (DRAFT and CONFIRMED)
  const balanceCheck = await validateAccountBalances(resolvedLines as JournalLine[]);
  if (!balanceCheck.valid) {
    return c.json(balanceCheck, 422);
  }

  const targetStatus = body.status ?? "DRAFT";
  if (targetStatus === "CONFIRMED") {
    // Enforce transaction amount limits ONLY for CONFIRMED status
    if (!isAdmin && user) {
      const totalDebit = (resolvedLines as any[]).reduce((s, l) => s + (Number(l.debit) || 0), 0);
      if (user.financialLimitMax > 0 && totalDebit > user.financialLimitMax) {
        return c.json({ message: `خطا: مبلغ سند (${totalDebit.toLocaleString()} ریال) بیشتر از سقف مجاز تراکنش شما (${user.financialLimitMax.toLocaleString()} ریال) است.` }, 403);
      }
      if (user.financialLimitMin > 0 && totalDebit < user.financialLimitMin) {
        return c.json({ message: `خطا: مبلغ سند (${totalDebit.toLocaleString()} ریال) کمتر از حداقل مجاز تراکنش شما (${user.financialLimitMin.toLocaleString()} ریال) است.` }, 403);
      }
    }
  }

  const deptHeader = c.req.query("departmentId") || c.req.header("x-department-id");
  const finalDepartmentId = body.departmentId || deptHeader || "";

  // 🌟 آغاز چرخه تأیید: هر سند تازه، صرف‌نظر از درخواست کاربر، از ابتدای چرخه شروع می‌شود.
  // (مرحله حسابدار برای پیش‌نویس‌های خود حسابدار و مرحله تنظیم حساب برای ثبت و ارسال)
  const initialStep = (body.workflowStep === "ACCOUNTANT" || body.workflowStep === "DRAFT") ? body.workflowStep : "REGULATOR";
  const initialRole = (initialStep === "ACCOUNTANT" || initialStep === "DRAFT") ? "حسابدار" : "تنظیم حساب";
  const initialStatus = (body.status && !FINAL_STATUSES.includes(body.status)) ? body.status : "ثبت اولیه";
  const createdBy = payload.username || undefined;
  const workflowHistory = (Array.isArray(body.workflowHistory) && body.workflowHistory.length)
    ? body.workflowHistory
    : [{ action: "CREATE", user: createdBy || "نامشخص", date: new Date().toISOString(), toStep: initialStep }];

  const document_number = await getNextDocumentNumber(fiscal_year, finalDepartmentId);
  const result = await getDb()
    .collection<JournalDocument>("journal_documents")
    .insertOne({
      ...body,
      departmentId: finalDepartmentId,
      document_number,
      document_date: resolvedDate,
      status: initialStatus,
      lines: resolvedLines,
      workflowStep: initialStep,
      currentAssigneeRole: initialRole,
      workflowHistory,
      createdBy,
      rejectionCount: body.rejectionCount ?? 0,
      isPermanentlyRejected: false,
      createdAt: new Date().toISOString(),
    } as JournalDocument);

  const inserted = await getDb()
    .collection<JournalDocument>("journal_documents")
    .findOne({ _id: result.insertedId });
  const decrypted = decryptDocument(serialize(inserted as Record<string, unknown>));
  return c.json({ message: "سند ثبت شد", data: syncDocumentWorkflowStep(decrypted) }, 201);
});

router.post("/:id/confirm", async (c) => {
  const id = c.req.param("id");
  if (!ObjectId.isValid(id)) return c.json({ message: "شناسه نامعتبر" }, 400);

  const payload = (c.get as any)("jwtPayload") as any;
  const isAdmin = payload.role === "admin";
  const db = getDb();

  if (!isAdmin) {
    const user = await db.collection("users").findOne({ _id: new ObjectId(payload.sub) });
    if (!user?.permissions?.["doc.approve"]) {
      return c.json({ message: "دسترسی غیرمجاز. شما مجوز تایید و نهایی‌سازی اسناد را ندارید." }, 403);
    }
  }

  const existingDoc = await db.collection<JournalDocument>("journal_documents").findOne({ _id: new ObjectId(id) });
  if (!existingDoc) return c.json({ message: "سند یافت نشد" }, 404);

  // الزام سازمانی: صدور قطعی مستقیم تنها برای اسنادی که به مرحله «رئیس دستگاه» رسیده‌اند
  // (یا مدیر سیستم). سایر نقش‌ها باید از مسیر گردش تأییدات عبور کنند.
  if (!isAdmin && existingDoc.workflowStep !== "AGENCY_HEAD" && existingDoc.workflowStep !== "FINAL") {
    return c.json({ message: "خطا: صدور قطعی سند تنها از طریق گردش تأییدات و در انتها توسط «رئیس دستگاه» امکان‌پذیر است." }, 403);
  }

  let docLines: JournalLine[] = (existingDoc.lines || []) as JournalLine[];
  if (existingDoc.ciphertext) {
    try {
      const dec = decryptDocument(existingDoc as Record<string, unknown>);
      if (dec.lines?.length) docLines = dec.lines as JournalLine[];
    } catch { /* ادامه بده */ }
  }

  const balanceCheck = await validateAccountBalances(docLines, id);
  if (!balanceCheck.valid) {
    return c.json(balanceCheck, 422);
  }

  const res = await getDb()
    .collection<JournalDocument>("journal_documents")
    .findOneAndUpdate(
      { _id: new ObjectId(id) },
      { $set: { status: "CONFIRMED" } },
      { returnDocument: "after" }
    );
  if (!res) return c.json({ message: "سند یافت نشد" }, 404);
  return c.json({ message: "سند تایید شد", data: serialize(res as Record<string, unknown>) });
});

router.post("/:id", async (c) => {
  const id = c.req.param("id");
  if (!ObjectId.isValid(id)) return c.json({ message: "شناسه نامعتبر" }, 400);

  const payload = (c.get as any)("jwtPayload") as any;
  const isAdmin = payload.role === "admin";
  const db = getDb();

  let user: any = null;
  let permissions: any = {};

  if (!isAdmin) {
    user = await db.collection("users").findOne({ _id: new ObjectId(payload.sub) });
    permissions = resolveRolePermissions(user?.role, user?.permissions);
    if (!permissions["doc.edit"]) {
      return c.json({ message: "دسترسی غیرمجاز. شما مجوز ویرایش اسناد را ندارید." }, 403);
    }
  }

  const existingDoc = await db.collection<JournalDocument>("journal_documents").findOne({ _id: new ObjectId(id) });
  if (!existingDoc) return c.json({ message: "سند یافت نشد" }, 404);

  const uStr = `${user?.position || ""} ${user?.role || ""} ${payload?.role || ""}`.toLowerCase();
  const isSysAdmin = payload?.role === "admin" || user?.isAdmin === true || uStr.includes("admin") || uStr.includes("مدیر سیستم") || uStr.includes("مدیرکل");

  if (!isSysAdmin) {
    const status = (existingDoc.status || "").trim();
    const currentStep = existingDoc.workflowStep || "REGULATOR";
    const isReturned = status.includes("برگشت") || status.includes("ابطال") || status === "REJECTED";

    if (existingDoc.isPermanentlyRejected || (existingDoc.rejectionCount || 0) >= 3 || currentStep === "PERMANENTLY_REJECTED") {
      return c.json({ message: "خطا: این سند به دلیل رد دائمی غیرقابل ویرایش است." }, 403);
    }
    if (status === "CONFIRMED" || status === "FINAL" || status === "صدور سند قطعی" || currentStep === "FINAL") {
      return c.json({ message: "خطا: این سند صدور قطعی شده است" }, 403);
    }

    const userPos = getRoleFlags({ ...(user || {}), role: user?.role || payload?.role, username: user?.username || payload?.username });
    const isAccountant = userPos.isAccountant;
    const isRegulator = userPos.isRegulator;
    const isFinHead = userPos.isFinHead;
    const isFinDirector = userPos.isFinDirector;
    const isAgencyHead = userPos.isAgencyHead;

    let isMatch = false;
    if (currentStep === "ACCOUNTANT" || currentStep === "DRAFT" || isReturned) {
      isMatch = isAccountant;
    } else if (currentStep === "REGULATOR") {
      isMatch = isRegulator;
    } else if (currentStep === "FIN_HEAD") {
      isMatch = isFinHead;
    } else if (currentStep === "FIN_DIRECTOR") {
      isMatch = isFinDirector;
    } else if (currentStep === "AGENCY_HEAD") {
      isMatch = isAgencyHead;
    }

    if (!isMatch) {
      return c.json({ message: `خطا: این سند جهت بررسی به «${existingDoc.currentAssigneeRole || "مراحل بعدی"}» ارسال شده است و دیگر در کارتابل شما قابل تغییر نمی‌باشد.` }, 403);
    }
  }

  const body = await c.req.json();
  const { document_type, fiscal_year, ciphertext, lines = [] } = body;

  if (!document_type || !fiscal_year) {
    return c.json({ message: "document_type و fiscal_year الزامی است" }, 400);
  }

  // الزام سازمانی: صدور قطعی تنها از مسیر گردش تأییدات و توسط رئیس دستگاه انجام می‌شود
  if (!isSysAdmin && FINAL_STATUSES.includes(body.status)) {
    return c.json({ message: "خطا: صدور قطعی سند فقط از طریق گردش تأییدات (و در انتها توسط «رئیس دستگاه») امکان‌پذیر است." }, 403);
  }

  const isExistingDocFinal = (
    existingDoc.status === "CONFIRMED" ||
    existingDoc.status === "FINAL" ||
    existingDoc.status === "صدور سند قطعی" ||
    existingDoc.workflowStep === "FINAL"
  );

  const updateData: Record<string, unknown> = {
    document_type,
    fiscal_year,
    status: isExistingDocFinal ? (body.status || existingDoc.status || "صدور سند قطعی") : (body.status ?? "DRAFT"),
    lines: ciphertext ? [] : lines,
    ...(ciphertext ? { ciphertext } : {}),
  };

  if (body.workflowStep) {
    updateData.workflowStep = body.workflowStep;
  } else if (isExistingDocFinal) {
    updateData.workflowStep = existingDoc.workflowStep || "FINAL";
  }
  if (body.currentAssigneeRole) updateData.currentAssigneeRole = body.currentAssigneeRole;
  if (body.returnedUser !== undefined) updateData.returnedUser = body.returnedUser;
  if (body.rejectionReason !== undefined) updateData.rejectionReason = body.rejectionReason;

  if (body.document_date) {
    updateData.document_date = body.document_date;
  }
  if (ciphertext) {
    try {
      const preview = decryptDocument({ ciphertext } as any);
      if (preview.document_date && !updateData.document_date) updateData.document_date = preview.document_date;
      if (preview.lines?.length) updateData.lines = preview.lines;
    } catch { /* ادامه بده */ }
  }

  if (updateData.document_date && fiscal_year) {
    const fyStr = String(fiscal_year);
    const dateClean = String(updateData.document_date).replace(/[۰-۹]/g, ch => "۰۱۲۳۴۵۶۷۸۹".indexOf(ch).toString());
    const parts = dateClean.split("/");
    if (parts.length === 3 && parts[0] !== fyStr) {
      updateData.document_date = `${fyStr}/${parts[1].padStart(2, "0")}/${parts[2].padStart(2, "0")}`;
    }
  }

  const newLines = (updateData.lines ?? []) as JournalLine[];
  // Always validate account nature balances for ALL document statuses (DRAFT and CONFIRMED)
  const balanceCheck = await validateAccountBalances(newLines, id);
  if (!balanceCheck.valid) {
    return c.json(balanceCheck, 422);
  }

  const targetStatus = body.status ?? "DRAFT";
  if (targetStatus === "CONFIRMED") {
    // Enforce transaction amount limits and approve check ONLY for CONFIRMED status
    if (!isAdmin && user) {
      const totalDebit = newLines.reduce((s, l) => s + (Number(l.debit) || 0), 0);
      if (user.financialLimitMax > 0 && totalDebit > user.financialLimitMax) {
        return c.json({ message: `خطا: مبلغ سند (${totalDebit.toLocaleString()} ریال) بیشتر از سقف مجاز تراکنش شما (${user.financialLimitMax.toLocaleString()} ریال) است.` }, 403);
      }
      if (user.financialLimitMin > 0 && totalDebit < user.financialLimitMin) {
        return c.json({ message: `خطا: مبلغ سند (${totalDebit.toLocaleString()} ریال) کمتر از حداقل مجاز تراکنش شما (${user.financialLimitMin.toLocaleString()} ریال) است.` }, 403);
      }

      if (updateData.status === "CONFIRMED" && !permissions["doc.approve"]) {
        return c.json({ message: "دسترسی غیرمجاز. شما مجوز تایید و نهایی‌سازی اسناد را ندارید." }, 403);
      }
    }
  }

  const res = await getDb()
    .collection<JournalDocument>("journal_documents")
    .findOneAndUpdate(
      { _id: new ObjectId(id) },
      { $set: updateData },
      { returnDocument: "after" }
    );

  if (!res) return c.json({ message: "سند یافت نشد" }, 404);
  const decrypted = decryptDocument(serialize(res as Record<string, unknown>));
  return c.json({ message: "سند بروزرسانی شد", data: decrypted });
});

router.post("/:id/delete", async (c) => {
  const id = c.req.param("id");
  if (!ObjectId.isValid(id)) return c.json({ message: "شناسه نامعتبر" }, 400);

  const payload = (c.get as any)("jwtPayload") as any;
  const db = getDb();

  let user: any = null;
  if (payload?.sub && ObjectId.isValid(payload.sub)) {
    user = await db.collection("users").findOne({ _id: new ObjectId(payload.sub) });
  }

  const uStr = `${user?.position || ""} ${user?.role || ""} ${payload?.role || ""}`.toLowerCase();
  const isAdmin = payload?.role === "admin" || user?.isAdmin === true || uStr.includes("admin") || uStr.includes("مدیر سیستم") || uStr.includes("مدیرکل");

  if (!isAdmin) {
    return c.json({ message: "خطا: دسترسی غیرمجاز. حذف اسناد فقط توسط مدیر سیستم (فول اکسس) امکان‌پذیر است." }, 403);
  }

  const existingDoc = await db.collection<JournalDocument>("journal_documents").findOne({ _id: new ObjectId(id) });
  if (!existingDoc) return c.json({ message: "سند یافت نشد" }, 404);

  const res = await db
    .collection<JournalDocument>("journal_documents")
    .deleteOne({ _id: new ObjectId(id) });

  if (res.deletedCount === 0) return c.json({ message: "سند یافت نشد" }, 404);

  // بازمرتب‌سازی شماره اسناد پس از حذف کامل و فیزیکی رکورد از دیتابیس
  await fixAndMigrateDocumentNumbers();

  return c.json({ message: "سند با موفقیت به‌طور کامل و فیزیکی از دیتابیس حذف گردید" });
});

// POST /api/documents/:id/workflow/approve — تایید و ارجاع به مرحله بعدی روال
router.post("/:id/workflow/approve", async (c) => {
  const id = c.req.param("id");
  if (!ObjectId.isValid(id)) return c.json({ message: "شناسه نامعتبر" }, 400);

  const payload = (c.get as any)("jwtPayload") as any;
  const db = getDb();
  let user: any = null;
  if (payload.sub && ObjectId.isValid(payload.sub)) {
    user = await db.collection("users").findOne({ _id: new ObjectId(payload.sub) });
  }
  const userRole = user?.position || user?.role || payload.role || "کاربر";
  const userName = user?.name || (user?.firstName && user?.lastName ? `${user.firstName} ${user.lastName}` : user?.username) || payload.username || "کاربر";
  const userDisplay = `${userName} (${userRole})`;

  const existingDoc = await db.collection<JournalDocument>("journal_documents").findOne({ _id: new ObjectId(id) });
  if (!existingDoc) return c.json({ message: "سند یافت نشد" }, 404);

  if (existingDoc.isPermanentlyRejected || (existingDoc.rejectionCount || 0) >= 3 || existingDoc.workflowStep === "PERMANENTLY_REJECTED") {
    return c.json({ message: "خطا: این سند به دلیل رسیدن به حد مجاز (۳ بار رد شدن)، به طور دائم رد شده است و دیگر قابل ارسال یا تأیید نمی‌باشد." }, 403);
  }

  const currentStep = existingDoc.workflowStep || "REGULATOR";

  const actorFlags = getRoleFlags({ ...(user || {}), role: user?.role || payload.role, username: user?.username || payload.username });
  const isAdmin = actorFlags.isAdmin;

  if (!isAdmin) {
    if ((currentStep === "ACCOUNTANT" || currentStep === "DRAFT") && !actorFlags.isAccountant && !actorFlags.isRegulator) {
      return c.json({ message: "خطا: دسترسی غیرمجاز. ارسال یا درخواست مجدد تأیید سند در این مرحله فقط توسط کاربر «حسابدار» امکان‌پذیر است." }, 403);
    }
    if (currentStep === "REGULATOR" && !actorFlags.isRegulator) {
      return c.json({ message: "خطا: دسترسی غیرمجاز. تأیید سند در این مرحله فقط توسط کاربر «تنظیم حساب» امکان‌پذیر است." }, 403);
    }
    if (currentStep === "FIN_HEAD" && !actorFlags.isFinHead) {
      return c.json({ message: "خطا: دسترسی غیرمجاز. تأیید سند در این مرحله فقط توسط «رئیس امور مالی» امکان‌پذیر است." }, 403);
    }
    if (currentStep === "FIN_DIRECTOR" && !actorFlags.isFinDirector) {
      return c.json({ message: "خطا: دسترسی غیرمجاز. تأیید سند در این مرحله فقط توسط «مدیر مالی و ذیحساب» امکان‌پذیر است." }, 403);
    }
    if (currentStep === "AGENCY_HEAD" && !actorFlags.isAgencyHead) {
      return c.json({ message: "خطا: دسترسی غیرمجاز. تأیید سند در این مرحله فقط توسط «رئیس دستگاه اجرایی» امکان‌پذیر است." }, 403);
    }
  }

  let nextStep = "REGULATOR";
  let nextRole = "تنظیم حساب";
  let nextStatus = "ثبت اولیه";

  if (currentStep === "ACCOUNTANT" || currentStep === "DRAFT") {
    nextStep = "REGULATOR";
    nextRole = "تنظیم حساب";
    nextStatus = (existingDoc.rejectionCount || 0) > 0 ? "درخواست مجدد (تنظیم حساب)" : "ثبت اولیه";
  } else if (currentStep === "REGULATOR") {
    nextStep = "FIN_HEAD";
    nextRole = "رئیس امور مالی";
    nextStatus = "تأیید تنظیم حساب";
  } else if (currentStep === "FIN_HEAD") {
    nextStep = "FIN_DIRECTOR";
    nextRole = "مدیر مالی و ذیحساب";
    nextStatus = "تأیید رئیس امور مالی";
  } else if (currentStep === "FIN_DIRECTOR") {
    nextStep = "AGENCY_HEAD";
    nextRole = "رئیس دستگاه اجرایی";
    nextStatus = "در انتظار تأیید رئیس دستگاه";
  } else if (currentStep === "AGENCY_HEAD") {
    nextStep = "FINAL";
    nextRole = "تکمیل شده";
    nextStatus = "صدور سند قطعی";
  }

  const historyItem = {
    action: (currentStep === "ACCOUNTANT" || currentStep === "DRAFT") ? "RESUBMIT" : "APPROVE",
    user: userDisplay,
    date: new Date().toISOString(),
    fromStep: currentStep,
    toStep: nextStep,
  };

  const updateFields: Record<string, unknown> = {
    workflowStep: nextStep,
    currentAssigneeRole: nextRole,
    status: nextStatus,
    updatedAt: new Date().toISOString(),
  };

  const res = await db.collection<JournalDocument>("journal_documents").findOneAndUpdate(
    { _id: new ObjectId(id) },
    {
      $set: updateFields,
      $push: { workflowHistory: historyItem } as any
    },
    { returnDocument: "after" }
  );

  return c.json({ success: true, message: `سند با موفقیت تأیید شد و به ${nextRole} ارسال گردید.`, data: res });
});

// POST /api/documents/:id/workflow/reject — رد سند و ارجاع به مرحله قبلی همراه با دلیل رد
router.post("/:id/workflow/reject", async (c) => {
  const id = c.req.param("id");
  if (!ObjectId.isValid(id)) return c.json({ message: "شناسه نامعتبر" }, 400);

  const body = await c.req.json();
  const reason = (body.reason || "").trim();
  if (!reason) {
    return c.json({ message: "وارد نمودن دلیل رد سند الزامی است." }, 400);
  }

  const payload = (c.get as any)("jwtPayload") as any;
  const db = getDb();
  let user: any = null;
  if (payload.sub && ObjectId.isValid(payload.sub)) {
    user = await db.collection("users").findOne({ _id: new ObjectId(payload.sub) });
  }
  const userRole = user?.position || user?.role || payload.role || "کاربر";
  const userName = user?.name || (user?.firstName && user?.lastName ? `${user.firstName} ${user.lastName}` : user?.username) || payload.username || "کاربر";
  const userDisplay = `${userName} (${userRole})`;

  const existingDoc = await db.collection<JournalDocument>("journal_documents").findOne({ _id: new ObjectId(id) });
  if (!existingDoc) return c.json({ message: "سند یافت نشد" }, 404);

  if (existingDoc.isPermanentlyRejected || (existingDoc.rejectionCount || 0) >= 3 || existingDoc.workflowStep === "PERMANENTLY_REJECTED") {
    return c.json({ message: "خطا: این سند به دلیل رسیدن به حد مجاز (۳ بار رد شدن)، به طور دائم رد شده است و دیگر قابل ارسال یا تأیید نمی‌باشد." }, 403);
  }

  const currentStep = existingDoc.workflowStep || "REGULATOR";

  const rejectActorFlags = getRoleFlags({ ...(user || {}), role: user?.role || payload.role, username: user?.username || payload.username });
  const isAdmin = rejectActorFlags.isAdmin;

  if (!isAdmin) {
    if ((currentStep === "ACCOUNTANT" || currentStep === "DRAFT") && !rejectActorFlags.isAccountant) {
      return c.json({ message: "خطا: دسترسی غیرمجاز. رد سند در این مرحله امکان‌پذیر نیست." }, 403);
    }
    if (currentStep === "REGULATOR" && !rejectActorFlags.isRegulator) {
      return c.json({ message: "خطا: دسترسی غیرمجاز. رد سند در این مرحله فقط توسط کاربر «تنظیم حساب» امکان‌پذیر است." }, 403);
    }
    if (currentStep === "FIN_HEAD" && !rejectActorFlags.isFinHead) {
      return c.json({ message: "خطا: دسترسی غیرمجاز. رد سند در این مرحله فقط توسط «رئیس امور مالی» امکان‌پذیر است." }, 403);
    }
    if (currentStep === "FIN_DIRECTOR" && !rejectActorFlags.isFinDirector) {
      return c.json({ message: "خطا: دسترسی غیرمجاز. رد سند در این مرحله فقط توسط «مدیر مالی و ذیحساب» امکان‌پذیر است." }, 403);
    }
    if (currentStep === "AGENCY_HEAD" && !rejectActorFlags.isAgencyHead) {
      return c.json({ message: "خطا: دسترسی غیرمجاز. رد سند در این مرحله فقط توسط «رئیس دستگاه اجرایی» امکان‌پذیر است." }, 403);
    }
  }

  const newRejectionCount = (existingDoc.rejectionCount || 0) + 1;

  // اگر به حد مجاز ۳ بار رد شدن رسید
  if (newRejectionCount >= 3) {
    const historyItem = {
      action: "PERMANENT_REJECT",
      user: userDisplay,
      reason,
      date: new Date().toISOString(),
      fromStep: currentStep,
      toStep: "PERMANENTLY_REJECTED",
      rejectionCount: newRejectionCount,
    };

    const updateFields: Record<string, unknown> = {
      workflowStep: "PERMANENTLY_REJECTED",
      currentAssigneeRole: "ابطال‌شده",
      status: "CANCELLED",
      rejectionCount: newRejectionCount,
      isPermanentlyRejected: true,
      returnedUser: userDisplay,
      rejectionReason: reason,
      updatedAt: new Date().toISOString(),
    };

    const res = await db.collection<JournalDocument>("journal_documents").findOneAndUpdate(
      { _id: new ObjectId(id) },
      {
        $set: updateFields,
        $push: { workflowHistory: historyItem } as any
      },
      { returnDocument: "after" }
    );

    return c.json({
      success: true,
      message: `سند برای بار سوم رد شد و به طور دائم ابطال و رد گردید.`,
      data: res
    });
  }

  const { step: prevStep, role: prevRole } = previousStepFor(currentStep);

  const statusStr = `برگشت از ${userDisplay} (رد ${newRejectionCount} از ۳)`;

  const historyItem = {
    action: "REJECT",
    user: userDisplay,
    reason,
    date: new Date().toISOString(),
    fromStep: currentStep,
    toStep: prevStep,
    rejectionCount: newRejectionCount,
  };

  const updateFields: Record<string, unknown> = {
    workflowStep: prevStep,
    currentAssigneeRole: prevRole,
    status: statusStr,
    rejectionCount: newRejectionCount,
    returnedUser: userDisplay,
    rejectionReason: reason,
    updatedAt: new Date().toISOString(),
  };

  const res = await db.collection<JournalDocument>("journal_documents").findOneAndUpdate(
    { _id: new ObjectId(id) },
    {
      $set: updateFields,
      $push: { workflowHistory: historyItem } as any
    },
    { returnDocument: "after" }
  );

  return c.json({
    success: true,
    message: `سند رد شد (بار ${newRejectionCount} از ۳) و به ${prevRole} برگشت داده شد.`,
    data: res
  });
});

export default router;
