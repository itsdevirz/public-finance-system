const https = require("https");
const agent = new https.Agent({ rejectUnauthorized: false });

function req(method, path, body, cookie) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const headers = { "Content-Type": "application/json" };
    if (cookie) headers["Cookie"] = cookie;
    if (data) headers["Content-Length"] = Buffer.byteLength(data);
    const r = https.request({ hostname: "localhost", port: 8000, path, method, headers, agent }, (res) => {
      let buf = "";
      res.on("data", (c) => (buf += c));
      res.on("end", () => {
        let json = null;
        try { json = JSON.parse(buf); } catch (_) {}
        resolve({ status: res.statusCode, headers: res.headers, body: json || buf });
      });
    });
    r.on("error", reject);
    if (data) r.write(data);
    r.end();
  });
}

(async () => {
  const login = await req("POST", "/api/auth/login", { username: "afta_admin", password: "Afta#2026!x" });
  const setCookie = login.headers["set-cookie"] || [];
  const cookie = setCookie.map(c => c.split(";")[0]).join("; ");
  const token = login.body?.token || login.body?.accessToken;
  const authCookie = cookie || (token ? `token=${token}` : "");
  console.log("LOGIN", login.status, "cookie?", !!cookie, "token?", !!token);

  const heads = await req("GET", "/api/account-heads", null, authCookie);
  const list = (heads.body?.data || []).filter(h => typeof h.code === "string");
  console.log("HEADS", heads.status, list.length);

  const line = [
    { account_code: list[0].code, debit: 1000000, credit: 0, description: "تست ایجاد سند" },
    { account_code: list[1].code, debit: 0, credit: 1000000, description: "تست ایجاد سند" }
  ];

  const payload = {
    document_type: "GENERAL_PAYMENT",
    fiscal_year: 1405,
    departmentId: "",
    document_date: "1405/01/15",
    status: "DRAFT",
    workflowStep: "ACCOUNTANT",
    currentAssigneeRole: "حسابدار",
    lines: line
  };
  const created = await req("POST", "/api/documents", payload, authCookie);
  console.log("CREATE", created.status, JSON.stringify(created.body).slice(0, 600));
})();
