import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";

export interface ProfileIdentity { id: string; createdAt: string }

/** The durable owner of local state. Channel identifiers are bindings, never primary identities. */
export class ProfileIdentityStore {
  readonly profile: ProfileIdentity;

  constructor(private readonly db: Database.Database) {
    db.prepare("INSERT OR IGNORE INTO local_profile (singleton, id, created_at) VALUES (1, ?, ?)")
      .run(`profile:${randomUUID()}`, new Date().toISOString());
    this.profile = db.prepare("SELECT id, created_at AS createdAt FROM local_profile WHERE singleton = 1").get() as ProfileIdentity;
  }

  bindFeishuOwner(subject: string | undefined): void {
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM profile_identity_bindings WHERE provider = 'feishu'").run();
      if (!subject) return;
      this.db.prepare("INSERT INTO profile_identity_bindings (provider, subject, profile_id) VALUES ('feishu', ?, ?)")
        .run(subject, this.profile.id);
      this.db.prepare("UPDATE scheduled_jobs SET value_json = json_set(value_json, '$.ownerId', ?) WHERE json_extract(value_json, '$.ownerId') = ?")
        .run(this.profile.id, subject);
    })();
  }

  isOwner(subject: string | undefined, provider = "feishu"): boolean {
    if (!subject) return false;
    if (subject === this.profile.id) return true;
    return !!this.db.prepare("SELECT 1 FROM profile_identity_bindings WHERE provider = ? AND subject = ? AND profile_id = ?")
      .get(provider, subject, this.profile.id);
  }
}
