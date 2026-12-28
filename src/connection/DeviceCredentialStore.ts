import { spawn } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import syncFs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import Database from "better-sqlite3";
import { exportJWK, importJWK, SignJWT, type JWK } from "jose";
import { z } from "zod";
import { devicePublicKeySchema } from "../protocol/DeviceStatusProtocol.js";
import { requireSecureUrl } from "../protocol/HttpSecurity.js";
import { cloudIdentitySchema, type CloudIdentity } from "../protocol/CloudIdentity.js";

const legacyCredentialSchema = z.object({ version: z.literal(1), origin: z.string().url(), deviceId: z.uuid(), accountId: z.uuid(),
  profileId: z.string().min(1), name: z.string(), publicKey: devicePublicKeySchema, protectedKey: z.string().min(1),
  protection: z.enum(["windows-dpapi", "posix-owner"]) }).strict();
// origin is the last working transport endpoint. Older v2 records did not retain the enrollment URL.
const credentialSchema = legacyCredentialSchema.extend({
  version: z.literal(2), server: cloudIdentitySchema, serviceOrigin: z.string().url().optional(),
});
const storedCredentialSchema = z.discriminatedUnion("version", [legacyCredentialSchema, credentialSchema]);
export type StoredDeviceCredential = z.infer<typeof storedCredentialSchema>;
export type DeviceCredential = z.infer<typeof credentialSchema>;
export class LegacyDeviceCredentialError extends Error {
  constructor() { super("This device uses an older login format. Run agentbot login to authorize it again."); }
}

function parseCredential(contents: string): StoredDeviceCredential {
  try { return storedCredentialSchema.parse(JSON.parse(contents)); }
  catch { throw new Error("Unrecognized device credential format. The local login was preserved."); }
}

