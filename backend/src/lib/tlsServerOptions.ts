import crypto from "node:crypto";
import { DEFAULT_SECURITY_POLICY, type TlsServerPolicy } from "./securityPolicy.js";

/**
 * 🌟 الزام افتا (رده ۳-۳ و بند ۵): ساخت گزینه‌های TLS سرور از خط‌مشی امنیتی سیستم.
 *
 * این ماژول تضمین می‌کند سرور با مجموعه‌های رمز ECDHE (رمزنگاری خم‌بیضوی با
 * Forward Secrecy) و خم‌های استاندارد NIST (secp256r1/secp384r1/secp521r1)
 * و حداقل نسخه TLS 1.2 سرو کند و ترتیب رمزها توسط سرور تعیین شود.
 */

// نگاشت کلیدهای خط‌مشی به نام استاندارد OpenSSL
const CIPHER_OPENSSL_NAME: Record<string, string> = {
  tls_aes_256_gcm_sha384: "TLS_AES_256_GCM_SHA384",
  tls_aes_128_gcm_sha256: "TLS_AES_128_GCM_SHA256",
  tls_dhe_rsa_with_aes_256_gcm_sha384: "DHE-RSA-AES256-GCM-SHA384",
  tls_dhe_rsa_with_aes_128_gcm_sha256: "DHE-RSA-AES128-GCM-SHA256",
  tls_ecdhe_rsa_with_aes_128_gcm_sha256: "ECDHE-RSA-AES128-GCM-SHA256",
  tls_ecdhe_rsa_with_aes_256_gcm_sha384: "ECDHE-RSA-AES256-GCM-SHA384",
  tls_ecdhe_ecdsa_with_aes_256_gcm_sha384: "ECDHE-ECDSA-AES256-GCM-SHA384",
  tls_ecdhe_ecdsa_with_aes_128_gcm_sha256: "ECDHE-ECDSA-AES128-GCM-SHA256",
  tls_rsa_with_aes_256_gcm_sha384: "AES256-GCM-SHA384",
  tls_rsa_with_aes_128_gcm_sha256: "AES128-GCM-SHA256",
  tls_ecdh_ecdsa_with_aes_256_gcm_sha384: "ECDH-ECDSA-AES256-GCM-SHA384",
  tls_ecdh_ecdsa_with_aes_128_gcm_sha256: "ECDH-ECDSA-AES128-GCM-SHA256",
  tls_ecdh_rsa_with_aes_256_gcm_sha384: "ECDH-RSA-AES256-GCM-SHA384",
  tls_ecdh_rsa_with_aes_128_gcm_sha256: "ECDH-RSA-AES128-GCM-SHA256",
  tls_dh_rsa_with_aes_256_gcm_sha384: "DH-RSA-AES256-GCM-SHA384",
  tls_dh_rsa_with_aes_128_gcm_sha256: "DH-RSA-AES128-GCM-SHA256",
};

// ترتیب اولویت: نخست مجموعه‌های رمز ECDHE (Forward Secrecy و خم‌بیضوی)، سپس بقیه
const CIPHER_PRIORITY: string[] = [
  "tls_ecdhe_ecdsa_with_aes_256_gcm_sha384",
  "tls_ecdhe_ecdsa_with_aes_128_gcm_sha256",
  "tls_ecdhe_rsa_with_aes_256_gcm_sha384",
  "tls_ecdhe_rsa_with_aes_128_gcm_sha256",
  "tls_dhe_rsa_with_aes_256_gcm_sha384",
  "tls_dhe_rsa_with_aes_128_gcm_sha256",
  "tls_ecdh_ecdsa_with_aes_256_gcm_sha384",
  "tls_ecdh_ecdsa_with_aes_128_gcm_sha256",
  "tls_ecdh_rsa_with_aes_256_gcm_sha384",
  "tls_ecdh_rsa_with_aes_128_gcm_sha256",
  "tls_aes_256_gcm_sha384",
  "tls_aes_128_gcm_sha256",
  "tls_rsa_with_aes_256_gcm_sha384",
  "tls_rsa_with_aes_128_gcm_sha256",
  "tls_dh_rsa_with_aes_256_gcm_sha384",
  "tls_dh_rsa_with_aes_128_gcm_sha256",
];

