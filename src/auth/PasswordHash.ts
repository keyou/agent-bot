import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { HttpError } from "../cloud/HttpSecurity.js";

// OWASP's 32 MiB scrypt profile; p trades additional work for lower peak memory.
const parameters = { N: 32768, r: 8, p: 3, maxmem: 48 * 1024 * 1024 };
const prefix = "$scrypt$ln=15,r=8,p=3$";
const encode = (value: Buffer): string => value.toString("base64").replace(/=+$/u, "");
export const DUMMY_PASSWORD_HASH = prefix + encode(Buffer.alloc(16)) + "$" + encode(Buffer.alloc(32));
let activeHashes = 0;
async function derive(password: string, salt: Buffer): Promise<Buffer> {
  if (activeHashes >= 2) throw new HttpError(429, "Account service is busy. Please try again shortly.");
  activeHashes++;
  try {
    return await new Promise<Buffer>((resolve, reject) => scrypt(password, salt, 32, parameters,
      (error, bytes) => error ? reject(error) : resolve(bytes)));
  } finally { activeHashes--; }
}
export async function hashAccountPassword(password: string): Promise<string> {
  const salt = randomBytes(16), hash = await derive(password, salt);
  try { return prefix + encode(salt) + "$" + encode(hash); } finally { hash.fill(0); }
}
export async function verifyAccountPassword(password: string, encoded: string): Promise<boolean> {
  const fields = /^\$scrypt\$ln=15,r=8,p=3\$([A-Za-z0-9+/]{22})\$([A-Za-z0-9+/]{43})$/u.exec(encoded);
  if (!fields) throw new Error("Unsupported password hash.");
  const salt = Buffer.from(fields[1]!, "base64"), expected = Buffer.from(fields[2]!, "base64");
  if (encode(salt) !== fields[1] || encode(expected) !== fields[2]) throw new Error("Invalid password hash encoding.");
  const hash = await derive(password, salt);
  try { return timingSafeEqual(hash, expected); } finally { hash.fill(0); }
}
