import { Hono } from "hono";
import { ObjectId } from "mongodb";
import { getDb } from "../db/index.js";
import type { Agreement, CreditAllocation, CreditReceipt, CreditDelegation } from "../db/types.js";
import { logAuditEvent, extractClientIp } from "../lib/auditLogger.js";
import { verifyToken } from "../lib/auth.js";
import { buildInitialWorkflowFields, departmentIdFromRequest } from "../lib/documentWorkflow.js";

const router = new Hono();

function serialize(doc: Record<string, unknown>) {
  return JSON.parse(JSON.stringify(doc, (_k, v) =>
    v instanceof ObjectId ? v.toHexString() : v
  ));
}

function getAuthUser(c: any) {
  try {
    const payload = (c.get as any)("jwtPayload");
    if (payload && payload.username) {
      return {
        userId: payload.sub || payload.id || "admin",
        username: payload.username,
        userFullName: payload.fullName || payload.username,
        userRole: payload.role || "admin"
      };
    }
    const header = c.req.header("Authorization");
    if (header?.startsWith("Bearer ")) {
      const rawToken = header.slice(7);
      const decoded = verifyToken(rawToken) as any;
      if (decoded && decoded.username) {
        return {
          userId: decoded.sub || decoded.id || "admin",
          username: decoded.username,
          userFullName: decoded.fullName || decoded.username,
          userRole: decoded.role || "admin"
        };
      }
    }
  } catch (_) {}
  return {
    userId: "admin",
    username: "admin",
    userFullName: "admin",
    userRole: "admin"
  };
}

// ─── Agreements ───────────────────────────────────────────────────────────────

router.get("/agreements", async (c) => {
  const db = getDb();
  const data = await db.collection<Agreement>("agreements").find().sort({ _id: -1 }).toArray();

  // پیوست مرحله گردش کار سند حسابداری مرتبط با هر موافقتنامه
  // تا در «ثبت موافقتنامه» وضعیت فعلی سند (مثلاً لیست اسناد / تنظیم حساب) نمایش داده شود.
  const agreementIds = data.map((d) => d._id?.toHexString()).filter(Boolean) as string[];
  const journals = agreementIds.length
    ? await db.collection("journal_documents")
        .find({ agreement_id: { $in: agreementIds } })
        .project({ agreement_id: 1, document_number: 1, workflowStep: 1, currentAssigneeRole: 1, status: 1, rejectionCount: 1, isPermanentlyRejected: 1 })
        .sort({ _id: -1 })
        .toArray()
    : [];
  const journalByAgreement = new Map<string, any>();
  for (const j of journals) {
    const key = String(j.agreement_id);
    if (!journalByAgreement.has(key)) journalByAgreement.set(key, j);
  }

  const enriched = data.map((d) => {
    const j = d._id ? journalByAgreement.get(d._id.toHexString()) : null;
    return {
      ...serialize(d as Record<string, unknown>),
      journal: j ? serialize(j as Record<string, unknown>) : null,
    };
  });

  return c.json({ data: enriched, message: "لیست موافقتنامه‌ها" });
});

router.post("/agreements", async (c) => {
  const body = await c.req.json();
  const agreement_number = body.agreement_number || `AGR-${body.fiscal_year || 1405}-${Date.now()}`;
  
  // کدهای اتوماتیک حسابداری طبق الزامات: هزینه‌ای (92001/91001) | عمرانی (92002/91002)
  const isCapital = body.credit_category === "capital";

  // اعتبارسنجی سخت‌گیرانه تفصیلی پروژه‌ها در اعتبارات تملک (92002 / 91002)
  if (isCapital && Array.isArray(body.items)) {
    for (let i = 0; i < body.items.length; i++) {
      const item = body.items[i];
      if (!item.programOrProjectNumber || String(item.programOrProjectNumber).trim() === "") {
        return c.json({
          message: `سطر ${i + 1}: در اعتبارات تملک دارایی‌های سرمایه‌ای (۹۲۰۰۲)، ورود کد تفصیلی طرح/پروژه الزامی است تا از ایجاد مغایرت در جدول تفکیک عملکرد پروژه‌ها جلوگیری شود.`
        }, 400);
      }
    }
  }

  const debtorCode = isCapital ? "92002" : "92001";
  const creditorCode = isCapital ? "91002" : "91001";
  const debtorName = isCapital ? "اعتبارات تملک دارایی‌های سرمایه‌ای" : "اعتبارات هزینه‌ای";
  const creditorName = isCapital ? "طرف اعتبارات تملک دارایی‌های سرمایه‌ای" : "طرف اعتبارات هزینه‌ای";

  const sourceType = String(body.source_type || body.sourceType || "1"); // 1: عمومی / 2: اختصاصی
  const sourceTitle = sourceType === "2" ? "منبع اختصاصی" : "منبع عمومی";

  const result = await getDb().collection<Agreement>("agreements").insertOne({
    ...body,
    agreement_number,
    debtor_account: debtorCode,
    creditor_account: creditorCode,
    status: body.status ?? "draft",
  });
  const inserted = await getDb().collection<Agreement>("agreements").findOne({ _id: result.insertedId });
  const authUser = getAuthUser(c);

  // ثبت سند حسابداری دوبل در دفتر کل (journal_documents) و ورود به چرخه تأیید سازمانی
  if (body.status === "confirmed" || body.issue_journal_voucher !== false) {
    try {
      const docNum = `DOC-AGR-${Date.now()}`;
      await getDb().collection("journal_documents").insertOne({
        document_number: docNum,
        document_type: "BUDGET_AGREEMENT",
        fiscal_year: Number(body.fiscal_year) || 1404,
        ...buildInitialWorkflowFields({ createdBy: authUser.username, departmentId: departmentIdFromRequest(c, body.departmentId) }),
        document_date: new Date().toLocaleDateString("fa-IR"),
        description: `سند حسابداری خودکار موافقتنامه بودجه (${sourceTitle}): ${body.title || agreement_number}`,
        agreement_id: result.insertedId.toHexString(),
        base_code: body.base_code || "",
        source_type: sourceType,
        credit_category: body.credit_category || "expense",
        lines: [
          {
            account_code: debtorCode,
            account_name: `${debtorName} (${sourceTitle})`,
            debit: Number(body.total_amount) || 0,
            credit: 0,
            is_budgetary: true,
            source_type: sourceType,
            source_title: sourceTitle
          },
          {
            account_code: creditorCode,
            account_name: `${creditorName} (${sourceTitle})`,
            debit: 0,
            credit: Number(body.total_amount) || 0,
            is_budgetary: true,
            source_type: sourceType,
            source_title: sourceTitle
          }
        ],
        created_at: new Date().toISOString()
      });
    } catch (docErr) {
      console.error("Automated ledger entry creation error:", docErr);
    }
  }

  // ثبت‌نشان‌های افتا (Audit Logging)
  try {
    await logAuditEvent({
      ...authUser,
      action: body.attachment_name ? `ثبت بودجه مصوب جدید همراه با پیوست «${body.attachment_name}»` : "ثبت بودجه مصوب جدید",
      resource: `بودجه مصوب: ${body.title || agreement_number}`,
      result: "SUCCESS",
      ip: extractClientIp(c),
      userAgent: c.req.header("user-agent") || "",
      eventType: body.attachment_name ? "USER_DATA_VALIDATION_SUCCESS" : "ADMIN_FUNCTION_USAGE",
      details: {
        agreement_id: result.insertedId.toHexString(),
        agreement_number,
        title: body.title,
        total_amount: body.total_amount,
        fiscal_year: body.fiscal_year,
        status: body.status || "draft",
        debtor_account: debtorCode,
        creditor_account: creditorCode,
        source_type: sourceType,
        has_attachment: !!body.attachment_name,
        attachment_name: body.attachment_name || null
      }
    });
  } catch (err) {
    console.error("Audit log error on agreement insert:", err);
  }

  return c.json({ message: "موافقتنامه با موفقیت ثبت شد و سند حسابداری آن برای گردش تأیید (تنظیم حساب ← رئیس امور مالی ← مدیر مالی و ذیحساب ← رئیس دستگاه) ایجاد گردید.", data: serialize(inserted as Record<string, unknown>) }, 201);
});

router.post("/agreements/:id", async (c) => {
  const id = c.req.param("id");
  let oid: ObjectId;
  try { oid = new ObjectId(id); } catch { return c.json({ message: "شناسه نامعتبر است" }, 400); }
  const body = await c.req.json();
  const { _id, ...updateData } = body;
  const authUser = getAuthUser(c);

  const oldDoc = await getDb().collection<Agreement>("agreements").findOne({ _id: oid });
  if (!oldDoc) return c.json({ message: "موافقتنامه یافت نشد" }, 404);

  const isCapital = (body.credit_category || oldDoc.credit_category) === "capital";

  // اعتبارسنجی تفصیلی پروژه در اعتبارات تملک
  if (isCapital && Array.isArray(body.items)) {
    for (let i = 0; i < body.items.length; i++) {
      const item = body.items[i];
      if (!item.programOrProjectNumber || String(item.programOrProjectNumber).trim() === "") {
        return c.json({
          message: `سطر ${i + 1}: در اعتبارات تملک دارایی‌های سرمایه‌ای (۹۲۰۰۲)، ورود کد تفصیلی طرح/پروژه الزامی است تا از ایجاد مغایرت در جدول تفکیک عملکرد پروژه‌ها جلوگیری شود.`
        }, 400);
      }
    }
  }

  const result = await getDb().collection<Agreement>("agreements").findOneAndUpdate(
    { _id: oid },
    { $set: { ...updateData } },
    { returnDocument: "after" }
  );

  // انعکاس خودکار ابلاغ‌ها و اصلاحیه‌ها (ثبت معکوس در صورت کاهش اعتبار)
  const oldAmount = Number(oldDoc.total_amount) || 0;
  const newAmount = Number(body.total_amount) || 0;
  const diff = newAmount - oldAmount;

  if (diff !== 0 && (body.status === "confirmed" || oldDoc.status === "confirmed")) {
    try {
      const debtorCode = isCapital ? "92002" : "92001";
      const creditorCode = isCapital ? "91002" : "91001";
      const debtorName = isCapital ? "اعتبارات تملک دارایی‌های سرمایه‌ای" : "اعتبارات هزینه‌ای";
      const creditorName = isCapital ? "طرف اعتبارات تملک دارایی‌های سرمایه‌ای" : "طرف اعتبارات هزینه‌ای";

      const sourceType = String(body.source_type || oldDoc.source_type || "1");
      const sourceTitle = sourceType === "2" ? "منبع اختصاصی" : "منبع عمومی";
      const isReduction = diff < 0;
      const absAmount = Math.abs(diff);

      const docNum = `DOC-AMEND-${Date.now()}`;
      await getDb().collection("journal_documents").insertOne({
        document_number: docNum,
        document_type: isReduction ? "AGREEMENT_REDUCTION" : "AGREEMENT_INCREASE",
        fiscal_year: Number(body.fiscal_year || oldDoc.fiscal_year) || 1404,
        ...buildInitialWorkflowFields({ createdBy: authUser.username, departmentId: departmentIdFromRequest(c, (body as any).departmentId) }),
        document_date: new Date().toLocaleDateString("fa-IR"),
        description: isReduction
          ? `سند حسابداری معکوس اصلاحیه کاهش اعتبار موافقتنامه (${sourceTitle}): ${oldDoc.title || oldDoc.agreement_number}`
          : `سند حسابداری اصلاحیه افزایش اعتبار موافقتنامه (${sourceTitle}): ${oldDoc.title || oldDoc.agreement_number}`,
        agreement_id: oid.toHexString(),
        base_code: body.base_code || oldDoc.base_code || "",
        source_type: sourceType,
        credit_category: body.credit_category || oldDoc.credit_category || "expense",
        lines: isReduction ? [
          {
            account_code: creditorCode,
            account_name: `${creditorName} (${sourceTitle}) - ثبت معکوس کاهش`,
            debit: absAmount,
            credit: 0,
            is_budgetary: true,
            source_type: sourceType
          },
          {
            account_code: debtorCode,
            account_name: `${debtorName} (${sourceTitle}) - ثبت معکوس کاهش`,
            debit: 0,
            credit: absAmount,
            is_budgetary: true,
            source_type: sourceType
          }
        ] : [
          {
            account_code: debtorCode,
            account_name: `${debtorName} (${sourceTitle}) - اصلاحیه افزایش`,
            debit: absAmount,
            credit: 0,
            is_budgetary: true,
            source_type: sourceType
          },
          {
            account_code: creditorCode,
            account_name: `${creditorName} (${sourceTitle}) - اصلاحیه افزایش`,
            debit: 0,
            credit: absAmount,
            is_budgetary: true,
            source_type: sourceType
          }
        ],
        created_at: new Date().toISOString()
      });
    } catch (amendErr) {
      console.error("Amendment journal entry error:", amendErr);
    }
  }

  // ثبت‌نشان تغییر پیوست یا ویرایش موافقتنامه
  try {
    const attachmentChanged = body.attachment_name && body.attachment_name !== oldDoc?.attachment_name;
    const statusChanged = body.status && body.status !== oldDoc?.status;

    let auditAction = "ویرایش بودجه مصوب";
    if (attachmentChanged) {
      auditAction = `پیوست فایل «${body.attachment_name}» به بودجه مصوب ${oldDoc?.title || ""}`;
    } else if (statusChanged) {
      auditAction = `تغییر وضعیت بودجه مصوب به «${body.status}»`;
    }

    await logAuditEvent({
      ...authUser,
      action: auditAction,
      resource: `بودجه مصوب: ${oldDoc?.title || result?.title || id}`,
      result: "SUCCESS",
      ip: extractClientIp(c),
      userAgent: c.req.header("user-agent") || "",
      eventType: attachmentChanged ? "USER_DATA_VALIDATION_SUCCESS" : "ADMIN_FUNCTION_USAGE",
      details: {
        agreement_id: id,
        title: result?.title,
        old_status: oldDoc?.status,
        new_status: result?.status,
        has_attachment: !!result?.attachment_name,
        attachment_name: result?.attachment_name || null
      }
    });
  } catch (err) {
    console.error("Audit log error on agreement update:", err);
  }

  return c.json({ message: "موافقتنامه با موفقیت ویرایش و سند اصلاحی مربوطه ثبت گردید", data: serialize(result as Record<string, unknown>) });
});

