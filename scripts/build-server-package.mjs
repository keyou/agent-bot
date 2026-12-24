import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const stage = path.join(root, ".tmp", "server-package");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const npm = process.env.npm_execpath;
if (!npm) throw new Error("Run via npm run build:server.");

fs.rmSync(stage, { recursive: true, force: true });
execFileSync(process.execPath, ["node_modules/typescript/bin/tsc", "-p", "tsconfig.server.json"], { cwd: root, stdio: "inherit" });
// Existing compose files and deployment tools invoke node dist/cli.js inside the image.
fs.renameSync(path.join(stage, "dist/server-cli.js"), path.join(stage, "dist/cli.js"));
// Only the local terminal serves legacy standalone xterm assets.
const localTerminal = new Set(["xterm.js", "fit.js", "xterm.css"]);
fs.cpSync(path.join(root, "dist/web"), path.join(stage, "dist/web"), {
  recursive: true, filter: file => !localTerminal.has(path.basename(file)),
});
for (const file of ["LICENSE", "cloud.example.yaml", "admin.example.yaml", "npm-shrinkwrap.json"]) {
  fs.copyFileSync(path.join(root, file), path.join(stage, file));
}

const dependencies = {};
for (const name of ["better-sqlite3", "jose", "openid-client", "otpauth", "sharp", "ws", "yaml", "zod"]) {
  const version = pkg.dependencies[name] ?? pkg.devDependencies[name];
  if (!version) throw new Error("Missing server dependency: " + name);
  dependencies[name] = version;
}
fs.writeFileSync(path.join(stage, "package.json"), JSON.stringify({
  name: "@keyou007/agent-bot-server",
  version: pkg.version,
  description: "Agent Bot cloud, relay and administration services.",
  type: pkg.type,
  license: pkg.license,
  repository: pkg.repository,
  engines: pkg.engines,
  bin: { "agentbot-server": "dist/cli.js" },
  dependencies,
}, null, 2) + "\n");

// Prune the shared lock to the server's dependency graph without registry resolution.
execFileSync(process.execPath, [npm, "install", "--package-lock-only", "--ignore-scripts", "--offline", "--no-audit", "--no-fund"],
  { cwd: stage, stdio: "inherit" });
