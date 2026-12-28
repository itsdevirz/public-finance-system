/**
 * بررسی بند ۷ افتا: «محصول باید از TLS 1.3 و TLS 1.2 پشتیبانی کند».
 *
 * این اسکریپت یک سرور TLS با همان تنظیمات محصول بالا می‌آورد و برای هر نسخهٔ
 * پروتکل یک دست‌دهی واقعی انجام می‌دهد؛ خروجی آن دقیقاً مثل بخش
 * «Testing protocols via sockets» در testssl.sh است.
 *
 * اجرا:  cd backend && npx tsx src/scripts/verify_tls_protocols.ts
 * نیازمند گواهی در backend/certs/server.pfx (ساخته‌شده با scripts/make-dev-cert.ps1)
 */
import { createServer } from "node:https";
import tls from "node:tls";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { buildTlsServerOptions } from "../lib/tlsServerOptions.js";

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const certCandidates = [
  process.env.HTTPS_PFX_FILE,
  path.resolve(process.cwd(), "certs", "server.pfx"),
  path.resolve(moduleDir, "..", "..", "certs", "server.pfx"),
  path.resolve(process.cwd(), "backend", "certs", "server.pfx"),
].filter(Boolean) as string[];
const pfxFile = certCandidates.find((candidate) => existsSync(candidate));

if (!pfxFile) {
  console.log("SKIP: certificate not found. Run backend/scripts/make-dev-cert.ps1 first.");
  process.exit(1);
}

const runtime = buildTlsServerOptions();
const server = createServer(
  {
    pfx: readFileSync(pfxFile),
    passphrase: process.env.HTTPS_PFX_PASSPHRASE || "changeit",
    ...runtime,
  } as any,
  (_req, res) => res.end("ok")
);

function probe(port: number, min: tls.SecureVersion, max: tls.SecureVersion): Promise<string | null> {
  return new Promise((resolve) => {
    const socket = tls.connect(
      { host: "127.0.0.1", port, rejectUnauthorized: false, minVersion: min, maxVersion: max },
      () => {
        const proto = socket.getProtocol();
        socket.end();
        resolve(proto || "unknown");
      }
    );
    socket.on("error", () => resolve(null));
    socket.setTimeout(4000, () => { socket.destroy(); resolve(null); });
  });
}

async function main() {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as any).port;

  const cases: { label: string; min: tls.SecureVersion; max: tls.SecureVersion; expected: boolean }[] = [
    { label: "TLS 1.3", min: "TLSv1.3", max: "TLSv1.3", expected: true },
    { label: "TLS 1.2", min: "TLSv1.2", max: "TLSv1.2", expected: true },
    { label: "TLS 1.1", min: "TLSv1.1", max: "TLSv1.1", expected: false },
    { label: "TLS 1", min: "TLSv1", max: "TLSv1", expected: false },
  ];

  console.log("Testing protocols via sockets except NPN+ALPN\n");
  let failures = 0;
  for (const item of cases) {
    const proto = await probe(port, item.min, item.max);
    const offered = proto !== null;
    const ok = offered === item.expected;
    if (!ok) failures++;
    const status = offered ? `offered (${proto})` : "not offered";
    const verdict = offered
      ? item.expected ? "(OK)" : "(MUST BE REJECTED!)"
      : item.expected ? "(MISSING!)" : "(OK)";
    console.log(`${item.label.padEnd(8)} ${status.padEnd(22)} ${verdict}`);
  }

  server.close();
  console.log(failures === 0 ? "\nALL PROTOCOL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