const CURVE_NIST_NAME: Record<string, string> = {
  secp256r1: "P-256",
  secp384r1: "P-384",
  secp521r1: "P-521",
};

export interface TlsServerRuntimeOptions {
  ciphers: string;
  ecdhCurve: string;
  minVersion: "TLSv1.2" | "TLSv1.3";
  maxVersion: "TLSv1.3";
  honorCipherOrder: true;
  secureOptions: number;
}

/** مجموعه‌های رمز فعال (ECDHE نخست) را به رشتهٔ OpenSSL تبدیل می‌کند. */
export function buildEnabledCipherString(policy?: TlsServerPolicy): string {
  const suites = (policy || DEFAULT_SECURITY_POLICY.tlsServerPolicy)?.cipherSuites || {};
  const ordered = CIPHER_PRIORITY.filter((key) => (suites as Record<string, boolean>)[key] === true);
  const names = ordered.map((key) => CIPHER_OPENSSL_NAME[key]).filter(Boolean);
  // اگر هیچ مجموعه‌ای فعال نبود، به‌صورت امن فقط ECDHE ارائه می‌شود
  if (names.length === 0) {
    return [
      "ECDHE-ECDSA-AES256-GCM-SHA384",
      "ECDHE-ECDSA-AES128-GCM-SHA256",
      "ECDHE-RSA-AES256-GCM-SHA384",
      "ECDHE-RSA-AES128-GCM-SHA256",
    ].join(":");
  }
  return names.join(":");
}

/** فهرست خم‌های بیضوی NIST فعال را به فرمت مورد انتظار Node (مثل P-256:P-384) برمی‌گرداند. */
export function buildEcdhCurveList(policy?: TlsServerPolicy): string {
  const curves = (policy || DEFAULT_SECURITY_POLICY.tlsServerPolicy)?.keyExchangeParameters?.ecdhNistCurves;
  const enabled: string[] = [];
  if (!curves || curves.secp256r1) enabled.push(CURVE_NIST_NAME.secp256r1);
  if (!curves || curves.secp384r1) enabled.push(CURVE_NIST_NAME.secp384r1);
  if (!curves || curves.secp521r1) enabled.push(CURVE_NIST_NAME.secp521r1);
  return enabled.join(":");
}

/**
 * گزینه‌های نهایی TLS سرور را می‌سازد؛ این گزینه‌ها مستقیماً به https.createServer
 * داده می‌شوند و بر «Supported Groups/Curves Extension» و «Cipher Suites» اثر می‌گذارند.
 */
export function buildTlsServerOptions(policy?: TlsServerPolicy): TlsServerRuntimeOptions {
  const effective = policy || DEFAULT_SECURITY_POLICY.tlsServerPolicy!;
  const legacyRejected =
    effective.rejectLegacyProtocols?.ssl10 ||
    effective.rejectLegacyProtocols?.ssl20 ||
    effective.rejectLegacyProtocols?.ssl30 ||
    effective.rejectLegacyProtocols?.tls10 ||
    effective.rejectLegacyProtocols?.tls11;

  const minVersion: "TLSv1.2" | "TLSv1.3" =
    effective.enforceTls12Only || legacyRejected ? "TLSv1.2" : "TLSv1.2";

  const secureOptions =
    crypto.constants.SSL_OP_CIPHER_SERVER_PREFERENCE |
    crypto.constants.SSL_OP_NO_SSLv2 |
    crypto.constants.SSL_OP_NO_SSLv3 |
    crypto.constants.SSL_OP_NO_TLSv1 |
    crypto.constants.SSL_OP_NO_TLSv1_1;

  return {
    ciphers: buildEnabledCipherString(effective),
    ecdhCurve: buildEcdhCurveList(effective),
    minVersion,
    maxVersion: "TLSv1.3",
    honorCipherOrder: true,
    secureOptions,
  };
}
