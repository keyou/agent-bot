import { randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// Discover the running Profile without parsing configuration, CLI output or HTML.
// Rotate the proof on every worker start. Never include it in health or logs.
export function publishDesktopAccess(home: string, endpoint: string, profileId: string, cloudOrigin?: string) {
  const folder = path.join(home, "data");
  fs.mkdirSync(folder, { recursive:true, mode:0o700 });
  const file = path.join(folder, "desktop.json"), temporary = file + "." + process.pid;
  const proof = randomBytes(32).toString("base64url");
  const data = JSON.stringify({ version:1, pid:process.pid, endpoint, profileId, proof, cloudOrigin });
  fs.writeFileSync(temporary, data, { mode:0o600, flag:"wx" });
  fs.renameSync(temporary, file);
  return {
    accepts: (value:unknown) => typeof value === "string" && /^[\w-]{43}$/u.test(value)
      && timingSafeEqual(Buffer.from(proof), Buffer.from(value)),
    dispose() { if (fs.existsSync(file) && fs.readFileSync(file,"utf8") === data) fs.unlinkSync(file); },
  };
}
