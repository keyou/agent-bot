import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));
const packageJson = JSON.parse(
  fs.readFileSync(path.join(repositoryRoot, "package.json"), "utf8"),
);
const npmExecutable = process.env.npm_execpath;
const npmCommand = npmExecutable ? process.execPath : "npm";
const npmArguments = npmExecutable
  ? [npmExecutable, "pack", "--dry-run", "--json", "--ignore-scripts"]
  : ["pack", "--dry-run", "--json", "--ignore-scripts"];
const result = spawnSync(npmCommand, npmArguments, {
  cwd: repositoryRoot,
  encoding: "utf8",
  maxBuffer: 16 * 1024 * 1024,
  shell: !npmExecutable && process.platform === "win32",
});

if (result.error) {
  throw result.error;
}
if (result.status !== 0) {
  if (result.stdout) process.stderr.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  process.exit(result.status ?? 1);
}

const manifests = JSON.parse(result.stdout);
const manifest = manifests[0];
if (!manifest) {
  throw new Error("npm pack did not return a package manifest.");
}

const packagedFiles = new Set(manifest.files.map((entry) => entry.path));
const requiredFiles = [
  ".env.example",
  "assets/agent-bot-logo.png",
  "assets/kaka.svg",
  "assets/agent-bot.ico",
  "assets/feishu-logo.png",
  "assets/workspace.js",
  "assets/workspace-sessions.js",
  "assets/visualization-frame.html",
  "assets/workspace-drafts.js",
  "assets/workspace-image-preview.js",
  "assets/file-preview.js",
  "assets/file-preview.css",
  "assets/archive-preview.js",
  "assets/workspace-quota.js",
  "assets/workspace-status-bar.js",
  "assets/workspace-comparison.js",
  "assets/workspace-markdown-diff.js",
  "assets/workspace-search.js",
  "assets/pet/workspace-pet-rig.js",
  "assets/pet/workspace-pet-stage.js",
  "assets/pet/workspace-pet-behavior.js",
  "assets/pet/workspace-pet-wardrobe.js",
  "assets/pet/workspace-pet-shows.js",
  "assets/pet/workspace-pet-effects.js",
  "assets/pet/workspace-pet-letters.js",
  "assets/pet/workspace-pet-games.js",
  "assets/pet/workspace-pet-world.js",
  "assets/pet/workspace-pet-weather.js",
  "assets/pet/workspace-pet-garden.js",
  "assets/pet/workspace-pet-winter.js",
  "assets/pet/workspace-pet.js",
  "assets/pet/pet.css",
  "assets/pet/physics.js",
  "assets/pet/windowsill.js",
  "assets/pet/decorations.js",
  "assets/pet/routine.js",
  "assets/pet/piece.js",
  "assets/pet/blueprint.js",
  "assets/pet/program.js",
  "assets/pet/canvas.js",
  "assets/pet/canvas-frame.js",
  "assets/pet/canvas-worker.js",
  ...fs.readdirSync(path.join(repositoryRoot, "assets/pet/illustrations"))
    .filter(name => name.endsWith(".js"))
    .map(name => "assets/pet/illustrations/" + name),
  "docs/kaka/canvas/atelier.js",
  "docs/kaka/canvas/farm/prompt.md",
  "docs/kaka/canvas/trial/api.md",
  "docs/kaka/canvas/farm/animal.md",
  "docs/kaka/canvas/farm/plant.md",
  "docs/kaka/canvas/farm/object.md",
  "assets/pet/shelf.js",
  "assets/pet/landscape.js",
  "assets/pet/city.js",
  "assets/pet/habitat.js",
  "assets/pet/terrain.js",
  "assets/pet/workshop.js",
  "assets/pet/windowsill.css",
  "assets/pet/panel.js",
  "assets/pet/life.js",
  "assets/workspace.css",
  "assets/workspace-theme.css",
  "assets/roboto-mono-latin.woff2",
  "assets/roboto-mono-OFL.txt",
  "CHANGELOG.md",
  "LICENSE",
  "README.md",
  "README.zh.md",
  "SECURITY.md",
  "config.example.yaml",
  "cloud.example.yaml",
  "admin.example.yaml",
  "docs/account-administration.md",
  "dist/admin/AdminServer.js",
  "dist/web/admin.html",
  "dist/web/workspace-terminal.html",
  "dist/web/assets/admin.js",
  "dist/web/assets/admin.css",
  "docs/workspace-deployment.md",
  "dist/cloud/CloudServer.js",
  "dist/cloud/migrations.js",
  "dist/connection/DeviceClient.js",
  "dist/connection/RtcHost.js",
  "dist/protocol/WorkspaceProtocol.js",
  "dist/application/TurnStateService.js",
  ...["workspace", "preview", "viewer", "turn-preview", "cloud", "terminal"].flatMap(name => [
    "dist/web/" + name + ".html", "dist/web/assets/" + name + ".js",
  ]),
  ...["workspace", "viewer", "turn-preview", "cloud", "terminal"].map(name => "dist/web/assets/" + name + ".css"),
  "dist/web/assets/mermaid.js",
  "dist/web/assets/kaka-canvas.html",
  "dist/web/assets/agent-bot.ico",
  "dist/web/assets/kaka.svg",
  ...["32", "48", "64", "96", "128", "192", "256", "384", "512", "1024", "touch"].map(size => "dist/web/assets/app-icon-" + size + ".png"),
  "dist/local-files/WorkspaceManifest.js",
  "dist/cli.js",
  "dist/deprecated-cli.js",
  "dist/cli/SelfUpdateRunner.js",
  "dist/index.js",
  "dist/local-files/WorkspaceFiles.js",
  "dist/local-files/WorkspaceProjectSearch.js",
  "dist/local-files/WorkspaceSearchFiles.js",
  "dist/local-files/WorkspaceSearchWorker.js",
  "dist/local-files/WorkspaceOrigin.js",
  "dist/local-files/WorkspacePage.js",
  "dist/local-files/WorkspaceSessions.js",
  "dist/terminal/TerminalServer.js",
  "dist/terminal/TerminalPage.js",
  "dist/terminal/TerminalProcess.js",
  "dist/supervisor.js",
  "docs/technical-reference.md",
  "docs/kaka/kaka-blueprint.md",
  "docs/kaka/kaka-companion.js",
  "docs/kaka/kaka-fruit.js",
  "docs/kaka/kaka-sunberry.json",
  "docs/kaka/kaka-tower.json",
  "docs/technical-reference.zh.md",
  "skills/agent-bot/SKILL.md",
  "src/cli.ts",
  "tsconfig.json",
];
const missingFiles = requiredFiles.filter((file) => !packagedFiles.has(file));
if (missingFiles.length > 0) {
  throw new Error(
    `Package is missing required files: ${missingFiles.join(", ")}`,
  );
}

