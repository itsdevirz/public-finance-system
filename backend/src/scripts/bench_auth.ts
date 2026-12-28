/**
 * Micro-benchmark for the protected-request hot path (requireAuth middleware).
 *
 * It seeds a throwaway user + active session, signs a JWT, then fires N
 * requests through a Hono app that only runs requireAuth and a trivial
 * handler. Wall-clock latency therefore reflects the auth middleware cost,
 * which is dominated by MongoDB round-trips.
 *
 * Usage:  npx tsx src/scripts/bench_auth.ts   (RUNS=500 to change count)
 */
import { connectDb, getDb } from "../db/index.js";
import { signToken } from "../lib/auth.js";
import { requireAuth } from "../middleware/requireAuth.js";
import { Hono } from "hono";

const RUNS = Number(process.env.RUNS || 300);
const WARMUP = Number(process.env.WARMUP || 30);
const USERNAME = "__bench_auth_user__";

async function main() {
  const db = await connectDb();

  // Optional: drop the auth hot-path indexes to compare against the original code.
  if (process.env.DROP_AUTH_INDEXES === "1") {
    for (const col of ["revoked_tokens", "active_sessions"]) {
      try {
        await db.collection(col).dropIndex("token_1");
        console.log(`dropped index token_1 on ${col}`);
      } catch (_) {}
    }
  }

  const users = db.collection("users");
  let user = await users.findOne({ username: USERNAME });
  if (!user) {
    const ins = await users.insertOne({
      username: USERNAME,
      role: "حسابدار",
      status: "فعال",
      permissions: {},
      createdAt: new Date(),
    });
    user = await users.findOne({ _id: ins.insertedId });
  }
  const userId = user!._id.toHexString();

  const token = signToken({ sub: userId, username: USERNAME, role: "حسابدار" });

  await db.collection("revoked_tokens").deleteMany({ token });
  await db.collection("active_sessions").deleteMany({ token });
  await db.collection("active_sessions").insertOne({
    token,
    userId,
    createdAt: new Date().toISOString(),
    lastActivity: new Date().toISOString(),
  });

  const app = new Hono();
  app.use("/api/*", requireAuth);
  app.get("/api/bench", (c) => c.json({ ok: true }));

  const call = () =>
    app.request("/api/bench", { headers: { Authorization: `Bearer ${token}` } });

  for (let i = 0; i < WARMUP; i++) {
    const res = await call();
    if (res.status !== 200) {
      console.error("Warmup failed:", res.status, await res.text());
      process.exit(1);
    }
  }

  const t0 = process.hrtime.bigint();
  for (let i = 0; i < RUNS; i++) {
    const res = await call();
    if (res.status !== 200) {
      console.error("Request failed:", res.status, await res.text());
      process.exit(1);
    }
  }
  const t1 = process.hrtime.bigint();

  const totalMs = Number(t1 - t0) / 1e6;
  const avgMs = totalMs / RUNS;
  console.log(
    `\nrequireAuth benchmark  runs=${RUNS}  total=${totalMs.toFixed(1)}ms  avg=${avgMs.toFixed(3)}ms/req  rps=${(RUNS / (totalMs / 1000)).toFixed(0)}\n`
  );

  // cleanup
  await db.collection("active_sessions").deleteMany({ token });
  await db.collection("revoked_tokens").deleteMany({ token });
  await users.deleteOne({ _id: user!._id });
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
