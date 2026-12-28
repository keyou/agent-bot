import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { importJWK } from "jose";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { parse as parseYaml } from "yaml";

const { values: { "pack-destination": destination } } = parseArgs({
  options: { "pack-destination": { type: "string" } },
});
const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));
const packageJson = JSON.parse(
  fs.readFileSync(path.join(repositoryRoot, "package.json"), "utf8"),
);
const temporaryRoot = fs.mkdtempSync(
  path.join(os.tmpdir(), "agent-bot-package-"),
);
let stopIsolatedServer;

try {
  const packResult = runNpm(
    ["pack", "--pack-destination", temporaryRoot, "--silent"],
    repositoryRoot,
  );
  const tarballName = packResult.stdout
    .trim()
    .split(/\r?\n/)
    .findLast((line) => line.endsWith(".tgz"));
  if (!tarballName) {
    throw new Error(
      `Could not determine packed tarball name from:\n${packResult.stdout}`,
    );
  }

  const installRoot = path.join(temporaryRoot, "install");
  const homeRoot = path.join(temporaryRoot, "home");
  const mockBinRoot = path.join(temporaryRoot, "mock-bin");
  fs.mkdirSync(installRoot);
  installMockCodex(mockBinRoot);
  fs.writeFileSync(
    path.join(installRoot, "package.json"),
    JSON.stringify({ name: "agent-bot-package-smoke", private: true }, null, 2),
  );

  runNpm(
    [
      "install",
      "--no-audit",
      "--no-fund",
      path.join(temporaryRoot, tarballName),
    ],
    installRoot,
  );

  const installedPackageRoot = path.join(
    installRoot,
    "node_modules",
    ...packageJson.name.split("/"),
  );
  const executableShims = new Map();
  for (const executable of ["agentbot", "agent-bot"]) {
    const executableShim = path.join(
      installRoot,
      "node_modules",
      ".bin",
      process.platform === "win32" ? `${executable}.cmd` : executable,
    );
    if (!fs.existsSync(executableShim)) {
      throw new Error(`npm did not install the ${executable} executable shim.`);
    }
    executableShims.set(executable, executableShim);
  }

  const cliEntry = path.join(installedPackageRoot, "dist", "cli.js");
  const searchFixture = path.join(temporaryRoot, "search");
  fs.mkdirSync(searchFixture);
  fs.writeFileSync(path.join(searchFixture, "example.ts"), "const sample = 'project search';\n");
  fs.writeFileSync(path.join(searchFixture, "smoke.mjs"), `
    import { spawnSync } from "node:child_process";
    import { pathToFileURL } from "node:url";
    import { createRequire } from "node:module";
    import { realpathSync } from "node:fs";
    const require = createRequire(pathToFileURL(process.argv[2]));
    const { rgPath } = await import(pathToFileURL(require.resolve("@vscode/ripgrep")));
    if (spawnSync(rgPath, ["--version"], { windowsHide: true }).status !== 0) throw new Error("Packaged ripgrep cannot run.");
    const { WorkspaceProjectSearch, projectSearchSchema } = await import(pathToFileURL(process.argv[3]));
    const search = new WorkspaceProjectSearch(), matches = [];
    try {
      const options = projectSearchSchema.parse({ kind: "content", query: "project search", include: "**/*.ts" });
      await search.run(realpathSync("."), options, new AbortController().signal, event => {
        if (event.type === "row") matches.push(event.row.path);
      });
      if (matches.join() !== "example.ts") throw new Error("Installed project search did not find the fixture.");
    } finally { search.close(); }
  `);
  run(process.execPath, ["smoke.mjs", cliEntry, path.join(installedPackageRoot, "dist", "local-files", "WorkspaceProjectSearch.js")], searchFixture);
  run(process.execPath, ["--input-type=module", "-e", `
    import { createRequire } from 'node:module';
    import fs from 'node:fs';
    import path from 'node:path';
    const require = createRequire(${JSON.stringify(path.join(installedPackageRoot, "package.json"))});
    for (const name of ['ws', 'node-pty']) require(name);
    for (const name of ['openid-client', 'otpauth', 'sharp', 'mermaid', '@xterm/xterm', '@zip.js/zip.js']) {
      if (fs.existsSync(path.join('node_modules', name))) throw new Error('Unexpected client dependency: ' + name);
    }
  `], installRoot);
  const webSmoke = path.join(searchFixture, "web-smoke.mjs");
  fs.writeFileSync(webSmoke, [
    'import {pathToFileURL} from "node:url";',
    'import path from "node:path";',
    'const root=process.argv[2];',
    'const {readWorkspaceAsset,renderWorkspacePage}=await import(pathToFileURL(path.join(root,"dist/local-files/WorkspacePage.js")));',
    'for(const name of ["workspace","preview","viewer","turn-preview","terminal","mermaid","zip-reader","xterm","fit"]){if(!readWorkspaceAsset("assets/"+name+".js").length)throw new Error("Missing browser entry: "+name);}',
    'if(!renderWorkspacePage("/project","/workspace","/assets/workspace.js").includes("workspace-bootstrap"))throw new Error("Missing Workspace bootstrap");',
    'await import(pathToFileURL(path.join(root,"dist/connection/RtcHost.js")));',
  ].join("\n"));
  run(process.execPath, [webSmoke, installedPackageRoot], installRoot);
  const helpResult = run(process.execPath, [cliEntry, "--help"], installRoot);
  for (const expected of [packageJson.version, "agentbot server start", "-v, --version", "login [--server", "logout", "device status"]) {
    if (!helpResult.stdout.includes(expected)) {
      throw new Error(`Packaged CLI help is missing: ${expected}`);
    }
  }
  const versionResult = runInstalledCli(executableShims.get("agentbot"), ["--version"], installRoot);
  if (versionResult.stdout.trim() !== packageJson.version) {
    throw new Error(
      `Packaged CLI reported version ${versionResult.stdout.trim()} instead of ${packageJson.version}.`,
    );
  }
  const deprecatedVersionResult = runInstalledCli(
    executableShims.get("agent-bot"),
    ["--version"],
    installRoot,
  );
  if (deprecatedVersionResult.stdout.trim() !== packageJson.version) {
    throw new Error("Deprecated CLI entry did not forward arguments to the primary CLI.");
  }
  if (
    !deprecatedVersionResult.stderr.includes("agent-bot") ||
    !deprecatedVersionResult.stderr.includes("agentbot")
  ) {
    throw new Error("Deprecated CLI entry did not print its migration warning.");
  }
  const initializationEnvironment = {
    ...process.env,
    AGENT_BOT_HOME: homeRoot,
    AGENT_BOT_SKILLS_DIR: path.join(temporaryRoot, "agent-skills"),
    NO_COLOR: "1",
    PATH: [mockBinRoot, path.dirname(process.execPath)].join(path.delimiter),
  };
  delete initializationEnvironment.AGENT_BOT_CONFIG;
  delete initializationEnvironment.AGENT_BOT_EXPLICIT_PROFILE;
  delete initializationEnvironment.FEISHU_APP_ID;
  delete initializationEnvironment.FEISHU_APP_SECRET;
  const { controlEndpoint } = await import(pathToFileURL(path.join(installedPackageRoot, "dist/cli/controlProtocol.js")));
  const { isServerReachable, sendControlRequest } = await import(pathToFileURL(path.join(installedPackageRoot, "dist/cli/LocalControlClient.js")));
  const isolatedEndpoint = controlEndpoint(path.join(homeRoot, "data", "agent-bot.sqlite"));
  stopIsolatedServer = async () => {
    if (!await isServerReachable(isolatedEndpoint)) return;
    run(process.execPath, [cliEntry, "server", "stop"], installRoot, initializationEnvironment);
    const deadline = Date.now() + 30_000;
    while (await isServerReachable(isolatedEndpoint)) {
      if (Date.now() >= deadline) throw new Error(`Isolated server did not stop; preserved ${temporaryRoot}.`);
      await new Promise(resolve => setTimeout(resolve, 200));
    }
  };
  const initResult = run(
    process.execPath,
    [cliEntry, "init", "--json"],
    installRoot,
    initializationEnvironment,
  );
  const initialized = JSON.parse(initResult.stdout);
  if (initialized.feishu?.status !== "skipped" || initialized.welcome?.reason !== "feishu-skipped") {
    throw new Error("Default initialization must not provision Feishu or send an initialization card.");
  }
  const device = JSON.parse(run(process.execPath, [cliEntry, "device", "status"], installRoot, initializationEnvironment).stdout);
  if (device.status !== "signed_out") throw new Error("Unexpected device registration on a fresh client.");

  for (const key of ["config", "env", "data", "logs"]) {
    if (!fs.existsSync(initialized[key]?.path)) {
      throw new Error(`Packaged CLI did not initialize ${key}.`);
    }
  }
  const readLocalStatus = () => JSON.parse(run(process.execPath, [cliEntry, "server", "status", "--json"], installRoot, initializationEnvironment).stdout);
  const fresh = readLocalStatus();
  if (initialized.server?.status !== "started" || !fresh.ready || fresh.signedIn !== false
      || fresh.feishu?.state !== "disabled" || !fresh.workspaceUrl || !fresh.profileId) {
    throw new Error("A fresh Profile should start Workspace without login or Feishu.");
  }
  const workspaceResponse = await fetch(fresh.workspaceUrl, { signal: AbortSignal.timeout(10_000) });
  if (!workspaceResponse.ok || !(await workspaceResponse.text()).includes("workspace-bootstrap")) {
    throw new Error("Installed local Workspace did not serve its browser entry.");
  }
  // Use the real credential store and a deliberately offline loopback relay.
  const { generateDeviceKey, DeviceCredentialStore } = await import("../dist/connection/DeviceCredentialStore.js");
  const profileId = fresh.profileId;
  const credentials = new DeviceCredentialStore(path.join(homeRoot, "data", "device.json"));
  const { publicKey, privateKey } = generateDeviceKey();
  const origin = "https://127.0.0.1:1";
  await credentials.save({
    origin, server: { key: "a".repeat(59), origins: [origin] }, profileId,
    deviceId: randomUUID(), accountId: randomUUID(), name: "Isolated host", publicKey,
  }, await importJWK(privateKey, "ES256", { extractable: true }));
  const reload = await sendControlRequest(isolatedEndpoint, { action: "device_reload" }, 30_000);
  const localStatus = readLocalStatus();
  if (!reload.ok || !localStatus.ready || !localStatus.signedIn || !localStatus.workspaceUrl
      || localStatus.profileId !== profileId || localStatus.pid !== fresh.pid) {
    throw new Error(`Installed local service is not ready: ${JSON.stringify(localStatus)}`);
  }
  const installedSkillPath = initialized.skill?.status?.targetPath;
  if (
    initialized.skill?.updated !== true
    || initialized.skill?.status?.upToDate !== true
    || !installedSkillPath
    || !fs.existsSync(path.join(installedSkillPath, "SKILL.md"))
  ) {
    throw new Error(`Packaged initialization did not install the managed Skill: ${JSON.stringify(initialized.skill)}`);
  }
  if (
    initialized.defaultAgent?.name !== "codex"
    || initialized.defaultAgent?.status !== "selected"
    || initialized.configuredAgents?.join(",") !== "codex"
  ) {
    throw new Error(
      `Packaged non-interactive initialization did not configure the detected Agent: ${JSON.stringify({
        agents: initialized.agents,
        configuredAgents: initialized.configuredAgents,
        defaultAgent: initialized.defaultAgent,
      })}`,
    );
  }
  const template = parseYaml(fs.readFileSync(path.join(installedPackageRoot, "config.example.yaml"), "utf8"));
  const localConfig = parseYaml(fs.readFileSync(initialized.config.path, "utf8"));
  if (initialized.groupMessages?.status !== "existing"
    || localConfig.feishu.respondToAllGroupMessages !== template.feishu.respondToAllGroupMessages) {
    throw new Error("Local initialization must leave the Feishu group response setting untouched.");
  }

  const installedResources = [
    ".env.example",
    "assets/agent-bot-logo.png",
    "dist/web/assets/kaka.svg",
    "config.example.yaml",
    "skills/agent-bot/SKILL.md",
  ];
  for (const resource of installedResources) {
    if (!fs.existsSync(path.join(installedPackageRoot, resource))) {
      throw new Error(`Installed package is missing ${resource}.`);
    }
  }

  fs.appendFileSync(path.join(installedSkillPath, "SKILL.md"), "\nstale managed copy\n", "utf8");
  const refreshedInitialization = JSON.parse(run(
    process.execPath,
    [cliEntry, "init", "--skip-feishu", "--json"],
    installRoot,
    initializationEnvironment,
  ).stdout);
  if (refreshedInitialization.server?.status !== "restart-scheduled") {
    throw new Error("Reinitialization did not schedule the isolated host restart.");
  }
  const restartDeadline = Date.now() + 30_000;
  while (true) {
    const status = await sendControlRequest(isolatedEndpoint, { action: "health" }, 1_000).catch(() => undefined);
    if (status?.ok && status.data?.ready && status.data.pid !== localStatus.pid) break;
    if (Date.now() >= restartDeadline) throw new Error("Isolated host did not recover after its safe restart.");
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  if (
    refreshedInitialization.skill?.updated !== true
    || refreshedInitialization.skill?.status?.upToDate !== true
    || fs.readFileSync(path.join(installedSkillPath, "SKILL.md"), "utf8").includes("stale managed copy")
  ) {
    throw new Error(
      `Packaged initialization did not refresh the managed Skill: ${JSON.stringify(refreshedInitialization.skill)}`,
    );
  }

  const globalPrefix = path.join(temporaryRoot, "global-prefix");
  const globalEnvironment = {
    ...process.env,
    AGENT_BOT_HOME: path.join(temporaryRoot, "global-home"),
    NPM_CONFIG_PREFIX: globalPrefix,
    npm_config_prefix: globalPrefix,
  };
  delete globalEnvironment.AGENT_BOT_CONFIG;
  delete globalEnvironment.AGENT_BOT_EXPLICIT_PROFILE;
  runNpm([
    "install",
    "--global",
    "--no-audit",
    "--no-fund",
    path.join(temporaryRoot, tarballName),
  ], temporaryRoot, globalEnvironment);
  const globalModulesRoot = runNpm(["root", "--global"], temporaryRoot, globalEnvironment).stdout.trim();
  const globalPackageRoot = path.join(globalModulesRoot, ...packageJson.name.split("/"));
  const globalUpdateResult = run(
    process.execPath,
    [path.join(globalPackageRoot, "dist", "cli.js"), "update", "--version", packageJson.version, "--json"],
    temporaryRoot,
    globalEnvironment,
  );
  const globalUpdate = JSON.parse(globalUpdateResult.stdout);
  if (
    globalUpdate.status !== "current"
    || globalUpdate.currentVersion !== packageJson.version
    || globalUpdate.targetVersion !== packageJson.version
  ) {
    throw new Error(`Installed self-update check returned an unexpected result: ${globalUpdateResult.stdout}`);
  }

  const automaticUpdateEntry = path.join(globalPackageRoot, "dist", "updates", "AutomaticUpdatePreparer.js");
  const support = JSON.parse(run(
    process.execPath, [automaticUpdateEntry, "--check"], temporaryRoot, globalEnvironment,
  ).stdout);
  if (support.status !== "supported") {
    throw new Error("Packaged automatic updater did not recognize the isolated global installation.");
  }
  if (!packageJson.version.includes("-")) {
    const automaticUpdate = JSON.parse(run(
      process.execPath, [automaticUpdateEntry, packageJson.version], temporaryRoot, globalEnvironment,
    ).stdout);
    if (automaticUpdate.status !== "current" || automaticUpdate.targetVersion !== packageJson.version) {
      throw new Error("Packaged automatic updater did not preserve the requested stable version.");
    }
  }

  smokeServerPackage();
  if (destination) {
    fs.mkdirSync(destination, { recursive: true });
    fs.copyFileSync(
      path.join(temporaryRoot, tarballName),
      path.join(destination, tarballName),
      fs.constants.COPYFILE_EXCL,
    );
  }
  process.stdout.write(
    `Installed and initialized ${packageJson.name}@${packageJson.version} successfully.\n`,
  );
} finally {
  await stopIsolatedServer?.();
  fs.rmSync(temporaryRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

function smokeServerPackage() {
  // Reuse the web build produced by prepack. Do not let either install resolve the other's dependencies.
  runNpm(["run", "stage:server"], repositoryRoot);
  const stage = path.join(repositoryRoot, ".tmp/server-package");
  const [packed] = JSON.parse(runNpm(["pack", "--ignore-scripts", "--json", "--pack-destination", temporaryRoot], stage).stdout);
  if (packed.name !== "@keyou007/agent-bot-server" || packed.version !== packageJson.version) {
    throw new Error("Unexpected server package identity.");
  }
  const tarball = path.join(temporaryRoot, packed.filename);
  const server = path.join(temporaryRoot, "server-install");
  fs.mkdirSync(server);
  fs.writeFileSync(path.join(server, "package.json"), JSON.stringify({ private: true }));
  runNpm(["install", "--no-audit", "--no-fund", tarball], server);
  const bin = path.join(server, "node_modules", ".bin", process.platform === "win32" ? "agentbot-server.cmd" : "agentbot-server");
  const help = runInstalledCli(bin, ["--help"], server).stdout;
  if (!help.includes("cloud serve") || !help.includes("admin bootstrap") || !help.includes(packageJson.version)) {
    throw new Error("Installed server CLI is missing commands or version.");
  }
  run(process.execPath, ["--input-type=module", "-e", `
    import { CloudStore } from "@keyou007/agent-bot-server/dist/cloud/CloudStore.js";
    const store = new CloudStore(":memory:");
    const owner = store.account("https://issuer.test", "smoke", "Smoke");
    const session = store.createSession(owner.id);
    if (!store.session(session.token)) throw new Error("Cloud session storage failed");
    store.close();
  `], server);
  if (destination) {
    const directory = path.join(destination, "server");
    fs.mkdirSync(directory, { recursive: true });
    fs.copyFileSync(tarball, path.join(directory, packed.filename), fs.constants.COPYFILE_EXCL);
  }
  process.stdout.write(`Verified ${packed.name}@${packed.version}: ${packed.entryCount} files, ${packed.size} packed bytes.\n`);
}

function runNpm(args, cwd, env = process.env) {
  const npmExecutable = process.env.npm_execpath;
  return npmExecutable
    ? run(process.execPath, [npmExecutable, ...args], cwd, env)
    : run("npm", args, cwd, env, process.platform === "win32");
}

function installMockCodex(directory) {
  fs.mkdirSync(directory);
  const script = process.platform === "win32" ? "codex.cjs" : "codex";
  fs.writeFileSync(path.join(directory, script), `#!/usr/bin/env node
if (!process.argv.includes("app-server")) {
  console.log("codex-cli 999.0.0");
} else {
  require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
    const { id, method } = JSON.parse(line);
    if (id === undefined) return;
    const result = method === "initialize" ? { userAgent: "codex-cli/999.0.0" }
      : ["thread/list", "model/list"].includes(method) ? { data: [], nextCursor: null } : undefined;
    console.log(JSON.stringify(result ? { id, result } : { id, error: { code: -32601, message: "Unknown method" } }));
  });
}
`, { mode: 0o755 });
  if (process.platform === "win32") {
    fs.writeFileSync(path.join(directory, "codex.cmd"), '@node "%~dp0codex.cjs" %*\r\n');
  }
}

function runInstalledCli(command, args, cwd) {
  if (!command) throw new Error("Installed CLI shim was not registered.");
  if (process.platform === "win32") {
    return run(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", command, ...args], cwd);
  }
  return run(command, args, cwd);
}

function run(command, args, cwd, env = process.env, shell = false) {
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
    shell,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      [
        `Command failed: ${command} ${args.join(" ")}`,
        result.stdout,
        result.stderr,
      ].join("\n"),
    );
  }
  return result;
}
