import { _electron } from "playwright-core";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "AgentBot CLI Profile "));
const home = path.join(root, "已有任务");
const config = path.join(home, "config.yaml");
const cliFile = path.resolve(import.meta.dirname, "../../config.example.yaml");
const invalid = path.join(root, "其他目录");
const env = { ...process.env, AGENTBOT_DESKTOP_TEST: "1", AGENT_BOT_HOME: home };
for (const key of [
  "AGENT_BOT_CONFIG",
  "ELECTRON_RUN_AS_NODE",
  "FEISHU_APP_ID",
  "FEISHU_APP_SECRET",
  "FEISHU_USER_OPEN_ID",
])
  delete env[key];
let app;
try {
  fs.mkdirSync(home);
  fs.mkdirSync(invalid);
  fs.copyFileSync(cliFile, config);
  app = await _electron.launch({
    executablePath: createRequire(import.meta.url)("electron"),
    args: [
      "--user-data-dir=" + path.join(root, "client"),
      path.resolve(process.argv[2] || path.join(import.meta.dirname, "..")),
    ],
    env,
    timeout: 20000,
  });
  const page = await app.firstWindow({ timeout: 13000 });
  page.setDefaultTimeout(12000);
  await page.locator("#login").waitFor();
  assert.equal(await page.locator("#profile,#start,#local,#host").count(), 0);
  assert.equal(await page.evaluate(() => typeof window.agentbotDesktop.profile), "undefined");
  assert.deepEqual(fs.readdirSync(invalid), []);
  assert.equal(fs.existsSync(path.join(home, "data", "desktop.json")), false);
  const data = path.join(home, "data");
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(data, "desktop.json"), "broken", { mode: 0o600 });
  await page.locator("#skip").click();
  await page.locator("#retry").waitFor();
  assert.match(await page.locator("#description").innerText(), /授权文件/);
  await page.locator("#retry").click();
  await page.locator("#retry").waitFor();
  assert.equal(fs.readFileSync(path.join(data, "desktop.json"), "utf8"), "broken");
  assert.ok(fs.readFileSync(config).equals(fs.readFileSync(cliFile)));
  assert.equal(fs.existsSync(path.join(data, "agent-bot.sqlite")), false);
  console.info("Login guide and retry preserve the existing profile on discovery errors");
} finally {
  await app?.close().catch(() => {});
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 8 });
}
