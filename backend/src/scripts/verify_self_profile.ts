/**
 * Verification for self-profile editing (Users page pencil button).
 *
 * Checks:
 *  1. A non-admin CAN update their own profile fields (firstName/lastName/phone/email)
 *     while they have an active session.
 *  2. A non-admin CANNOT change their own role/permissions/status.
 *  3. An admin editing ANOTHER user who has an active session is STILL blocked (AFTA rule).
 *
 * Runs against DB_NAME (use public_finance_test). Cleans up after itself.
 */
import { connectDb, getDb } from "../db/index.js";
import { signToken } from "../lib/auth.js";
import { requireAuth } from "../middleware/requireAuth.js";
import usersRouter from "../routes/users.js";
import { Hono } from "hono";

const app = new Hono();
app.use("/api/*", requireAuth);
app.route("/api/users", usersRouter);

async function makeUser(overrides: Record<string, any> = {}) {
  const db = getDb();
  const username = `__selftest_${Math.random().toString(36).slice(2, 8)}__`;
  const ins = await db.collection("users").insertOne({
    username,
    role: "حسابدار",
    status: "فعال",
    permissions: { "doc.create": true },
    firstName: "نام",
    lastName: "خانوادگی",
    phone: "",
    email: "",
    createdAt: new Date().toISOString(),
    ...overrides,
  });
  const userId = ins.insertedId.toHexString();
  const token = signToken({ sub: userId, username, role: (overrides.role as string) || "حسابدار" });
  await db.collection("active_sessions").insertOne({
    token,
    userId: ins.insertedId,
    username,
    createdAt: new Date().toISOString(),
    lastActivity: new Date().toISOString(),
  });
  return { userId, username, token, _id: ins.insertedId };
}

async function cleanup(u: { _id: any; token: string }) {
  const db = getDb();
  await db.collection("users").deleteOne({ _id: u._id });
  await db.collection("active_sessions").deleteMany({ token: u.token });
  await db.collection("revoked_tokens").deleteMany({ token: u.token });
}

async function put(userId: string, token: string, body: any) {
  const res = await app.request(`/api/users/${userId}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

async function main() {
  await connectDb();
  const db = getDb();
  let failures = 0;
  const check = (label: string, ok: boolean, extra = "") => {
    console.log(`${ok ? "PASS" : "FAIL"}  ${label}${extra ? "  -> " + extra : ""}`);
    if (!ok) failures++;
  };

  // 1 + 2: non-admin edits own profile (with active session), cannot self-promote
  const normal = await makeUser();
  const r1 = await put(normal.userId, normal.token, {
    firstName: "علی",
    lastName: "تستی",
    phone: "09120000000",
    email: "ali@example.com",
    role: "admin",
    status: "غیرفعال",
    permissions: { "set.users": true },
  });
  const after = await db.collection("users").findOne({ _id: normal._id });
  check("self profile update returns 200", r1.status === 200, `status=${r1.status} msg=${(r1.json as any).message || ""}`);
  check("firstName persisted", after?.firstName === "علی", `firstName=${after?.firstName}`);
  check("email persisted", after?.email === "ali@example.com", `email=${after?.email}`);
  check("role NOT escalated", after?.role === "حسابدار", `role=${after?.role}`);
  check("status NOT changed", after?.status === "فعال", `status=${after?.status}`);
  check("permissions NOT changed", (after?.permissions as any)?.["set.users"] !== true, `set.users=${(after?.permissions as any)?.["set.users"]}`);
  await cleanup(normal);

  // 3: admin editing another non-admin with an active session is still blocked
  const admin = await makeUser({ role: "admin" });
  const target = await makeUser();
  const r3 = await put(target.userId, admin.token, { firstName: "توسط مدیر" });
  check("admin editing busy user blocked (400)", r3.status === 400, `status=${r3.status} msg=${(r3.json as any).message || ""}`);
  await cleanup(admin);
  await cleanup(target);

  console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
