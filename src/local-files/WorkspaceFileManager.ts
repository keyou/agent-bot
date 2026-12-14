import { spawn } from "node:child_process";
import { once } from "node:events";
import { statSync } from "node:fs";
import path from "node:path";
import { resolveWorkspacePath, WorkspaceError } from "./WorkspaceFiles.js";

export interface WorkspaceFileManager {
  label: string;
  show(target: string, select: boolean): Promise<void>;
}

export function workspaceFileManager(platform = process.platform): WorkspaceFileManager | undefined {
  if (platform === "win32") {
    const explorer = path.win32.join(process.env.SystemRoot || "C:\\Windows", "explorer.exe");
    return {
      label: "在资源管理器中显示",
      async show(target, select) {
        const child = spawn(explorer, select ? ["/select,", target] : [target], { stdio: "ignore" });
        // Explorer can keep the process alive for the lifetime of the window.
        await once(child, "spawn");
        child.unref();
      },
    };
  }
  if (platform === "darwin") {
    return {
      label: "在访达中显示",
      async show(target, select) {
        const child = spawn("/usr/bin/open", select ? ["-R", target] : [target], { stdio: "ignore" });
        const [code] = await once(child, "exit");
        if (code !== 0) throw new WorkspaceError("无法在访达中显示该项目。", 409);
      },
    };
  }
  return undefined;
}

export async function revealWorkspaceEntry(manager: WorkspaceFileManager, root: string, entry: string) {
  const target = resolveWorkspacePath(root, entry, true);
  if (target === path.resolve(root)) throw new WorkspaceError("请选择项目内的文件或目录。");
  let current = target;
  while (true) {
    const info = statSync(current, { throwIfNoEntry: false });
    const fallback = current !== target;
    if (info && (!fallback || info.isDirectory())) {
      await manager.show(current, !fallback);
      return { fallback };
    }
    if (current === path.resolve(root)) throw new WorkspaceError("项目目录不存在。", 404);
    current = path.dirname(current);
  }
}
