// مورد ۱۸ (کلید دستگاه) — تولید جفت‌کلید «صادرکننده» (شما)
// کلید خصوصی پیش شما می‌ماند و با آن «کد فعال‌ساز» امضا می‌شود؛ کلید عمومی در سرور
// برای بررسی امضا استفاده می‌شود. الگوریتم: ECDSA P-256.
//
// اجرا:
//   node backend/scripts/make-vendor-key.cjs            (اگر وجود داشته باشد دست نمی‌زند)
//   node backend/scripts/make-vendor-key.cjs --force    (بازتولید)

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const certsDir = path.resolve(__dirname, "..", "certs");
const keyPath = path.join(certsDir, "vendor-key.pem");
const pubPath = path.join(certsDir, "vendor-pub.pem");

if (fs.existsSync(keyPath) && !process.argv.includes("--force")) {
  console.log("Vendor key already exists:", keyPath);
  console.log("(pass --force to regenerate)");
  process.exit(0);
}

const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
fs.writeFileSync(keyPath, privateKey.export({ type: "pkcs8", format: "pem" }));
fs.writeFileSync(pubPath, publicKey.export({ type: "spki", format: "pem" }));

console.log("Vendor key pair created:");
console.log("  PRIVATE (keep safe, do NOT commit):", keyPath);
console.log("  PUBLIC  (used by server)          :", pubPath);
