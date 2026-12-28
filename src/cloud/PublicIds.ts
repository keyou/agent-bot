import { randomInt, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { DeviceRecord } from "./CloudStore.js";

type Kind = "user" | "device" | "profile";
const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

// Always called in the transaction creating the identity. Retain mappings after revocation.
export function assignPublicId(db: Database.Database, kind: Kind, key: string, draw: (max: number) => number = randomInt): string {
  const existing = db.prepare("SELECT public_id FROM cloud_public_ids WHERE kind=? AND original_id=?").pluck().get(kind, key);
  if (typeof existing === "string") return existing;
  const insert = db.prepare("INSERT INTO cloud_public_ids(kind, original_id, public_id) VALUES (?, ?, ?) ON CONFLICT(public_id) DO NOTHING");
  for (let attempt = 0; attempt < 128; attempt++) {
    const code = kind === "profile"
      ? Array.from({ length: 8 }, () => alphabet[draw(62)]).join("")
      : (kind === "user" ? "U" : "D") + String(draw(100_000_000)).padStart(8, "0");
    if (insert.run(kind, key, code).changes) return code;
  }
  throw new Error("Could not allocate a unique " + kind + " ID.");
}

export function migratePublicIds(db: Database.Database): void {
  db.exec(`CREATE TABLE cloud_public_ids (
    kind TEXT NOT NULL, original_id TEXT NOT NULL, public_id TEXT NOT NULL UNIQUE COLLATE BINARY,
    PRIMARY KEY(kind, original_id),
    CHECK (
      (kind='profile' AND length(public_id)=8 AND public_id NOT GLOB '*[^0-9A-Za-z]*') OR
      (length(public_id)=9 AND substr(public_id,2) NOT GLOB '*[^0-9]*' AND
       ((kind='user' AND substr(public_id,1,1)='U') OR (kind='device' AND substr(public_id,1,1)='D')))
    )
  )`);
  for (const row of db.prepare("SELECT id FROM cloud_accounts").all() as { id: string }[]) {
    assignPublicId(db, "user", row.id);
  }
  for (const row of db.prepare("SELECT id, profile_id FROM cloud_devices").all() as { id: string; profile_id: string }[]) {
    assignPublicId(db, "device", row.id);
    assignPublicId(db, "profile", row.profile_id);
  }
  db.exec(`CREATE VIEW cloud_device_directory AS
    SELECT d.*, u.public_id AS user_number, n.public_id AS device_number, p.public_id AS profile_number
    FROM cloud_devices d
    JOIN cloud_public_ids u ON u.kind='user' AND u.original_id=d.account_id
    JOIN cloud_public_ids n ON n.kind='device' AND n.original_id=d.id
    JOIN cloud_public_ids p ON p.kind='profile' AND p.original_id=d.profile_id`);
}

export const deviceColumns = `id, device_number AS deviceNumber, account_id AS accountId, user_number AS userNumber,
  profile_id AS profileId, profile_number AS profileNumber, name, public_key AS publicKey, thumbprint, revoked_at AS revokedAt`;

export function registerDevice(db: Database.Database, input: Pick<DeviceRecord, "accountId" | "profileId" | "name" | "publicKey" | "thumbprint">, now: number): DeviceRecord {
  const id = randomUUID();
  db.prepare(`INSERT INTO cloud_devices (id, account_id, profile_id, name, public_key, thumbprint, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, input.accountId, input.profileId, input.name, input.publicKey, input.thumbprint, now);
  const deviceNumber = assignPublicId(db, "device", id);
  const profileNumber = assignPublicId(db, "profile", input.profileId);
  const userNumber = assignPublicId(db, "user", input.accountId);
  return { ...input, id, deviceNumber, userNumber, profileNumber, revokedAt: null };
}