async function dpapi(input: Buffer, decrypt: boolean): Promise<Buffer> {
  const operation = decrypt ? "Unprotect" : "Protect";
  const script = "Add-Type -AssemblyName System.Security; $inputBytes = [Convert]::FromBase64String([Console]::In.ReadToEnd()); "
    + "$outputBytes = [Security.Cryptography.ProtectedData]::" + operation
    + "($inputBytes, [Text.Encoding]::UTF8.GetBytes('AgentBot device key v1'), [Security.Cryptography.DataProtectionScope]::CurrentUser); "
    + "[Console]::Out.Write([Convert]::ToBase64String($outputBytes))";
  return new Promise((resolve, reject) => {
    const executable = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const child = spawn(executable, ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    const chunks: Buffer[] = []; let bytes = 0;
    const timer = setTimeout(() => { child.kill(); reject(new Error("OS key protection timed out.")); }, 15_000);
    child.stdout.on("data", (chunk: Buffer) => { bytes += chunk.length; if (bytes <= 16_384) chunks.push(chunk); else child.kill(); });
    child.stderr.resume();
    child.once("error", error => { clearTimeout(timer); reject(error); });
    child.once("exit", code => {
      clearTimeout(timer);
      if (code !== 0 || bytes > 16_384) reject(new Error("OS key protection failed."));
      else resolve(Buffer.from(Buffer.concat(chunks).toString("utf8").trim(), "base64"));
    });
    child.stdin.end(input.toString("base64"));
  });
}

export class DeviceCredentialStore {
  constructor(readonly filename: string) {}
  private async checkDirectory(): Promise<void> {
    if (process.platform === "win32") return;
    const directory = await fs.lstat(path.dirname(this.filename));
    if (!directory.isDirectory() || directory.uid !== process.getuid?.() || (directory.mode & 0o077) !== 0) {
      throw new Error("Device credential directory must be owned by the current user with mode 0700.");
    }
  }
  async exists(): Promise<boolean> {
    try { await fs.access(this.filename); return true; } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
  }
  async load(): Promise<{ credential: DeviceCredential; key: Awaited<ReturnType<typeof importJWK>> }> {
    const credential = await this.read();
    if (credential.version === 1) throw new LegacyDeviceCredentialError();
    return { credential, key: await this.unlock(credential) };
  }
  async loadForAccountCommand() {
    const credential = await this.read();
    return { credential, key: await this.unlock(credential) };
  }
  private async read(): Promise<StoredDeviceCredential> {
    await this.checkDirectory();
    const stat = await fs.lstat(this.filename);
    if (!stat.isFile()) throw new Error("Device credential must be a regular file.");
    if (process.platform !== "win32" && ((stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.())) throw new Error("Device credential must be owned by the current user with mode 0600.");
    return parseCredential(await fs.readFile(this.filename, "utf8"));
  }
  private async unlock(credential: StoredDeviceCredential) {
    const encrypted = Buffer.from(credential.protectedKey, "base64");
    if ((process.platform === "win32") !== (credential.protection === "windows-dpapi")) throw new Error("Device key protection does not match this operating system.");
    const bytes = credential.protection === "windows-dpapi" ? await dpapi(encrypted, true) : encrypted;
    try {
      const jwk = JSON.parse(bytes.toString("utf8")) as JWK;
      if (jwk.x !== credential.publicKey.x || jwk.y !== credential.publicKey.y || jwk.crv !== "P-256" || jwk.kty !== "EC" || !jwk.d) throw new Error("Device key does not match its registration.");
      return await importJWK(jwk, "ES256");
    } finally { bytes.fill(0); }
  }
  async save(input: Omit<DeviceCredential, "version" | "protectedKey" | "protection">, key: Awaited<ReturnType<typeof importJWK>>, development = false, previous?: StoredDeviceCredential): Promise<void> {
    requireSecureUrl(input.origin, development);
    const directory = path.dirname(this.filename);
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    if (process.platform !== "win32") {
      const stat = await fs.lstat(directory);
      if (!stat.isDirectory() || stat.uid !== process.getuid?.()) throw new Error("Device credential directory must be owned by the current user.");
      await fs.chmod(directory, 0o700);
    }
    await this.checkDirectory();
    const raw = Buffer.from(JSON.stringify(await exportJWK(key)));
    try {
      const protectedKey = process.platform === "win32" ? await dpapi(raw, false) : raw;
      const record = credentialSchema.parse({ ...input, serviceOrigin: input.origin, version: 2,
        protection: process.platform === "win32" ? "windows-dpapi" : "posix-owner", protectedKey: protectedKey.toString("base64") });
      this.mutate(() => {
        if (!previous) { syncFs.writeFileSync(this.filename, JSON.stringify(record), { flag: "wx", mode: 0o600 }); return; }
        if (!this.matches(previous)) throw new Error("Device credentials changed while login was pending. Start login again.");
        this.replace(record);
      });
    } finally { raw.fill(0); }
  }
  private replace(record: DeviceCredential): void {
    const temporary = this.filename + "." + randomBytes(12).toString("hex") + ".tmp";
    try {
      syncFs.writeFileSync(temporary, JSON.stringify(record), { flag: "wx", mode: 0o600, flush: true });
      syncFs.renameSync(temporary, this.filename);
    } finally { syncFs.rmSync(temporary, { force: true }); }
  }
  async rememberServer(expected: DeviceCredential, origin: string, server: CloudIdentity, serviceOrigin = expected.serviceOrigin ?? expected.origin): Promise<DeviceCredential> {
    if (!server.origins.includes(origin) || expected.server.key !== server.key
        || (serviceOrigin !== expected.serviceOrigin && !server.origins.includes(serviceOrigin))) throw new Error("Cloud identity mismatch.");
    if (origin === expected.origin && serviceOrigin === expected.serviceOrigin && isDeepStrictEqual(server, expected.server)) return expected;
    await this.checkDirectory();
    return this.mutate(() => {
      if (!this.matches(expected)) throw new Error("Device credentials changed during address update.");
      const updated = credentialSchema.parse({ ...expected, origin, serviceOrigin, server });
      this.replace(updated);
      return updated;
    });
  }
  async remove(expected: StoredDeviceCredential): Promise<boolean> {
    await this.checkDirectory();
    return this.mutate(() => {
      if (!this.matches(expected)) return false;
      syncFs.unlinkSync(this.filename);
      return true;
    });
  }
  async isCurrent(expected: StoredDeviceCredential): Promise<boolean> {
    await this.checkDirectory();
    return this.mutate(() => this.matches(expected));
  }
  private matches(expected: StoredDeviceCredential): boolean {
    try {
      if (!syncFs.lstatSync(this.filename).isFile()) throw new Error("Device credential must be a regular file.");
      return isDeepStrictEqual(parseCredential(syncFs.readFileSync(this.filename, "utf8")), expected);
    } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
  }
  private mutate<T>(operation: () => T): T {
    // SQLite serializes CLI/worker file mutations and releases the lock if a process crashes.
    const lockPath = this.filename + ".lock.sqlite";
    syncFs.closeSync(syncFs.openSync(lockPath, "a", 0o600));
    const stat = syncFs.lstatSync(lockPath);
    if (!stat.isFile() || (process.platform !== "win32" && (stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0))) {
      throw new Error("Device credential lock must be a private regular file.");
    }
    const db = new Database(lockPath, { timeout: 5000 });
    try { return db.transaction(operation).immediate(); } finally { db.close(); }
  }
}
export function generateDeviceKey(): { publicKey: JWK; privateKey: JWK } {
  const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return { publicKey: key.publicKey.export({ format: "jwk" }), privateKey: key.privateKey.export({ format: "jwk" }) };
}
export async function signDeviceProof(key: Awaited<ReturnType<typeof importJWK>>, audience: string, subject: string, nonce: string, serverTime: number): Promise<string> {
  const issuedAt = Math.floor(serverTime / 1000);
  return new SignJWT({ nonce }).setProtectedHeader({ alg: "ES256", typ: "agentbot-device-proof+jwt" })
    .setAudience(audience).setSubject(subject).setJti(randomBytes(16).toString("base64url"))
    .setIssuedAt(issuedAt).setExpirationTime(issuedAt + 60).sign(key);
}
