import { afterEach, expect, test, vi } from "vitest";
import sharp from "sharp";
import { CloudStore, tokenHash } from "../../src/cloud/CloudStore.js";
import { PasswordAccounts } from "../../src/cloud/PasswordAccounts.js";
import { EmailProviderPolicy } from "../../src/cloud/EmailIdentity.js";
import { normalizeAvatar } from "../../src/cloud/AvatarImage.js";
const stores: CloudStore[] = [];
const fixture = () => { const store = new CloudStore(":memory:"); stores.push(store); return store; };
afterEach(() => { vi.restoreAllMocks(); for (const store of stores.splice(0)) store.close(); });
const identity = (subject: string, email = subject + "@qq.com") => ({ provider: "google", issuer: "https://accounts.google.com", subject, email, emailVerified: true });
const actor = "00000000-0000-0000-0000-000000000001";

test("one independent user ID owns multiple emails and provider identities without changing sessions or devices", () => {
  const store = fixture();
  const account = store.registerPasswordAccount("owner@qq.com", "password-hash", "recovery-hash");
  const session = store.createSession(account.id);
  const paired = store.createPairing({ publicKey: "{}", thumbprint: "identity-test", profileId: "profile:test", name: "Laptop" });
  store.approvePairing(paired.userCode, account.id, "identity-test");
  const device = store.consumePairing(paired.deviceCode)!;
  store.accounts.setPolicy({ registration: "closed", invitations: true, maintenance: false }, actor);
  store.accounts.linkIdentity(account.id, identity("google-subject", "second@gmail.com"));
  const github = { ...identity("12345", "third@outlook.com"), provider: "github", issuer: "https://github.com" };
  store.accounts.linkIdentity(account.id, github);
  store.accounts.linkIdentity(account.id, github);
  store.accounts.setPrimaryEmail(account.id, "third@outlook.com");
  expect(store.accountById(account.id)).toMatchObject({ id: account.id, email: "third@outlook.com", name: "owner", identities: expect.any(Array) });
  expect(store.accountById(account.id)?.emails).toHaveLength(3);
  expect(store.accountById(account.id)?.identities).toHaveLength(3);
  expect(store.passwordAccount("third@outlook.com")?.accountId).toBe(account.id);
  for (const email of ["owner@qq.com", "second@gmail.com"]) expect(store.passwordAccount(email)).toBeUndefined();
  expect(store.accounts.byIdentity("github", "https://github.com", "12345")?.id).toBe(account.id);
  expect(store.accounts.list("users", 0, "second@gmail.com").items).toHaveLength(1);
  expect(store.session(session.token)?.accountId).toBe(account.id);
  expect(store.device(device.id)?.accountId).toBe(account.id);
});

test("linking cannot steal identities or emails, merge accounts, or trust unverified email", () => {
  const store = fixture(), alice = store.accounts.provision(identity("alice")), bob = store.accounts.provision(identity("bob"));
  expect(() => store.accounts.linkIdentity(alice.id, identity("bob"))).toThrow("已关联其他账号");
  expect(() => store.accounts.linkIdentity(alice.id, identity("new", "bob@qq.com"))).toThrow("邮箱已被使用");
  expect(store.accounts.byIdentity("google", "https://accounts.google.com", "new")).toBeUndefined();
  expect(() => store.accounts.linkIdentity(alice.id, { ...identity("unsafe"), emailVerified: false })).toThrow("必须经过");
  expect(() => store.accounts.setPrimaryEmail(alice.id, "bob@qq.com")).toThrow("未关联");
  expect(store.accounts.byId(bob.id)?.emails).toHaveLength(1);
  store.accounts.setDisabled(alice.id, true, actor);
  expect(() => store.accounts.linkIdentity(alice.id, identity("new"))).toThrow("不可用");
});

test("authenticated provider identities can exist without an email and are not keyed by email", () => {
  const store = fixture();
  const account = store.accounts.provision({ provider: "github", issuer: "https://github.com", subject: "42", name: "Owner" });
  expect(account.email).toBeNull(); expect(account.emails).toEqual([]);
  expect(account.id).toMatch(/^[a-f0-9-]{36}$/u);
  store.accounts.linkIdentity(account.id, identity("google-owner", "owner@gmail.com"));
  expect(store.accounts.byIdentity("github", "https://github.com", "42")?.id).toBe(account.id);
});