router.post("/agreements/:id/delete", async (c) => {
  const id = c.req.param("id");
  let oid: ObjectId;
  try { oid = new ObjectId(id); } catch { return c.json({ message: "شناسه نامعتبر است" }, 400); }
  const authUser = getAuthUser(c);
  const oldDoc = await getDb().collection<Agreement>("agreements").findOne({ _id: oid });
  const result = await getDb().collection("agreements").deleteOne({ _id: oid });
  if (result.deletedCount === 0) return c.json({ message: "موافقتنامه یافت نشد" }, 404);

  try {
    await logAuditEvent({
      ...authUser,
      action: "حذف بودجه مصوب",
      resource: `بودجه مصوب: ${oldDoc?.title || id}`,
      result: "SUCCESS",
      ip: extractClientIp(c),
      userAgent: c.req.header("user-agent") || "",
      eventType: "ADMIN_FUNCTION_USAGE",
      details: { agreement_id: id, title: oldDoc?.title }
    });
  } catch (err) {
    console.error("Audit log error on agreement delete:", err);
  }

  return c.json({ message: "موافقتنامه با موفقیت حذف شد" });
});

// ─── Allocations (تخصیص اعتبارات) ─────────────────────────────────────────────

router.get("/allocations", async (c) => {
  const data = await getDb().collection<CreditAllocation>("credit_allocations").find().toArray();
  return c.json({ data: data.map((d) => serialize(d as Record<string, unknown>)), message: "لیست تخصیص‌ها" });
});

router.post("/allocations", async (c) => {
  const body = await c.req.json();
  const db = getDb();
  
  // فراخوانی موافقتنامه مادر در صورت وجود
  let parentAgr: any = null;
  if (body.agreement_id) {
    try {
      parentAgr = await db.collection("agreements").findOne({ _id: new ObjectId(body.agreement_id) });
    } catch (_) {}
  }

  const creditCategory = body.credit_category || parentAgr?.credit_category || "expense";
  const isCapital = creditCategory === "capital";
  const sourceType = String(body.source_type || parentAgr?.source_type || "1");
  const sourceTitle = sourceType === "2" ? "منبع اختصاصی" : "منبع عمومی";

  // کدهای معین اسناد حسابداری تخصیص: هزینه‌ای (93001 / 92001) | عمرانی (93002 / 92002)
  const debtorCode = isCapital ? "93002" : "93001";
  const creditorCode = isCapital ? "92002" : "92001";
  const debtorName = isCapital ? "اعتبارات تملک دارایی‌های سرمایه‌ای تخصیص‌یافته" : "اعتبارات هزینه‌ای تخصیص‌یافته";
  const creditorName = isCapital ? "تخصیص اعتبارات تملک (حساب مقابل)" : "تخصیص اعتبارات هزینه‌ای (حساب مقابل)";

  // اعتبارسنجی کد تفصیلی طرح/پروژه در تخصیص اعتبارات تملک
  if (isCapital && Array.isArray(body.items)) {
    for (let i = 0; i < body.items.length; i++) {
      const item = body.items[i];
      if (!item.programOrProjectNumber || String(item.programOrProjectNumber).trim() === "") {
        return c.json({
          message: `سطر ${i + 1}: در تخصیص اعتبارات تملک دارایی‌های سرمایه‌ای (۹۳۰۰۲)، ورود کد تفصیلی طرح/پروژه الزامی است.`
        }, 400);
      }
    }
  }

  const allocation_number = body.allocation_number || `ALLOC-${body.fiscal_year || 1404}-${Date.now()}`;
  const totalAmount = Number(body.amount) || 0;

  const result = await db.collection<CreditAllocation>("credit_allocations").insertOne({
    ...body,
    allocation_number,
    credit_category: creditCategory,
    source_type: sourceType,
    debtor_account: debtorCode,
    creditor_account: creditorCode,
    status: body.status ?? "allocated",
    agreement_id: body.agreement_id ? new ObjectId(body.agreement_id) : undefined,
  });
  const inserted = await db.collection<CreditAllocation>("credit_allocations").findOne({ _id: result.insertedId });
  const authUser = getAuthUser(c);

  // ایجاد سند حسابداری تعهدی بودجه‌ای تخصیص و ورود آن به چرخه تأیید
  try {
    const docNum = `DOC-ALLOC-${Date.now()}`;
    await db.collection("journal_documents").insertOne({
      document_number: docNum,
      document_type: "CREDIT_ALLOCATION",
      fiscal_year: Number(body.fiscal_year) || 1404,
      ...buildInitialWorkflowFields({ createdBy: authUser.username, departmentId: departmentIdFromRequest(c, body.departmentId) }),
      document_date: new Date().toLocaleDateString("fa-IR"),
      description: `سند حسابداری خودکار تخصیص اعتبار (${sourceTitle}): ${body.title || allocation_number}`,
      allocation_id: result.insertedId.toHexString(),
      agreement_id: body.agreement_id ? String(body.agreement_id) : "",
      base_code: body.base_code || parentAgr?.base_code || "",
      source_type: sourceType,
      credit_category: creditCategory,
      lines: [
        {
          account_code: debtorCode,
          account_name: `${debtorName} (${sourceTitle})`,
          debit: totalAmount,
          credit: 0,
          is_budgetary: true,
          source_type: sourceType,
          source_title: sourceTitle
        },
        {
          account_code: creditorCode,
          account_name: `${creditorName} (${sourceTitle})`,
          debit: 0,
          credit: totalAmount,
          is_budgetary: true,
          source_type: sourceType,
          source_title: sourceTitle
        }
      ],
      created_at: new Date().toISOString()
    });
  } catch (docErr) {
    console.error("Automated allocation ledger entry creation error:", docErr);
  }

  // ثبت‌نشان افتا (Audit Log)
  try {
    await logAuditEvent({
      ...authUser,
      action: "صدور تخصیص اعتبار جدید",
      resource: `تخصیص اعتبار: ${body.title || allocation_number}`,
      result: "SUCCESS",
      ip: extractClientIp(c),
      userAgent: c.req.header("user-agent") || "",
      eventType: "ADMIN_FUNCTION_USAGE",
      details: {
        allocation_id: result.insertedId.toHexString(),
        allocation_number,
        totalAmount,
        debtor_account: debtorCode,
        creditor_account: creditorCode,
        source_type: sourceType
      }
    });
  } catch (_) {}

  return c.json({ message: "تخصیص اعتبار ثبت شد و سند حسابداری آن برای گردش تأیید ایجاد گردید.", data: serialize(inserted as Record<string, unknown>) }, 201);
});

router.post("/allocations/:id", async (c) => {
  const id = c.req.param("id");
  let oid: ObjectId;
  try { oid = new ObjectId(id); } catch { return c.json({ message: "شناسه نامعتبر است" }, 400); }
  const body = await c.req.json();
  const db = getDb();
  const { _id, agreement_id, ...updateData } = body;

  const result = await db.collection<CreditAllocation>("credit_allocations").findOneAndUpdate(
    { _id: oid },
    {
      $set: {
        ...updateData,
        agreement_id: agreement_id ? new ObjectId(agreement_id) : undefined,
      }
    },
    { returnDocument: "after" }
  );
  if (!result) return c.json({ message: "تخصیص یافت نشد" }, 404);

  return c.json({ message: "تخصیص با موفقیت ویرایش شد", data: serialize(result as Record<string, unknown>) });
});

router.post("/allocations/:id/delete", async (c) => {
  const id = c.req.param("id");
  let oid: ObjectId;
  try { oid = new ObjectId(id); } catch { return c.json({ message: "شناسه نامعتبر است" }, 400); }
  const result = await getDb().collection("credit_allocations").deleteOne({ _id: oid });
  if (result.deletedCount === 0) return c.json({ message: "تخصیص یافت نشد" }, 404);
  return c.json({ message: "تخصیص با موفقیت حذف شد" });
});

// ─── Budget Requests (درخواست وجه) ───────────────────────────────────────────

router.get("/requests", async (c) => {
  const data = await getDb().collection("budget_requests").find().toArray();
  return c.json({ data: data.map((d) => serialize(d as Record<string, unknown>)), message: "لیست درخواست‌های وجه" });
});

router.post("/requests", async (c) => {
  const body = await c.req.json();
  const request_number = body.request_number || `REQ-${body.fiscal_year || 1403}-${Date.now()}`;
  const result = await getDb().collection("budget_requests").insertOne({
    ...body,
    request_number,
    status: body.status ?? "pending",
    agreement_id: body.agreement_id ? new ObjectId(body.agreement_id) : undefined,
  });
  const inserted = await getDb().collection("budget_requests").findOne({ _id: result.insertedId });
  return c.json({ message: "درخواست وجه ثبت شد", data: serialize(inserted as Record<string, unknown>) }, 201);
});

router.post("/requests/:id", async (c) => {
  const id = c.req.param("id");
  let oid: ObjectId;
  try { oid = new ObjectId(id); } catch { return c.json({ message: "شناسه نامعتبر است" }, 400); }
  const body = await c.req.json();
  const { _id, agreement_id, ...updateData } = body;
  const result = await getDb().collection("budget_requests").findOneAndUpdate(
    { _id: oid },
    {
      $set: {
        ...updateData,
        agreement_id: agreement_id ? new ObjectId(agreement_id) : undefined,
      }
    },
    { returnDocument: "after" }
  );
  if (!result) return c.json({ message: "درخواست وجه یافت نشد" }, 404);
  return c.json({ message: "درخواست وجه با موفقیت ویرایش شد", data: serialize(result as Record<string, unknown>) });
});

router.post("/requests/:id/delete", async (c) => {
  const id = c.req.param("id");
  let oid: ObjectId;
  try { oid = new ObjectId(id); } catch { return c.json({ message: "شناسه نامعتبر است" }, 400); }
  const result = await getDb().collection("budget_requests").deleteOne({ _id: oid });
  if (result.deletedCount === 0) return c.json({ message: "درخواست وجه یافت نشد" }, 404);
  return c.json({ message: "درخواست وجه با موفقیت حذف شد" });
});

// ─── Receipts ─────────────────────────────────────────────────────────────────

router.get("/receipts", async (c) => {
  const data = await getDb().collection<CreditReceipt>("credit_receipts").find().toArray();
  return c.json({ data: data.map((d) => serialize(d as Record<string, unknown>)), message: "لیست دریافت‌های اعتبار" });
});

router.post("/receipts", async (c) => {
  const body = await c.req.json();
  const receipt_number = `REC-${body.fiscal_year}-${Date.now()}`;
  const result = await getDb().collection<CreditReceipt>("credit_receipts").insertOne({
    ...body,
    receipt_number,
    allocation_id: body.allocation_id ? new ObjectId(body.allocation_id) : undefined,
  });
  const inserted = await getDb().collection<CreditReceipt>("credit_receipts").findOne({ _id: result.insertedId });
  return c.json({ message: "دریافت اعتبار ثبت شد", data: serialize(inserted as Record<string, unknown>) }, 201);
});

// ─── Delegations ──────────────────────────────────────────────────────────────

router.get("/delegations", async (c) => {
  const data = await getDb().collection<CreditDelegation>("credit_delegations").find().toArray();
  return c.json({ data: data.map((d) => serialize(d as Record<string, unknown>)), message: "لیست تفویض اعتبار" });
});

router.post("/delegations", async (c) => {
  const body = await c.req.json();
  const delegation_number = `DEL-${body.fiscal_year}-${Date.now()}`;
  const result = await getDb().collection<CreditDelegation>("credit_delegations").insertOne({
    ...body,
    delegation_number,
    status: body.status ?? "pending",
    journal_document_id: body.journal_document_id ? new ObjectId(body.journal_document_id) : undefined,
  });
  const inserted = await getDb().collection<CreditDelegation>("credit_delegations").findOne({ _id: result.insertedId });
  return c.json({ message: "تفویض اعتبار ثبت شد", data: serialize(inserted as Record<string, unknown>) }, 201);
});

router.post("/delegations/:id", async (c) => {
  const id = c.req.param("id");
  let oid: ObjectId;
  try { oid = new ObjectId(id); } catch { return c.json({ message: "شناسه نامعتبر است" }, 400); }
  const body = await c.req.json();
  const { _id, journal_document_id, ...updateData } = body;
  const result = await getDb().collection<CreditDelegation>("credit_delegations").findOneAndUpdate(
    { _id: oid },
    {
      $set: {
        ...updateData,
        journal_document_id: journal_document_id ? new ObjectId(journal_document_id) : undefined,
      }
    },
    { returnDocument: "after" }
  );
  if (!result) return c.json({ message: "تفویض اعتبار یافت نشد" }, 404);
  return c.json({ message: "تفویض اعتبار با موفقیت ویرایش شد", data: serialize(result as Record<string, unknown>) });
});

router.post("/delegations/:id/delete", async (c) => {
  const id = c.req.param("id");
  let oid: ObjectId;
  try { oid = new ObjectId(id); } catch { return c.json({ message: "شناسه نامعتبر است" }, 400); }
  const result = await getDb().collection("credit_delegations").deleteOne({ _id: oid });
  if (result.deletedCount === 0) return c.json({ message: "تفویض اعتبار یافت نشد" }, 404);
  return c.json({ message: "تفویض اعتبار با موفقیت حذف شد" });
});

