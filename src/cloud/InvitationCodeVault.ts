import fs from "node:fs";
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";

/** The key is stored beside the cloud database and must be included in backups. */
export class InvitationCodeVault {
  private readonly key: Buffer;
  constructor(database: string, hasEncryptedCodes: boolean) {
    if (database === ":memory:") { this.key = randomBytes(32); return; }
    const filename = database + ".invitations.key";
    if (!fs.existsSync(filename)) {
      if (hasEncryptedCodes) throw new Error("Invitation encryption key is missing. Restore the key from the cloud database backup.");
      const temporary = filename + "." + randomUUID() + ".tmp";
      try {
        const fd = fs.openSync(temporary, "wx", 0o600);
        try { fs.writeFileSync(fd, randomBytes(32).toString("base64url")); fs.fsyncSync(fd); }
        finally { fs.closeSync(fd); }
        try { fs.linkSync(temporary, filename); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
      } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
    }
    if (!fs.lstatSync(filename).isFile()) throw new Error("Invalid invitation encryption key file.");
    const encoded = fs.readFileSync(filename, "utf8").trim();
    if (!/^[A-Za-z0-9_-]{43}$/u.test(encoded)) throw new Error("Invalid invitation encryption key.");
    this.key = Buffer.from(encoded, "base64url");
    if (this.key.length !== 32) throw new Error("Invalid invitation encryption key.");
    if (process.platform !== "win32") fs.chmodSync(filename, 0o600);
  }
  encrypt(id: string, code: string): string {
    const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", this.key, iv);
    cipher.setAAD(Buffer.from("agentbot-invitation:" + id));
    const content = Buffer.concat([cipher.update(code, "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), content]).toString("base64url");
  }
  decrypt(id: string, encrypted: string): string {
    const data = Buffer.from(encrypted, "base64url"), decipher = createDecipheriv("aes-256-gcm", this.key, data.subarray(0, 12));
    decipher.setAAD(Buffer.from("agentbot-invitation:" + id)); decipher.setAuthTag(data.subarray(12, 28));
    return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString("utf8");
  }
  close(): void { this.key.fill(0); }
}
