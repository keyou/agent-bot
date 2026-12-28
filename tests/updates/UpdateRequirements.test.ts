import fs from "node:fs";
import { expect, test, vi } from "vitest";
import { MINIMUM_CODEX_VERSION } from "../../src/codex/CodexVersion.js";
import { agentConfigSchema } from "../../src/config/schema.js";
import { checkUpdateRequirements, releaseRequirements } from "../../src/updates/UpdateRequirements.js";

const codex = agentConfigSchema.parse({ kind: "codex", title: "Local", command: "codex" });
const profile = { agents: { local: codex }, feishu: {} };
const required = { node: ">=22", codex: ">=0.162.1" };

test("publish the actual runtime floor, and reject unverified target metadata", () => {
  const manifest = JSON.parse(fs.readFileSync("package.json", "utf8"));
  expect(releaseRequirements(manifest, manifest.version).codex).toBe(">=" + MINIMUM_CODEX_VERSION);
  expect(() => releaseRequirements(manifest, "1.2.3")).toThrow();
  expect(() => releaseRequirements({ ...manifest, agentbot: { requirements: { codex: "latest" } } }, manifest.version)).toThrow();
});

test("does not run any probes when Node is incompatible or no configured Agent requires one", async () => {
  const run = vi.fn();
  await expect(checkUpdateRequirements(required, profile, run, "21.0.0")).rejects.toThrow(/Node/);
  await checkUpdateRequirements({ node: ">=22", traex: ">=1.0.0" }, profile, run);
  await checkUpdateRequirements(required, { agents: { codex: { ...codex, kind: "acp" } }, feishu: {} }, run);
  expect(run).not.toHaveBeenCalled();
});

test("checks configured aliases in parallel, preserving the script, environment and bot identity", async () => {
  const run = vi.fn().mockResolvedValue({ status: 0, stdout: "1.0.0", stderr: "" });
  const traex = { ...codex, command: "node", args: ["D:/bin/traex.js", "app-server"], env: { TEST: "yes" } };
  const result = checkUpdateRequirements({ ...required, traex: ">=1.0.0" }, {
    agents: { local: codex, second: traex }, feishu: { appId: "bot", appSecret: "test" },
  }, run);
  expect(run).toHaveBeenCalledTimes(2);
  expect(run).toHaveBeenCalledWith(expect.objectContaining({
    command: "node", args: ["D:/bin/traex.js", "--version"], timeoutMs: 60_000, env: expect.objectContaining({ TEST: "yes" }),
  }));
  await expect(result).resolves.toBe("bot");
});

test.each([
  [{ status: 0, stdout: "codex-cli 0.162.1-alpha.1", stderr: "" }, /0\.162\.1-alpha/],
  [{ status: null, error: "Timed out", stdout: "", stderr: "" }, /60/],
  [{ status: null, error: "ENOENT", stdout: "", stderr: "" }, /not found|未找到/],
  [{ status: 0, stdout: "", stderr: "" }, /failed|无法获取/],
])("blocks before staging for invalid version result %j", async (result, message) => {
  await expect(checkUpdateRequirements(required, profile, async () => result)).rejects.toThrow(message);
});
