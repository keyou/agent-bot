import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { importJWK } from "jose";
import { DeviceCredentialStore, generateDeviceKey } from "../../src/connection/DeviceCredentialStore.js";
import { devicePublicKeySchema } from "../../src/cloud/DeviceProof.js";

test.skipIf(process.platform === "win32")("POSIX keys tighten directory access and reject exposed files or symlinks", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "agentbot-private-key-"));
  const filename = path.join(root, "device.json"), store = new DeviceCredentialStore(filename);
  try {
    await fs.chmod(root, 0o755);
    const keys = generateDeviceKey();
    await store.save({ origin: "https://cloud.example", server: { key: "x".repeat(59), origins: ["https://cloud.example"] }, deviceId: randomUUID(), accountId: randomUUID(),
      profileId: "profile:test", name: "Test device", publicKey: devicePublicKeySchema.parse(keys.publicKey) }, await importJWK(keys.privateKey, "ES256", { extractable: true }));
    expect((await fs.stat(root)).mode & 0o777).toBe(0o700);
    expect((await fs.stat(filename)).mode & 0o777).toBe(0o600);
    expect((await store.load()).credential.profileId).toBe("profile:test");
    await fs.chmod(filename, 0o644);
    await expect(store.load()).rejects.toThrow("0600");
    await fs.chmod(filename, 0o600);
    await fs.chmod(root, 0o755);
    await expect(store.load()).rejects.toThrow("0700");
    await fs.chmod(root, 0o700);
    await fs.rename(filename, filename + ".private");
    await fs.symlink(filename + ".private", filename);
    await expect(store.load()).rejects.toThrow("regular file");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
