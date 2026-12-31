import { Hono } from "hono";
import { getDb } from "../db/index.js";
import { ObjectId } from "mongodb";

const router = new Hono();

// ─── GET /api/bank-accounts — دریافت تمامی حساب‌های بانکی تعریف‌شده ───────────
router.get("/", async (c) => {
  try {
    const db = getDb();
    const accounts = await db.collection("bank_accounts").find().sort({ createdAt: -1 }).toArray();

    return c.json({ success: true, data: accounts });
  } catch (error: any) {
    return c.json({ success: false, message: error.message }, 500);
  }
});

// ─── POST /api/bank-accounts — تعریف حساب بانکی جدید ───────────────────────
router.post("/", async (c) => {
  try {
    const body = await c.req.json();
    const db = getDb();

    if (!body.bank || !body.branch || !body.accountNumber) {
      return c.json({ success: false, message: "فیلدهای بانک، شعبه و شماره حساب الزامی هستند" }, 400);
    }

    const doc = {
      bank: body.bank,
      bankName: body.bankName || body.bank,
      branch: body.branch,
      accountNumber: body.accountNumber,
      moeinAccount: body.moeinAccount || "",
      moeinTitle: body.moeinTitle || "",
      sheba: body.sheba || "",
      bankCode: body.bankCode || "",
      branchCode: body.branchCode || "",
      currency: body.currency || "rial",
      accountHolder: body.accountHolder || "",
      description: body.description || "",
      status: body.status || "active",
      isCentralBank: body.bank === "central" || (body.accountNumber && String(body.accountNumber).startsWith("4")),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const result = await db.collection("bank_accounts").insertOne(doc);
    return c.json({ success: true, data: { ...doc, _id: result.insertedId } }, 201);
  } catch (error: any) {
    return c.json({ success: false, message: error.message }, 500);
  }
});

// ─── PUT /api/bank-accounts/:id — ویرایش حساب بانکی ───────────────────────────
router.post("/:id", async (c) => {
  try {
    const id = c.req.param("id");
    if (!ObjectId.isValid(id)) {
      return c.json({ success: false, message: "شناسه حساب بانکی نامعتبر است" }, 400);
    }

    const body = await c.req.json();
    const db = getDb();

    const { _id, id: bodyId, ...updateFields } = body;
    updateFields.updatedAt = new Date().toISOString();
    updateFields.isCentralBank = body.bank === "central" || (body.accountNumber && String(body.accountNumber).startsWith("4"));

    const result = await db.collection("bank_accounts").findOneAndUpdate(
      { _id: new ObjectId(id) },
      { $set: updateFields },
      { returnDocument: "after" }
    );

    if (!result) {
      return c.json({ success: false, message: "حساب بانکی مورد نظر یافت نشد" }, 404);
    }

    return c.json({ success: true, data: result });
  } catch (error: any) {
    return c.json({ success: false, message: error.message }, 500);
  }
});

// ─── DELETE /api/bank-accounts/:id — حذف حساب بانکی ──────────────────────────
router.post("/:id/delete", async (c) => {
  try {
    const id = c.req.param("id");
    if (!ObjectId.isValid(id)) {
      return c.json({ success: false, message: "شناسه حساب بانکی نامعتبر است" }, 400);
    }

    const db = getDb();

    const result = await db.collection("bank_accounts").deleteOne({ _id: new ObjectId(id) });
    if (result.deletedCount === 0) {
      return c.json({ success: false, message: "حساب بانکی مورد نظر یافت نشد" }, 404);
    }

    return c.json({ success: true, message: "حساب بانکی با موفقیت حذف شد" });
  } catch (error: any) {
    return c.json({ success: false, message: error.message }, 500);
  }
});

export default router;
