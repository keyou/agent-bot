import path from "node:path";
import os from "node:os";
import { parseArgs } from "node:util";
import { CloudServer } from "../cloud/CloudServer.js";
import { loadCloudConfiguration } from "../cloud/CloudConfiguration.js";
import { agentBotHome } from "../config/paths.js";
import { loadConfig } from "../config/loadConfig.js";
import { cloudServerOrigin } from "../config/connection.js";
import { DeviceCredentialStore } from "../connection/DeviceCredentialStore.js";
import { enrollDevice } from "../connection/DeviceEnrollment.js";
import { revokeDeviceRegistration } from "../connection/DeviceLogout.js";
import { StateStore } from "../state/StateStore.js";
import { controlEndpoint } from "./controlProtocol.js";
import { isServerReachable, sendControlRequest } from "./LocalControlClient.js";
import { migrateLegacyLocalAccount } from "../cloud/LegacyLocalAccount.js";
import { changeDeviceServer, inspectDeviceRegistration } from "../connection/DeviceStatus.js";

export const deviceCredentialPath = (sqlitePath: string): string => path.join(path.dirname(sqlitePath), "device.json");
export async function cloudCommand(args: string[]): Promise<void> {
  const [command, ...rest] = args;
  if (command === "migrate-local-account") {
    const { values } = parseArgs({ args: rest, strict: true, options: { settings: { type: "string" }, credentials: { type: "string" }, output: { type: "string" } } });
    if (!values.settings || !values.credentials || !values.output) throw new Error("Usage: agentbot cloud migrate-local-account --settings <cloud.yaml> --credentials <legacy-login.json> --output <recovery.json>");
    const config = loadCloudConfiguration(values.settings);
    const result = await migrateLegacyLocalAccount(config.sqlitePath, values.credentials, values.output);
    process.stdout.write(JSON.stringify(result) + "\n"); return;
  }
  if (command !== "serve") throw new Error("Usage: agentbot cloud serve --settings <cloud.yaml>");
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
export async function deviceCommand(args: string[]): Promise<void> {
  const [command, ...rest] = args;
  const { values } = parseArgs({ args: rest, strict: true, options: { server: { type: "string" }, name: { type: "string", default: os.hostname() }, development: { type: "boolean", default: false } } });
  const config = loadConfig(), credentials = new DeviceCredentialStore(deviceCredentialPath(config.storage.sqlitePath));
  if (command === "status") {
    const status = await inspectDeviceRegistration(credentials, { development: values.development || config.connection?.development });
    process.stdout.write(JSON.stringify(status) + "\n");
    if (status.valid === null) process.exitCode = 2;
    return;
  }
  if (command === "pair" || command === "login") {
    const development = values.development || config.connection?.development;
    const origin = cloudServerOrigin(values.server?.trim() || config.connection?.server, development);
    const store = new StateStore(config.storage.sqlitePath);
    const profileId = store.identity.profile.id; store.close();
    const abort = new AbortController(), cancel = () => abort.abort(); process.once("SIGINT", cancel);
    try {
      const result = await enrollDevice({ origin, name: values.name!, profileId, credentials, development,
        signal: abort.signal, onVerification: value => { process.stdout.write("Open this authorization link in a browser on any computer or phone:\n" + value.url + "\nDevice: " + values.name + "\nKey fingerprint: " + value.thumbprint + "\nCheck the account and device. On this computer, use the local callback; on another device, choose remote authorization. Both work with this command. The link expires in 10 minutes.\n"); } });
      process.stdout.write("Signed in as " + result.accountName + " (" + result.accountId + ").\n");
      process.stdout.write(JSON.stringify({ paired: true, ...result }) + "\n");
      if (values.development) process.stdout.write("Loopback development requires connection.development: true in the local Profile configuration.\n");
    } finally { process.removeListener("SIGINT", cancel); }
  } else if (command === "set-server") {
    if (!values.server) throw new Error("Usage: agentbot device set-server --server https://workspace.example.com");
    await changeDeviceServer(credentials, values.server, { development: values.development || config.connection?.development });
    process.stdout.write("Verified the current registration and updated the server address.\n");
  } else if (command === "logout") {
    if (!await credentials.exists()) { process.stdout.write("This Profile is not signed in.\n"); return; }
    const { credential, key } = await credentials.load();
    await revokeDeviceRegistration(credential, key, values.development || config.connection?.development);
    await credentials.remove(credential);
    process.stdout.write("Device authorization revoked and local login credentials removed.\n");
  } else if (command === "unlink") {
    await credentials.clear();
    process.stdout.write("Local device key removed. Revoke the device in the cloud device list to invalidate its registration.\n");
  } else throw new Error("Usage: agentbot login [--server <HTTPS URL>] | logout | device status|set-server --server <HTTPS URL>|unlink");
  const endpoint = controlEndpoint(config.storage.sqlitePath);
  if (await isServerReachable(endpoint)) {
    const response = await sendControlRequest(endpoint, { action: "server_restart", mode: "safe", reason: "Device registration changed" });
    if (!response.ok) throw new Error("Could not schedule safe restart after changing device registration.");
    process.stdout.write("Safe restart scheduled to apply the device registration.\n");
  }
}