const forbiddenPrefixes = [
  ".github/",
  ".tmp/",
  ".worktrees/",
  "docs/plans/",
  "docs/specs/",
  "examples/",
  "node_modules/",
  "scripts/",
  "tests/",
];
const forbiddenFiles = new Set(["AGENTS.md", "plan.md", "tsconfig.test.json"]);
const unexpectedFiles = manifest.files
  .map((entry) => entry.path)
  .filter(
    (file) =>
      forbiddenFiles.has(file) ||
      forbiddenPrefixes.some((prefix) => file.startsWith(prefix)),
  );
if (unexpectedFiles.length > 0) {
  throw new Error(
    `Package contains development-only files: ${unexpectedFiles.join(", ")}`,
  );
}

const expectedBins = {
  agentbot: "dist/cli.js",
  "agent-bot": "dist/deprecated-cli.js",
};
if (JSON.stringify(packageJson.bin) !== JSON.stringify(expectedBins)) {
  throw new Error("Package CLI entries do not match the supported agentbot and deprecated agent-bot commands.");
}

for (const entry of Object.values(expectedBins)) {
  const contents = fs.readFileSync(path.join(repositoryRoot, entry), "utf8");
  if (!contents.startsWith("#!/usr/bin/env node")) {
    throw new Error(`${entry} must retain its Node.js shebang.`);
  }
}

process.stdout.write(
  `Package ${manifest.name}@${manifest.version}: ${manifest.entryCount} files, ${manifest.unpackedSize} unpacked bytes\n`,
);
