import { scryptSync } from "node:crypto";
import { expect, test } from "vitest";
import { DUMMY_PASSWORD_HASH, hashAccountPassword, verifyAccountPassword } from "../../src/auth/PasswordHash.js";

test("passwords use the interoperable 32 MiB scrypt profile and fresh salts", async () => {
  const password = "独立密码 a long passphrase", first = await hashAccountPassword(password), second = await hashAccountPassword(password);
  expect(first).not.toBe(second);
  const parts = first.split("$");
  expect(parts.slice(0, 3)).toEqual(["", "scrypt", "ln=15,r=8,p=3"]);
  const derived = scryptSync(password, Buffer.from(parts[3]!, "base64"), 32, { N: 32768, r: 8, p: 3, maxmem: 48 * 1024 * 1024 });
  expect(derived).toEqual(Buffer.from(parts[4]!, "base64"));
  expect(await verifyAccountPassword(password, first)).toBe(true);
  expect(await verifyAccountPassword(password + "wrong", first)).toBe(false);
  expect(await verifyAccountPassword(password, DUMMY_PASSWORD_HASH)).toBe(false);
});

test("untrusted hash parameters and noncanonical encodings cannot change KDF cost", async () => {
  for (const value of ["scrypt-v1.invalid", DUMMY_PASSWORD_HASH.replace("ln=15", "ln=20"),
    DUMMY_PASSWORD_HASH.replace("r=8", "r=128"), DUMMY_PASSWORD_HASH.replace("p=3", "p=1"),
    DUMMY_PASSWORD_HASH + "=", DUMMY_PASSWORD_HASH.slice(0, -1) + "B"]) {
    await expect(verifyAccountPassword("long test passphrase", value)).rejects.toThrow();
  }
});

test("only two KDF jobs can run per process and capacity is released after completion", async () => {
  const active = [hashAccountPassword("first test passphrase"), hashAccountPassword("second test passphrase")];
  await expect(hashAccountPassword("third test passphrase")).rejects.toMatchObject({ status: 429 });
  await Promise.all(active);
  await expect(hashAccountPassword("next test passphrase")).resolves.toMatch(/^\$scrypt\$/);
});
