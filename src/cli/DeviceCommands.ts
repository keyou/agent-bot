import path from "node:path";
import os from "node:os";
import { parseArgs } from "node:util";
import { loadConfig } from "../config/loadConfig.js";
import { Cloud } from '../connection/ProfileCloud.js';
import { profileVault } from '../connection/ProfileVault.js';
import { agentBotHome, defaultConfigPath, resolveUserPath } from "../config/paths.js";
import { SettingsStore } from "../config/SettingsStore.js";
import { deviceNameSchema } from "../protocol/DeviceStatusProtocol.js";
import { cloudServerOrigin } from "../config/connection.js";
import { DeviceCredentialStore } from "../connection/DeviceCredentialStore.js";
import { enrollDevice } from "../connection/DeviceEnrollment.js";
import { logoutDevice } from "../connection/DeviceLogout.js";
import { StateStore } from "../state/StateStore.js";
import { controlEndpoint } from "./controlProtocol.js";
import { sendControlRequest } from "./LocalControlClient.js";
import { changeDeviceServer, inspectDeviceRegistration } from "../connection/DeviceStatus.js";

export const deviceCredentialPath = (sqlitePath: string): string => path.join(path.dirname(sqlitePath), "device.json");

export async function deviceCommand(entry: "login" | "logout" | "device", args: string[]): Promise<void> {
  if (entry === "device" && args[0] !== "status" && args[0] !== "set-server") {
    throw new Error("Usage: agentbot device status | device set-server --server <HTTPS URL>. Use agentbot login to connect this device or agentbot logout to disconnect it.");
  }
  const command = entry === "device" ? args[0] : entry;
  const rest = entry === "device" ? args.slice(1) : args;
  const { values } = parseArgs({ args: rest, strict: true, options: { server: { type: "string" }, name: { type: "string" }, development: { type: "boolean", default: false } } });
  const config = loadConfig(), credentials = new DeviceCredentialStore(deviceCredentialPath(config.storage.sqlitePath));
  if (command === "status") {
    const status = await inspectDeviceRegistration(credentials, { server: config.connection?.server, development: values.development || config.connection?.development });
    if ("deviceId" in status) {
      const { deviceNumber, userNumber, profileNumber, ...info } = status;
      process.stdout.write(JSON.stringify({ ...info, name: config.workspace?.deviceName ?? info.name, deviceId: deviceNumber ?? null,
        accountId: userNumber ?? info.accountId, profileId: profileNumber ?? info.profileId }) + "\n");
    } else process.stdout.write(JSON.stringify(status) + "\n");
    if (status.valid === null) process.exitCode = 2;
    return;
  }
  if (command === "login") {
    const development = values.development || config.connection?.development;
    const origin = cloudServerOrigin(values.server?.trim() || config.connection?.server, development);
    const account = new Cloud(origin, profileVault(agentBotHome(),origin),()=>{});
    let authorization:Promise<void>|undefined;
    const name = deviceNameSchema.parse(values.name ?? os.hostname().slice(0, 100));
    const store = new StateStore(config.storage.sqlitePath);
    const profileId = store.identity.profile.id; store.close();
    const abort = new AbortController(), cancel = () => abort.abort(); process.once("SIGINT", cancel);
    try {
      const result = await enrollDevice({ origin, name, profileId, credentials, development,
        signal: abort.signal, onVerification: async value => {
          if (!account.signedIn) {
            await new Promise<void>(ready=>{
              authorization=account.login(async url=>{
                process.stdout.write("Sign in to this Profile and register this device on this computer:\n"+url+"\n");
                ready();
              },value.requestId).catch(()=>ready());
            });
          }
          process.stdout.write("For device registration only, open this alternative link on any computer or phone:\n" + value.url + "\nDevice: " + name + "\nKey fingerprint: " + value.thumbprint + "\nVerify the account and device before approving. Both links expire in 10 minutes.\n");
        }
      });
      account.cancelWaitingLogin();
      await authorization;
      if(account.signedIn){
        const identity=account.account??await account.status().catch(()=>undefined);
        if(identity && identity.accountId!==result.accountId)await account.logout();
      }
      if (values.name !== undefined) {
        const configPath = resolveUserPath(process.env.AGENT_BOT_CONFIG?.trim() || defaultConfigPath());
        try { new SettingsStore(configPath, config).saveWorkspace({ deviceName: name }); }
        catch { process.stderr.write("Signed in, but could not save workspace.deviceName. Check config.yaml and its write permissions.\n"); }
      }
      const { deviceNumber, userNumber, profileNumber, ...info } = result, accountId = userNumber ?? result.accountId;
      process.stdout.write("Signed in as " + result.accountName + " (" + accountId + "). This device is linked to your account.\n");
      process.stdout.write(JSON.stringify({ paired: true, ...info, deviceId: deviceNumber ?? null, accountId, profileId: profileNumber }) + "\n");
      if (result.warning) process.stderr.write(result.warning + "\n");
      if (values.development) process.stdout.write("Loopback development requires connection.development: true in the local Profile configuration.\n");
    } finally { account.cancelLogin(); await authorization; process.removeListener("SIGINT", cancel); }
  } else if (command === "set-server") {
    if (!values.server) throw new Error("Usage: agentbot device set-server --server https://workspace.example.com");
    await changeDeviceServer(credentials, values.server, { development: values.development || config.connection?.development });
    process.stdout.write("Verified the current registration and updated the server address.\n");
  } else if (command === "logout") {
    const existing=await credentials.exists();
    const server=existing?(await credentials.loadForAccountCommand()).credential.origin:config.connection?.server;
    const origin=cloudServerOrigin(server,values.development||config.connection?.development);
    const account=new Cloud(origin,profileVault(agentBotHome(),origin),()=>{});
    if (!existing && !account.signedIn) { process.stdout.write("This Profile is not signed in.\n"); return; }
    if(existing)await logoutDevice(credentials, values.development || config.connection?.development);
    if(account.signedIn) await account.logout();
    process.stdout.write("Signed out. This device is no longer linked to the account.\n");
  }
  // The host reads its own Profile's credential. Only notify it after the change is durable.
  const response = await sendControlRequest(controlEndpoint(config.storage.sqlitePath), { action: "device_reload" }, 20_000)
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ECONNREFUSED") return undefined;
      throw new Error("Device registration changed, but the running host could not confirm the change. " + error.message);
    });
  if (!response) {
    if (command !== "logout") process.stdout.write("Run agentbot server start to connect this device.\n");
    return;
  }
  if (!response.ok) throw new Error(response.message ?? "The running host could not apply the device registration.");
  if (response.message) process.stdout.write(response.message + "\n");
}
