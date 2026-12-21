import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { secretEnvironment } from "../../src/config/secretEnvironment.js";

afterEach(() => vi.unstubAllEnvs());

test("loads a mounted secret without losing intentional spaces and rejects ambiguous settings", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-secret-"));
  const file = path.join(directory, "secret");
  try {
    vi.stubEnv("AGENTBOT_TEST_SECRET", ""); vi.stubEnv("AGENTBOT_TEST_SECRET_FILE", file);
    fs.writeFileSync(file, " secret with spaces \n");
    expect(secretEnvironment("AGENTBOT_TEST_SECRET", "fallback")).toBe(" secret with spaces ");
    vi.stubEnv("AGENTBOT_TEST_SECRET", "environment-secret");
    expect(() => secretEnvironment("AGENTBOT_TEST_SECRET")).toThrow("not both");
    vi.stubEnv("AGENTBOT_TEST_SECRET", "");
    fs.writeFileSync(file, "x".repeat(16_385));
    expect(() => secretEnvironment("AGENTBOT_TEST_SECRET")).toThrow("16 KiB");
    fs.writeFileSync(file, "\n");
    expect(() => secretEnvironment("AGENTBOT_TEST_SECRET")).toThrow("empty secret");
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
