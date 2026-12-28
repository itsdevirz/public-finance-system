process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
const { MongoClient } = require("mongodb");
const bcrypt = require("bcrypt");

const URI = "mongodb://localhost:27017";
const DB = "public_finance_afta";
const BASE = "https://localhost:8000";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";
const U = "afta_u24";
const P = "Test24#2026!x";

async function login(u, p) {
  const r = await fetch(BASE + "/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json", "user-agent": UA },
    body: JSON.stringify({ username: u, password: p })
  });
  let j = {};
  try { j = await r.json(); } catch (e) {}
  return { status: r.status, message: j.message, success: j.success };
}

(async () => {
  const client = new MongoClient(URI);
  await client.connect();
  const db = client.db(DB);
  const users = db.collection("users");

  await users.deleteMany({ username: U });
  const hash = await bcrypt.hash(P, 12);
  await users.insertOne({
    username: U, password: hash, status: "فعال", failedLoginAttempts: 0,
    maxFailedAttempts: 2, lockoutDuration: 2, role: "حسابدار",
    firstName: "آزمون", lastName: "مورد۲۴", authHistory: [], createdAt: new Date().toISOString()
  });

  const out = {};
  out.attempt1_wrong = await login(U, "bad1");
  out.attempt2_wrong = await login(U, "bad2");

  let u1 = await users.findOne({ username: U });
  out.afterThreshold = { status: u1.status, lockoutUntil: u1.lockoutUntil, failedLoginAttempts: u1.failedLoginAttempts };

  out.attempt3_whileLocked = await login(U, "bad3");
  out.attempt4_correctWhileLocked = await login(U, P);

  let u2 = await users.findOne({ username: U });
  out.stillLocked = { status: u2.status, lockoutUntil: u2.lockoutUntil };

  // شبیه‌سازی انقضای قفل (گذاشتن lockoutUntil در گذشته)
  const past = new Date(Date.now() - 60 * 1000).toISOString();
  await users.updateOne({ username: U }, { $set: { lockoutUntil: past } });

  out.attempt5_correctAfterExpiry = await login(U, P);

  let u3 = await users.findOne({ username: U });
  out.afterAutoUnlock = { status: u3.status, lockoutUntil: u3.lockoutUntil || null, failedLoginAttempts: u3.failedLoginAttempts };

  await users.deleteMany({ username: U });
  out.cleaned = true;

  console.log(JSON.stringify(out, null, 2));
  await client.close();
})().catch(e => { console.error("ERR", e); process.exit(1); });
