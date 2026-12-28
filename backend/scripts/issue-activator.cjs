// مورد ۱۸ (کلید دستگاه) — ابزار صدور «کد فعال‌ساز» (این را شما/مدیر اجرا می‌کند)
//
// ورودی: «کد دستگاه» که کاربر برایتان فرستاده + نام کاربری.
// خروجی: «کد فعال‌ساز» که برای کاربر می‌فرستید.
//
// اجرا:
//   node backend/scripts/issue-activator.cjs --code "<deviceCode>" --user afta_admin
//   node backend/scripts/issue-activator.cjs --code "<deviceCode>" --user afta_admin --label "لپ‌تاپ دفتر" --days 365

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

function arg(name, def) {
  const i = process.argv.indexOf("--" + name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

const deviceCode = arg("code", "");
const username = arg("user", "");
const label = arg("label", "");
const days = Number(arg("days", "365"));
const vendorKeyPath = arg("key", path.resolve(__dirname, "..", "certs", "vendor-key.pem"));

if (!deviceCode || !username) {
  console.error('Usage: node issue-activator.cjs --code "<deviceCode>" --user <username> [--label "..."] [--days 365]');
  process.exit(1);
}
if (!fs.existsSync(vendorKeyPath)) {
  console.error("Vendor private key not found:", vendorKeyPath);
  console.error("Run: node backend/scripts/make-vendor-key.cjs");
  process.exit(1);
}

function b64urlEncode(buf) {
  return Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function b64urlDecode(s) {
  return Buffer.from(String(s).replace(/-/g, "+").replace(/_/g, "/"), "base64");
}
function canonical(payload) {
  const o = {};
  for (const k of Object.keys(payload).sort()) if (k !== "sig") o[k] = payload[k];
  return JSON.stringify(o);
}

// اعتبارسنجی سریع کد دستگاه
try {
  const dc = JSON.parse(b64urlDecode(deviceCode).toString("utf8"));
  if (!dc || dc.kty !== "EC" || dc.crv !== "P-256" || !dc.x || !dc.y) throw new Error("bad");
} catch {
  console.error("کد دستگاه نامعتبر است.");
  process.exit(1);
}

const now = Date.now();
const payload = {
  v: 1,
  d: deviceCode,
  u: username,
  label,
  jti: crypto.randomUUID(),
  iat: now,
  exp: days > 0 ? now + days * 24 * 60 * 60 * 1000 : 0,
};

const privateKey = crypto.createPrivateKey(fs.readFileSync(vendorKeyPath, "utf8"));
const signature = crypto.sign("sha256", Buffer.from(canonical(payload), "utf8"), privateKey);
payload.sig = b64urlEncode(signature);

const activatorCode = b64urlEncode(Buffer.from(JSON.stringify(payload), "utf8"));

console.log("=======================================================");
console.log("کد فعال‌ساز (برای کاربر بفرستید):");
console.log("");
console.log(activatorCode);
console.log("");
console.log("=======================================================");
console.log(`کاربر: ${username}`);
console.log(`برچسب دستگاه: ${label || "(بدون برچسب)"}`);
console.log(`انقضا: ${days > 0 ? new Date(payload.exp).toISOString() : "بدون انقضا"}`);
console.log(`شناسه یکتا: ${payload.jti}`);
