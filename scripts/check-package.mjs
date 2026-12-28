import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));
const server = process.argv.includes("--server");
const packageRoot = server ? path.join(repositoryRoot, ".tmp/server-package") : repositoryRoot;
const packageJson = JSON.parse(
  fs.readFileSync(path.join(packageRoot, "package.json"), "utf8"),
);
const npmExecutable = process.env.npm_execpath;
const npmCommand = npmExecutable ? process.execPath : "npm";
const npmArguments = npmExecutable
  ? [npmExecutable, "pack", "--dry-run", "--json", "--ignore-scripts"]
  : ["pack", "--dry-run", "--json", "--ignore-scripts"];
const result = spawnSync(npmCommand, npmArguments, {
  cwd: packageRoot,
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
const common = [
  "package.json", "npm-shrinkwrap.json", "LICENSE", "dist/cli.js",
  "dist/protocol/WorkspaceProtocol.js", "dist/protocol/HttpSecurity.js",
  "dist/web/workspace-terminal.html", "dist/web/assets/kaka-canvas.html",
  "dist/web/assets/agent-bot.ico", "dist/web/assets/kaka.svg",
  "dist/web/assets/mermaid.js", "dist/web/assets/zip-reader.js",
  ...["mermaid", "katex", "zip.js", "addon-fit", "xterm", "maple-mono"].map(name => "dist/web/licenses/" + name + ".txt"),
  ...["32", "48", "64", "96", "128", "192", "256", "384", "512", "1024", "touch"].map(size => "dist/web/assets/app-icon-" + size + ".png"),
  ...["workspace", "preview", "viewer", "turn-preview", "terminal"].flatMap(name => [
    "dist/web/" + name + ".html", "dist/web/assets/" + name + ".js",
    ...(name === "preview" ? [] : ["dist/web/assets/" + name + ".css"]),
  ]),
];
const serverOnly = [
  "cloud.example.yaml", "admin.example.yaml", "dist/cloud/CloudServer.js",
  "dist/cloud/CloudStore.js", "dist/cloud/migrations.js", "dist/admin/AdminServer.js",
  "dist/cli/AdminCommands.js", "dist/auth/PasswordHash.js",
  ...["admin", "cloud"].flatMap(name => [
    "dist/web/" + name + ".html", "dist/web/assets/" + name + ".js", "dist/web/assets/" + name + ".css",
  ]),
];
const clientOnly = [
  ".env.example", "config.example.yaml", "CHANGELOG.md", "skills/agent-bot/SKILL.md", "skills/agent-bot/agents/openai.yaml",
  "assets/agent-bot-logo.png", "assets/visualization-frame.html", "assets/file-preview.css",
  "assets/roboto-mono-latin.woff2", "assets/roboto-mono-OFL.txt",
  ...fs.readdirSync(path.join(repositoryRoot, "assets/pet/illustrations"))
    .filter(name => name.endsWith(".js")).map(name => "assets/pet/illustrations/" + name),
  ...["farm/prompt", "farm/animal", "farm/plant", "farm/object", "trial/api"].map(name => "docs/kaka/canvas/" + name + ".md"),
  "dist/index.js", "dist/supervisor.js", "dist/deprecated-cli.js", "dist/cli/SelfUpdateRunner.js",
  "dist/cli/DeviceCommands.js", "dist/connection/DeviceClient.js", "dist/connection/RtcHost.js",
  "dist/shell/shellCommandRunner.js", "dist/local-files/WorkspaceProjectSearch.js",
  "dist/local-files/WorkspaceSearchWorker.js", "dist/terminal/TerminalServer.js",
  "dist/web/assets/fit.js", "dist/web/assets/xterm.js", "dist/web/assets/xterm.css",
];
const required = new Set([...common, ...(server ? serverOnly : clientOnly)]);
const webAssets = [...packagedFiles].filter(file => file.startsWith("dist/web/assets/"));
const hashedAssets = [
  /^feishu-logo\.[a-f0-9]+\.png$/, /^roboto-mono-latin\.[a-f0-9]+\.woff2$/,
  /^maple-mono-grid\.[a-f0-9]+\.woff2$/, /^maple-mono-han\.[a-f0-9]+\.woff2$/,
];
if (server) hashedAssets.push(/^kaka\.[a-f0-9]+\.js$/, /^(?:earth|studio|orbit)\.[a-f0-9]+\.webp$/);
for (const pattern of hashedAssets) {
  const matches = webAssets.filter(file => pattern.test(path.basename(file)));
  if (!matches.length) throw new Error("Missing web asset: " + pattern);
  for (const file of matches) required.add(file);
}
const missing = [...required].filter(file => !packagedFiles.has(file));
if (missing.length) throw new Error("Missing packaged files: " + missing.join(", "));

const forbidden = new Set(server ? clientOnly : serverOnly);
const unexpected = [...packagedFiles].filter(file => {
  if (forbidden.has(file) || /\.(?:map|tsx?)$/i.test(file)) return true;
  if (file.startsWith("dist/web/")) return !required.has(file.replace(/\.LICENSE\.txt$/, ""));
  if (!server && /^dist\/(?:cloud|admin|auth)\//.test(file)) return true;
  if (server && /^dist\/(?:feishu|codex|acp|terminal|proxy|connection|state|supervision)\//.test(file)) return true;
  return !required.has(file) && !/^dist\/.+\.js$/.test(file) && !["README.md", "README.zh.md"].includes(file);
});
if (unexpected.length) throw new Error("Unexpected packaged files: " + unexpected.join(", "));
for (const file of packagedFiles) {
  if (/\.(?:js|css|html)$/.test(file) && /[#@]\s*sourceMappingURL=/.test(fs.readFileSync(path.join(packageRoot, file), "utf8"))) {
    throw new Error("Packaged source map reference: " + file);
  }
}
const expectedBins = server ? { "agentbot-server": "dist/cli.js" } : {
  agentbot: "dist/cli.js",
  "agent-bot": "dist/deprecated-cli.js",
};
if (JSON.stringify(packageJson.bin) !== JSON.stringify(expectedBins)) {
  throw new Error("Unexpected package CLI entries.");
}

for (const entry of Object.values(expectedBins)) {
  const contents = fs.readFileSync(path.join(packageRoot, entry), "utf8");
  if (!contents.startsWith("#!/usr/bin/env node")) {
    throw new Error(`${entry} must retain its Node.js shebang.`);
  }
}

process.stdout.write(
  `Package ${manifest.name}@${manifest.version}: ${manifest.entryCount} files, ${manifest.unpackedSize} unpacked bytes\n`,
);