test("administrator invitations use the same seven-day and 100-user rules", () => {
  const store = fixture(); store.accounts.initializePolicy("open", true);
  const first = store.accounts.invitation(null, actor), hash = tokenHash(first.code);
  expect(first).toMatchObject({ maxUses: 100, usedCount: 0 });
  expect(first.expiresAt - Date.now()).toBeGreaterThan(7 * 86400_000 - 1000);
  expect(() => store.accounts.provision(identity("no-invite"))).toThrow("需要邀请码");
  const alice = store.accounts.provision(identity("alice"), hash);
  store.accounts.provision(identity("bob"), hash);
  for (let index = 2; index < 100; index++) store.accounts.provision(identity("admin-friend" + index), hash);
  expect(() => store.accounts.provision(identity("overflow"), hash)).toThrow("名额已用完");
  const second = store.accounts.invitation(null, actor), secondHash = tokenHash(second.code);
  expect(() => store.accounts.provision(identity("duplicate", "alice@qq.com"), secondHash)).toThrow("邮箱已被使用");
  expect(store.accounts.provision(identity("charlie"), secondHash).id).not.toBe(alice.id);
  expect(store.accounts.list("users", 0).total).toBe(101);
  expect(JSON.stringify(store.accounts.list("invitations", 0))).not.toContain(first.code);
});
test("user invites remain independent and count only successful distinct registrations up to 100", () => {
  const store = fixture(), alice = store.accounts.provision(identity("alice"));
  const first = store.accounts.invitation(alice.id), second = store.accounts.invitation(alice.id);
  expect(first).toMatchObject({ maxUses: 100, usedCount: 0 });
  expect(() => store.accounts.assertRegistration(tokenHash(first.code))).not.toThrow();
  const bob = store.accounts.provision(identity("bob"), tokenHash(second.code));
  expect(store.accounts.provision(identity("bob"), tokenHash(second.code)).id).toBe(bob.id);
  expect(() => store.accounts.provision(identity("duplicate", "bob@qq.com"), tokenHash(second.code))).toThrow();
  for (let index = 1; index < 100; index++) store.accounts.provision(identity("friend" + index), tokenHash(second.code));
  expect(() => store.accounts.provision(identity("friend101"), tokenHash(second.code))).toThrow("名额已用完");
  expect(store.accounts.byIdentity("google", "https://accounts.google.com", "friend101")).toBeUndefined();
  expect(store.accounts.invitedUsers(alice.id)).toMatchObject({ total: 100, offset: 0, limit: 50 });
  expect(store.accounts.invitedUsers(alice.id, 50).items).toHaveLength(50);
  expect(store.accounts.invitedUsers(alice.id, 100).items).toEqual([]);
  expect(store.accounts.invitedUsers(bob.id).total).toBe(0);
  const invites = store.accounts.list("invitations", 0).items as Array<{ id: string; usedCount: number }>;
  expect(invites.find(invite => invite.id === second.id)).toMatchObject({ usedCount: 100, maxUses: 100, revokedAt: null });
  expect(() => store.accounts.assertRegistration(tokenHash(first.code))).not.toThrow();
});

test("user codes expire exactly seven days after creation and can be revoked after partial use", () => {
  const store = fixture(), alice = store.accounts.provision(identity("alice")), now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  const first = store.accounts.invitation(alice.id), hash = tokenHash(first.code);
  expect(first.expiresAt).toBe(now + 7 * 86400_000);
  clock.mockReturnValue(first.expiresAt - 1);
  store.accounts.provision(identity("before-expiry"), hash);
  clock.mockReturnValue(first.expiresAt);
  expect(() => store.accounts.provision(identity("expired"), hash)).toThrow("过期");
  const second = store.accounts.invitation(alice.id), secondHash = tokenHash(second.code);
  store.accounts.provision(identity("before-revoke"), secondHash);
  store.accounts.revokeInvitation(second.id, actor);
  expect(() => store.accounts.provision(identity("revoked"), secondHash)).toThrow("邀请码");
  expect(store.accounts.invitedUsers(alice.id).total).toBe(2);
});

