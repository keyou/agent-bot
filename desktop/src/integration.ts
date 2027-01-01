import { app, dialog, shell } from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { write } from "./storage.js";

export function startAtLogin(enabled?: boolean) {
  if (!app.isPackaged) return false;
  if (process.platform !== "linux") {
    if (enabled !== undefined) app.setLoginItemSettings({ openAtLogin: enabled });
    return app.getLoginItemSettings().openAtLogin;
  }
  const file = path.join(
    process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"),
    "autostart",
    "agentbot-workspace.desktop",
  );
  if (enabled === false) fs.rmSync(file, { force: true });
  if (enabled === true) {
    const command = (process.env.APPIMAGE || process.execPath).replaceAll("%", "%%").replace(/["\\$`]/g, "\\$&");
    if (/[\r\n]/.test(command)) throw new Error("安装位置无效");
    write(file, '[Desktop Entry]\nType=Application\nName=AgentBot Workspace\nExec="' + command + '"\n');
  }
  return fs.existsSync(file);
}
let updating = false;
export async function desktopUpdate(quit: (fn: () => void) => void, ready: () => Promise<boolean>) {
  if (updating) return;
  if (
    !app.isPackaged ||
    process.platform === "linux" ||
    !JSON.parse(fs.readFileSync(path.join(app.getAppPath(), "package.json"), "utf8")).desktopUpdates
  )
    return shell.openExternal("https://github.com/keyou/agent-bot/releases");
  updating = true;
  try {
    const { default: updater } = await import("electron-updater");
    const client = updater.autoUpdater;
    client.autoDownload = false;
    client.autoInstallOnAppQuit = false;
    client.allowPrerelease = app.getVersion().includes("-");
    client.allowDowngrade = false;
    const result = await client.checkForUpdates();
    if (!result?.isUpdateAvailable) {
      await dialog.showMessageBox({ message: "当前已是最新桌面版本" });
      return;
    }
    const answer = await dialog.showMessageBox({
      message: "下载桌面版 " + result.updateInfo.version + "？",
      buttons: ["稍后", "下载"],
      cancelId: 0,
    });
    if (answer.response !== 1) return;
    await client.downloadUpdate();
    if (!(await ready())) throw new Error("设备正在重启或无法连接。请在设备恢复后重试安装。");
    quit(() => client.quitAndInstall(false, true));
  } finally {
    updating = false;
  }
}
