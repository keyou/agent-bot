import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { lock } from "proper-lockfile";
import { z } from "zod";
import { desktopSecret, desktopTokens } from "../protocol/DesktopContract.js";

type Entry = Pick<import("@napi-rs/keyring").Entry, "getPassword" | "setPassword" | "deleteCredential">;
export function profileKey(home: string, origin: string) {
  const directory = fs.realpathSync(home);
  return createHash("sha256")
    .update(JSON.stringify([process.platform === "win32" ? directory.toLowerCase() : directory, origin]))
    .digest("hex");
}

const snapshotSchema = z.object({ family: desktopSecret, credentials: desktopTokens }).strict();
export type SessionSnapshot = z.infer<typeof snapshotSchema>;
export type Vault = ReturnType<typeof profileVault>;
// Only the OS credential provider holds the session. No plaintext fallback.
export function profileVault(home: string, origin: string, provider?: (key: string) => Entry) {
  const base = path.join(home, "data");
  const identifier = () => profileKey(home, origin);
  let memory: SessionSnapshot | undefined,
    unavailable = false;
  let entry: Entry | undefined;
  const storage = () => {
    if (entry) return entry;
    const key = identifier();
    if (provider) return (entry = provider(key));
    const { Entry } = createRequire(import.meta.url)("@napi-rs/keyring") as typeof import("@napi-rs/keyring");
    return (entry = new Entry("AgentBot Workspace", key));
  };
  const fallback = () => {
    unavailable = true;
    process.emitWarning("无法使用系统凭据库，本次登录仅在当前进程有效。");
  };
  return {
    read(): SessionSnapshot | undefined {
      if (unavailable) return memory;
      if (!fs.existsSync(home)) return;
      let raw;
      try {
        raw = storage().getPassword();
      } catch {
        fallback();
        return;
      }
      if (!raw) return;
      try {
        return snapshotSchema.parse(JSON.parse(raw));
      } catch {
        return;
      }
    },
    write(state?: SessionSnapshot) {
      if (!unavailable)
        try {
          if (state) storage().setPassword(JSON.stringify(state));
          else storage().deleteCredential();
          return;
        } catch {
          fallback();
        }
      memory = state;
    },
    async exclusive<T>(work: () => Promise<T>) {
      fs.mkdirSync(base, { recursive: true, mode: 0o700 });
      const release = await lock(path.join(base, "profile-session-" + identifier()), {
        realpath: false,
        stale: 30000,
        retries: { retries: 85, minTimeout: 100, maxTimeout: 400, randomize: true },
      });
      try {
        return await work();
      } finally {
        await release();
      }
    },
  };
}
