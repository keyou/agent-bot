import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { lanKeyEntry } from "../dist/lan/LanCertificates.js";
import { LanService } from "../dist/lan/LanService.js";
import { LanConnection, pairComputer } from "../desktop/dist/LanClient.js";
import { RemoteRequestRegistry } from "../dist/connection/RemoteRequestRegistry.js";
import { publishDesktopAccess } from "../dist/cli/DesktopAccess.js";
import { LocalControlServer } from "../dist/cli/LocalControlServer.js";
import { controlEndpoint } from "../dist/cli/controlProtocol.js";
const temp = path.resolve(".tmp");
fs.mkdirSync(temp, { recursive: true });
const root = fs.mkdtempSync(path.join(temp, "cli-pair-"));
const env = { ...process.env, AGENT_BOT_HOME: root };
delete env.AGENT_BOT_CONFIG;
const endpoint = controlEndpoint(path.join(root, "data", "agent-bot.sqlite"));
const profileId = randomUUID();
const access = publishDesktopAccess(root, endpoint, profileId);
const service = new LanService(root, {
  target: new URL("http://127.0.0.1:1"),
  registry: new RemoteRequestRegistry(),
  basePath: "",
  profileId,
});
const server = new LocalControlServer(endpoint, async (req) => {
  if (req.action !== "lan" || !access.accepts(req.proof)) return { ok: false, message: "Denied" };
  return { ok: true, data: await service.control(req.command) };
});
const run = async (...args) =>
  (
    await promisify(execFile)(process.execPath, ["dist/cli.js", "lan", ...args], {
      env,
      windowsHide: true,
      timeout: 20000,
    })
  ).stdout;
try {
  await server.start();
  assert.equal(JSON.parse(await run("status")).enabled, false);
  assert.equal(JSON.parse(await run("enable", "--host", "127.0.0.1")).enabled, true);
  const image = path.join(root, "pair.png");
  const link = (await run("invite", "--output", image)).trim().split("\n")[0].trim();
  assert.ok(link.startsWith("agentbot-pair:"));
  assert.ok(fs.readFileSync(image).length > 1000);
  let approval;
  const device = await pairComputer(
    link,
    "CLI integration",
    (id) => {
      approval = run("approve", id);
    },
    AbortSignal.timeout(12000),
  );
  await approval;
  assert.equal(device.profileId, profileId);
  const identity = JSON.parse(fs.readFileSync(path.join(root, "data", "lan", "identity.json"), "utf8"));
  assert.deepEqual(Object.keys(identity).sort(), ["ca", "hostId", "profileId", "version"]);
  await service.close();
  await service.restore();
  const restored = JSON.parse(await run("status"));
  assert.equal(restored.fingerprint, device.fingerprint);
  const session = new LanConnection(device, () => {});
  assert.ok(await session.bearer());
  assert.equal(JSON.parse(await run("status")).devices.length, 1);
  assert.equal(JSON.parse(await run("revoke", device.id)).devices.length, 0);
  assert.equal(JSON.parse(await run("disable")).enabled, false);
  console.info("CLI control, QR, grant, OS keyring restore, pinned refresh, revoke, disable passed");
} finally {
  await service.close();
  await server.close();
  const hostPath = path.join(root, "data", "lan", "host.json");
  if (fs.existsSync(hostPath)) {
    const { hostId } = JSON.parse(fs.readFileSync(hostPath, "utf8"));
    lanKeyEntry(root, hostId, profileId).deleteCredential();
  }
  access.dispose();
  fs.rmSync(root, { recursive: true, force: true });
}
