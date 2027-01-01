import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
const dest = path.resolve("bundle"),
  npm = process.env.npm_execpath;
if (!npm || path.basename(npm) !== "npm-cli.js") throw Error("Run with npm run bundle");
fs.rmSync(dest, { force: true, recursive: true });
fs.mkdirSync(dest, { recursive: true });
const cli = (args, cwd = dest) =>
  execFileSync(process.execPath, [npm, ...args], { cwd, encoding: "utf8", windowsHide: true, timeout: 360000 });
const [tar] = JSON.parse(cli(["pack", "--ignore-scripts", "--json", "--pack-destination", dest], ".."));
if (tar.name !== "@keyou007/agent-bot") throw Error("Expected client package");
const pack = path.join(dest, tar.filename);
cli(["install", "--global", "--prefix", dest, "--omit=dev", "--no-fund", "--no-audit", pack]);
fs.unlinkSync(pack);
const node = process.platform === "win32" ? "node.exe" : "node";
fs.copyFileSync(process.execPath, path.join(dest, node));
fs.chmodSync(path.join(dest, node), 0o755);
fs.cpSync(path.resolve(npm, "../.."), path.join(dest, "node_modules/npm"), { recursive: true, verbatimSymlinks: true });
fs.copyFileSync("scripts/setup.mjs", path.join(dest, "setup.mjs"));
const files = {};
for (const file of fs.readdirSync(dest, { recursive: true })) {
  const full = path.join(dest, file);
  if (fs.lstatSync(full).isFile()) files[file] = createHash("sha256").update(fs.readFileSync(full)).digest("hex");
}
fs.writeFileSync(
  path.join(dest, "runtime.json"),
  JSON.stringify({ node, platform: process.platform, arch: process.arch, version: tar.version, files }),
);
process.stdout.write("AgentBot " + tar.version + " · " + Object.keys(files).length + " files\n");
