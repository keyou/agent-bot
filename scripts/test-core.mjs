import assert from "node:assert/strict";
import { startVitest } from "vitest/node";

// Reuse the full suite's fixtures. Do not load unrelated suites on hosted runners.
const cases = [
  ["config/loadConfig", "creates and loads the default config from the user data directory"],
  ["integration/codex-flow", "sends one progress card and one final answer per turn, then resumes without history replay"],
  ["state/StateStore", "legacy submission records migrate conservatively and new stop boundaries survive reopen"],
  ["state/StateStore", "persists queued prompts in FIFO order and cancels individual entries"],
  ["codex/CodexRuntime", "sends text and local images as Codex app-server user input blocks"],
  ["codex/CodexRuntime", "switches a prepared session directly to the target without first resuming the dead Provider"],
  ["scheduling/Scheduling", "atomically enqueues one occurrence and creates its attempt only when consumed"],
  ["supervision/SafeRestartScheduler", "waits for all tasks and final deliveries plus a quiet inbound window"],
  ["local-files/WorkspaceSessions", "signed file authority does not expose task metadata or allow mutations"],
  ["terminal/TerminalPty.process", "real PTY preserves state, emits ANSI, resizes, interrupts and exits"],
];

const names = cases.map(([, name]) => name);
assert.equal(new Set(names).size, 10, "Select ten distinct core tests");
const files = new Set(cases.map(([file]) => "tests/" + file + ".test.ts"));
const patterns = names.map(name => name.replace(/[.*+?^$()|[\]{}\\]/g, "\\$&"));
const vitest = await startVitest("test", [...files], {
  watch: false,
  maxWorkers: 1,
  testNamePattern: new RegExp("(?:" + patterns.join("|") + ")$"),
});

try {
  const passed = vitest.state.getTestModules().flatMap(module =>
    Array.from(module.children.allTests("passed"), test => test.name),
  );
  assert.deepEqual(passed.sort(), names.sort(), "All ten core tests must run and pass");
} finally {
  await vitest.close();
}