test("concurrent password registrations compete for the last user invitation slot atomically", async () => {
  const store = fixture(), alice = store.accounts.provision(identity("alice"));
  const invitation = store.accounts.invitation(alice.id), hash = tokenHash(invitation.code);
  for (let index = 0; index < 99; index++) store.accounts.provision(identity("friend" + index), hash);
  const accounts = new PasswordAccounts(store, { enabled: true, registration: "open", invitations: true });
  const results = await Promise.allSettled(["last@qq.com", "overflow@163.com"].map(email => accounts.authenticate("register", { email, password: "a very long unique password", invitation: invitation.code })));
  expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
  expect(store.accounts.invitedUsers(alice.id).total).toBe(100);
});
test("external provider subjects stay distinct and registration closure applies to all providers", () => {
  const store = fixture(), alice = store.accounts.provision(identity("alice"));
  expect(() => store.accounts.provision({ ...identity("github-alice", "alice@qq.com"), provider: "github", issuer: "https://github.com" })).toThrow("邮箱已被使用");
  store.accounts.setPolicy({ registration: "closed", invitations: false, maintenance: false }, actor);
  expect(store.accounts.provision(identity("alice")).id).toBe(alice.id);
  expect(() => store.accounts.provision(identity("new"))).toThrow("暂未开放");
  const token = store.createSession(alice.id); store.accounts.setDisabled(alice.id, true, actor);
  expect(store.session(token.token)).toBeUndefined();
  expect(() => store.accounts.provision(identity("alice"))).toThrow("停用");
  expect(() => store.createSession(alice.id)).toThrow("disabled");
});
test("concurrent password signups share an invitation, and usernames cannot authenticate", async () => {
  const store = fixture(), accounts = new PasswordAccounts(store, { enabled: true, registration: "open", invitations: true });
  const invitation = store.accounts.invitation(null, actor).code, password = "a very long unique password";
  const results = await Promise.allSettled(["alice@qq.com", "bob@163.com"].map(email => accounts.authenticate("register", { email, password, invitation })));
  expect(results.filter(result => result.status === "fulfilled")).toHaveLength(2);
  expect(store.accounts.list("users", 0).total).toBe(2);
  await expect(accounts.authenticate("register", { username: "invalid", password, invitation })).rejects.toThrow();
  await expect(accounts.authenticate("login", { email: "alice", password })).rejects.toThrow();
  const user = store.accounts.list("users", 0).items[0] as { name: string; email: string; emailVerified: boolean };
  expect(user.name).toBe(user.email.split("@")[0]); expect(user.emailVerified).toBe(false);
}, 15_000);
test("mail provider policy recognizes domestic, international and Feishu enterprise mail without suffix spoofing", async () => {
  const policy = new EmailProviderPolicy(async domain => [{ exchange: domain === "company.example" ? "mx1.feishu.cn." : "mx1.feishu.cn.attacker.test", priority: 10 }]);
  for (const email of ["name@qq.com", "name@163.com", "name@126.com", "name@yeah.net", "name@sina.cn", "name@gmail.com", "name@outlook.com", "name@company.example"]) expect(await policy.validate(email)).toBe(email);
  expect(await policy.validate(" User@QQ.COM ")).toBe("user@qq.com");
  await expect(policy.validate("x@unknown.example")).rejects.toThrow("受支持");
  await expect(policy.validate("x@qq.com.attacker.test")).rejects.toThrow("受支持");
});
test("avatar normalization strips metadata and rejects active images and oversized input", async () => {
  const input = await sharp({ create: { width: 500, height: 300, channels: 3, background: "red" } }).png().toBuffer();
  const avatar = await normalizeAvatar(input.toString("base64")), meta = await sharp(avatar).metadata();
  expect(meta.format).toBe("webp"); expect(meta.width).toBe(256); expect(meta.height).toBe(256); expect(meta.exif).toBeUndefined();
  await expect(normalizeAvatar(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>').toString("base64"))).rejects.toThrow("无法读取");
  await expect(normalizeAvatar("a".repeat(1400_001))).rejects.toThrow("1 MB");
});
