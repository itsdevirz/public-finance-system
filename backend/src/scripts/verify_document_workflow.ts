/**
 * Verification for the 6-stage journal-entry approval workflow (سند حسابداری).
 *
 * Chain: حسابدار → تنظیم حساب → رئیس امور مالی → مدیر مالی و ذیحساب → رئیس دستگاه (صدور قطعی)
 * Rules verified:
 *   1. Only the accountant (or admin) may create a journal entry.
 *   2. A new entry starts at the beginning of the chain and advances only step by step.
 *   3. Each stage can only be approved by its own role (others get 403).
 *   4. Rejection returns the entry to the PREVIOUS stage (reject at the accountant is refused).
 *   5. Only the رئیس دستگاه can reach the final issue (status "صدور سند قطعی").
 *   6. Credits/agreement issuance now creates a journal entry that ENTERS the chain
 *      (workflowStep REGULATOR, status "ثبت اولیه") instead of being auto-CONFIRMED.
 *
 * Runs against DB_NAME (use public_finance_test). Cleans up after itself.
 */
import { connectDb, getDb } from "../db/index.js";
import { signToken } from "../lib/auth.js";
import { requireAuth } from "../middleware/requireAuth.js";
import documentsRouter from "../routes/documents.js";
import creditsRouter from "../routes/credits.js";
import { Hono } from "hono";
import { ObjectId } from "mongodb";

const app = new Hono();
app.use("/api/*", requireAuth);
app.route("/api/documents", documentsRouter);
app.route("/api/credits", creditsRouter);

const createdUserIds: ObjectId[] = [];
const createdDocIds: ObjectId[] = [];
const createdAgreementIds: ObjectId[] = [];

async function makeUser(position: string, extra: Record<string, any> = {}) {
  const db = getDb();
  const username = `__wf_${Math.random().toString(36).slice(2, 8)}__`;
  const ins = await db.collection("users").insertOne({
    username,
    position,
    role: position,
    status: "فعال",
    permissions: { "doc.create": true, "doc.edit": true, "doc.approve": true },
    createdAt: new Date().toISOString(),
    ...extra,
  });
  createdUserIds.push(ins.insertedId);
  const token = signToken({ sub: ins.insertedId.toHexString(), username, role: position });
  return { id: ins.insertedId.toHexString(), username, token, position };
}

function authed(token: string, extra: Record<string, string> = {}) {
  return { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...extra };
}

async function createDoc(actor: { token: string }, step = "ACCOUNTANT") {
  const res = await app.request("/api/documents", {
    method: "POST",
    headers: authed(actor.token),
    body: JSON.stringify({
      document_type: "GENERAL_PAYMENT",
      fiscal_year: 1405,
      status: "ثبت اولیه",
      workflowStep: step,
      document_date: "1405/01/01",
      lines: [
        { account_code: "70001", account_name: "حساب تست بدهکار", debit: 1000, credit: 0 },
        { account_code: "70002", account_name: "حساب تست بستانکار", debit: 0, credit: 1000 },
      ],
    }),
  });
  const json: any = await res.json();
  if (json?.data?._id) createdDocIds.push(new ObjectId(json.data._id));
  return { status: res.status, json };
}

async function approve(actor: { token: string }, docId: string) {
  const res = await app.request(`/api/documents/${docId}/workflow/approve`, {
    method: "POST",
    headers: authed(actor.token),
  });
  return { status: res.status, json: await res.json() };
}

async function reject(actor: { token: string }, docId: string, reason = "دلیل تست") {
  const res = await app.request(`/api/documents/${docId}/workflow/reject`, {
    method: "POST",
    headers: authed(actor.token),
    body: JSON.stringify({ reason }),
  });
  return { status: res.status, json: await res.json() };
}

async function docState(docId: string) {
  const d: any = await getDb().collection("journal_documents").findOne({ _id: new ObjectId(docId) });
  return d;
}

