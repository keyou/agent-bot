import { afterEach, expect, test } from "vitest";
import { CloudStore, opaqueToken } from "../../src/cloud/CloudStore.js";
import { PasswordAccounts } from "../../src/cloud/PasswordAccounts.js";
const stores: CloudStore[] = [];
afterEach(() => { for (const store of stores.splice(0)) store.close(); });
const password = "a long unique test passphrase";
function fixture(registration: "open" | "closed" = "open") {
  const store = new CloudStore(":memory:"); stores.push(store);
  return { store, accounts: new PasswordAccounts(store, { enabled: true, registration }) };
}
test("registration, sign-in and recovery accept eight characters but reject seven", async () => {
  const { accounts } = fixture();
  const email = "length@qq.com", short = "x".repeat(7), minimum = "x".repeat(8);
  await expect(accounts.authenticate("register", { email, password: short })).rejects.toThrow();
  const registration = await accounts.authenticate("register", { email, password: minimum });
  await expect(accounts.authenticate("login", { email, password: short })).rejects.toMatchObject({ name: "ZodError" });
  expect((await accounts.authenticate("login", { email, password: minimum })).accountId).toBe(registration.accountId);
  const recovery = { email, recoveryCode: registration.recoveryCode };
  await expect(accounts.authenticate("recover", { ...recovery, password: short })).rejects.toThrow();
  const next = "y".repeat(8);
  await accounts.authenticate("recover", { ...recovery, password: next });
  expect((await accounts.authenticate("login", { email, password: next })).accountId).toBe(registration.accountId);
}, 15_000);
test("self-service accounts are independent and credentials are salted hashes", async () => {
  const { store, accounts } = fixture();
  const alice = await accounts.authenticate("register", { email: "Alice@qq.com", password });
  const bob = await accounts.authenticate("register", { email: "Bob@qq.com", password });
  expect(alice.accountId).not.toBe(bob.accountId);
  expect(store.passwordAccount("alice@qq.com")!.passwordHash).not.toBe(store.passwordAccount("bob@qq.com")!.passwordHash);
  expect(JSON.stringify(store.passwordAccount("alice@qq.com"))).not.toContain(password);
  expect(JSON.stringify(store.passwordAccount("alice@qq.com"))).not.toContain(alice.recoveryCode);
  expect(await accounts.authenticate("login", { email: "ALICE@qq.com", password })).toMatchObject({ accountId: alice.accountId });
  await expect(accounts.authenticate("login", { email: "alice@qq.com", password: password + "wrong" })).rejects.toThrow("邮箱或密码不正确");
  await expect(accounts.authenticate("login", { email: "unknown@qq.com", password })).rejects.toThrow("邮箱或密码不正确");
}, 15000);
test("recovery rotates the one-time code and invalidates all existing sessions", async () => {
  const { store, accounts } = fixture();
  const registered = await accounts.authenticate("register", { email: "recover@qq.com", password });
  const session = store.createSession(registered.accountId);
  const inFlight = await accounts.authenticate("login", { email: "recover@qq.com", password });
  const recovered = await accounts.authenticate("recover", { email: "recover@qq.com", password: password + "new", recoveryCode: registered.recoveryCode });
  expect(recovered.accountId).toBe(registered.accountId); expect(recovered.recoveryCode).not.toBe(registered.recoveryCode);
  expect(store.session(session.token)).toBeUndefined();
  expect(() => inFlight.validate()).toThrow("Credentials changed");
  await expect(accounts.authenticate("recover", { email: "recover@qq.com", password, recoveryCode: registered.recoveryCode })).rejects.toThrow("邮箱或恢复码不正确");
  expect((await accounts.authenticate("login", { email: "recover@qq.com", password: password + "new" })).accountId).toBe(registered.accountId);
}, 15000);
test("registration policy, password bounds and account throttling are enforced", async () => {
  const { accounts } = fixture("closed");
  await expect(accounts.authenticate("register", { email: "test@qq.com", password })).rejects.toThrow("暂未开放");
  await expect(accounts.authenticate("register", { email: "test@qq.com", password: "short" })).rejects.toThrow();
  for (let i = 0; i < 7; i++) await expect(accounts.authenticate("register", { email: "test@qq.com", password })).rejects.toThrow("暂未开放");
  await expect(accounts.authenticate("register", { email: "test@qq.com", password })).rejects.toThrow("try again");
});
test("only the current primary email can log in or recover an email account", async () => {
  const { store, accounts } = fixture();
  const registered = await accounts.authenticate("register", { email: "first@qq.com", password });
  const id = registered.accountId, session = store.createSession(id);
  store.accounts.linkIdentity(id, { provider: "google", issuer: "https://accounts.google.com", subject: "42", email: "second@gmail.com", emailVerified: true });
  const login = await accounts.authenticate("login", { email: "first@qq.com", password });
  await expect(accounts.authenticate("login", { email: "second@gmail.com", password })).rejects.toThrow("邮箱或密码不正确");
  store.accounts.setPrimaryEmail(id, "SECOND@gmail.com");
  expect(() => login.validate()).toThrow("Credentials changed");
  expect(store.accounts.byId(id)?.emails).toEqual(expect.arrayContaining([
    expect.objectContaining({ email: "first@qq.com", primary: false, loginEnabled: false }),
    expect.objectContaining({ email: "second@gmail.com", primary: true, loginEnabled: true }),
  ]));
  await expect(accounts.authenticate("login", { email: "first@qq.com", password })).rejects.toThrow("邮箱或密码不正确");
  await expect(accounts.authenticate("recover", { email: "first@qq.com", password, recoveryCode: registered.recoveryCode })).rejects.toThrow("邮箱或恢复码不正确");
  expect((await accounts.authenticate("login", { email: "second@gmail.com", password })).accountId).toBe(id);
  expect(store.session(session.token)?.accountId).toBe(id);
  const recovered = await accounts.authenticate("recover", { email: "second@gmail.com", password: password + "new", recoveryCode: registered.recoveryCode });
  expect(recovered.accountId).toBe(id); expect(store.session(session.token)).toBeUndefined();
  expect((await accounts.authenticate("login", { email: "second@gmail.com", password: password + "new" })).accountId).toBe(id);
}, 15_000);
test("external registration and primary email changes never create password access", async () => {
  const { store, accounts } = fixture();
  const account = store.accounts.provision({ provider: "google", issuer: "https://accounts.google.com", subject: "google-1", email: "external@gmail.com", emailVerified: true });
  store.accounts.linkIdentity(account.id, { provider: "github", issuer: "https://github.com", subject: "123", email: "external@qq.com", emailVerified: true });
  store.accounts.setPrimaryEmail(account.id, "external@qq.com");
  for (const email of ["external@gmail.com", "external@qq.com"]) {
    expect(store.passwordAccount(email)).toBeUndefined();
    await expect(accounts.authenticate("login", { email, password })).rejects.toThrow("邮箱或密码不正确");
    await expect(accounts.authenticate("register", { email, password })).rejects.toThrow("邮箱已被使用");
  }
  await expect(accounts.authenticate("recover", { email: "external@qq.com", password, recoveryCode: opaqueToken() })).rejects.toThrow("邮箱或恢复码不正确");
  expect(store.accounts.byId(account.id)?.emails.every(email => !email.loginEnabled)).toBe(true);
  expect(store.accounts.byIdentity("google", "https://accounts.google.com", "google-1")?.id).toBe(account.id);
  expect(store.accounts.list("users", 0).total).toBe(1);
}, 15_000);
test("duplicate registrations normalize email and leave only one independent account", async () => {
  const { store, accounts } = fixture();
  const results = await Promise.allSettled([" User@QQ.COM ", "user@qq.com"].map(email => accounts.authenticate("register", { email, password })));
  expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
  expect(results.find(result => result.status === "rejected")).toMatchObject({ reason: expect.objectContaining({ status: 409 }) });
  expect(store.accounts.list("users", 0).total).toBe(1);
}, 15_000);
