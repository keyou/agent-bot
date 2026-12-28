import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { CloudStore } from "../../src/cloud/CloudStore.js";
import Database from "better-sqlite3";
import { assignPublicId, migratePublicIds } from "../../src/cloud/PublicIds.js";

test("short IDs retain leading zeros, retry collisions, and treat Base62 as case sensitive", () => {
  const db = new Database(":memory:");
  try {
    db.exec("CREATE TABLE cloud_accounts(id TEXT); CREATE TABLE cloud_devices(id TEXT, profile_id TEXT, account_id TEXT)");
    migratePublicIds(db);
    for (const [kind, prefix] of [["user", "U"], ["device", "D"]] as const) {
      expect(assignPublicId(db, kind, "one", () => 0)).toBe(prefix + "00000000");
      let next = 0;
      expect(assignPublicId(db, kind, "two", () => next++)).toBe(prefix + "00000001");
      expect(assignPublicId(db, kind, "two", () => 9)).toBe(prefix + "00000001");
    }
    expect(assignPublicId(db, "profile", "one", () => 10)).toBe("AAAAAAAA");
    let digits = 0;
    expect(assignPublicId(db, "profile", "two", () => digits++ < 8 ? 10 : 36)).toBe("aaaaaaaa");
    expect(assignPublicId(db, "profile", "three", () => 0)).toBe("00000000");
    expect(db.prepare("SELECT DISTINCT typeof(public_id) FROM cloud_public_ids").pluck().all()).toEqual(["text"]);
  } finally { db.close(); }
});

test("device numbers distinguish same-name registrations, including revoked devices, and support admin lookup", () => {
  const store = new CloudStore(":memory:");
  try {
    const owner = store.account("test", "one", "Owner").id;
    const profileId = "profile:" + randomUUID();
    const register = (thumbprint: string) => {
      const pair = store.createPairing({ publicKey: "{}", name: "PC", thumbprint, profileId });
      store.approvePairing(pair.userCode, owner, thumbprint);
      return store.consumePairing(pair.deviceCode)!;
    };
    const first = register("one");
    store.revokeDevice(first.id, owner);
    const second = register("two");
    expect(first.deviceNumber).toMatch(/^D\d{8}$/u);
    expect(first.userNumber).toMatch(/^U\d{8}$/u);
    expect(first.profileNumber).toMatch(/^[0-9A-Za-z]{8}$/u);
    expect(second.profileNumber).toBe(first.profileNumber);
    expect(second.userNumber).toBe(first.userNumber);
    expect(second.deviceNumber).not.toBe(first.deviceNumber);
    expect(store.device(first.id)?.deviceNumber).toBe(first.deviceNumber);
    for (const search of [second.id, second.deviceNumber]) {
      expect(store.accounts.list("devices", 0, search).items).toMatchObject([{ id: second.id, deviceNumber: second.deviceNumber }]);
    }
    for (const search of [owner, first.userNumber, profileId, first.profileNumber]) {
      expect(store.accounts.list("devices", 0, search).total).toBe(2);
    }
    expect(store.accounts.list("users", 0, first.userNumber).items).toMatchObject([{ id: owner, userNumber: first.userNumber }]);
  } finally { store.close(); }
});
