// آزمون مورد ۱۸ (کلید دستگاه): فعال‌سازی + ورود + رد روی دستگاه دیگر
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const https = require("https");

const BASE = { host: "localhost", port: 8000, rejectUnauthorized: false };
const certsDir = path.resolve(__dirname, "..", "certs");
const USERNAME = process.env.TEST_USER || "afta_admin";

function b64url(buf) {
  return Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function b64urlDec(s) {
  return Buffer.from(String(s).replace(/-/g, "+").replace(/_/g, "/"), "base64");
}
function canonical(payload) {
  const o = {};
  for (const k of Object.keys(payload).sort()) if (k !== "sig") o[k] = payload[k];
  return JSON.stringify(o);
}
function post(p, body, cookie) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const headers = { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) };
    if (cookie) headers["Cookie"] = cookie;
    const req = https.request({ ...BASE, path: p, method: "POST", headers }, (res) => {
      let d = "";
      res.on("data", (c) => (d += c));
      res.on("end", () => {
        let json = null;
        try { json = JSON.parse(d); } catch { /* ignore */ }
        resolve({ status: res.statusCode, cookie: (res.headers["set-cookie"] || []).map((s) => s.split(";")[0]).join("; "), json, raw: d });
      });
    });
    req.on("error", reject);
    req.write(data);
    req.end();
  });
}

// ساخت کلید دستگاه (شبیه WebCrypto: امضا با فرمت P1363)
function makeDevice(label) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const deviceCode = b64url(Buffer.from(JSON.stringify({ kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y, label, nonce: crypto.randomBytes(8).toString("hex") }), "utf8"));
  const deviceId = crypto.createHash("sha256").update(deviceCode).digest("hex");
  const sign = (msg) => b64url(crypto.sign("sha256", Buffer.from(msg, "utf8"), { key: privateKey, dsaEncoding: "ieee-p1363" }));
  return { deviceCode, deviceId, sign };
}

// صدور کد فعال‌ساز با کلید خصوصی صادرکننده
function issueActivator(deviceCode, username, days = 365) {
  const vendorKey = crypto.createPrivateKey(fs.readFileSync(path.join(certsDir, "vendor-key.pem"), "utf8"));
  const now = Date.now();
  const payload = { v: 1, d: deviceCode, u: username, label: "test-device", jti: crypto.randomUUID(), iat: now, exp: now + days * 86400000 };
  payload.sig = b64url(crypto.sign("sha256", Buffer.from(canonical(payload), "utf8"), vendorKey));
  return { code: b64url(Buffer.from(JSON.stringify(payload), "utf8")), jti: payload.jti };
}

(async () => {
  const device = makeDevice("رایانهٔ آزمون");
  console.log("Device ID:", device.deviceId.slice(0, 24) + "...");

  const { code: activatorCode } = issueActivator(device.deviceCode, USERNAME);

  // 1) فعال‌سازی با اثبات صحیح
  const proof = device.sign("activate:" + activatorCode);
  const act = await post("/api/auth/device/activate", { activatorCode, proof });
  console.log("\n[1] activate (valid proof):", act.status, act.json && act.json.message);

  // 2) استفادهٔ مجدد از همان کد فعال‌ساز
  const act2 = await post("/api/auth/device/activate", { activatorCode, proof });
  console.log("[2] activate (reuse code):", act2.status, act2.json && act2.json.message);

  // 3) فعال‌سازی با کد صادرشده برای یک دستگاه، اما اثبات از دستگاه دیگر
  const other = makeDevice("دستگاه دیگر");
  const { code: codeForA } = issueActivator(device.deviceCode, USERNAME);
  const badProof = other.sign("activate:" + codeForA);
  const act3 = await post("/api/auth/device/activate", { activatorCode: codeForA, proof: badProof });
  console.log("[3] activate (wrong device proof):", act3.status, act3.json && act3.json.message);

  // 4) ورود با کلید دستگاه (چالش-پاسخ)
  const ch = await post("/api/auth/device/challenge", { deviceId: device.deviceId });
  const nonce = ch.json && ch.json.nonce;
  const sig = device.sign("login:" + device.deviceId + "." + nonce);
  const login = await post("/api/auth/device/login", { deviceId: device.deviceId, nonce, signature: sig });
  console.log("[4] login (valid device):", login.status, login.json && login.json.message, "| cookie:", !!login.cookie);

  // 5) ورود با امضای دستگاه دیگر (باید رد شود)
  const ch2 = await post("/api/auth/device/challenge", { deviceId: device.deviceId });
  const nonce2 = ch2.json && ch2.json.nonce;
  const badSig = other.sign("login:" + device.deviceId + "." + nonce2);
  const login2 = await post("/api/auth/device/login", { deviceId: device.deviceId, nonce: nonce2, signature: badSig });
  console.log("[5] login (wrong signature):", login2.status, login2.json && login2.json.message);

  console.log("\nDEVICE_ID=" + device.deviceId);
})().catch((e) => { console.error("ERR", e.message); process.exit(1); });
