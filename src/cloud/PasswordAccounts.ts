import { DUMMY_PASSWORD_HASH, hashAccountPassword, verifyAccountPassword } from "../auth/PasswordHash.js";
import { z } from "zod";
import { CloudStore, opaqueToken, tokenHash } from "./CloudStore.js";
import { HttpError, RateLimiter } from "./HttpSecurity.js";
import { EmailProviderPolicy, emailSchema, displayNameSchema } from "./EmailIdentity.js";
import { normalizeAvatar } from "./AvatarImage.js";

export const accountsSettingsSchema = z.object({ enabled: z.boolean().default(false), registration: z.enum(["open", "closed"]).default("closed"), invitations: z.boolean().optional() }).strict();
export type AccountsSettings = z.infer<typeof accountsSettingsSchema>;
const passwordSchema = z.string().min(15).max(128);
const credentialsSchema = z.object({ email: emailSchema, password: passwordSchema }).strict();
const registrationSchema = credentialsSchema.extend({ name: displayNameSchema.optional(), invitation: z.string().regex(/^[A-Za-z0-9_-]{43}$/u).optional(), avatar: z.string().max(1400_000).optional() }).strict();
const recoverySchema = credentialsSchema.extend({ recoveryCode: z.string().regex(/^[A-Za-z0-9_-]{43}$/u) }).strict();

export class PasswordAccounts {
  private readonly limits = new RateLimiter();
  constructor(private readonly store: CloudStore, readonly settings: AccountsSettings, private readonly emails = new EmailProviderPolicy()) {
    store.accounts.initializePolicy(settings.registration, settings.invitations);
  }
  async authenticate(operation: string, input: unknown): Promise<{ accountId: string; recoveryCode?: string; recovered?: boolean; validate(): void }> {
    if (!this.settings.enabled) throw new HttpError(404, "Password accounts are disabled.");
    const data = operation === "recover" ? recoverySchema.parse(input) : operation === "register" ? registrationSchema.parse(input) : credentialsSchema.parse(input);
    this.limits.consume("account:" + (this.store.passwordAccount(data.email)?.accountId ?? tokenHash(data.email)), 8, 15 * 60_000);
    if (operation === "register") {
      const registration = registrationSchema.parse(input), invitationHash = registration.invitation ? tokenHash(registration.invitation) : undefined;
      this.store.accounts.assertRegistration(invitationHash);
      await this.emails.validate(data.email);
      const avatar = registration.avatar ? await normalizeAvatar(registration.avatar) : undefined;
      const passwordHash = await hashAccountPassword(data.password), recoveryCode = opaqueToken();
      const account = this.store.registerPasswordAccount(data.email, passwordHash, tokenHash(recoveryCode), registration.name, invitationHash, avatar);
      return { accountId: account.id, recoveryCode, validate: () => this.unchanged(data.email, passwordHash) };
    }
    if (operation === "login") {
      const account = this.store.passwordAccount(data.email);
      const valid = await verifyAccountPassword(data.password, account?.passwordHash ?? DUMMY_PASSWORD_HASH);
      if (!account || !valid) throw new HttpError(401, "邮箱或密码不正确。");
      return { accountId: account.accountId, validate: () => this.unchanged(data.email, account.passwordHash) };
    }
    if (operation === "recover") {
      const recoveryCode = opaqueToken(), passwordHash = await hashAccountPassword(data.password);
      const accountId = this.store.recoverPasswordAccount(data.email, tokenHash(recoverySchema.parse(input).recoveryCode), passwordHash, tokenHash(recoveryCode));
      if (!accountId) throw new HttpError(401, "邮箱或恢复码不正确。");
      return { accountId, recoveryCode, recovered: true, validate: () => this.unchanged(data.email, passwordHash) };
    }
    throw new HttpError(404, "Unknown account operation.");
  }
  private unchanged(username: string, hash: string): void {
    if (this.store.passwordAccount(username)?.passwordHash !== hash) throw new HttpError(401, "Credentials changed. Please sign in again.");
  }
}
