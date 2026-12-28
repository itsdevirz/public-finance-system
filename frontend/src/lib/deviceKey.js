// مورد ۱۸ (کلید دستگاه) — مدیریت کلید دستگاه در مرورگر با WebCrypto (ECDSA P-256).
// کلید خصوصی در IndexedDB همان مرورگر/دستگاه ذخیره می‌شود و به سرور فرستاده نمی‌شود.

const DB_NAME = "afta-device-v1";
const STORE = "store";
const KEY_ID = "deviceKeyPair";

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE, "readonly").objectStore(STORE).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbSet(key, value) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE, "readwrite").objectStore(STORE).put(value, key);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

function toBase64Url(bytes) {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** ساخت یا خواندن جفت‌کلید دستگاه روی همین مرورگر. */
export async function getDeviceKeyPair() {
  let kp = await idbGet(KEY_ID);
  if (kp && kp.privateKey && kp.publicKey) return kp;
  kp = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"]
  );
  await idbSet(KEY_ID, kp);
  return kp;
}

function deviceLabel() {
  try {
    if (navigator.userAgentData && navigator.userAgentData.platform) return navigator.userAgentData.platform;
    if (navigator.platform) return navigator.platform;
  } catch (_) { /* ignore */ }
  return "مرورگر";
}

/** «کد دستگاه» که کاربر برای پشتیبانی می‌فرستد. این کد پایدار و از کلید عمومی ساخته می‌شود. */
export async function getDeviceCode() {
  const kp = await getDeviceKeyPair();
  const jwk = await crypto.subtle.exportKey("jwk", kp.publicKey);
  const payload = {
    kty: "EC",
    crv: "P-256",
    x: jwk.x,
    y: jwk.y,
    label: deviceLabel(),
  };
  return toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
}

/** شناسهٔ دستگاه (همان محاسبهٔ سرور: sha256 کد دستگاه). */
export async function getDeviceId() {
  const code = await getDeviceCode();
  return sha256Hex(code);
}

/** امضای یک پیام با کلید خصوصی دستگاه (فرمت خام مطابق سرور). */
export async function signWithDevice(message) {
  const kp = await getDeviceKeyPair();
  const sig = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    kp.privateKey,
    new TextEncoder().encode(message)
  );
  return toBase64Url(new Uint8Array(sig));
}

export function activationProofMessage(activatorCode) {
  return "activate:" + activatorCode;
}

export function loginSignatureMessage(deviceId, nonce) {
  return "login:" + deviceId + "." + nonce;
}