// ─── Sanama Performance Forms Store (ذخیره و بازیابی فرم‌های عملکرد سناما) ─────────

router.get("/sanama-forms", async (c) => {
  const doc = await getDb().collection("sanama_forms").findOne({ formKey: "sanama_performance_forms" });
  if (!doc) {
    return c.json({ data: null, message: "فرم‌های سناما خالی است" });
  }
  return c.json({ data: serialize(doc as Record<string, unknown>), message: "اطلاعات فرم‌های سناما" });
});

router.post("/sanama-forms", async (c) => {
  const body = await c.req.json();
  const { formKey = "sanama_performance_forms", ...formData } = body;
  const result = await getDb().collection("sanama_forms").findOneAndUpdate(
    { formKey },
    {
      $set: {
        formKey,
        ...formData,
        updatedAt: new Date().toISOString(),
      }
    },
    { upsert: true, returnDocument: "after" }
  );
  return c.json({ message: "اطلاعات فرم‌های سناما با موفقیت در دیتابیس ذخیره شد", data: serialize(result as Record<string, unknown>) });
});

// ─── Credit Definitions (تعریف اعتبار) ───────────────────────────────────────

router.get("/definitions", async (c) => {
  const data = await getDb().collection("credit_definitions").find().sort({ createdAt: -1 }).toArray();
  return c.json({ data: data.map((d) => serialize(d as Record<string, unknown>)), message: "لیست اعتبارهای تعریف‌شده" });
});

