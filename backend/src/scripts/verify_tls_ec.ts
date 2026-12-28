/**
 * Verification for AFTA item: encrypting server↔user traffic with valid elliptic-curve
 * keys/curves (ECDHE) without security issues.
 *
 * Checks:
 *   1. Cipher list is built from the security policy and starts with ECDHE (Forward Secrecy).
 *   2. Supported elliptic curves are the NIST set (P-256/P-384/P-521).
 *   3. A real TLS server negotiates TLS 1.2/1.3 with an ECDHE (FS) cipher.
 *   4. The negotiated ephemeral key is an ECDH key on a NIST curve.
 *   5. Legacy TLS 1.0/1.1 connections are rejected.
 *
 * Requires a certificate at backend/certs/server.pfx (generate with
 * backend/scripts/make-dev-cert.ps1). Does not need MongoDB.
 */
import { createServer } from "node:https";
import tls from "node:tls";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { buildTlsServerOptions, buildEnabledCipherString, buildEcdhCurveList } from "../lib/tlsServerOptions.js";
import { DEFAULT_SECURITY_POLICY } from "../lib/securityPolicy.js";

let failures = 0;
const check = (label: string, ok: boolean, extra = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${extra ? "  -> " + extra : ""}`);
  if (!ok) failures++;
};

function connectOnce(port: number, opts: tls.ConnectionOptions = {}): Promise<any> {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host: "127.0.0.1", port, rejectUnauthorized: false, ...opts }, () => {
      const cipher = socket.getCipher();
      const eph = (socket as any).getEphemeralKeyInfo ? (socket as any).getEphemeralKeyInfo() : null;
      const proto = socket.getProtocol();
      socket.end();
      resolve({ cipher, eph, proto });
    });
    socket.on("error", (err) => reject(err));
    socket.setTimeout(5000, () => { socket.destroy(); reject(new Error("timeout")); });
  });
}

async function main() {
  const policy = DEFAULT_SECURITY_POLICY.tlsServerPolicy!;
  const runtime = buildTlsServerOptions(policy);

  const cipherString = buildEnabledCipherString(policy);
  check("cipher string starts with an ECDHE suite (Forward Secrecy first)",
    /^ECDHE-/.test(cipherString), cipherString.split(":").slice(0, 3).join(","));
  check("cipher string contains ECDHE suites", cipherString.includes("ECDHE"), "");
  check("curve list is the NIST set P-256:P-384:P-521", runtime.ecdhCurve === "P-256:P-384:P-521", runtime.ecdhCurve);
  check("minimum protocol version is TLS 1.2", runtime.minVersion === "TLSv1.2", runtime.minVersion);
  check("server cipher order is honored", runtime.honorCipherOrder === true, "");

  const pfxPath = path.resolve(fileURLToPath(new URL(".", import.meta.url)), "../../certs/server.pfx");
  if (!existsSync(pfxPath)) {
    console.log(`\nSKIP live TLS checks: certificate not found at ${pfxPath}`);
    console.log(failures === 0 ? "\nALL CHECKS PASSED (static)" : `\n${failures} CHECK(S) FAILED`);
    process.exit(failures === 0 ? 0 : 1);
  }

  const serverOptions = {
    pfx: readFileSync(pfxPath),
    passphrase: process.env.HTTPS_PFX_PASSPHRASE || "changeit",
    ...runtime,
  };
  const server = createServer(serverOptions as any, (_req, res) => { res.end("ok"); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as any).port;

  try {
    // 1) Modern client (TLS 1.3 allowed)
    const modern = await connectOnce(port, { minVersion: "TLSv1.2" } as any);
    check("negotiated protocol is TLS 1.2 or 1.3",
      modern.proto === "TLSv1.2" || modern.proto === "TLSv1.3", modern.proto);
    const isFsCipher = /ECDHE|^TLS_AES_/.test(modern.cipher?.name || "");
    check("negotiated cipher provides Forward Secrecy (ECDHE / TLS1.3)", isFsCipher, modern.cipher?.name);
    const ephType = modern.eph?.type;
    const ephName = String(modern.eph?.name || "").toLowerCase();
    check("ephemeral key is ECDH on a NIST curve",
      ephType === "ECDH" && ["prime256v1", "secp384r1", "secp521r1"].includes(ephName),
      `${ephType}/${ephName}`);

    // 2) Force TLS 1.2 to confirm ECDHE there too
    const tls12 = await connectOnce(port, { minVersion: "TLSv1.2", maxVersion: "TLSv1.2" } as any);
    check("TLS 1.2 handshake uses ECDHE (Forward Secrecy)",
      tls12.proto === "TLSv1.2" && /ECDHE/.test(tls12.cipher?.name || ""),
      `${tls12.proto}/${tls12.cipher?.name}`);

    // 3) Legacy TLS 1.1 must be rejected
    let legacyRejected = false;
    try {
      await connectOnce(port, { minVersion: "TLSv1", maxVersion: "TLSv1.1" } as any);
    } catch {
      legacyRejected = true;
    }
    check("legacy TLS 1.0/1.1 connection is rejected", legacyRejected, "");
  } finally {
    server.close();
  }

  console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
