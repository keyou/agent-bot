#!/usr/bin/env node
import path from "node:path";
import { parseArgs } from "node:util";
import { adminCommand } from "./cli/AdminCommands.js";
import { readPackageVersion } from "./cli/packageVersion.js";
import { CloudServer } from "./cloud/CloudServer.js";
import { loadCloudConfiguration } from "./cloud/CloudConfiguration.js";
import { migrateLegacyLocalAccount } from "./cloud/LegacyLocalAccount.js";
import { agentBotHome } from "./config/paths.js";

const [command, ...args] = process.argv.slice(2);
try {
  if (command === "cloud") await cloudCommand(args);
  else if (command === "admin") await adminCommand(args);
  else if (command === "--version" || command === "-v") process.stdout.write(readPackageVersion() + "\n");
  else if (!command || ["help", "--help", "-h"].includes(command)) {
    process.stdout.write(`Agent Bot Server ${readPackageVersion()}

  agentbot-server cloud serve --settings <cloud.yaml>
  agentbot-server cloud migrate-local-account --settings <cloud.yaml> --credentials <legacy-login.json> --output <private-file>
  agentbot-server admin serve --settings <admin.yaml>
  agentbot-server admin bootstrap --settings <admin.yaml> --email <email> --output <private-file>
`);
  } else throw new Error("Unknown command. Run agentbot-server --help for usage.");
} catch (error) {
  process.stderr.write((error instanceof Error ? error.message : String(error)) + "\n");
  process.exitCode = 1;
}

export async function cloudCommand(args: string[]): Promise<void> {
  const [command, ...rest] = args;
  if (command === "migrate-local-account") {
    const { values } = parseArgs({ args: rest, strict: true, options: { settings: { type: "string" }, credentials: { type: "string" }, output: { type: "string" } } });
    if (!values.settings || !values.credentials || !values.output) throw new Error("Usage: agentbot-server cloud migrate-local-account --settings <cloud.yaml> --credentials <legacy-login.json> --output <recovery.json>");
    const config = loadCloudConfiguration(values.settings);
    const result = await migrateLegacyLocalAccount(config.sqlitePath, values.credentials, values.output);
    process.stdout.write(JSON.stringify(result) + "\n"); return;
  }
  if (command !== "serve") throw new Error("Usage: agentbot-server cloud serve --settings <cloud.yaml>");
  const { values } = parseArgs({ args: rest, strict: true, options: { settings: { type: "string", default: path.join(agentBotHome(), "cloud.yaml") } } });
  const server = new CloudServer({ ...loadCloudConfiguration(values.settings!), onRestart: () => close(), onError: error => process.stderr.write((error instanceof Error ? error.message : "Cloud request failed") + "\n") });
  let closing = false;
  const close = () => {
    if (closing) return; closing = true;
    void server.close().catch(() => { process.exitCode = 1; }).finally(() => { process.removeListener("SIGINT", close); process.removeListener("SIGTERM", close); });
  };
  process.on("SIGINT", close); process.on("SIGTERM", close);
  try { process.stdout.write(JSON.stringify({ status: "ready", ...await server.start() }) + "\n"); }
  catch (error) { close(); throw error; }
}
