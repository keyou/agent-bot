import { createPrivateKey, randomUUID, X509Certificate } from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import type { TLSSocket } from "node:tls";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { LanCertificates, type LanKeyProvider } from "../../src/lan/LanCertificates.js";
import { LanService } from "../../src/lan/LanService.js";
import { LanConnection, pairComputer, trustedTls, type PairedDevice } from "../../src/connection/LanClient.js";
import { RemoteRequestRegistry } from "../../src/connection/RemoteRequestRegistry.js";
import { decodeInvitation, lanAuthorityPin } from "../../src/protocol/Lan.js";

const loops = { host: "127.0.0.1", port: 0 };
const roots: string[] = [];
const listeners: LanService[] = [];
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-authority-"));
  roots.push(root);
  const host = {
    profileId: randomUUID(),
    target: new URL("http://127.0.0.1:1"),
    basePath: "",
    registry: new RemoteRequestRegistry(),
  };
  const store = { key: null as string | null };
  const keys: LanKeyProvider = () => ({
    getPassword: () => store.key,
    setPassword: (value) => {
      store.key = value;
    },
  });
  function start() {
    const service = new LanService(root, host, false, { keys });
    listeners.push(service);
    return service;
  }
  return { root, host, keys, store, start };
}
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const listener of listeners.splice(0)) await listener.close();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});
async function enroll(listener: LanService) {
  const result = await listener.control({ op: "invite" });
  if (!("link" in result) || !result.link) throw Error("Missing invitation");
  const invitation = decodeInvitation(result.link);
  const device = await pairComputer(
    result.link,
    "test",
    (id) => {
      void listener.control({ op: "approve", id });
    },
    AbortSignal.timeout(8000),
  );
  return { invitation, device };
}
function lookup(endpoint: PairedDevice, token: string) {
  return new Promise<{ identity: object; leaf: string }>((resolve, reject) => {
    const req = https.request(
      endpoint.origin + "/lan/identity",
      { ...trustedTls(endpoint), headers: { authorization: "Bearer " + token }, signal: AbortSignal.timeout(5000) },
      (res) => {
        const leaf = (res.socket as TLSSocket).getPeerCertificate().fingerprint256;
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          raw += chunk;
        });
        res.on("end", () => resolve({ identity: JSON.parse(raw), leaf }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

test("restart and a new address issue distinct leaves under one Profile CA, keeping the original pairing", async () => {
  const fixtureA = fixture(),
    first = fixtureA.start();
  await first.control({ op: "enable", options: loops });
  const { invitation, device } = await enroll(first);
  const record = JSON.parse(fs.readFileSync(path.join(fixtureA.root, "data", "lan", "identity.json"), "utf8"));
  expect(Object.keys(record).sort()).toEqual(["ca", "hostId", "profileId", "version"]);
  const signer = new X509Certificate(record.ca);
  expect(signer.checkPrivateKey(createPrivateKey(fixtureA.store.key!))).toBe(true);
  expect(lanAuthorityPin(signer)).toEqual(invitation.fingerprint);
  expect(signer.raw.toString("base64url")).toEqual(invitation.cert);
  const client = new LanConnection(device, () => {});
  const token = await client.bearer();
  const before = await lookup(device, token);
  expect(before.identity).toMatchObject({ hostId: device.hostId, profileId: device.profileId });
  const key = fixtureA.store.key;
  await first.close();
  const second = fixtureA.start();
  await second.restore();
  const after = await lookup(device, token);
  expect(after.identity).toEqual(before.identity);
  expect(after.leaf).not.toBe(before.leaf);
  expect(fixtureA.store.key === key).toBe(true);
  const another = fixture().start();
  const other = await another.control({ op: "enable", options: loops });
  if (!("origin" in other)) throw Error();
  const original = { ...device };
  await expect(client.relocate(other.origin)).rejects.toThrow();
  await expect(client.relocate("http://127.0.0.1")).rejects.toThrow();
  await expect(client.relocate("https://198.51.100.1")).rejects.toThrow();
  expect(device).toEqual(original);
  expect(() => trustedTls({ ...device, hostId: randomUUID() })).toThrow();
  expect(() => trustedTls({ ...device, profileId: "different" })).toThrow();
  expect(() => trustedTls({ ...device, fingerprint: "bad" })).toThrow();
  await second.control({ op: "disable" });
  const moved = await second.control({
    op: "enable",
    options: { host: process.platform === "darwin" ? loops.host : "127.0.0.2", port: 0 },
  });
  if (!("origin" in moved)) throw Error();
  await client.relocate(moved.origin);
  expect(device.origin).toBe(moved.origin);
  expect(device.id).toBe(original.id);
  expect(device.refresh).not.toEqual(original.refresh);
  const third = await lookup(device, await client.bearer());
  expect(third.identity).toEqual(before.identity);
  expect(third.leaf).not.toEqual(after.leaf);
  await second.control({ op: "revoke", id: device.id });
  await expect(client.relocate(moved.origin)).rejects.toThrow();
}, 20000);

test("invalid authority metadata cannot trigger silent CA replacement", async () => {
  const { root, store, start } = fixture();
  const dir = path.join(root, "data", "lan");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "identity.json");
  const invalid = JSON.stringify({ host: loops.host, cert: "", ca: "", private: "" });
  fs.writeFileSync(file, invalid);
  await expect(start().control({ op: "enable", options: loops })).rejects.toThrow();
  expect(store.key).toBeNull();
  expect(fs.readFileSync(file, "utf8")).toBe(invalid);
});

test("unavailable, absent or mismatched signing keys cannot silently replace the Profile authority", async () => {
  const { start, root, host, store, keys } = fixture();
  const service = start();
  const enable = { op: "enable", options: loops };
  await service.control(enable);
  await service.close();
  const file = path.join(root, "data", "lan", "identity.json");
  const metadata = fs.readFileSync(file, "utf8");
  const { hostId } = JSON.parse(metadata);
  await expect(new LanCertificates(root, "different", keys).issue(hostId, loops)).rejects.toThrow(/Profile/);
  const backup = store.key;
  store.key = null;
  await expect(service.restore()).rejects.toThrow(/私钥/);
  expect(store.key).toBeNull();
  const other = fixture();
  await other.start().control(enable);
  store.key = other.store.key;
  await expect(service.restore()).rejects.toThrow(/不匹配/);
  expect(fs.readFileSync(file, "utf8")).toBe(metadata);
  store.key = backup;
  await service.restore();
  expect(await service.control({ op: "status" })).toMatchObject({ enabled: true });
  const failing = fixture();
  const locked = new LanService(failing.root, host, false, {
    keys: () => {
      throw Error("locked");
    },
  });
  await expect(locked.control(enable)).rejects.toThrow(/凭据库/);
  expect(fs.existsSync(path.join(failing.root, "data", "lan", "identity.json"))).toBe(false);
});

test("an expiring server certificate is renewed in place while the paired client's trust stays valid", async () => {
  const { start } = fixture();
  const issue = LanCertificates.prototype.issue;
  const spy = vi.spyOn(LanCertificates.prototype, "issue").mockImplementationOnce(function (
    this: LanCertificates,
    id,
    options,
  ) {
    return issue.call(this, id, options, Date.now() - 24 * 86400000);
  });
  const service = start();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await service.control({ op: "enable", options: loops });
  const { device } = await enroll(service);
  const client = new LanConnection(device, () => {});
  const token = await client.bearer();
  const before = await lookup(device, token);
  await vi.advanceTimersByTimeAsync(3600000);
  await vi.waitFor(async () => expect((await lookup(device, token)).leaf).not.toBe(before.leaf), { timeout: 3000 });
  expect(spy).toHaveBeenCalledTimes(2);
  await service.close();
  await vi.advanceTimersByTimeAsync(3600000);
  expect(spy).toHaveBeenCalledTimes(2);
}, 10000);

test("recovers the same CA when the first credential-store write succeeds but its confirmation is interrupted", async () => {
  const { root, host, store, start } = fixture();
  const issuer = new LanService(root, host, false, {
    keys: () => ({
      getPassword: () => {
        if (store.key) throw Error("temporarily locked");
        return null;
      },
      setPassword: (value) => {
        store.key = value;
      },
    }),
  });
  const enable = { op: "enable", options: loops };
  await expect(issuer.control(enable)).rejects.toThrow(/凭据库/);
  const saved = store.key;
  const dir = path.join(root, "data", "lan");
  const pending = path.join(dir, "pending-authority.json");
  const record = JSON.parse(fs.readFileSync(pending, "utf8"));
  expect(Object.keys(record).sort()).toEqual(["ca", "hostId", "profileId", "version"]);
  expect(fs.existsSync(path.join(dir, "identity.json"))).toBe(false);
  const recovered = await start().control(enable);
  expect(recovered).toMatchObject({ fingerprint: lanAuthorityPin(new X509Certificate(record.ca)) });
  expect(store.key === saved).toBe(true);
  expect(fs.existsSync(pending)).toBe(false);
});