router.post("/definitions", async (c) => {
  const body = await c.req.json();
  const doc = {
    ...body,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  const result = await getDb().collection("credit_definitions").insertOne(doc);
  const inserted = await getDb().collection("credit_definitions").findOne({ _id: result.insertedId });
  return c.json({ message: "اعتبار با موفقیت ثبت شد", data: serialize(inserted as Record<string, unknown>) }, 201);
});

router.post("/definitions/:id", async (c) => {
  const id = c.req.param("id");
  let oid: import("mongodb").ObjectId;
  try {
    oid = new ObjectId(id);
  } catch {
    return c.json({ message: "شناسه نامعتبر است" }, 400);
  }
  const body = await c.req.json();
  const { _id, createdAt, ...updateData } = body;
  const result = await getDb().collection("credit_definitions").findOneAndUpdate(
    { _id: oid },
    { $set: { ...updateData, updatedAt: new Date().toISOString() } },
    { returnDocument: "after" }
  );
  if (!result) return c.json({ message: "اعتبار یافت نشد" }, 404);
  return c.json({ message: "اعتبار با موفقیت ویرایش شد", data: serialize(result as Record<string, unknown>) });
});

router.post("/definitions/:id/delete", async (c) => {
  const id = c.req.param("id");
  let oid: import("mongodb").ObjectId;
  try {
    oid = new ObjectId(id);
  } catch {
    return c.json({ message: "شناسه نامعتبر است" }, 400);
  }
  const result = await getDb().collection("credit_definitions").deleteOne({ _id: oid });
  if (result.deletedCount === 0) return c.json({ message: "اعتبار یافت نشد" }, 404);
  return c.json({ message: "اعتبار با موفقیت حذف شد" });
});

// ─── تابع کمکی تزریق داده‌های نمونه بودجه در صورت خالی بودن دیتابیس ───────────
async function seedMockBudgetData(db: any) {
  const count = await db.collection("agreements").countDocuments({});
  if (count > 0) return;

  console.log("✓ Seeding mock budget agreements and allocations...");

  const agr1Id = new ObjectId();
  const agr2Id = new ObjectId();
  const agr3Id = new ObjectId();

  await db.collection("agreements").insertMany([
    {
      _id: agr1Id,
      agreement_number: "AGR-1403-101",
      title: "برنامه خدمات پشتیبانی و نوسازی اداری",
      fiscal_year: 1403,
      total_amount: 1500000000,
      program_code: "11001",
      activity_code: "01",
      chapter_code: "110200",
      status: "confirmed",
      description: "طرح خرید و بهسازی ماشین آلات اداری"
    },
    {
      _id: agr2Id,
      agreement_number: "AGR-1403-102",
      title: "برنامه توسعه فناوری اطلاعات و نرم‌افزارهای مالی",
      fiscal_year: 1403,
      total_amount: 3000000000,
      program_code: "12002",
      activity_code: "02",
      chapter_code: "232000",
      status: "confirmed",
      description: "طرح توسعه نرم افزارهای جامع و شبکه"
    },
    {
      _id: agr3Id,
      agreement_number: "AGR-1403-103",
      title: "برنامه عمران و تعمیرات اساسی ساختمان‌ها",
      fiscal_year: 1403,
      total_amount: 5000000000,
      program_code: "13003",
      activity_code: "03",
      chapter_code: "110100",
      status: "confirmed",
      description: "طرح بهسازی ابنیه و ساختمان های ستادی"
    }
  ]);

  await db.collection("credit_allocations").insertMany([
    {
      allocation_number: "ALLOC-1403-201",
      agreement_id: agr1Id,
      fiscal_year: 1403,
      amount: 500000000,
      status: "allocated"
    },
    {
      allocation_number: "ALLOC-1403-202",
      agreement_id: agr2Id,
      fiscal_year: 1403,
      amount: 1200000000,
      status: "allocated"
    },
    {
      allocation_number: "ALLOC-1403-203",
      agreement_id: agr3Id,
      fiscal_year: 1403,
      amount: 2000000000,
      status: "allocated"
    }
  ]);

  await db.collection("credit_delegations").insertMany([
    {
      delegation_number: "DEL-1403-301",
      fiscal_year: 1403,
      amount: 300000000,
      from_unit: "مرکز",
      to_unit: "معاونت پشتیبانی و توسعه منابع",
      status: "confirmed"
    },
    {
      delegation_number: "DEL-1403-302",
      fiscal_year: 1403,
      amount: 500000000,
      from_unit: "مرکز",
      to_unit: "اداره کل فناوری اطلاعات",
      status: "confirmed"
    }
  ]);

  // ثبت اسناد حسابداری هزینه فرضی متناظر
  await db.collection("journal_documents").insertMany([
    {
      document_number: "DOC-1403-BUD1",
      document_type: "GENERAL_PAYMENT",
      fiscal_year: 1403,
      status: "CONFIRMED",
      document_date: "1403/05/10",
      description: "سند هزینه واحد اداری - معاونت پشتیبانی و توسعه منابع",
      lines: [
        { account_code: "110200", account_name: "فصل ماشین آلات و تجهیزات", debit: 350000000, credit: 0, is_budgetary: true },
        { account_code: "11001", account_name: "بانک پرداخت هزینه", debit: 0, credit: 350000000, is_budgetary: false }
      ]
    },
    {
      document_number: "DOC-1403-BUD2",
      document_type: "GENERAL_PAYMENT",
      fiscal_year: 1403,
      status: "CONFIRMED",
      document_date: "1403/06/15",
      description: "سند توسعه سامانه مالی - اداره کل فناوری اطلاعات",
      lines: [
        { account_code: "232000", account_name: "فصل دارایی‌های نامشهود", debit: 800000000, credit: 0, is_budgetary: true },
        { account_code: "11001", account_name: "بانک پرداخت هزینه", debit: 0, credit: 800000000, is_budgetary: false }
      ]
    },
    {
      document_number: "DOC-1403-BUD3",
      document_type: "GENERAL_PAYMENT",
      fiscal_year: 1403,
      status: "CONFIRMED",
      document_date: "1403/07/20",
      description: "سند بهسازی ابنیه مرکزی - اداره کل عمران و بهسازی",
      lines: [
        { account_code: "110100", account_name: "فصل ساختمان و مستحدثات", debit: 1500000000, credit: 0, is_budgetary: true },
        { account_code: "11001", account_name: "بانک پرداخت هزینه", debit: 0, credit: 1500000000, is_budgetary: false }
      ]
    }
  ]);

  // ثبت درخواست‌های وجه فرضی متناظر
  const reqCount = await db.collection("budget_requests").countDocuments({});
  if (reqCount === 0) {
    await db.collection("budget_requests").insertMany([
      {
        request_number: "REQ-1403-501",
        agreement_id: agr1Id,
        fiscal_year: 1403,
        amount: 400000000,
        requesting_unit: "معاونت پشتیبانی و توسعه منابع",
        request_date: "1403/04/10",
        status: "approved",
        description: "درخواست وجه جهت خرید اقلام اداری"
      },
      {
        request_number: "REQ-1403-502",
        agreement_id: agr2Id,
        fiscal_year: 1403,
        amount: 900000000,
        requesting_unit: "اداره کل فناوری اطلاعات",
        request_date: "1403/05/12",
        status: "pending",
        description: "درخواست تخصیص اعتبار خرید تجهیزات شبکه"
      }
    ]);
  }
}

// ─── GET /api/credits/filters — دریافت فیلترهای پویا ────────────────────────
router.get("/filters", async (c) => {
  try {
    const db = getDb();
    const fiscalYear = c.req.query("fiscalYear");
    if (!fiscalYear) {
      return c.json({ success: false, message: "سال مالی الزامی است" }, 400);
    }
    const yearNum = Number(fiscalYear);

    // بررسی و تزریق داده‌های فرضی در صورت خالی بودن دیتابیس (غیرفعال شد)
    // await seedMockBudgetData(db);

    const agreements = await db.collection<Agreement>("agreements").find({ fiscal_year: yearNum }).toArray();
    
    const programsMap = new Map<string, string>();
    const projectsMap = new Map<string, string>();

    for (const agr of agreements) {
      if (agr.program_code) {
        programsMap.set(agr.program_code, `${agr.program_code} — ${agr.title || "برنامه بودجه"}`);
      }
      if (agr.activity_code) {
        projectsMap.set(agr.activity_code, `${agr.activity_code} — پروژه/طرح`);
      }
    }

    const programs = Array.from(programsMap.entries()).map(([value, label]) => ({ value, label }));
    const projects = Array.from(projectsMap.entries()).map(([value, label]) => ({ value, label }));

    const delegations = await db.collection<CreditDelegation>("credit_delegations").find({ fiscal_year: yearNum }).toArray();
    const unitsSet = new Set<string>();
    for (const del of delegations) {
      if (del.to_unit) unitsSet.add(del.to_unit);
      if (del.from_unit) unitsSet.add(del.from_unit);
    }
    
    if (unitsSet.size === 0) {
      unitsSet.add("معاونت پشتیبانی و توسعه منابع");
      unitsSet.add("اداره کل فناوری اطلاعات");
      unitsSet.add("اداره کل عمران و بهسازی");
    }

    const orgUnits = Array.from(unitsSet).map((unit) => ({ value: unit, label: unit }));

    return c.json({
      success: true,
      programs,
      projects,
      orgUnits
    });
  } catch (error: any) {
    return c.json({ success: false, message: error.message }, 500);
  }
});

// ─── GET /api/credits/performance — گزارش عملکرد بودجه ───────────────────────
router.get("/performance", async (c) => {
  try {
    const db = getDb();
    const fiscalYear = c.req.query("fiscalYear");
    const orgUnit = c.req.query("orgUnit")?.trim();
    const program = c.req.query("program")?.trim();
    const project = c.req.query("project")?.trim();

    if (!fiscalYear) {
      return c.json({ success: false, message: "سال مالی الزامی است" }, 400);
    }

    const yearNum = Number(fiscalYear);

    // بررسی و تزریق داده‌های فرضی در صورت خالی بودن دیتابیس (غیرفعال شد)
    // await seedMockBudgetData(db);

    // ۱. موافقت‌نامه‌ها (بودجه مصوب)
    const agrFilter: any = { fiscal_year: yearNum };
    if (program) {
      agrFilter.program_code = program;
    }
    if (project) {
      agrFilter.activity_code = project;
    }

    const agreements = await db.collection<Agreement>("agreements").find(agrFilter).toArray();

    // ۲. تخصیص‌ها
    const allocations = await db.collection<CreditAllocation>("credit_allocations").find({
      fiscal_year: yearNum
    }).toArray();

    const allocMap = new Map<string, number>();
    for (const alloc of allocations) {
      if (alloc.agreement_id) {
        const key = String(alloc.agreement_id);
        allocMap.set(key, (allocMap.get(key) ?? 0) + (alloc.amount ?? 0));
      }
    }

    // ۳. هزینه‌ها (اسناد غیر ابطال شده)
    const docs = await db.collection("journal_documents").find({
      status: { $ne: "CANCELLED" },
      fiscal_year: yearNum
    }).toArray();

    // ۴. تجمیع و محاسبه مقادیر گزارش
    const data = agreements.map((agr) => {
      const agrId = String(agr._id);
      const approved = agr.total_amount ?? 0;
      const allocation = allocMap.get(agrId) ?? 0;

      let expense = 0;
      const matchPrefix = agr.chapter_code || agr.program_code || "";

      if (matchPrefix) {
        for (const doc of docs) {
          if (orgUnit) {
            const docDesc = (doc.description ?? "").toLowerCase();
            const hasUnit = docDesc.includes(orgUnit.toLowerCase()) || 
                            doc.lines.some((l: any) => (l.description ?? "").toLowerCase().includes(orgUnit.toLowerCase()));
            if (!hasUnit) continue;
          }

          for (const line of doc.lines) {
            if (line.account_code && line.account_code.startsWith(matchPrefix)) {
              expense += (line.debit ?? 0) - (line.credit ?? 0);
            }
          }
        }
      }

      const finalExpense = Math.max(0, expense);
      const balance = Math.max(0, allocation - finalExpense);

      return {
        _id: agrId,
        code: agr.program_code || agr.agreement_number || agrId,
        title: agr.title || "بدون عنوان",
        approved,
        allocation,
        expense: finalExpense,
        balance,
      };
    });

    const totals = data.reduce(
      (acc, curr) => {
        acc.approved += curr.approved;
        acc.allocation += curr.allocation;
        acc.expense += curr.expense;
        acc.balance += curr.balance;
        return acc;
      },
      { approved: 0, allocation: 0, expense: 0, balance: 0 }
    );

    return c.json({
      success: true,
      data,
      totals,
      message: "گزارش عملکرد بودجه با موفقیت محاسبه شد"
    });
  } catch (error: any) {
    return c.json({ success: false, message: error.message }, 500);
  }
});

router.post("/sanama-performance-check", async (c) => {
  try {
    const body = await c.req.json();
    const items = Array.isArray(body.items) ? body.items : [body];
    const errors: Array<{ code: number; itemIndex: number; message: string }> = [];

    const form9Titles = new Set<string>();
    const form10Combos = new Set<string>();

    items.forEach((item: any, idx: number) => {
      const creditLocation = item.credit_location || (item.credit_type === "مصوب" ? "استانی" : item.credit_type === "ابلاغی" ? "متمرکز" : "");
      const receiptLocation = item.receipt_location || "";
      const creditType = item.credit_type || "";

      // کد ۱۱
      if ((creditLocation === "استانی" || creditType === "مصوب") && receiptLocation === "متمرکز") {
        errors.push({ code: 11, itemIndex: idx, message: 'چنانچه محل اعتبار "استانی" (مصوب) انتخاب شود، محل وصول نمی‌تواند "متمرکز" باشد.' });
      }
      // کد ۱۲
      if (!creditType || !String(creditType).trim()) {
        if (![8, 9, 10, 11, 13].includes(item.form_type)) {
          errors.push({ code: 12, itemIndex: idx, message: '"نوع اعتبار" تعیین نگردیده است.' });
        }
      }
      // کد ۱۳۱
      if (!item.program_number && !item.misc_row_number && !item.financial_assets_row_number && ![8, 9, 10, 11, 13].includes(item.form_type)) {
        errors.push({ code: 131, itemIndex: idx, message: 'شماره برنامه / ردیف (متفرقه / تملک دارایی‌های مالی) تعیین نگردیده است.' });
      }
      // کد ۱۳۲
      if (!item.project_number && !item.misc_row_number && !item.financial_assets_row_number && ![8, 9, 10, 11, 13].includes(item.form_type)) {
        errors.push({ code: 132, itemIndex: idx, message: 'شماره طرح / ردیف (متفرقه / تملک دارایی‌های مالی) تعیین نگردیده است.' });
      }
      // کد ۱۱۵۷
      const chapter = String(item.chapter_code || item.expense_chapter || "").trim();
      const accountKind = String(item.account_kind || "").trim();
      if ((accountKind === "هزینه‌ای" || accountKind === "اختصاصی") && (chapter === "3" || chapter === "03")) {
        errors.push({ code: 1157, itemIndex: idx, message: 'امکان درج فصل ۳ در حساب هزینه‌ای و اختصاصی وجود ندارد.' });
      }
      // کد ۱۱۵۸
      if ((accountKind === "سرمایه‌ای" || accountKind === "سرمایه‌ای اختصاصی") && (chapter === "8" || chapter === "08")) {
        errors.push({ code: 1158, itemIndex: idx, message: 'امکان درج فصل ۸ در حساب سرمایه‌ای و سرمایه‌ای اختصاصی وجود ندارد.' });
      }
      // تفکیک کدهای معین اعتبارات هزینه‌ای بر پایه نوع اعتبار (عمومی، اختصاصی یا سایر)
      const creditNature = String(item.credit_nature || item.credit_type || "").trim();
      if (creditNature === "اختصاصی" && item.category === "expense_public") {
        errors.push({ code: 8100, itemIndex: idx, message: 'اعتبار با ماهیت "اختصاصی" بوده و باید در قالب فرم‌های عملکرد اختصاصی (Performance-based) ثبت گردد.' });
      } else if (creditNature === "عمومی" && item.category === "expense_dedicated") {
        errors.push({ code: 8101, itemIndex: idx, message: 'اعتبار با ماهیت "عمومی" بوده و باید در طبقه‌بندی اعتبارات هزینه‌ای عمومی قرار گیرد.' });
      }
      // تمایز کدهای انتظامی مشترک (۸۱۰۱۰، ۸۲۰۱۰، ۸۱۰۱۷، ۸۲۰۱۷) بر اساس فصل اعتباری تفصیلی
      const itemCode = String(item.moein_code || item.account_code || "").trim();
      if (["81010", "82010", "81017", "82017"].includes(itemCode)) {
        const ch = String(item.chapter_code || item.chapter || item.tafsili_chapter || "").trim().replace(/^0+/, "");
        const chNum = Number(ch);
        const isCapitalForm = item.is_capital_form || accountKind.includes("سرمایه‌ای") || String(item.category || "").startsWith("capital");
        const isExpenseForm = item.is_expense_form || accountKind.includes("هزینه‌ای") || String(item.category || "").startsWith("expense");

        if (chNum >= 1 && chNum <= 7 && isCapitalForm) {
          errors.push({ code: 810101, itemIndex: idx, message: `کد معین انتظامی ${itemCode} دارای فصل اعتباری هزینه‌ای (${ch}) است اما در فرم/حساب تملک دارایی‌های سرمایه‌ای قرار گرفته است. تمایز حساب‌ها بر اساس فصل اعتباری تفصیلی می‌باشد.` });
        } else if ((chNum >= 8 || ch === "capital") && isExpenseForm) {
          errors.push({ code: 810102, itemIndex: idx, message: `کد معین انتظامی ${itemCode} دارای فصل اعتباری سرمایه‌ای (${ch}) است اما در فرم/حساب اعتبارات هزینه‌ای قرار گرفته است. تمایز حساب‌ها بر اساس فصل اعتباری تفصیلی می‌باشد.` });
        }
      }
      // کد ۶۲
      if (item.form_type === 4 && item.project_number && /[a-zA-Zآ-ی]/.test(String(item.project_number))) {
        errors.push({ code: 62, itemIndex: idx, message: 'دستگاه اجرایی نمی‌تواند در فرم ۴ از شماره طرح حروف‌دار برای اعتبار ابلاغی استفاده نماید.' });
      }
      // کد ۴۸
      if ((item.form_type === 1 || item.form_type === 2) && item.misc_row_number && item.legal_adjustments_misc_row && String(item.misc_row_number).trim() === String(item.legal_adjustments_misc_row).trim()) {
        errors.push({ code: 48, itemIndex: idx, message: 'شماره "ردیف متفرقه" تعیین شده در فرم‌های ۱ و ۲ نمی‌تواند با شماره "ردیف متفرقه" مندرج در تغییرات قانونی یکسان باشد.' });
      }
      // کد ۱۴
      if ((creditType === "ابلاغی" || creditLocation === "متمرکز" || creditLocation === "ملی") && (!item.notifier_budget_row || !String(item.notifier_budget_row).trim()) && ![8, 9, 10, 11, 13].includes(item.form_type)) {
        errors.push({ code: 14, itemIndex: idx, message: 'ردیف بودجه‌ای ابلاغ دهنده تعیین نگردیده است.' });
      }
      // کد ۱۶
      if (item.executive_body_budget_row && item.notifier_budget_row && String(item.executive_body_budget_row).trim() === String(item.notifier_budget_row).trim()) {
        errors.push({ code: 16, itemIndex: idx, message: 'ردیف بودجه‌ای دستگاه اجرایی نمی‌تواند با ردیف بودجه‌ای ابلاغ دهنده یکسان باشد.' });
      }
      // کد ۱۹ / ۸۰۶ / ۹۰۱ / ۱۰۰۱
      const numericFields = [
        item.final_credit_budget, item.initial_credit_budget, item.allocated_credit,
        item.received_credit, item.consumed_credit, item.non_final_payments,
        item.transferred_bonds, item.increase, item.decrease, item.drafts,
        item.special_revenue_received, item.legal_adjustments,
        item.initial_balance, item.consumed_transferred, item.sent_to_treasury, item.year_end_balance
      ];
      if (numericFields.some((v) => v != null && v !== "" && Number(v) < 0)) {
        let errCode = 19;
        if (item.form_type === 8) errCode = 806;
        else if (item.form_type === 9) errCode = 901;
        else if (item.form_type === 10) errCode = 1001;

        errors.push({ code: errCode, itemIndex: idx, message: 'مقادیر مندرج در فیلدها نبایستی منفی باشد.' });
      }

      const finalBudget = Number(item.final_credit_budget) || 0;
      const allocated = Number(item.allocated_credit) || 0;
      const received = Number(item.received_credit) || 0;
      const initialBudget = Number(item.initial_credit_budget) || 0;
      const legalAdj = Number(item.legal_adjustments) || 0;
      const inc = Number(item.increase) || 0;
      const dec = Number(item.decrease) || 0;
      const drafts = Number(item.drafts) || 0;
      const consumed = Number(item.consumed_credit) || 0;
      const nonFinal = Number(item.non_final_payments) || 0;
      const bonds = Number(item.transferred_bonds) || 0;
      const otherCons = Number(item.other_consumption) || 0;
      const specialRev = Number(item.special_revenue_received) || 0;

      // کد ۲۳
      if (creditType === "ابلاغی" && finalBudget !== allocated && ![8, 9, 10, 11, 13].includes(item.form_type)) {
        errors.push({ code: 23, itemIndex: idx, message: `در صورتی که نوع اعتبار "ابلاغی" تعیین شود، مبالغ فیلدهای "بودجه اعتبار نهایی" و "اعتبار تخصیص یافته" بایستی برابر باشد.` });
      }
      // کد ۲۴
      if (allocated > finalBudget && ![8, 9, 10, 11, 13].includes(item.form_type)) {
        errors.push({ code: 24, itemIndex: idx, message: `مبلغ "اعتبار تخصیص یافته" باید کوچک‌تر یا مساوی مبلغ "بودجه اعتبار نهایی" باشد.` });
      }
      // کد ۲۵
      if (allocated < received && ![8, 9, 10, 11, 13].includes(item.form_type)) {
        errors.push({ code: 25, itemIndex: idx, message: `مبلغ "اعتبار تخصیص یافته" باید بزرگ‌تر یا مساوی مبلغ "دریافتی از محل اعتبارات تخصیص یافته" باشد.` });
      }
      // کد ۲۶
      if (creditType === "ابلاغی" && allocated !== received && ![8, 9, 10, 11, 13].includes(item.form_type)) {
        errors.push({ code: 26, itemIndex: idx, message: `در صورتی که نوع اعتبار "ابلاغی" تعیین شود، مبالغ فیلدهای "اعتبار تخصیص یافته" و "دریافتی از محل اعتبارات تخصیص یافته" بایستی برابر باشد.` });
      }
      // کد ۲۷
      const sumConsumed = consumed + nonFinal + bonds + otherCons;
      if (received !== sumConsumed && ![8, 9, 10, 11, 13].includes(item.form_type) && received > 0) {
        errors.push({ code: 27, itemIndex: idx, message: `مبلغ فیلد "دریافتی از محل اعتبارات تخصیص یافته" بایستی با مجموع مبالغ فیلدهای "اعتبار مصرف شده"، "پرداخت‌های غیرقطعی" و "اوراق انتقالی" برابر باشد.` });
      }
      // کد ۲۸
      if (item.form_type === 1 || item.form_type === 2) {
        const calculatedFinal = initialBudget + legalAdj + inc - dec - drafts;
        if (finalBudget !== calculatedFinal) {
          errors.push({ code: 28, itemIndex: idx, message: `در فرم‌های ۱ و ۲ مبلغ "بودجه اعتبار نهایی" بایستی با مجموع مبالغ ("اولیه" + "تغییرات قانونی" + "افزایش" - "کاهش" - "حواله‌ها") برابر باشد.` });
        }
      }
      // کد ۳۲
      if (item.is_provincial_project && (creditLocation !== "استانی" || (item.receipt_province && item.project_province && item.receipt_province !== item.project_province))) {
        errors.push({ code: 32, itemIndex: idx, message: 'برای طرح‌های استانی، محل اعتبار بایستی استانی بوده و محل وصول همان استان طرح باشد.' });
      }
      // کد ۳۶
      if (item.legal_adjustments_row && (item.legal_adjustments == null || item.legal_adjustments === "")) {
        errors.push({ code: 36, itemIndex: idx, message: 'مبلغ فیلد "تغییرات ناشی از استنادات قانونی" بایستی تکمیل شود.' });
      }
      // کد ۵۲
      if (specialRev > finalBudget) {
        errors.push({ code: 52, itemIndex: idx, message: `مبلغ "دریافتی از محل درآمدهای اختصاصی" باید کوچک‌تر یا مساوی مبلغ "بودجه اعتبار نهایی" باشد.` });
      }
      // کد ۴۷
      const maxDrafts = initialBudget + legalAdj + inc - dec;
      if (drafts > maxDrafts) {
        errors.push({ code: 47, itemIndex: idx, message: `مبلغ فیلد "حواله‌ها" بایستی کوچک‌تر یا مساوی مبالغ ("اولیه" +/- "تغییرات قانونی" + "افزایش" - "کاهش") باشد.` });
      }

      // ─── قوانین سری ۸۰۰ فرم‌های منابع ─────────────────────────────────────
      const expRes = Number(item.expected_amount ?? item.expected_resources ?? 0);
      const recAmt = Number(item.received_amount ?? item.received_credit ?? 0);
      const sentAmt = Number(item.sent_amount ?? item.sent_to_treasury ?? 0);
      const incCode = String(item.income_code || item.classification_code || "").trim();

      if (item.form_type === 8 || item.is_resource_form) {
        if (expRes === 0 && !item.expected_amount) {
          errors.push({ code: 801, itemIndex: idx, message: 'مبلغ فیلد "منابع پیش‌بینی شده" بایستی تکمیل شود.' });
        }
        if (item.is_national_agency && item.source_type !== "ملی") {
          errors.push({ code: 802, itemIndex: idx, message: 'برای دستگاه‌های اجرایی ملی و دانشگاه‌ها و مراکز آموزش عالی، نوع منبع بایستی "ملی" تعیین شود.' });
        }
        if (recAmt < sentAmt) {
          errors.push({ code: 803, itemIndex: idx, message: 'مبلغ فیلد "وصولی" بایستی بزرگ‌تر یا مساوی مبلغ فیلد "وجوه ارسالی به خزانه" باشد.' });
        }
        if (recAmt > 0 && (sentAmt === 0 && !item.sent_amount)) {
          errors.push({ code: 804, itemIndex: idx, message: 'در صورت تکمیل فیلد "وصولی"، فیلد "وجوه ارسالی به خزانه" نیز بایستی تکمیل شود.' });
        }
        if ((item.is_financial_assets || item.resource_kind?.includes("واگذاری دارایی مالی")) && recAmt !== sentAmt) {
          errors.push({ code: 807, itemIndex: idx, message: 'مبالغ فیلدهای "وصولی" و "وجوه ارسالی به خزانه" برای واگذاری دارایی‌های مالی بایستی برابر باشند.' });
        }
        if (item.is_special_revenue || item.resource_kind?.includes("اختصاصی")) {
          if (expRes < recAmt) {
            errors.push({ code: 808, itemIndex: idx, message: 'مبلغ فیلد "منابع پیش‌بینی شده" در درآمدهای اختصاصی و واگذاری دارایی‌های سرمایه‌ای اختصاصی بایستی بزرگ‌تر یا مساوی مبلغ فیلد "وصولی" باشد.' });
          }
          if (recAmt < sentAmt) {
            errors.push({ code: 809, itemIndex: idx, message: 'مبلغ فیلد "وصولی" در درآمدهای اختصاصی و واگذاری دارایی‌های سرمایه‌ای اختصاصی بایستی بزرگ‌تر یا مساوی مبلغ فیلد "وجوه ارسالی به خزانه" باشد.' });
          }
        }
        if (item.source_type === "استانی" && item.receipt_province && item.agency_province && item.receipt_province !== item.agency_province) {
          errors.push({ code: 810, itemIndex: idx, message: 'چنانچه منبع "استانی" انتخاب شود، محل وصول نمی‌تواند غیر از استان دستگاه تعیین گردد.' });
        }
        if (item.is_financial_assets && item.source_type !== "ملی") {
          errors.push({ code: 811, itemIndex: idx, message: '"منبع" واگذاری دارایی‌های مالی بایستی "ملی" تعیین شود.' });
        }
        if (["310601", "160196", "160197"].includes(incCode)) {
          if (expRes !== recAmt || recAmt !== sentAmt) {
            errors.push({ code: 813, itemIndex: idx, message: 'مبالغ فیلدهای "منابع پیش‌بینی شده"، "وصولی" و "وجوه ارسالی به خزانه" برای شماره طبقه‌بندی‌های ۳۱۰۶۰۱، ۱۶۰۱۹۶ و ۱۶۰۱۹۷ بایستی برابر باشند.' });
          }
        }
        if (["160105", "160106"].includes(incCode) && !item.is_university) {
          errors.push({ code: 814, itemIndex: idx, message: 'امکان استفاده از شماره طبقه‌بندی‌های ۱۶۰۱۰۵ و ۱۶۰۱۰۶ صرفاً برای دانشگاه‌های زیرمجموعه وزارت علوم و وزارت بهداشت وجود دارد.' });
        }
        if ((item.account_kind?.includes("سرمایه‌ای") || item.is_capital_form) && !item.is_financial_assets && incCode !== "160101") {
          errors.push({ code: 815, itemIndex: idx, message: 'در فرم‌های بودجه‌ای صورت‌حساب‌های سرمایه‌ای و سرمایه‌ای - اختصاصی صرفا امکان استفاده از واگذاری دارایی‌های مالی و شماره طبقه‌بندی ۱۶۰۱۰۱ وجود دارد.' });
        }
        if (!incCode && item.is_resource_form) {
          errors.push({ code: 816, itemIndex: idx, message: '"شماره طبقه‌بندی" نمی‌تواند خالی باشد.' });
        }
        if ((item.agency_type === "ملی" && item.classification_scope === "استانی") || (item.agency_type === "استانی" && item.classification_scope === "ملی")) {
          errors.push({ code: 817, itemIndex: idx, message: 'تنظیمات اطلاعات پایه شماره طبقه‌بندی انتخاب شده منطبق با نوع ملی/استانی دستگاه نمیباشد(برای دستگاه ملی بایستی طبقه‌بندی ملی و برای دستگاه استانی بایستی طبقه‌بندی استانی وجود داشته باشد).' });
        }
        if (item.is_university && incCode === "160120") {
          errors.push({ code: 818, itemIndex: idx, message: 'دانشگاه‌ها مجاز به استفاده از شماره طبقه‌بندی ۱۶۰۱۲۰ نیستند.' });
        }
        if (item.source_location_mismatch || (item.agency_type === "ملی" && item.source_type === "استانی") || (item.agency_type === "استانی" && item.source_type === "ملی")) {
          errors.push({ code: 819, itemIndex: idx, message: 'تنظیمات اطلاعات پایه شماره طبقه‌بندی انتخاب شده منطبق با استان دستگاه نمیباشد(محل منبع دستگاه ملی بایستی دستگاه ملی و محل منبع دستگاه استانی بایستی استانی درج شود).' });
        }
        if (item.is_allowed_revenue === false || item.income_code_forbidden) {
          errors.push({ code: 820, itemIndex: idx, message: 'مطابق تنظیمات اطلاعات پایه درآمدهای، شما مجاز به استفاده از این ردیف درآمدی نمی باشید.' });
        }
      }

      // ─── قوانین فرم ۹ (سری ۹۰۰) ──────────────────────────────────────────
      if (item.form_type === 9 || item.is_form_9) {
        if (item.initial_balance === undefined || item.initial_balance === null || item.initial_balance === "") {
          errors.push({ code: 905, itemIndex: idx, message: 'مبلغ فیلد "مانده ابتدای سال" بایستی تکمیل شود.' });
        }
        const f9Initial = Number(item.initial_balance) || 0;
        const f9Consumed = Number(item.consumed_transferred) || 0;
        const f9Inventory = Number(item.inventory) || 0;
        const f9Objection = Number(item.objection_transferred) || 0;
        const f9Deficit = Number(item.deficit_transferred) || 0;
        const f9Sent = Number(item.sent_to_treasury) || 0;
        const f9Transferred = Number(item.transferred_funds) || 0;
        const f9YearEnd = Number(item.year_end_balance) || 0;
        const calcYearEnd = f9Initial - (f9Consumed + f9Inventory + f9Objection + f9Deficit + f9Sent + f9Transferred);
        if (f9YearEnd !== calcYearEnd && item.year_end_balance !== undefined) {
          errors.push({ code: 902, itemIndex: idx, message: 'مبلغ فیلد "مانده پایان سال" بایستی با مبلغ فیلد "مانده ابتدای سال" منهای مبالغ فیلدهای "اعتبار انتقالی مصرف شده"، "موجودی‌ها"، "اسناد واخواهی شده انتقالی"، "کسری ابواب‌جمعی انتقالی"، "وجوه ارسالی به خزانه" و "وجوه انتقالی" برابر باشد' });
        }
        if ((item.account_kind?.includes("هزینه‌ای") || item.is_expense_form) && (item.row_type === "inventories" || item.has_inventories)) {
          errors.push({ code: 903, itemIndex: idx, message: 'سطر موجودی‌ها در فرم‌های اعتبارات هزینه تکمیل نمی‌شود.' });
        }
        if ((item.row_type === "inventories" || item.is_inventory_row) && Number(item.inventory) > 0) {
          errors.push({ code: 904, itemIndex: idx, message: 'در سطر موجودی‌ها، فیلد "موجودی‌ها" نمی‌تواند مقدار داشته باشد.' });
        }
        if (f9Transferred > 0 && !item.has_transfer_authorization && !item.is_university) {
          errors.push({ code: 906, itemIndex: idx, message: 'دستگاه‌های اجرایی دارای مجوز انتقال (مانند دانشگاه‌ها) حسب مورد می‌توانند مبلغ فیلد "وجوه انتقالی" را تکمیل نمایند.' });
        }
        if (item.title) {
          const tStr = String(item.title).trim();
          if (form9Titles.has(tStr)) {
            errors.push({ code: 907, itemIndex: idx, message: '"عنوان" (پیش‌پرداخت / علی‌الحساب / موجودی‌ها) نمی‌تواند تکراری انتخاب شود.' });
          } else {
            form9Titles.add(tStr);
          }
        }
        if (!item.title || !String(item.title).trim()) {
          errors.push({ code: 908, itemIndex: idx, message: '"عنوان" تعیین نگردیده است.' });
        }
      }

      // ─── قوانین فرم ۱۰ (سری ۱۰۰۰) ─────────────────────────────────────────
      if (item.form_type === 10 || item.is_form_10) {
        if (creditType === "ابلاغی" && (!item.notifier_budget_row || !String(item.notifier_budget_row).trim())) {
          errors.push({ code: 1004, itemIndex: idx, message: 'ردیف بودجه‌ای ابلاغ‌دهنده تکمیل نگردیده است.' });
        }
        const f10ComboKey = `${item.title || ''}:${item.program_number || item.project_number || ''}:${item.chapter_code || ''}:${item.notifier_budget_row || ''}`;
        if (form10Combos.has(f10ComboKey)) {
          errors.push({ code: 1005, itemIndex: idx, message: 'ترکیب عنوان و شماره برنامه /طرح/ردیف متفرقه/تملک دارایی مالی و فصل و ردیف بودجه‌ای ابلاغ دهنده نمی‌تواند تکراری انتخاب شود.' });
        } else {
          form10Combos.add(f10ComboKey);
        }
        if (item.notifier_budget_row && item.executive_body_budget_row && String(item.notifier_budget_row).trim() === String(item.executive_body_budget_row).trim()) {
          errors.push({ code: 1006, itemIndex: idx, message: 'ردیف بودجه‌ای دستگاه اجرایی نمی‌تواند با ردیف بودجه‌ای ابلاغ دهنده یکسان باشد.' });
        }
        const f10Usable = Number(item.usable_transferred_resources || item.initial_balance) || 0;
        const f10Consumed = Number(item.consumed_transferred) || 0;
        const f10Prepay = Number(item.prepayments) || 0;
        const f10OnAccount = Number(item.on_accounts) || 0;
        const f10Sent = Number(item.sent_to_treasury) || 0;
        const f10Objection = Number(item.objection_transferred) || 0;
        const f10Deficit = Number(item.deficit_transferred) || 0;
        const f10UnusedBonds = Number(item.unused_bonds) || 0;
        const f10YearEnd = Number(item.year_end_balance) || 0;
        const calcF10YearEnd = f10Usable - (f10Consumed + f10Prepay + f10OnAccount + f10Sent + f10Objection + f10Deficit + f10UnusedBonds);
        if (f10YearEnd !== calcF10YearEnd && item.year_end_balance !== undefined) {
          errors.push({ code: 1003, itemIndex: idx, message: 'مبلغ فیلد "مانده پایان سال" بایستی با مبلغ فیلد "منابع انتقالی قابل مصرف" منهای مبالغ فیلدهای "اعتبار انتقالی مصرف شده"، ..... و "اوراق مصرف نشده" برابر باشد' });
        }
      }

      // ─── خطای ۱۰۰۷ ────────────────────────────────────────────────────────
      if ((accountKind?.includes("هزینه‌ای") || item.is_expense_form) && (Number(item.inventory) > 0 || Number(item.prepayment_materials_goods) > 0)) {
        errors.push({ code: 1007, itemIndex: idx, message: 'فیلدهای "موجودی‌ها" و "پیش‌پرداخت مواد و کالا" نبایستی برای فرم‌های اعتبارات هزینه و اعتبارات هزینه - اختصاصی تکمیل شود.' });
      }

      // ─── خطای ۱۱۶۰ ────────────────────────────────────────────────────────
      if ((Number(item.transferred_objection_docs) > 0 || Number(item.transferred_deficit) > 0) && item.form_status !== "واخواهی") {
        errors.push({ code: 1160, itemIndex: idx, message: 'در صورتی که ستون اسناد واخواهی شده انتقالی یا کسری ابواب جمعی انتقالی گردیده است، وضعیت فرم می بایست فرم واخواهی باشد.' });
      }
    });

    // مرتب‌سازی خطاها بر اساس کد از کمترین به بیشترین
    errors.sort((a, b) => a.code - b.code);

    return c.json({
      success: true,
      valid: errors.length === 0,
      errorsCount: errors.length,
      errors,
      message: errors.length === 0 ? "کنترل‌های فرم عملکرد سناما تایید شد" : "مغایرت‌هایی در فرم عملکرد سناما وجود دارد"
    });
  } catch (error: any) {
    return c.json({ success: false, message: error.message }, 500);
  }
});

// ─── Budget Amendments (اصلاحیه بودجه) ──────────────────────────────────────────
router.get("/budget/amendments", async (c) => {
  const data = await getDb().collection("budget_amendments").find().sort({ createdAt: -1 }).toArray();
  return c.json({ data: data.map((d) => serialize(d as Record<string, unknown>)), message: "لیست اصلاحیه‌های بودجه" });
});

router.post("/budget/amendments", async (c) => {
  const body = await c.req.json();
  const amendment_number = `AMD-${body.fiscal_year || 1403}-${Date.now()}`;
  const doc = {
    ...body,
    amendment_number,
    status: body.status ?? "approved",
    agreement_id: body.agreement_id ? new ObjectId(body.agreement_id) : undefined,
    createdAt: new Date().toISOString()
  };
  const result = await getDb().collection("budget_amendments").insertOne(doc);
  const inserted = await getDb().collection("budget_amendments").findOne({ _id: result.insertedId });
  return c.json({ message: "اصلاحیه بودجه با موفقیت ثبت شد", data: serialize(inserted as Record<string, unknown>) }, 201);
});

router.post("/budget/amendments/:id", async (c) => {
  const id = c.req.param("id");
  let oid: ObjectId;
  try { oid = new ObjectId(id); } catch { return c.json({ message: "شناسه نامعتبر است" }, 400); }
  const body = await c.req.json();
  const { _id, ...updateData } = body;
  const result = await getDb().collection("budget_amendments").findOneAndUpdate(
    { _id: oid },
    { $set: { ...updateData, updatedAt: new Date().toISOString() } },
    { returnDocument: "after" }
  );
  if (!result) return c.json({ message: "اصلاحیه یافت نشد" }, 404);
  return c.json({ message: "اصلاحیه با موفقیت بروزرسانی شد", data: serialize(result as Record<string, unknown>) });
});

router.post("/budget/amendments/:id/delete", async (c) => {
  const id = c.req.param("id");
  let oid: ObjectId;
  try { oid = new ObjectId(id); } catch { return c.json({ message: "شناسه نامعتبر است" }, 400); }
  const result = await getDb().collection("budget_amendments").deleteOne({ _id: oid });
  if (result.deletedCount === 0) return c.json({ message: "اصلاحیه یافت نشد" }, 404);
  return c.json({ message: "اصلاحیه با موفقیت حذف شد" });
});

// ─── Credit Funding / Commitment (تأمین اعتبار) ─────────────────────────────
router.get("/funding/requests", async (c) => {
  const data = await getDb().collection("credit_funding_requests").find().sort({ createdAt: -1 }).toArray();
  return c.json({ data: data.map((d) => serialize(d as Record<string, unknown>)), message: "لیست درخواست‌های تأمین اعتبار" });
});

router.post("/funding/requests", async (c) => {
  const body = await c.req.json();
  const request_number = `FND-REQ-${body.fiscal_year || 1403}-${Date.now()}`;
  const confirmation_code = `CNF-${Math.floor(100000 + Math.random() * 900000)}`;
  const doc = {
    ...body,
    request_number,
    confirmation_code,
    status: body.status ?? "approved",
    agreement_id: body.agreement_id ? new ObjectId(body.agreement_id) : undefined,
    allocation_id: body.allocation_id ? new ObjectId(body.allocation_id) : undefined,
    createdAt: new Date().toISOString()
  };
  const result = await getDb().collection("credit_funding_requests").insertOne(doc);
  const inserted = await getDb().collection("credit_funding_requests").findOne({ _id: result.insertedId });
  return c.json({ message: "درخواست تأمین اعتبار ثبت و گواهی صادر شد", data: serialize(inserted as Record<string, unknown>) }, 201);
});

router.post("/funding/requests/:id", async (c) => {
  const id = c.req.param("id");
  let oid: ObjectId;
  try { oid = new ObjectId(id); } catch { return c.json({ message: "شناسه نامعتبر است" }, 400); }
  const body = await c.req.json();
  const { _id, ...updateData } = body;
  const result = await getDb().collection("credit_funding_requests").findOneAndUpdate(
    { _id: oid },
    { $set: { ...updateData, updatedAt: new Date().toISOString() } },
    { returnDocument: "after" }
  );
  if (!result) return c.json({ message: "درخواست یافت نشد" }, 404);
  return c.json({ message: "درخواست تأمین اعتبار بروزرسانی شد", data: serialize(result as Record<string, unknown>) });
});

router.post("/funding/requests/:id/delete", async (c) => {
  const id = c.req.param("id");
  let oid: ObjectId;
  try { oid = new ObjectId(id); } catch { return c.json({ message: "شناسه نامعتبر است" }, 400); }
  const result = await getDb().collection("credit_funding_requests").deleteOne({ _id: oid });
  if (result.deletedCount === 0) return c.json({ message: "درخواست یافت نشد" }, 404);
  return c.json({ message: "درخواست تأمین اعتبار حذف شد" });
});

// ─── Obligations (تعهدات مالی) ────────────────────────────────────────────────
router.get("/obligations", async (c) => {
  const data = await getDb().collection("credit_obligations").find().sort({ createdAt: -1 }).toArray();
  return c.json({ data: data.map((d) => serialize(d as Record<string, unknown>)), message: "لیست تعهدات مالی" });
});

router.post("/obligations", async (c) => {
  const body = await c.req.json();
  const obligation_number = `OBL-${body.fiscal_year || 1403}-${Date.now()}`;
  const doc = {
    ...body,
    obligation_number,
    released_amount: 0,
    status: body.status ?? "active",
    funding_confirmation_id: body.funding_confirmation_id ? new ObjectId(body.funding_confirmation_id) : undefined,
    contract_id: body.contract_id ? new ObjectId(body.contract_id) : undefined,
    createdAt: new Date().toISOString()
  };
  const result = await getDb().collection("credit_obligations").insertOne(doc);
  const inserted = await getDb().collection("credit_obligations").findOne({ _id: result.insertedId });
  return c.json({ message: "تعهد مالی با موفقیت ایجاد شد", data: serialize(inserted as Record<string, unknown>) }, 201);
});

router.post("/obligations/:id", async (c) => {
  const id = c.req.param("id");
  let oid: ObjectId;
  try { oid = new ObjectId(id); } catch { return c.json({ message: "شناسه نامعتبر است" }, 400); }
  const body = await c.req.json();
  const { _id, ...updateData } = body;
  const result = await getDb().collection("credit_obligations").findOneAndUpdate(
    { _id: oid },
    { $set: { ...updateData, status: "modified", updatedAt: new Date().toISOString() } },
    { returnDocument: "after" }
  );
  if (!result) return c.json({ message: "تعهد یافت نشد" }, 404);
  return c.json({ message: "تعهد با موفقیت اصلاح شد", data: serialize(result as Record<string, unknown>) });
});

router.post("/obligations/:id/release", async (c) => {
  const id = c.req.param("id");
  let oid: ObjectId;
  try { oid = new ObjectId(id); } catch { return c.json({ message: "شناسه نامعتبر است" }, 400); }
  const body = await c.req.json();
  const releaseAmount = Number(body.release_amount) || 0;

  const ob = await getDb().collection("credit_obligations").findOne({ _id: oid });
  if (!ob) return c.json({ message: "تعهد یافت نشد" }, 404);

  const currentReleased = Number(ob.released_amount) || 0;
  const newReleased = currentReleased + releaseAmount;
  const totalAmount = Number(ob.amount) || 0;
  const isFullyReleased = newReleased >= totalAmount;

  const result = await getDb().collection("credit_obligations").findOneAndUpdate(
    { _id: oid },
    {
      $set: {
        released_amount: newReleased,
        status: isFullyReleased ? "released" : "active",
        release_date: new Date().toISOString().split("T")[0],
        updatedAt: new Date().toISOString()
      }
    },
    { returnDocument: "after" }
  );
  return c.json({ message: "آزادسازی تعهد با موفقیت انجام شد", data: serialize(result as Record<string, unknown>) });
});

router.post("/obligations/:id/delete", async (c) => {
  const id = c.req.param("id");
  let oid: ObjectId;
  try { oid = new ObjectId(id); } catch { return c.json({ message: "شناسه نامعتبر است" }, 400); }
  const result = await getDb().collection("credit_obligations").deleteOne({ _id: oid });
  if (result.deletedCount === 0) return c.json({ message: "تعهد یافت نشد" }, 404);
  return c.json({ message: "تعهد با موفقیت حذف شد" });
});

// ─── Realization / Accrual (تحقق / تسجیل) ───────────────────────────────────
router.get("/realizations", async (c) => {
  const data = await getDb().collection("credit_realizations").find().sort({ createdAt: -1 }).toArray();
  return c.json({ data: data.map((d) => serialize(d as Record<string, unknown>)), message: "لیست موارد تحقق/تسجیل شده" });
});

router.post("/realizations", async (c) => {
  const body = await c.req.json();
  const realization_number = `RLZ-${body.fiscal_year || 1403}-${Date.now()}`;
  const doc = {
    ...body,
    realization_number,
    status: body.status ?? "verified",
    obligation_id: body.obligation_id ? new ObjectId(body.obligation_id) : undefined,
    createdAt: new Date().toISOString()
  };
  const result = await getDb().collection("credit_realizations").insertOne(doc);
  const inserted = await getDb().collection("credit_realizations").findOne({ _id: result.insertedId });
  return c.json({ message: "تسجیل/تحقق با موفقیت ثبت شد", data: serialize(inserted as Record<string, unknown>) }, 201);
});

router.post("/realizations/:id", async (c) => {
  const id = c.req.param("id");
  let oid: ObjectId;
  try { oid = new ObjectId(id); } catch { return c.json({ message: "شناسه نامعتبر است" }, 400); }
  const body = await c.req.json();
  const { _id, ...updateData } = body;
  const result = await getDb().collection("credit_realizations").findOneAndUpdate(
    { _id: oid },
    { $set: { ...updateData, updatedAt: new Date().toISOString() } },
    { returnDocument: "after" }
  );
  if (!result) return c.json({ message: "مورد تسجیل یافت نشد" }, 404);
  return c.json({ message: "تسجیل با موفقیت ویرایش شد", data: serialize(result as Record<string, unknown>) });
});

router.post("/realizations/:id/delete", async (c) => {
  const id = c.req.param("id");
  let oid: ObjectId;
  try { oid = new ObjectId(id); } catch { return c.json({ message: "شناسه نامعتبر است" }, 400); }
  const result = await getDb().collection("credit_realizations").deleteOne({ _id: oid });
  if (result.deletedCount === 0) return c.json({ message: "مورد تسجیل یافت نشد" }, 404);
  return c.json({ message: "تسجیل با موفقیت حذف شد" });
});

// ─── Payment Remittances & Returns (حواله و برگشت پرداخت) ───────────────────
router.get("/payments/remittances", async (c) => {
  const data = await getDb().collection("credit_remittances").find().sort({ createdAt: -1 }).toArray();
  return c.json({ data: data.map((d) => serialize(d as Record<string, unknown>)), message: "لیست حواله‌ها و پرداخت‌ها" });
});

router.post("/payments/remittances", async (c) => {
  const body = await c.req.json();
  const remittance_number = `REM-${body.fiscal_year || 1403}-${Date.now()}`;
  const doc = {
    ...body,
    remittance_number,
    status: body.status ?? "paid",
    realization_id: body.realization_id ? new ObjectId(body.realization_id) : undefined,
    createdAt: new Date().toISOString()
  };
  const result = await getDb().collection("credit_remittances").insertOne(doc);
  const inserted = await getDb().collection("credit_remittances").findOne({ _id: result.insertedId });
  return c.json({ message: "حواله/پرداخت با موفقیت صادر شد", data: serialize(inserted as Record<string, unknown>) }, 201);
});

router.get("/payments/returns", async (c) => {
  const data = await getDb().collection("credit_returns").find().sort({ createdAt: -1 }).toArray();
  return c.json({ data: data.map((d) => serialize(d as Record<string, unknown>)), message: "لیست برگشت پرداخت‌ها" });
});

router.post("/payments/returns", async (c) => {
  const body = await c.req.json();
  const return_number = `RET-${body.fiscal_year || 1403}-${Date.now()}`;
  const doc = {
    ...body,
    return_number,
    status: "processed",
    remittance_id: body.remittance_id ? new ObjectId(body.remittance_id) : undefined,
    createdAt: new Date().toISOString()
  };
  const result = await getDb().collection("credit_returns").insertOne(doc);
  if (body.remittance_id) {
    try {
      await getDb().collection("credit_remittances").updateOne(
        { _id: new ObjectId(body.remittance_id) },
        { $set: { status: "returned" } }
      );
    } catch {}
  }
  const inserted = await getDb().collection("credit_returns").findOne({ _id: result.insertedId });
  return c.json({ message: "برگشت پرداخت ثبت شد", data: serialize(inserted as Record<string, unknown>) }, 201);
});

// ─── Dashboard Stats (داشبورد جامع اعتبارات) ─────────────────────────────────
router.get("/dashboard-stats", async (c) => {
  try {
    const db = getDb();
    const fiscalYear = Number(c.req.query("fiscalYear")) || 1403;

    const [
      agreements,
      amendments,
      allocations,
      fundingRequests,
      obligations,
      realizations,
      remittances,
      returns
    ] = await Promise.all([
      db.collection("agreements").find({ fiscal_year: fiscalYear }).toArray(),
      db.collection("budget_amendments").find({ fiscal_year: fiscalYear }).toArray(),
      db.collection("credit_allocations").find({ fiscal_year: fiscalYear }).toArray(),
      db.collection("credit_funding_requests").find({ fiscal_year: fiscalYear }).toArray(),
      db.collection("credit_obligations").find({ fiscal_year: fiscalYear }).toArray(),
      db.collection("credit_realizations").find({ fiscal_year: fiscalYear }).toArray(),
      db.collection("credit_remittances").find({ fiscal_year: fiscalYear }).toArray(),
      db.collection("credit_returns").find({ fiscal_year: fiscalYear }).toArray(),
    ]);

    const totalApproved = agreements.reduce((sum, item) => sum + (Number(item.total_amount) || 0), 0);
    const totalAmendments = amendments.reduce((sum, item) => {
      const amt = Number(item.amount) || 0;
      return item.amendment_type === "increase" ? sum + amt : item.amendment_type === "decrease" ? sum - amt : sum;
    }, 0);
    const netBudget = totalApproved + totalAmendments;

    const totalAllocated = allocations.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
    const totalFundingRequested = fundingRequests.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
    const totalObligations = obligations.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
    const totalReleasedObligations = obligations.reduce((sum, item) => sum + (Number(item.released_amount) || 0), 0);
    const netObligations = Math.max(0, totalObligations - totalReleasedObligations);

    const totalVerifiedRealized = realizations.reduce((sum, item) => sum + (Number(item.verified_amount) || 0), 0);
    const totalRemitted = remittances.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
    const totalReturned = returns.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
    const netPayments = Math.max(0, totalRemitted - totalReturned);

    const unallocatedBudget = Math.max(0, netBudget - totalAllocated);
    const availableAllocation = Math.max(0, totalAllocated - totalFundingRequested);

    // ۱. اعتبارات نزدیک به اتمام (مصرف/تخصیص بالای ۷۰٪)
    const nearExhaustionList = agreements.map((agr) => {
      const agrId = String(agr._id);
      const agrAlloc = allocations
        .filter((al) => String(al.agreement_id) === agrId)
        .reduce((sum, al) => sum + (Number(al.amount) || 0), 0);
      const totalBudget = Number(agr.total_amount) || 0;
      const usagePercent = totalBudget > 0 ? Math.round((agrAlloc / totalBudget) * 100) : 0;
      return {
        _id: agrId,
        title: agr.title || agr.agreement_number,
        program_code: agr.program_code,
        totalBudget,
        allocatedAmount: agrAlloc,
        remainingAmount: Math.max(0, totalBudget - agrAlloc),
        usagePercent
      };
    }).filter((item) => item.usagePercent >= 70 || item.remainingAmount === 0);

    // ۲. تعهدات باز
    const openObligationsList = obligations
      .filter((o) => o.status === "active" || (Number(o.amount) || 0) > (Number(o.released_amount) || 0))
      .map((o) => serialize(o as Record<string, unknown>));

    // ۳. درخواست‌های در انتظار تایید
    const pendingRequestsList = fundingRequests
      .filter((r) => r.status === "pending")
      .map((r) => serialize(r as Record<string, unknown>));

    // ۴. پرداخت‌های در انتظار
    const pendingPaymentsList = remittances
      .filter((rem) => rem.status === "pending" || rem.status === "draft")
      .map((rem) => serialize(rem as Record<string, unknown>));

    return c.json({
      success: true,
      fiscalYear,
      stats: {
        totalApproved,
        totalAmendments,
        netBudget,
        totalAllocated,
        unallocatedBudget,
        totalFundingRequested,
        availableAllocation,
        totalObligations,
        totalReleasedObligations,
        netObligations,
        totalVerifiedRealized,
        totalRemitted,
        totalReturned,
        netPayments
      },
      counts: {
        agreementsCount: agreements.length,
        amendmentsCount: amendments.length,
        allocationsCount: allocations.length,
        fundingCount: fundingRequests.length,
        obligationsCount: obligations.length,
        realizationsCount: realizations.length,
        remittancesCount: remittances.length,
        returnsCount: returns.length
      },
      lists: {
        nearExhaustionList,
        openObligationsList,
        pendingRequestsList,
        pendingPaymentsList
      }
    });
  } catch (error: any) {
    return c.json({ success: false, message: error.message }, 500);
  }
});

// ─── 4-Way Performance Statements Endpoint (صورتحساب‌های ۴گانه عملکرد دریافت و پرداخت) ───
router.get("/performance-statements-4way", async (c) => {
  try {
    const db = getDb();
    const fiscalYearQuery = c.req.query("fiscal_year");
    const periodQuery = c.req.query("period");

    let agreementFilter: any = {};
    let allocationFilter: any = {};
    let realizationFilter: any = {};

    if (fiscalYearQuery && fiscalYearQuery !== "all") {
      const fy = Number(fiscalYearQuery) || 1404;
      agreementFilter.fiscal_year = fy;
      allocationFilter.fiscal_year = fy;
      realizationFilter.fiscal_year = fy;
    }

    if (periodQuery && periodQuery !== "all") {
      allocationFilter.period = periodQuery;
    }

    const agreements = await db.collection("agreements").find(agreementFilter).toArray();
    const allocations = await db.collection("credit_allocations").find(allocationFilter).toArray();
    const realizations = await db.collection("credit_realizations").find(realizationFilter).toArray();

    // تابع نرمال‌سازی نوع منبع
    const getSourceType = (doc: any) => {
      const s = String(doc.source_type || doc.sourceType || "1").trim();
      return (s === "2" || s === "special" || s === "specific") ? "2" : "1";
    };

    // ۱. صورتحساب هزینه‌ای عمومی (Moain: 92001 / 91001, Source: 1)
    const expensePublicAgrs = agreements.filter(
      (a) => a.credit_category !== "capital" && getSourceType(a) === "1"
    );
    const expensePublicBudget = expensePublicAgrs.reduce((sum, a) => sum + (Number(a.total_amount) || 0), 0);
    const expensePublicAllocs = allocations.filter((al) => {
      const parent = agreements.find((a) => String(a._id) === String(al.agreement_id));
      return parent ? (parent.credit_category !== "capital" && getSourceType(parent) === "1") : (al.credit_category !== "capital" && getSourceType(al) === "1");
    });
    const expensePublicAlloc = expensePublicAllocs.reduce((sum, al) => sum + (Number(al.amount) || 0), 0);
    const expensePublicConsumed = realizations
      .filter((r) => r.credit_category !== "capital" && getSourceType(r) === "1")
      .reduce((sum, r) => sum + (Number(r.verified_amount || r.amount) || 0), 0);

    // تفکیک برنامه‌ها در هزینه‌ای عمومی
    const expensePublicProgramsMap: Record<string, { programCode: string; title: string; budget: number; allocated: number }> = {};
    expensePublicAgrs.forEach((agr) => {
      (agr.items || []).forEach((item: any) => {
        const pCode = item.programOrProjectNumber || agr.program_code || "برنامه عمومی";
        if (!expensePublicProgramsMap[pCode]) {
          expensePublicProgramsMap[pCode] = { programCode: pCode, title: `برنامه/فعالیت کد ${pCode}`, budget: 0, allocated: 0 };
        }
        expensePublicProgramsMap[pCode].budget += Number(item.amount) || 0;
      });
    });
    expensePublicAllocs.forEach((al) => {
      const pCode = al.program_code || "برنامه عمومی";
      if (!expensePublicProgramsMap[pCode]) {
        expensePublicProgramsMap[pCode] = { programCode: pCode, title: `برنامه/فعالیت کد ${pCode}`, budget: 0, allocated: 0 };
      }
      expensePublicProgramsMap[pCode].allocated += Number(al.amount) || 0;
    });

    // ۲. صورتحساب هزینه‌ای اختصاصی (Moain: 92001 / 91001, Source: 2)
    const expenseDedicatedAgrs = agreements.filter(
      (a) => a.credit_category !== "capital" && getSourceType(a) === "2"
    );
    const expenseDedicatedBudget = expenseDedicatedAgrs.reduce((sum, a) => sum + (Number(a.total_amount) || 0), 0);
    const expenseDedicatedAllocs = allocations.filter((al) => {
      const parent = agreements.find((a) => String(a._id) === String(al.agreement_id));
      return parent ? (parent.credit_category !== "capital" && getSourceType(parent) === "2") : (al.credit_category !== "capital" && getSourceType(al) === "2");
    });
    const expenseDedicatedAlloc = expenseDedicatedAllocs.reduce((sum, al) => sum + (Number(al.amount) || 0), 0);
    const expenseDedicatedConsumed = realizations
      .filter((r) => r.credit_category !== "capital" && getSourceType(r) === "2")
      .reduce((sum, r) => sum + (Number(r.verified_amount || r.amount) || 0), 0);

    // تفکیک برنامه‌ها در هزینه‌ای اختصاصی
    const expenseDedicatedProgramsMap: Record<string, { programCode: string; title: string; budget: number; allocated: number }> = {};
    expenseDedicatedAgrs.forEach((agr) => {
      (agr.items || []).forEach((item: any) => {
        const pCode = item.programOrProjectNumber || agr.program_code || "برنامه اختصاصی";
        if (!expenseDedicatedProgramsMap[pCode]) {
          expenseDedicatedProgramsMap[pCode] = { programCode: pCode, title: `برنامه/فعالیت کد ${pCode}`, budget: 0, allocated: 0 };
        }
        expenseDedicatedProgramsMap[pCode].budget += Number(item.amount) || 0;
      });
    });
    expenseDedicatedAllocs.forEach((al) => {
      const pCode = al.program_code || "برنامه اختصاصی";
      if (!expenseDedicatedProgramsMap[pCode]) {
        expenseDedicatedProgramsMap[pCode] = { programCode: pCode, title: `برنامه/فعالیت کد ${pCode}`, budget: 0, allocated: 0 };
      }
      expenseDedicatedProgramsMap[pCode].allocated += Number(al.amount) || 0;
    });

    // ۳. صورتحساب تملک دارایی‌های سرمایه‌ای عمومی (Moain: 92002 / 91002, Source: 1)
    const capitalPublicAgrs = agreements.filter(
      (a) => a.credit_category === "capital" && getSourceType(a) === "1"
    );
    const capitalPublicBudget = capitalPublicAgrs.reduce((sum, a) => sum + (Number(a.total_amount) || 0), 0);
    const capitalPublicAllocs = allocations.filter((al) => {
      const parent = agreements.find((a) => String(a._id) === String(al.agreement_id));
      return parent ? (parent.credit_category === "capital" && getSourceType(parent) === "1") : (al.credit_category === "capital" && getSourceType(al) === "1");
    });
    const capitalPublicAlloc = capitalPublicAllocs.reduce((sum, al) => sum + (Number(al.amount) || 0), 0);
    const capitalPublicConsumed = realizations
      .filter((r) => r.credit_category === "capital" && getSourceType(r) === "1")
      .reduce((sum, r) => sum + (Number(r.verified_amount || r.amount) || 0), 0);

    // تفکیک پروژه‌ها در تملک عمومی
    const capitalPublicProjectsMap: Record<string, { projectCode: string; title: string; budget: number; allocated: number }> = {};
    capitalPublicAgrs.forEach((agr) => {
      (agr.items || []).forEach((item: any) => {
        const pCode = item.programOrProjectNumber || "فاقد کد پروژه";
        if (!capitalPublicProjectsMap[pCode]) {
          capitalPublicProjectsMap[pCode] = { projectCode: pCode, title: `طرح/پروژه کد ${pCode}`, budget: 0, allocated: 0 };
        }
        capitalPublicProjectsMap[pCode].budget += Number(item.amount) || 0;
      });
    });
    capitalPublicAllocs.forEach((al) => {
      const parentAgr = agreements.find((a) => String(a._id) === String(al.agreement_id));
      const pCode = al.program_code || (parentAgr?.items?.[0]?.programOrProjectNumber) || "فاقد کد پروژه";
      if (!capitalPublicProjectsMap[pCode]) {
        capitalPublicProjectsMap[pCode] = { projectCode: pCode, title: `طرح/پروژه کد ${pCode}`, budget: 0, allocated: 0 };
      }
      capitalPublicProjectsMap[pCode].allocated += Number(al.amount) || 0;
    });

    // ۴. صورتحساب تملک دارایی‌های سرمایه‌ای اختصاصی (Moain: 92002 / 91002, Source: 2)
    const capitalDedicatedAgrs = agreements.filter(
      (a) => a.credit_category === "capital" && getSourceType(a) === "2"
    );
    const capitalDedicatedBudget = capitalDedicatedAgrs.reduce((sum, a) => sum + (Number(a.total_amount) || 0), 0);
    const capitalDedicatedAllocs = allocations.filter((al) => {
      const parent = agreements.find((a) => String(a._id) === String(al.agreement_id));
      return parent ? (parent.credit_category === "capital" && getSourceType(parent) === "2") : (al.credit_category === "capital" && getSourceType(al) === "2");
    });
    const capitalDedicatedAlloc = capitalDedicatedAllocs.reduce((sum, al) => sum + (Number(al.amount) || 0), 0);
    const capitalDedicatedConsumed = realizations
      .filter((r) => r.credit_category === "capital" && getSourceType(r) === "2")
      .reduce((sum, r) => sum + (Number(r.verified_amount || r.amount) || 0), 0);

    // تفکیک پروژه‌ها در تملک اختصاصی
    const capitalDedicatedProjectsMap: Record<string, { projectCode: string; title: string; budget: number; allocated: number }> = {};
    capitalDedicatedAgrs.forEach((agr) => {
      (agr.items || []).forEach((item: any) => {
        const pCode = item.programOrProjectNumber || "فاقد کد پروژه";
        if (!capitalDedicatedProjectsMap[pCode]) {
          capitalDedicatedProjectsMap[pCode] = { projectCode: pCode, title: `طرح/پروژه کد ${pCode}`, budget: 0, allocated: 0 };
        }
        capitalDedicatedProjectsMap[pCode].budget += Number(item.amount) || 0;
      });
    });
    capitalDedicatedAllocs.forEach((al) => {
      const parentAgr = agreements.find((a) => String(a._id) === String(al.agreement_id));
      const pCode = al.program_code || (parentAgr?.items?.[0]?.programOrProjectNumber) || "فاقد کد پروژه";
      if (!capitalDedicatedProjectsMap[pCode]) {
        capitalDedicatedProjectsMap[pCode] = { projectCode: pCode, title: `طرح/پروژه کد ${pCode}`, budget: 0, allocated: 0 };
      }
      capitalDedicatedProjectsMap[pCode].allocated += Number(al.amount) || 0;
    });

    return c.json({
      success: true,
      data: {
        // ۱. صورتحساب هزینه‌ای عمومی
        expensePublic: {
          statementTitle: "۱. صورتحساب هزینه‌ای عمومی",
          debtorCode: "92001",
          creditorCode: "91001",
          allocationDebtorCode: "93001",
          moeinName: "اعتبارات مصوب هزینه‌ای - منبع عمومی",
          sourceType: "1",
          approvedBudget: expensePublicBudget,
          allocated: expensePublicAlloc,
          consumed: expensePublicConsumed,
          remaining: Math.max(0, expensePublicBudget - expensePublicConsumed),
          agreementsCount: expensePublicAgrs.length,
          agreements: expensePublicAgrs.map((a) => serialize(a as Record<string, unknown>)),
          programsBreakdown: Object.values(expensePublicProgramsMap)
        },
        // ۲. صورتحساب هزینه‌ای اختصاصی
        expenseDedicated: {
          statementTitle: "۲. صورتحساب هزینه‌ای اختصاصی",
          debtorCode: "92001",
          creditorCode: "91001",
          allocationDebtorCode: "93001",
          moeinName: "اعتبارات مصوب هزینه‌ای - منبع اختصاصی",
          sourceType: "2",
          approvedBudget: expenseDedicatedBudget,
          allocated: expenseDedicatedAlloc,
          consumed: expenseDedicatedConsumed,
          remaining: Math.max(0, expenseDedicatedBudget - expenseDedicatedConsumed),
          agreementsCount: expenseDedicatedAgrs.length,
          agreements: expenseDedicatedAgrs.map((a) => serialize(a as Record<string, unknown>)),
          programsBreakdown: Object.values(expenseDedicatedProgramsMap)
        },
        // ۳. صورتحساب تملک عمومی
        capitalPublic: {
          statementTitle: "۳. صورتحساب تملک دارایی‌های سرمایه‌ای عمومی",
          debtorCode: "92002",
          creditorCode: "91002",
          allocationDebtorCode: "93002",
          moeinName: "اعتبارات مصوب تملک دارایی‌های سرمایه‌ای - منبع عمومی",
          sourceType: "1",
          approvedBudget: capitalPublicBudget,
          allocated: capitalPublicAlloc,
          consumed: capitalPublicConsumed,
          remaining: Math.max(0, capitalPublicBudget - capitalPublicConsumed),
          agreementsCount: capitalPublicAgrs.length,
          agreements: capitalPublicAgrs.map((a) => serialize(a as Record<string, unknown>)),
          projectsBreakdown: Object.values(capitalPublicProjectsMap)
        },
        // ۴. صورتحساب تملک اختصاصی
        capitalDedicated: {
          statementTitle: "۴. صورتحساب تملک دارایی‌های سرمایه‌ای اختصاصی",
          debtorCode: "92002",
          creditorCode: "91002",
          allocationDebtorCode: "93002",
          moeinName: "اعتبارات مصوب تملک دارایی‌های سرمایه‌ای - منبع اختصاصی",
          sourceType: "2",
          approvedBudget: capitalDedicatedBudget,
          allocated: capitalDedicatedAlloc,
          consumed: capitalDedicatedConsumed,
          remaining: Math.max(0, capitalDedicatedBudget - capitalDedicatedConsumed),
          agreementsCount: capitalDedicatedAgrs.length,
          agreements: capitalDedicatedAgrs.map((a) => serialize(a as Record<string, unknown>)),
          projectsBreakdown: Object.values(capitalDedicatedProjectsMap)
        }
      }
    });
  } catch (err: any) {
    console.error("Credits report generation error:", err);
    return c.json({ success: false, message: "خطا در تولید گزارش اعتبارات" }, 500);
  }
});

// ─── Credit Receipts (دریافت اعتبارات) ──────────────────────────────────────────
router.get("/receipts", async (c) => {
  const data = await getDb().collection("credit_receipts").find().sort({ createdAt: -1 }).toArray();
  return c.json({ data: data.map((d) => serialize(d as Record<string, unknown>)), message: "لیست دریافتی‌های اعتبارات" });
});

router.post("/receipts", async (c) => {
  const body = await c.req.json();
  const receipt_number = body.receipt_number || `RCPT-${body.fiscalYear || body.fiscal_year || 1404}-${Date.now()}`;
  const receiptBaseCode = body.receiptBaseCode || `RCPT-BASE-${Math.floor(100000 + Math.random() * 900000)}`;

  const doc = {
    ...body,
    receipt_number,
    receiptBaseCode,
    status: body.status ?? "confirmed",
    createdAt: new Date().toISOString()
  };

  const result = await getDb().collection("credit_receipts").insertOne(doc);
  const inserted = await getDb().collection("credit_receipts").findOne({ _id: result.insertedId });
  const authUser = getAuthUser(c);

  // ایجاد سند حسابداری دریافت اعتبارات و ورود آن به چرخه تأیید (در صورت درخواست صدور)
  let journalDocNum = null;
  if (body.issue_journal_voucher !== false) {
    try {
      journalDocNum = `DOC-RCPT-${Date.now()}`;
      const isCapital = body.creditCategory === "capital" || body.credit_category === "capital";
      const isCentral = body.creditType === "central" || body.credit_type === "notified" || body.creditType === "notified";
      const isPrior = body.yearType === "prior" || String(body.yearType) === "3" || body.yearType === "سنواتی";
      const isSpecial = body.sourceType === "special" || body.sourceType === "2" || body.sourceType === "اختصاصی";
      const srcTitle = isSpecial ? "منبع اختصاصی" : "منبع عمومی";
      const catTitle = isCapital ? "تملک دارایی‌های سرمایه‌ای" : "هزینه‌ای";
      const typeTitle = isCentral ? "ابلاغی متمرکز" : "استانی (مصوب)";
      const yearTitle = isPrior ? "سنواتی" : body.yearType === "supplementary" ? "متمم" : "جاری";

      const totalAmt = Number(body.totalAmount || body.amount) || 0;

      // ساخت آرتیکل‌ها
      const lines: any[] = [];
      if (!isCapital) {
        // هزینه‌ای
        const bankCode = "11001";
        const bankName = `بانک اعتبارات هزینه‌ای (${srcTitle})`;
        if (!isCentral) {
          const credCode = isPrior ? "41007" : (body.creditAccountCode || "41001");
          const credName = isPrior ? `دریافت اعتبارات هزینه‌ای سنواتی (${srcTitle})` : `دریافت اعتبارات جاری (${srcTitle})`;
          lines.push({ account_code: bankCode, account_name: bankName, debit: totalAmt, credit: 0, source_type: body.sourceType });
          lines.push({ account_code: credCode, account_name: credName, debit: 0, credit: totalAmt, source_type: body.sourceType });
        } else {
          lines.push({ account_code: bankCode, account_name: bankName, debit: totalAmt, credit: 0, source_type: body.sourceType });
          lines.push({ account_code: "46001", account_name: `درآمد انتقالات (${srcTitle})`, debit: 0, credit: totalAmt, source_type: body.sourceType });
          lines.push({ account_code: "81017", account_name: `حساب انتظامی اعتبارات ابلاغی ${yearTitle} (${srcTitle})`, debit: totalAmt, credit: 0, is_budgetary: true, source_type: body.sourceType });
          lines.push({ account_code: "82017", account_name: `طرف حساب انتظامی اعتبارات ابلاغی ${yearTitle} (${srcTitle})`, debit: 0, credit: totalAmt, is_budgetary: true, source_type: body.sourceType });
        }
      } else {
        // سرمایه‌ای
        const bankCode = "11002";
        const bankName = `بانک تملک دارایی‌های سرمایه‌ای (${srcTitle})`;
        if (!isCentral) {
          const credCode = isPrior ? "41008" : "41003";
          const credName = isPrior ? `دریافت اعتبارات سرمایه‌ای سنواتی (${srcTitle})` : `دریافت اعتبارات سرمایه‌ای (${srcTitle})`;
          lines.push({ account_code: bankCode, account_name: bankName, debit: totalAmt, credit: 0, source_type: body.sourceType });
          lines.push({ account_code: credCode, account_name: credName, debit: 0, credit: totalAmt, source_type: body.sourceType });
        } else {
          lines.push({ account_code: bankCode, account_name: bankName, debit: totalAmt, credit: 0, source_type: body.sourceType });
          lines.push({ account_code: "46001", account_name: `درآمد انتقالات / اعتبارات سرمایه‌ای ابلاغی (${srcTitle})`, debit: 0, credit: totalAmt, source_type: body.sourceType });
          lines.push({ account_code: "81017", account_name: `حساب انتظامی اعتبارات ابلاغی سرمایه‌ای ${yearTitle} (${srcTitle})`, debit: totalAmt, credit: 0, is_budgetary: true, source_type: body.sourceType });
          lines.push({ account_code: "82017", account_name: `طرف حساب انتظامی اعتبارات ابلاغی سرمایه‌ای ${yearTitle} (${srcTitle})`, debit: 0, credit: totalAmt, is_budgetary: true, source_type: body.sourceType });
          if (body.treasuryInstrument === "treasury_bill" || body.hasTreasuryBills) {
            lines.push({ account_code: "81010", account_name: `اسناد خزانه اسلامی ${yearTitle} (${srcTitle})`, debit: totalAmt, credit: 0, is_budgetary: true, source_type: body.sourceType });
            lines.push({ account_code: "82010", account_name: `طرف حساب اسناد خزانه اسلامی ${yearTitle} (${srcTitle})`, debit: 0, credit: totalAmt, is_budgetary: true, source_type: body.sourceType });
          }
          if (body.treasuryInstrument === "murabaha_bond" || body.hasMurabahaBonds) {
            lines.push({ account_code: "81019", account_name: `اوراق مرابحه ${yearTitle} (${srcTitle})`, debit: totalAmt, credit: 0, is_budgetary: true, source_type: body.sourceType });
            lines.push({ account_code: "82019", account_name: `طرف حساب اوراق مرابحه ${yearTitle} (${srcTitle})`, debit: 0, credit: totalAmt, is_budgetary: true, source_type: body.sourceType });
          }
        }
      }

      await getDb().collection("journal_documents").insertOne({
        document_number: journalDocNum,
        document_type: "CREDIT_RECEIPT",
        fiscal_year: Number(body.fiscalYear || body.fiscal_year) || 1404,
        ...buildInitialWorkflowFields({ createdBy: authUser.username, departmentId: departmentIdFromRequest(c, body.departmentId) }),
        document_date: body.receiptDate || new Date().toLocaleDateString("fa-IR"),
        description: `سند حسابداری دریافت اعتبارات ${catTitle} - ${typeTitle} - سال ${yearTitle} (${srcTitle}): ${body.description || receipt_number}`,
        receipt_id: result.insertedId.toHexString(),
        base_code: receiptBaseCode,
        allocation_base_code: body.allocationBaseCode || "",
        source_type: body.sourceType || "1",
        credit_category: body.creditCategory || "expense",
        lines,
        created_at: new Date().toISOString()
      });

      await getDb().collection("credit_receipts").updateOne(
        { _id: result.insertedId },
        { $set: { journal_document_number: journalDocNum, voucher_status: "issued" } }
      );
    } catch (vErr) {
      console.error("Auto receipt voucher error:", vErr);
    }
  }

  try {
    await logAuditEvent({
      ...authUser,
      action: "ثبت دریافت جدید اعتبارات",
      resource: `دریافت اعتبار: ${receipt_number}`,
      result: "SUCCESS",
      ip: extractClientIp(c),
      userAgent: c.req.header("user-agent") || "",
      eventType: "ADMIN_FUNCTION_USAGE",
      details: {
        receipt_id: result.insertedId.toHexString(),
        receipt_number,
        receiptBaseCode,
        totalAmount: body.totalAmount || body.amount,
        creditCategory: body.creditCategory,
        creditType: body.creditType,
        sourceType: body.sourceType,
        yearType: body.yearType,
        journalDocNum
      }
    });
  } catch (_) {}

  return c.json({
    message: journalDocNum
      ? "دریافت اعتبار با موفقیت ثبت شد و سند حسابداری آن برای گردش تأیید ایجاد گردید."
      : "دریافت اعتبار با موفقیت ثبت شد (بدون صدور سند).",
    data: serialize({ ...inserted, journal_document_number: journalDocNum } as Record<string, unknown>)
  }, 201);
});

router.post("/receipts/:id", async (c) => {
  const id = c.req.param("id");
  let oid: ObjectId;
  try { oid = new ObjectId(id); } catch { return c.json({ message: "شناسه نامعتبر است" }, 400); }
  const body = await c.req.json();
  const { _id, ...updateData } = body;
  const result = await getDb().collection("credit_receipts").findOneAndUpdate(
    { _id: oid },
    { $set: { ...updateData, updatedAt: new Date().toISOString() } },
    { returnDocument: "after" }
  );
  if (!result) return c.json({ message: "دریافت یافت نشد" }, 404);
  return c.json({ message: "دریافت اعتبار با موفقیت بروزرسانی شد", data: serialize(result as Record<string, unknown>) });
});

router.post("/receipts/:id/delete", async (c) => {
  const id = c.req.param("id");
  let oid: ObjectId;
  try { oid = new ObjectId(id); } catch { return c.json({ message: "شناسه نامعتبر است" }, 400); }
  const result = await getDb().collection("credit_receipts").deleteOne({ _id: oid });
  if (result.deletedCount === 0) return c.json({ message: "دریافت یافت نشد" }, 404);
  return c.json({ message: "دریافت اعتبار با موفقیت حذف شد" });
});

router.get("/", (_c) => _c.json({ message: "اعتبارات" }));

export default router;


