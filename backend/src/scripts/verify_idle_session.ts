/**
 * Verification for the "inactivity session ended but user not redirected" bug fix.
 *
 * The reported symptom: on idle-timeout the user saw the "session expired" notice,
 * but stayed (or was bounced back) into the app and could keep working.
 *
 * Root cause fixed here (server-side half):
 *   GET /api/auth/me did NOT enforce the idle timeout, so a reload / keep-alive
 *   right after the client's fire-and-forget logout call could still return 200
 *   and resurrect the session. Now /me closes idle sessions itself.
 *
 * Checks:
 *  1. An ACTIVE session (within threshold) -> /me returns 200 and refreshes lastActivity.
 *  2. An IDLE session -> /me returns 401 with the inactivity message.
 *  3. After that, the token is in revoked_tokens and gone from active_sessions.
 *  4. A repeat /me with the same token is 401 (session cannot be resurrected).
 *  5. POST /api/auth/inactivity-logout also revokes an active session.
 *
 * Runs against DB_NAME (use public_finance_test). Cleans up after itself.
 */
import { connectDb, getDb } from "../db/index.js";
import { signToken } from "../lib/auth.js";
import authRouter from "../routes/auth.js";
import { Hono } from "hono";

const app = new Hono();
app.route("/api/auth", authRouter);

async function makeSession(sessionOverrides: Record<string, any> = {}, userOverrides: Record<string, any> = {}) {
  const db = getDb();
  const username = `__idletest_${Math.random().toString(36).slice(2, 8)}__`;
  const ins = await db.collection("users").insertOne({
    username,
    role: "حسابدار",
    status: "فعال",
    permissions: {},
    idleTimeoutMinutes: null,
    createdAt: new Date().toISOString(),
    ...userOverrides,
  });
  const userId = ins.insertedId.toHexString();
  const token = signToken({ sub: userId, username, role: "حسابدار" });
  await db.collection("active_sessions").insertOne({
    token,
    userId: ins.insertedId,
    username,
    createdAt: new Date().toISOString(),
    lastActivity: new Date().toISOString(),
    ...sessionOverrides,
  });
  return { userId, username, token, _id: ins.insertedId };
}

async function cleanup(u: { _id: any; token: string }) {
  const db = getDb();
  await db.collection("users").deleteOne({ _id: u._id });
  await db.collection("active_sessions").deleteMany({ token: u.token });
  await db.collection("revoked_tokens").deleteMany({ token: u.token });
}

function me(token: string, activeHeader?: string) {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (activeHeader !== undefined) headers["X-User-Active"] = activeHeader;
  return app.request("/api/auth/me", { method: "GET", headers });
}

function inactivityLogout(token: string, body: any = {}) {
  return app.request("/api/auth/inactivity-logout", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function main() {
  await connectDb();
  const db = getDb();
  let failures = 0;
  const check = (label: string, ok: boolean, extra = "") => {
    console.log(`${ok ? "PASS" : "FAIL"}  ${label}${extra ? "  -> " + extra : ""}`);
    if (!ok) failures++;
  };

  // 1. Active session within threshold -> 200 and lastActivity refreshed
  const active = await makeSession({ lastActivity: new Date(Date.now() - 2 * 60 * 1000).toISOString() }, { idleTimeoutMinutes: 30 });
  const beforeActive = (await db.collection("active_sessions").findOne({ token: active.token }))?.lastActivity;
  const r1 = await me(active.token, "true");
  const afterActive = (await db.collection("active_sessions").findOne({ token: active.token }))?.lastActivity;
  check("active session /me returns 200", r1.status === 200, `status=${r1.status}`);
  check("active session lastActivity refreshed", !!afterActive && afterActive !== beforeActive, `before=${beforeActive} after=${afterActive}`);
  await cleanup(active);

  // 2-4. Idle session -> 401, revoked, cannot be resurrected
  const idle = await makeSession({ lastActivity: new Date(Date.now() - 10 * 60 * 1000).toISOString() }, { idleTimeoutMinutes: 1 });
  const r2 = await me(idle.token, "true");
  const body2 = (await r2.json()) as any;
  check("idle session /me returns 401", r2.status === 401, `status=${r2.status} msg=${body2.message || ""}`);
  check("idle 401 message mentions inactivity", typeof body2.message === "string" && body2.message.includes("عدم فعالیت"), `msg=${body2.message || ""}`);
  const revokedDoc = await db.collection("revoked_tokens").findOne({ token: idle.token });
  const sessionGone = await db.collection("active_sessions").findOne({ token: idle.token });
  check("idle token added to revoked_tokens", !!revokedDoc, revokedDoc ? "present" : "missing");
  check("idle active_session removed", !sessionGone, sessionGone ? "still present" : "removed");
  const r4 = await me(idle.token, "true");
  check("repeat /me cannot resurrect idle session (401)", r4.status === 401, `status=${r4.status}`);
  await cleanup(idle);

  // 5. inactivity-logout revokes an active session
  const logoutUser = await makeSession({}, { idleTimeoutMinutes: 30 });
  const r5 = await inactivityLogout(logoutUser.token, { idleMinutes: 31, configuredTimeoutMinutes: 30 });
  const revokedAfterLogout = await db.collection("revoked_tokens").findOne({ token: logoutUser.token });
  const sessionGoneAfterLogout = await db.collection("active_sessions").findOne({ token: logoutUser.token });
  check("inactivity-logout returns 200", r5.status === 200, `status=${r5.status}`);
  check("inactivity-logout revoked token", !!revokedAfterLogout, revokedAfterLogout ? "present" : "missing");
  check("inactivity-logout removed active session", !sessionGoneAfterLogout, sessionGoneAfterLogout ? "still present" : "removed");
  await cleanup(logoutUser);

  console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
