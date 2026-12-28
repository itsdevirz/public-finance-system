import crypto from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// 🌟 مورد ۱۸ (کلید دستگاه): توابع اعتبارسنجی «کد دستگاه»، «کد فعال‌ساز» و «امضای دستگاه».
// کلید عمومی صادرکننده (vendor) در سرور برای بررسی امضای کد فعال‌ساز نگه داشته می‌شود.

const moduleDir = path.dirname(fileURLToPath(import.meta.url));

export function getVendorPublicKey(): string | null {
  const candidates = [
    process.env.VENDOR_PUBLIC_KEY_FILE,
    path.resolve(process.cwd(), "certs", "vendor-pub.pem"),
    path.resolve(moduleDir, "..", "..", "certs", "vendor-pub.pem"),
    path.resolve(moduleDir, "..", "..", "..", "certs", "vendor-pub.pem"),
    path.resolve(process.cwd(), "backend", "certs", "vendor-pub.pem"),
  ].filter(Boolean) as string[];
  const found = candidates.find((c) => existsSync(c));
  return found ? readFileSync(found, "utf8") : null;
}

// ---- base64url ----
export function b64urlDecode(input: string): Buffer {
  return Buffer.from(String(input).replace(/-/g, "+").replace(/_/g, "/"), "base64");
}
export function b64urlEncode(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export interface DevicePublicJwk {
  kty: string;
  crv: string;
  x: string;
  y: string;
  label?: string;
  nonce?: string;
}

export function parseDeviceCode(deviceCode: string): DevicePublicJwk | null {
  try {
    const obj = JSON.parse(b64urlDecode(deviceCode).toString("utf8"));
    if (obj && obj.kty === "EC" && obj.crv === "P-256" && obj.x && obj.y) return obj;
    return null;
  } catch {
    return null;
  }
}

export function deviceIdFromCode(deviceCode: string): string {
  return crypto.createHash("sha256").update(deviceCode).digest("hex");
}

// رشتهٔ متعارف برای امضای کد فعال‌ساز (کلیدها مرتب، بدون sig)
function canonicalPayload(payload: any): string {
  const o: any = {};
  for (const k of Object.keys(payload).sort()) {
    if (k !== "sig") o[k] = payload[k];
  }
  return JSON.stringify(o);
}

export function verifyVendorSignature(payload: any, publicKeyPem: string): boolean {
  try {
    const sig = b64urlDecode(payload.sig);
    const data = Buffer.from(canonicalPayload(payload), "utf8");
    return crypto.verify("sha256", data, publicKeyPem, sig);
  } catch {
    return false;
  }
}

export function verifyDeviceSignature(data: string, signatureB64url: string, jwk: any): boolean {
  try {
    const publicKey = crypto.createPublicKey({ key: jwk, format: "jwk" });
    const sig = b64urlDecode(signatureB64url);
    return crypto.verify(
      "sha256",
      Buffer.from(data, "utf8"),
      { key: publicKey, dsaEncoding: "ieee-p1363" },
      sig
    );
  } catch {
    return false;
  }
}

// رشته‌هایی که دستگاه امضا می‌کند (باید با فرانت‌اند یکسان باشد)
export function activationProofMessage(activatorCode: string): string {
  return "activate:" + activatorCode;
}
export function loginSignatureMessage(deviceId: string, nonce: string): string {
  return "login:" + deviceId + "." + nonce;
}
