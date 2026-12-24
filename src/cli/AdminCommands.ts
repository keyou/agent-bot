import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import { loadAdminConfiguration } from "../admin/AdminConfiguration.js";
import { AdminServer } from "../admin/AdminServer.js";
import { AdminStore } from "../admin/AdminStore.js";
import { emailSchema } from "../cloud/EmailIdentity.js";

export async function adminCommand(args: string[]): Promise<void> {
  const [command, ...rest] = args;
  const { values } = parseArgs({ args: rest, strict: true, options: { settings: { type: "string" }, email: { type: "string" }, output: { type: "string" } } });
  if (!values.settings || !["serve", "bootstrap"].includes(command ?? "")) throw new Error("Usage: agentbot-server admin serve|bootstrap --settings <admin.yaml> [--email email --output protected-file]");
  const config = loadAdminConfiguration(values.settings);
  if (command === "bootstrap") {
    const email = emailSchema.parse(values.email);
    if (!values.output) throw new Error("--output is required; bootstrap secrets are never written to the console.");
    const filename = path.resolve(values.output), directory = path.dirname(filename);
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    // Create an empty private file before creating the account, so a path error cannot lose bootstrap credentials.
    const fd = fs.openSync(filename, "wx", 0o600);
    try {
      if (process.platform === "win32") {
        const result = spawnSync("icacls.exe", [filename, "/inheritance:r", "/grant:r", (process.env.USERDOMAIN ? process.env.USERDOMAIN + "\\" : "") + os.userInfo().username + ":F", "*S-1-5-18:F", "*S-1-5-32-544:F"], { windowsHide: true, stdio: "ignore" });
        if (result.status !== 0) throw new Error("Cannot protect the administrator bootstrap file.");
      }
      const store = new AdminStore(config.sqlitePath, Buffer.from(fs.readFileSync(config.encryptionKey, "utf8").trim(), "base64url"));
      try { fs.writeFileSync(fd, JSON.stringify({ origin: config.origin, ...await store.bootstrap(email) }, null, 2) + "\n"); fs.fsyncSync(fd); }
      finally { store.close(); }
    } finally { fs.closeSync(fd); }
    process.stdout.write(JSON.stringify({ bootstrapped: true, credentialsFile: filename }) + "\n"); return;
  }
  const server = new AdminServer(config); let closing = false;
  const close = () => {
    if (closing) return; closing = true;
    void server.close().catch(() => { process.exitCode = 1; }).finally(() => { process.removeListener("SIGINT", close); process.removeListener("SIGTERM", close); });
  };
  process.on("SIGINT", close); process.on("SIGTERM", close);
  try { await server.start(); process.stdout.write(JSON.stringify({ status: "ready", service: "admin", origin: config.origin }) + "\n"); }
  catch (error) { close(); throw error; }
}
