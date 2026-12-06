import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

const CROCK = "0123456789abcdefghjkmnpqrstvwxyz";

export function createId() {
  let n = Date.now();
  let prefix = "";
  for (let i = 0; i < 10; i += 1) {
    prefix = CROCK[n % 32] + prefix;
    n = Math.floor(n / 32);
  }
  const bytes = randomBytes(16);
  let suffix = "";
  for (const byte of bytes) suffix += CROCK[byte % 32];
  return prefix + suffix;
}

export function nowIso() {
  return new Date().toISOString();
}

export function plusMs(iso, ms) {
  return new Date(Date.parse(iso) + ms).toISOString();
}

export function randomToken() {
  return randomBytes(32).toString("base64url");
}

export function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

export function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

export function verifyPassword(password, stored) {
  const [kind, saltHex, hashHex] = String(stored || "").split("$");
  if (kind !== "scrypt" || !saltHex || !hashHex) return false;
  const hash = scryptSync(Buffer.from(password), Buffer.from(saltHex, "hex"), 32, {
    N: 16384,
    r: 8,
    p: 1,
    maxmem: 64 * 1024 * 1024
  });
  const expected = Buffer.from(hashHex, "hex");
  if (expected.length !== hash.length) return false;
  return timingSafeEqual(hash, expected);
}

export function generatePassword() {
  const alphabet = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return [...randomBytes(20)].map((byte) => alphabet[byte % alphabet.length]).join("");
}

export function hashesEqual(a, b) {
  const left = Buffer.from(String(a || ""));
  const right = Buffer.from(String(b || ""));
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}
