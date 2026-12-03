/** Webhook signature checks. Raw body in, boolean out. No secrets are logged. */

const WAFFO_TOLERANCE_MS = 45 * 60 * 1000;
const STRIPE_TOLERANCE_SEC = 300;

export function parseCommaHeader(header: string): Record<string, string> {
  const parts: Record<string, string> = {};
  for (const pair of header.split(",")) {
    const index = pair.indexOf("=");
    if (index === -1) continue;
    parts[pair.slice(0, index).trim()] = pair.slice(index + 1).trim();
  }
  return parts;
}

function utf8(value: string): Uint8Array<ArrayBuffer> {
  const encoded = new TextEncoder().encode(value);
  const copy = new Uint8Array(encoded.byteLength);
  copy.set(encoded);
  return copy;
}

function pemToBytes(pem: string): Uint8Array<ArrayBuffer> {
  const b64 = pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function importSpki(pem: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "spki",
    pemToBytes(pem),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
}

export async function verifyWaffoSignature(
  rawBody: string,
  signatureHeader: string,
  publicKeyPem: string,
  nowMs: number,
): Promise<boolean> {
  if (!signatureHeader || !publicKeyPem) return false;
  const parts = parseCommaHeader(signatureHeader);
  const t = parts.t;
  const v1 = parts.v1;
  if (!t || !v1 || !/^\d+$/.test(t)) return false;
  if (Math.abs(nowMs - Number(t)) > WAFFO_TOLERANCE_MS) return false;
  try {
    const key = await importSpki(publicKeyPem);
    const data = utf8(`${t}.${rawBody}`);
    const sig = pemToBytes(`-----BEGIN-----\n${v1}\n-----END-----`);
    return crypto.subtle.verify({ name: "RSASSA-PKCS1-v1_5" }, key, sig, data);
  } catch {
    return false;
  }
}

/** IEEE CRC-32. PayPal wants the unsigned decimal of the raw body. */
export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) {
      const mask = -(crc & 1);
      crc = (crc >>> 1) ^ (0xedb88320 & mask);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function paypalSignedMessage(
  rawBody: string,
  transmissionId: string,
  transmissionTime: string,
  webhookId: string,
): string {
  const crc = crc32(utf8(rawBody));
  return `${transmissionId}|${transmissionTime}|${webhookId}|${crc}`;
}

const PAYPAL_CERT_HOSTS = new Set([
  "api.paypal.com",
  "api-m.paypal.com",
  "api.sandbox.paypal.com",
  "api-m.sandbox.paypal.com",
]);

export function paypalCertUrlAllowed(certUrl: string, mode: "test" | "live"): boolean {
  let url: URL;
  try {
    url = new URL(certUrl);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (!PAYPAL_CERT_HOSTS.has(url.hostname)) return false;
  const sandbox = url.hostname.includes("sandbox");
  if (mode === "test" && !sandbox) return false;
  if (mode === "live" && sandbox) return false;
  return true;
}

export async function verifyPaypalSignature(input: {
  rawBody: string;
  transmissionId: string;
  transmissionTime: string;
  signature: string;
  webhookId: string;
  publicKeyPem: string;
}): Promise<boolean> {
  if (!input.transmissionId || !input.transmissionTime || !input.signature || !input.webhookId) {
    return false;
  }
  if (!input.publicKeyPem.includes("BEGIN PUBLIC KEY")) return false;
  try {
    const key = await importSpki(input.publicKeyPem);
    const message = paypalSignedMessage(
      input.rawBody,
      input.transmissionId,
      input.transmissionTime,
      input.webhookId,
    );
    const data = utf8(message);
    const sig = pemToBytes(`-----BEGIN-----\n${input.signature}\n-----END-----`);
    return crypto.subtle.verify({ name: "RSASSA-PKCS1-v1_5" }, key, sig, data);
  } catch {
    return false;
  }
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return mismatch === 0;
}

export async function verifyStripeSignature(
  rawBody: string,
  signatureHeader: string,
  secret: string,
  nowMs: number,
): Promise<boolean> {
  if (!signatureHeader || !secret) return false;
  const parts = parseCommaHeader(signatureHeader);
  const t = parts.t;
  if (!t || !/^\d+$/.test(t)) return false;
  if (Math.abs(Math.floor(nowMs / 1000) - Number(t)) > STRIPE_TOLERANCE_SEC) return false;
  const v1s = signatureHeader
    .split(",")
    .map((pair) => pair.trim())
    .filter((pair) => pair.startsWith("v1="))
    .map((pair) => pair.slice(3));
  if (v1s.length === 0) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    utf8(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, utf8(`${t}.${rawBody}`));
  const expected = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return v1s.some((candidate) => timingSafeEqualHex(candidate, expected));
}

export async function sha256Base64(body: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", utf8(body));
  let binary = "";
  for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte);
  return btoa(binary);
}