async function main() {
  await connectDb();
  const db = getDb();
  let failures = 0;
  const check = (label: string, ok: boolean, extra = "") => {
    console.log(`${ok ? "PASS" : "FAIL"}  ${label}${extra ? "  -> " + extra : ""}`);
    if (!ok) failures++;
  };

  const accountant = await makeUser("حسابدار");
  const regulator = await makeUser("تنظیم حساب");
  const finHead = await makeUser("رئیس امور مالی");
  const finDirector = await makeUser("مدیر مالی و ذیحساب");
  const agencyHead = await makeUser("رئیس دستگاه اجرایی");
  const outsider = await makeUser("کاربر عادی");

  // 1. Only accountant may create
  const rOutsider = await createDoc(outsider);
  check("non-accountant cannot create a document (403)", rOutsider.status === 403, `status=${rOutsider.status} msg=${rOutsider.json?.message || ""}`);

  const rCreate = await createDoc(accountant);
  const docId = rCreate.json?.data?._id;
  check("accountant creates a document (201)", rCreate.status === 201 && !!docId, `status=${rCreate.status}`);
  check("new document starts at ACCOUNTANT / ثبت اولیه", rCreate.json?.data?.workflowStep === "ACCOUNTANT" && rCreate.json?.data?.status === "ثبت اولیه", `step=${rCreate.json?.data?.workflowStep} status=${rCreate.json?.data?.status}`);

  // 2. Wrong role cannot approve at a stage
  //    (advance to REGULATOR first)
  const a1 = await approve(accountant, docId);
  let st = await docState(docId);
  check("accountant sends to تنظیم حساب (REGULATOR)", a1.status === 200 && st.workflowStep === "REGULATOR", `step=${st.workflowStep} role=${st.currentAssigneeRole}`);

  const wrong = await approve(finHead, docId);
  check("wrong role cannot approve at REGULATOR (403)", wrong.status === 403, `status=${wrong.status}`);

  // 3. Step-by-step approval chain
  const a2 = await approve(regulator, docId);
  st = await docState(docId);
  check("تنظیم حساب → رئیس امور مالی (FIN_HEAD)", a2.status === 200 && st.workflowStep === "FIN_HEAD", `step=${st.workflowStep}`);

  const a3 = await approve(finHead, docId);
  st = await docState(docId);
  check("رئیس امور مالی → مدیر مالی و ذیحساب (FIN_DIRECTOR)", a3.status === 200 && st.workflowStep === "FIN_DIRECTOR", `step=${st.workflowStep}`);

  const a4 = await approve(finDirector, docId);
  st = await docState(docId);
  check("مدیر مالی و ذیحساب → رئیس دستگاه (AGENCY_HEAD)", a4.status === 200 && st.workflowStep === "AGENCY_HEAD", `step=${st.workflowStep}`);

  const a5 = await approve(agencyHead, docId);
  st = await docState(docId);
  check("رئیس دستگاه issues final document (FINAL / صدور سند قطعی)", a5.status === 200 && st.workflowStep === "FINAL" && st.status === "صدور سند قطعی", `step=${st.workflowStep} status=${st.status}`);
  check("workflow history records the full chain", Array.isArray(st.workflowHistory) && st.workflowHistory.length >= 6, `history=${st.workflowHistory?.length}`);

  // 4. Rejection returns to previous stage
  const rCreate2 = await createDoc(accountant);
  const docId2 = rCreate2.json?.data?._id;
  await approve(accountant, docId2); // → REGULATOR
  await approve(regulator, docId2); // → FIN_HEAD
  const rejAtAccountant = await reject(accountant, docId2); // accountant cannot reject
  check("reject at accountant stage is refused (403)", rejAtAccountant.status === 403, `status=${rejAtAccountant.status}`);
  const rej = await reject(finHead, docId2, "نقص مدارک");
  let st2 = await docState(docId2);
  check("reject at رئیس امور مالی returns to تنظیم حساب (REGULATOR)", rej.status === 200 && st2.workflowStep === "REGULATOR" && st2.rejectionCount === 1, `step=${st2.workflowStep} count=${st2.rejectionCount}`);

  // 5. Credits agreement issuance enters the chain (not auto-CONFIRMED)
  const agrRes = await app.request("/api/credits/agreements", {
    method: "POST",
    headers: authed(accountant.token),
    body: JSON.stringify({
      title: "موافقتنامه تستی گردش کار",
      fiscal_year: 1405,
      total_amount: 5000000,
      credit_category: "expense",
      source_type: "1",
      issue_journal_voucher: true,
      status: "confirmed",
    }),
  });
  const agrJson: any = await agrRes.json();
  if (agrJson?.data?._id) createdAgreementIds.push(new ObjectId(agrJson.data._id));
  const creditDoc: any = await db.collection("journal_documents").findOne(
    { document_type: "BUDGET_AGREEMENT", agreement_id: String(agrJson?.data?._id) }
  );
  if (creditDoc?._id) createdDocIds.push(creditDoc._id);
  check("credits agreement issues a journal entry (201)", agrRes.status === 201, `status=${agrRes.status}`);
  check("credits journal enters the chain at REGULATOR", creditDoc?.workflowStep === "REGULATOR" && creditDoc?.status === "ثبت اولیه", `step=${creditDoc?.workflowStep} status=${creditDoc?.status}`);
  check("credits journal is NOT auto-CONFIRMED", creditDoc?.status !== "CONFIRMED", `status=${creditDoc?.status}`);

  // 6. Agreement list exposes the journal workflow stage (shown in the وضعیت column of ثبت موافقتنامه)
  const listRes = await app.request("/api/credits/agreements", { method: "GET", headers: authed(accountant.token) });
  const listJson: any = await listRes.json();
  const agrRow = (listJson?.data || []).find((a: any) => a._id === agrJson?.data?._id);
  check("agreement list exposes journal stage = REGULATOR", agrRow?.journal?.workflowStep === "REGULATOR", `journalStep=${agrRow?.journal?.workflowStep}`);

  if (creditDoc?._id) {
    await approve(regulator, creditDoc._id.toHexString()); // تنظیم حساب approves
    const listRes2 = await app.request("/api/credits/agreements", { method: "GET", headers: authed(accountant.token) });
    const listJson2: any = await listRes2.json();
    const agrRow2 = (listJson2?.data || []).find((a: any) => a._id === agrJson?.data?._id);
    check("after تنظیم حساب approval, agreement shows stage = FIN_HEAD (رئیس امور مالی)", agrRow2?.journal?.workflowStep === "FIN_HEAD", `journalStep=${agrRow2?.journal?.workflowStep}`);
  }

  // 7. «ویرایش» در لیست اسناد بر اساس نوع سند هدایت می‌شود؛ پس لیست باید
  //    agreement_id (برای سند موافقتنامه) و is_template_derived (برای سند اتوماتیک) را برگرداند.
  const docsRes = await app.request("/api/documents", { method: "GET", headers: authed(accountant.token) });
  const docsJson: any = await docsRes.json();
  const allDocs: any[] = docsJson?.data || [];
  const agrDocInList = allDocs.find((x: any) => x._id === creditDoc?._id?.toHexString());
  check("documents list exposes agreement document with agreement_id (routes to ثبت موافقتنامه)",
    !!agrDocInList && agrDocInList.document_type === "BUDGET_AGREEMENT" && String(agrDocInList.agreement_id) === String(agrJson?.data?._id),
    `type=${agrDocInList?.document_type} agreement_id=${agrDocInList?.agreement_id}`);

  const autoRes = await app.request("/api/documents", {
    method: "POST",
    headers: authed(accountant.token),
    body: JSON.stringify({
      document_type: "GENERAL_PAYMENT",
      fiscal_year: 1405,
      status: "ثبت اولیه",
      is_template_derived: true,
      template_id: "TPL-VERIFY-1",
      document_date: "1405/01/01",
      lines: [
        { account_code: "70001", account_name: "حساب تست بدهکار", debit: 500, credit: 0 },
        { account_code: "70002", account_name: "حساب تست بستانکار", debit: 0, credit: 500 },
      ],
    }),
  });
  const autoJson: any = await autoRes.json();
  if (autoJson?.data?._id) createdDocIds.push(new ObjectId(autoJson.data._id));
  const docsRes2 = await app.request("/api/documents", { method: "GET", headers: authed(accountant.token) });
  const docsJson2: any = await docsRes2.json();
  const autoDocInList = (docsJson2?.data || []).find((x: any) => x._id === autoJson?.data?._id);
  check("documents list exposes is_template_derived (routes to صدور سند اتوماتیک)",
    autoRes.status === 201 && autoDocInList?.is_template_derived === true,
    `status=${autoRes.status} is_template_derived=${autoDocInList?.is_template_derived}`);

  // ── cleanup ────────────────────────────────────────────────────────────────
  if (createdDocIds.length) await db.collection("journal_documents").deleteMany({ _id: { $in: createdDocIds } });
  await db.collection("journal_documents").deleteMany({ agreement_id: { $in: createdAgreementIds.map(String) } });
  if (createdAgreementIds.length) await db.collection("agreements").deleteMany({ _id: { $in: createdAgreementIds } });
  if (createdUserIds.length) {
    await db.collection("users").deleteMany({ _id: { $in: createdUserIds } });
    await db.collection("active_sessions").deleteMany({ userId: { $in: createdUserIds } });
  }

  console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
