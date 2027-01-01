import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { local } from "../dist/targets.js";

const run = promisify(execFile);
const root = path.resolve(process.argv[2] || path.join(import.meta.dirname, "../bundle"));
const cli = path.join(root, process.platform === "win32" ? "" : "lib", "node_modules/@keyou007/agent-bot/dist/cli.js");
const exe = path.join(root, process.platform === "win32" ? "node.exe" : "node");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "AgentBot 桌面服务 "));
const proof = path.join(home, "data", "desktop.json");
const env = {
  ...process.env,
  AGENT_BOT_HOME: home,
  AGENT_BOT_CONFIG: path.join(home, "config.yaml"),
  npm_config_prefix: root,
};
for (const key of ["FEISHU_APP_ID", "FEISHU_APP_SECRET", "FEISHU_USER_OPEN_ID", "NODE_OPTIONS", "ELECTRON_RUN_AS_NODE"])
  delete env[key];
const invoke = async (...args) => (await run(exe, args, { cwd: root, env, windowsHide: true, timeout: 90000 })).stdout;
const server = (action) => invoke(cli, "--profile", home, "server", action);
try {
  const setup = path.join(root, "setup.mjs");
  const agents = JSON.parse(await invoke(setup));
  assert.ok(agents.length, "Install a supported Agent for this optional host test");
  await invoke(setup, agents[0]);
  await server("start");
  const target = await local(home, true);
  const { origin, token } = await target.access();
  const endpoint = origin + target.prefix + "/workspace/session";
  const data = await (await fetch(endpoint, { headers: { authorization: "Bearer " + token, origin } })).json();
  assert.ok(data.csrf);
  const denied = await (
    await fetch(endpoint, { headers: { authorization: "Bearer " + token, cookie: "foreign=yes", origin } })
  ).json();
  assert.equal(denied.csrf, undefined);
  console.info("Managed Host started without Feishu, native grant works and mixed credentials rejected");
} finally {
  if (fs.existsSync(proof)) await server("stop");
  for (let i = 0; i < 100 && fs.existsSync(proof); i++) await delay(100);
  assert.equal(fs.existsSync(proof), false, "Host still running in " + home);
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 10 });
}
