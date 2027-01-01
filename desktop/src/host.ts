import { app, dialog } from "electron";
import fs from "node:fs";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import { write } from "./storage.js";
import { local, profile, ProfileError, type Target } from "./targets.js";
import { legacyLocal } from "./legacy.js";
import { resolveUserPath } from "./profilePaths.js";
const run = promisify(execFile);
const version = z.string().regex(/^\d+\.\d+\.\d+(-[\w.-]+)?$/);
const runtime = z.object({
  version,
  node: z.enum(["node", "node.exe"]),
  platform: z.string(),
  arch: z.string(),
  files: z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/)),
});
const choose = async (message: string, buttons: string[]) => {
  const result = await dialog.showMessageBox({
    type: "question",
    message,
    buttons: [...buttons, "取消"],
    cancelId: buttons.length,
  });
  return buttons[result.response];
};
export class HostManager {
  private bundle = app.isPackaged ? path.join(process.resourcesPath, "host") : path.join(app.getAppPath(), "bundle");
  private pointer: string;
  private busy = false;
  constructor(
    private folder: string,
    private home: string,
  ) {
    this.pointer = path.join(folder, "managed.json");
  }
  get available() {
    return (
      fs.existsSync(this.pointer) ||
      (!this.configured(this.home) &&
        !process.env.AGENT_BOT_CONFIG?.trim() &&
        !fs.existsSync(path.join(this.home, "data", "desktop.json")) &&
        fs.existsSync(path.join(this.bundle, "runtime.json")))
    );
  }
  private external() {
    const paths = [
      ...(process.env.PATH || "").split(path.delimiter),
      ...(process.platform === "win32" && process.env.APPDATA
        ? [path.join(process.env.APPDATA, "npm"), process.env.NVM_SYMLINK || ""]
        : ["/usr/local/bin", "/opt/homebrew/bin"]),
    ].filter((p) => path.isAbsolute(p));
    const node = paths
      .map((p) => path.join(p, process.platform === "win32" ? "node.exe" : "node"))
      .find((p) => fs.existsSync(p));
    if (!node) return;
    for (const entry of paths) {
      const cli = path.join(
        entry,
        process.platform === "win32" ? "" : "../lib",
        "node_modules",
        "@keyou007/agent-bot/dist/cli.js",
      );
      if (fs.existsSync(cli)) return { node, cli };
    }
  }
  private bundled(root = this.bundle) {
    const node = path.join(root, process.platform === "win32" ? "node.exe" : "node");
    const cli = path.join(
      root,
      process.platform === "win32" ? "" : "lib",
      "node_modules/@keyou007/agent-bot/dist/cli.js",
    );
    if (fs.existsSync(node) && fs.existsSync(cli)) return { node, cli };
  }
  private config(dir: string) {
    const explicit = dir === this.home && process.env.AGENT_BOT_CONFIG?.trim();
    return explicit ? resolveUserPath(explicit) : path.join(dir, "config.yaml");
  }
  private configured(dir: string) {
    return fs.existsSync(this.config(dir));
  }
  private async cli(dir: string, action: "status" | "start" | "init") {
    let command = this.external();
    if (!command) {
      const root = action === "start" ? path.join(this.folder, "runtimes", await this.install()) : this.bundle;
      command = this.bundled(root);
    }
    if (!command) throw new ProfileError("请安装 AgentBot CLI，或使用一体化桌面版。");
    const env: NodeJS.ProcessEnv = { ...process.env, AGENT_BOT_HOME: dir, AGENT_BOT_CONFIG: this.config(dir) };
    delete env.NODE_OPTIONS;
    delete env.ELECTRON_RUN_AS_NODE;
    const options = dir === this.home ? [] : ["--profile", dir];
    try {
      const args = action === "init" ? ["init", "--skip-feishu"] : ["server", action];
      const result = await run(command.node, [command.cli, ...options, ...args, "--json"], {
        env,
        timeout: action === "status" ? 6000 : 180000,
        windowsHide: true,
      });
      return action === "status" ? (JSON.parse(result.stdout) as unknown) : undefined;
    } catch (error) {
      if (action === "status" && (error as { code?: number }).code === 3) return;
      throw new ProfileError("无法读取或启动本机服务，请检查 CLI 配置及运行日志。");
    }
  }
  async discover(dir: string, previous?: Target): Promise<Target | undefined> {
    const primary = dir === this.home;
    const entry = profile(dir);
    if (entry) {
      try {
        if (previous?.localProfileId === entry.profileId && !previous.legacyInstance) {
          await previous.access();
          return previous;
        }
        return await local(dir, primary);
      } catch (error) {
        if (error instanceof ProfileError) throw error;
        if (!this.configured(dir) || (await this.cli(dir, "status")))
          throw new ProfileError("无法连接本机服务，请检查 CLI 状态，或安全重启后刷新。");
        return;
      }
    }
    if (!this.configured(dir)) {
      if (primary && !process.env.AGENT_BOT_CONFIG?.trim())
        throw new ProfileError("本机尚未安装服务。请安装 AgentBot CLI 或一体化版。");
      throw new ProfileError("找不到指定的 CLI 配置，请检查配置路径。");
    }
    const status = await this.cli(dir, "status");
    if (!status) return;
    if (profile(dir)) return local(dir, primary);
    const state = z.object({ ready: z.boolean(), desktopAccess: z.unknown().optional() }).safeParse(status);
    if (!state.success || !state.data.ready) throw new ProfileError("本机服务尚未就绪，请稍后刷新。");
    if (state.data.desktopAccess !== undefined)
      throw new ProfileError("CLI 未能提供桌面授权。请检查 Profile 目录权限并安全重启服务。");
    return legacyLocal(dir, primary, status, previous);
  }
  private opening?: Promise<Target>;
  defaultTarget() {
    return (this.opening ??= this.ensureLocal().finally(() => {
      this.opening = undefined;
    }));
  }
  private async ensureLocal() {
    const fresh =
      !this.configured(this.home) &&
      !process.env.AGENT_BOT_CONFIG?.trim() &&
      !fs.existsSync(path.join(this.home, "data", "desktop.json"));
    if (!fresh) {
      const current = await this.discover(this.home);
      if (current) return current;
    }
    if (this.busy) throw new ProfileError("本机服务正在启动，请稍后重试。");
    if (this.available) await this.manage(true);
    else if (fresh && !this.external()) throw new ProfileError("本机尚未安装服务。请安装 AgentBot CLI 或一体化版。");
    else await this.cli(this.home, fresh ? "init" : "start");
    const target = await this.discover(this.home);
    if (!target) throw new ProfileError("本机服务尚未就绪，请稍后重试。");
    return target;
  }
  private async install() {
    const manifest = runtime.parse(JSON.parse(fs.readFileSync(path.join(this.bundle, "runtime.json"), "utf8")));
    if (manifest.platform !== process.platform || manifest.arch !== process.arch) throw new Error("运行时平台不匹配");
    const root = path.join(this.folder, "runtimes", manifest.version);
    if (!fs.existsSync(root)) {
      const stage = root + "-" + randomUUID();
      await fs.promises.cp(this.bundle, stage, { recursive: true, verbatimSymlinks: true });
      for (const [file, hash] of Object.entries(manifest.files)) {
        const full = path.resolve(stage, file);
        if (
          !full.startsWith(stage + path.sep) ||
          createHash("sha256")
            .update(await fs.promises.readFile(full))
            .digest("hex") !== hash
        )
          throw new Error("本机运行时完整性校验失败，请重新安装");
      }
      fs.renameSync(stage, root);
    }
    return manifest.version;
  }
  async manage(automatic = false) {
    if (this.busy) return;
    this.busy = true;
    try {
      const managed = fs.existsSync(this.pointer);
      const state = managed
        ? z.object({ version, home: z.string() }).parse(JSON.parse(fs.readFileSync(this.pointer, "utf8")))
        : undefined;
      if (state && state.home !== this.home) throw new Error("当前 Profile 由外部服务管理");
      if (!state) {
        if (
          this.configured(this.home) ||
          process.env.AGENT_BOT_CONFIG?.trim() ||
          fs.existsSync(path.join(this.home, "data", "desktop.json"))
        )
          throw new Error("该 Profile 已有外部安装，请通过原有 CLI 启动或更新。");
        if (!automatic && !(await choose("在 " + this.home + " 初始化本机服务？飞书可稍后配置。", ["继续"]))) return;
      }
      const id = state?.version ?? (await this.install());
      const root = path.join(this.folder, "runtimes", id);
      const exe = path.join(root, process.platform === "win32" ? "node.exe" : "node");
      const cli = path.join(
        root,
        process.platform === "win32" ? "" : "lib",
        "node_modules",
        "@keyou007",
        "agent-bot",
        "dist",
        "cli.js",
      );
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        AGENT_BOT_HOME: this.home,
        AGENT_BOT_CONFIG: path.join(this.home, "config.yaml"),
        npm_config_prefix: root,
        npm_execpath: path.join(root, "node_modules/npm/bin/npm-cli.js"),
      };
      for (const key of [
        "FEISHU_APP_SECRET",
        "FEISHU_APP_ID",
        "FEISHU_USER_OPEN_ID",
        "ELECTRON_RUN_AS_NODE",
        "NODE_OPTIONS",
      ])
        delete env[key];
      const variable = Object.keys(env).find((k) => k.toLowerCase() === "path") ?? "PATH";
      env[variable] = [
        root,
        env[variable],
        ...(process.platform === "darwin" ? ["/opt/homebrew/bin", "/usr/local/bin"] : []),
      ].join(path.delimiter);
      const invoke = async (file: string, ...args: string[]) => {
        try {
          return (await run(exe, [file, ...args], { env, cwd: root, timeout: 180000, windowsHide: true })).stdout;
        } catch {
          throw new Error("本机服务操作失败，请检查 Agent 安装和 Profile 日志。未清除已有数据。");
        }
      };
      const command = (...args: string[]) => invoke(cli, "--profile", this.home, ...args);
      if (!state) {
        const setup = path.join(root, "setup.mjs");
        const agents = z.array(z.enum(["codex", "traex", "antigravity"])).parse(JSON.parse(await invoke(setup)));
        if (!agents.length) throw new Error("请先安装并授权 Codex、TraeX 或 Antigravity。");
        const first = automatic ? agents[0] : await choose("选择默认 Agent", agents);
        if (!first) return;
        const selected = [first];
        for (const agent of agents.filter((a) => a !== first)) {
          const pick = automatic ? "启用" : await choose("同时启用 " + agent + "？", ["启用", "跳过"]);
          if (!pick) return;
          if (pick === "启用") selected.push(agent);
        }
        await invoke(setup, ...selected);
        write(this.pointer, JSON.stringify({ version: id, home: this.home }));
        await command("init", "--skip-feishu", "--json");
      } else {
        const action = automatic
          ? "启动服务"
          : await choose("管理本机 AgentBot 服务", [
              "启动服务",
              "安全重启",
              "开启服务自启动",
              "关闭服务自启动",
              "更新服务",
            ]);
        if (!action) return;
        if (action === "开启服务自启动" || action === "关闭服务自启动") {
          await command("server", "autostart", action === "开启服务自启动" ? "enable" : "disable");
          return;
        }
        if (action === "更新服务") {
          await command("update", "--json");
          return;
        }
        if (action === "安全重启") {
          await command("server", "restart", "--reason", "Desktop requested safe restart");
          return;
        }
        await command("server", "start");
      }
      await local(this.home, true);
    } finally {
      this.busy = false;
    }
  }
}
