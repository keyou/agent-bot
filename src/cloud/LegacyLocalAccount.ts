import fs from "node:fs/promises";
import { readFileSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { z } from "zod";
import { CloudStore, opaqueToken, tokenHash } from "./CloudStore.js";
import { hashAccountPassword } from "../auth/PasswordHash.js";
import { accountPasswordSchema, emailSchema } from "./EmailIdentity.js";

/** One-time migration of the former bundled identity service's static local user. */
export async function migrateLegacyLocalAccount(sqlitePath: string, credentialsFile: string, output: string): Promise<{ migrated: boolean; accountId?: string; recoveryCreated?: boolean }> {
  const input = z.object({ origin: z.string().url(), userId: z.uuid(), email: emailSchema, password: accountPasswordSchema })
    .parse(JSON.parse(credentialsFile === "-" ? readFileSync(0, "utf8") : await fs.readFile(credentialsFile, "utf8")));
  const issuer = new URL(input.origin).origin + "/identity";
  const id = Buffer.from(input.userId), connector = Buffer.from("local");
  const subject = Buffer.concat([Buffer.from([10, id.length]), id, Buffer.from([18, connector.length]), connector]).toString("base64url");
  try { await fs.access(sqlitePath); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return { migrated: false }; throw error; }
  const existing = new Database(sqlitePath, { readonly: true, fileMustExist: true });
  try {
    const backup = sqlitePath + ".before-identity-" + Date.now() + ".sqlite";
    await existing.backup(backup); await fs.chmod(backup, 0o600);
  } finally { existing.close(); }
  const store = new CloudStore(sqlitePath);
  try {
    const account = store.accounts.byIdentity("oidc", issuer, subject);
    let saved: { origin: string; accountId: string; email: string; recoveryCode: string } | undefined;
    try {
      saved = z.object({ origin: z.string().url(), accountId: z.uuid(), email: emailSchema, recoveryCode: z.string().regex(/^[A-Za-z0-9_-]{43}$/u) })
        .parse(JSON.parse(await fs.readFile(output, "utf8")));
      if (saved.origin !== input.origin || saved.email !== input.email || (account && saved.accountId !== account.id)) throw new Error("Recovery output belongs to another account. Use a separate output file.");
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    if (!account) {
      const credential = saved ? store.passwordAccount(saved.email) : undefined;
      return saved && credential?.accountId === saved.accountId && credential.recoveryHash === tokenHash(saved.recoveryCode)
        ? { migrated: false, accountId: saved.accountId, recoveryCreated: true } : { migrated: false };
    }
    if (store.accounts.hasPassword(account.id)) {
      store.accounts.migrateLocalPassword(issuer, subject, input.email, "", "");
      return { migrated: false, accountId: account.id };
    }
    const recoveryCode = saved?.recoveryCode ?? opaqueToken(), passwordHash = await hashAccountPassword(input.password);
    await fs.mkdir(path.dirname(output), { recursive: true, mode: 0o700 });
    // Preserve the recovery material before committing the credential change.
    if (!saved) {
      const file = await fs.open(output, "wx", 0o600);
      try { await file.writeFile(JSON.stringify({ origin: input.origin, accountId: account.id, email: input.email, recoveryCode }, null, 2) + "\n"); await file.sync(); } finally { await file.close(); }
    }
    const result = store.accounts.migrateLocalPassword(issuer, subject, input.email, passwordHash, tokenHash(recoveryCode));
    return { migrated: result?.changed ?? false, accountId: result?.accountId, recoveryCreated: !!result?.changed };
  } finally { store.close(); }
}
