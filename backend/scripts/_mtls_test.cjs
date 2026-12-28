// آزمون نمونهٔ mTLS (مورد ۱۸) — با Node به‌جای curl (curl ویندوز با گواهی کلاینت مشکل دارد)
const https = require("https");
const fs = require("fs");
const path = require("path");

const certsDir = path.resolve(__dirname, "..", "certs");
const clientsDir = path.join(certsDir, "clients");

function attempt(label, options) {
  return new Promise((resolve) => {
    const opts = {
      host: "localhost",
      port: 8443,
      path: "/api/auth/cert-login",
      method: "POST",
      rejectUnauthorized: false, // گواهی سرور آزمایشی است
      ...options,
    };
    const req = https.request(opts, (res) => {
      let d = "";
      res.on("data", (c) => (d += c));
      res.on("end", () => {
        console.log(`\n=== ${label} ===`);
        console.log("HTTP", res.statusCode);
        console.log(d);
        resolve();
      });
    });
    req.on("error", (e) => {
      console.log(`\n=== ${label} ===`);
      console.log("ERR", e.message);
      resolve();
    });
    req.end();
  });
}

(async () => {
  await attempt("TEST 1: valid client cert (afta_admin)", {
    cert: fs.readFileSync(path.join(clientsDir, "afta_admin.crt")),
    key: fs.readFileSync(path.join(clientsDir, "afta_admin.key")),
  });

  await attempt("TEST 2: no client cert", {});

  const rogueCrt = path.join(clientsDir, "rogue.crt");
  const rogueKey = path.join(clientsDir, "rogue.key");
  if (fs.existsSync(rogueCrt) && fs.existsSync(rogueKey)) {
    await attempt("TEST 3: rogue cert (not signed by CA)", {
      cert: fs.readFileSync(rogueCrt),
      key: fs.readFileSync(rogueKey),
    });
  } else {
    console.log("\n(TEST 3 skipped: rogue cert not found)");
  }
})();
