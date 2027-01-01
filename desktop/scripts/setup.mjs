import { pathToFileURL } from "node:url";
import path from "node:path";
const base = path.join(
  import.meta.dirname,
  process.platform === "win32" ? "" : "lib",
  "node_modules",
  "@keyou007",
  "agent-bot",
  "dist",
  "cli",
);
const load = (file) => import(pathToFileURL(path.join(base, file + ".js")));
const { inspectSupportedAgents, antigravityAgent } = await load("AgentPrerequisites");
const available = (await inspectSupportedAgents()).filter((agent) => agent.state === "ready").map((agent) => agent.id);
const selected = process.argv.slice(2);
if (!selected.length) process.stdout.write(JSON.stringify(available));
else {
  if (!selected.every((name) => available.includes(name))) throw Error("Selected Agent unavailable");
  const { initializeAgentBot, writeConfiguredAgentSelection, acquireInitializationLock } = await load("Initializer");
  const lock = acquireInitializationLock(process.env.AGENT_BOT_HOME);
  try {
    const result = initializeAgentBot({});
    if (result.config.status !== "created") throw Error("Profile already exists");
    writeConfiguredAgentSelection(result.config.path, selected, selected[0], { antigravity: antigravityAgent });
  } finally {
    lock.release();
  }
}
