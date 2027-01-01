import { profileVault } from "./ProfileVault.js";
import { protocol } from "electron";
import {
  app,
  BrowserWindow,
  Menu,
  Tray,
  dialog,
  ipcMain,
  nativeImage,
  nativeTheme,
  powerMonitor,
  shell,
} from "electron";
import path from "node:path";
import fs from "node:fs";
import { z } from "zod";
import { Cloud, serviceOrigin } from "./ProfileCloud.js";
import {LanDirectory} from "./LanDirectory.js";
import { authorization, profile, remote, ProfileError, summary, type Target } from "./targets.js";
import { preferences, toolbarOrder } from "./settings.js";
import { controlWindow, sendControls } from "./windowControls.js";
import { root, createView, context, hidden, views, present, ownedFrame, type View, type Open } from "./windows.js";
import { dismiss, notify } from "./notifications.js";
import { desktopUpdate, startAtLogin } from "./integration.js";
import { prepareRegistration } from "./registration.js";
import { ProfileAccount } from "./profileAccount.js";
import { HostManager } from "./host.js";
import { exitReply, prepareExit } from "./exit.js";
import { agentBotHome } from "./profilePaths.js";

const scheme = "agentbot-workspace";
const profileDirectory = (dir: string) => {
  try {
    return fs.realpathSync(dir);
  } catch {
    return path.resolve(dir);
  }
};
const home = profileDirectory(agentBotHome());
function serviceForProfile() {
  const override=process.env.AGENTBOT_DESKTOP_SERVER;
  if(override)return serviceOrigin(override,!app.isPackaged);
  try{
    const configured=profile(home)?.cloudOrigin;
    if(configured)return serviceOrigin(configured,!app.isPackaged);
  }catch(error){
    if(!(error instanceof ProfileError))throw error;
  }
  return "https://agentkaka.com";
}
const origin=serviceForProfile();
protocol.registerSchemesAsPrivileged([{scheme:"agentbot-app",privileges:{standard:true,secure:true,supportFetchAPI:true,stream:true,codeCache:true}}]);
const folder = app.getPath("userData");
const { prefs, save } = preferences(folder);
let loginAbort: AbortController | undefined;
const targets = new Map<string, Target>(),
  opens = new Map<string, Promise<View>>();
let lan:LanDirectory;
const pairing=new WeakMap<View,AbortController>();
let active: View | undefined, tray: Tray | undefined, cloud: Cloud, host: HostManager;
let account: ProfileAccount;
let signingOut = false;
async function refreshAccount(target?: Target, online = false) {
  if (currentLogin || signingOut) return;
  const prior = account.display;
  cloud.reload();
  if (online && cloud.signedIn) await cloud.status().catch(() => undefined);
  if (currentLogin || signingOut) return;
  const local = target?.home ? target : [...targets.values()].find((t) => t.home === home);
  if (local) await account.sync(local).catch(() => undefined);
  const next = account.display;
  if (
    !quitting &&
    (prior.signedIn !== next.signedIn ||
      prior.accountName !== next.accountName ||
      prior.localAccount !== next.localAccount ||
      prior.accountAvatar !== next.accountAvatar)
  )
    menus();
}
let currentLogin: View | undefined,
  quitting = false,
  sequence = 0,
  listing: ReturnType<typeof discover> | undefined;
const handle = z.string().regex(/^[\w-]{43}$/);
const taskId = z.string().min(1).max(512);
const selection = z.object({ task: taskId.optional(), text: z.string().max(24000).optional() }).strict();
const showError = (err: unknown) => {
  const reason = err instanceof Error ? err.message : "操作未完成";
  if (hidden) process.emitWarning(reason);
  else void dialog.showMessageBox({ message: "AgentBot Workspace", detail: reason, type: "warning" });
};
function run(work: () => Promise<unknown>) {
  void work().catch(showError);
}
function publish() {
  const loaded = [...views.values()].filter((v) => v.target);
  for (const v of loaded)
    if (v.ready)
      v.window.webContents.send("desktop:command", {
        type: "recent",
        items: loaded
          .filter((o) => o.target!.key !== v.target!.key && o.tasks.length)
          .map((o) => ({ target: summary(o.target!), tasks: o.tasks })),
      });
}
function invalidated() {
  sequence++;
  for (const t of targets.values()) if (t.device) targets.delete(t.key);
  for (const v of views.values())
    if (v.target?.device) {
      dismiss(v.target.key + "/");
      v.window.destroy();
    }
  if (!quitting && (active?.window.isDestroyed() || !active) && views.size) run(() => open());
  menus();
  publish();
}
async function discover() {
  const result = new Map<string, Target>();
  let error = "";
  try {
    const target = await host.discover(
      home,
      [...targets.values()].find((t) => t.home === home),
    );
    if (target) result.set(target.key, target);
  } catch (cause) {
    error = cause instanceof ProfileError ? cause.message : "本机服务不可用。";
  }
  const primary = [...result.values()].find((t) => t.home === home);
  const localProfile = primary?.localProfileId;
  if (primary) await refreshAccount(primary);
  if (account.remoteAccess)
    try {
      for (const d of await cloud.devices()) {
        if (d.profileId === localProfile) continue;
        const t = remote(cloud, d);
        result.set(t.key, t);
      }
      for (const v of views.values()) if (v.target?.device && !result.has(v.target.key)) v.window.destroy();
    } catch (e) {
      error = e instanceof Error ? e.message : "远程目录不可用";
      for (const t of targets.values()) if (t.device && cloud.signedIn) result.set(t.key, { ...t, online: false });
    }
  for(const target of lan.all())result.set(target.key,target);
  targets.clear();
  for (const [key, t] of result) targets.set(key, t);
  menus();
  return {
    targets: [...result.values()].map(summary),
    signedIn: account.signedIn,
    remoteAccess: account.remoteAccess,
    error,
  };
}
function list() {
  return (listing ??= discover().finally(() => {
    listing = undefined;
  }));
}
function deliver(v: View) {
  if (!v.pending || !v.ready) return;
  v.window.webContents.send("desktop:command", v.pending);
  v.pending = undefined;
}
function syncFrameTheme() {
  if (process.platform !== "win32") return;
  // Electron shares the native theme across windows. An OS-following view must keep its media query.
  const followSystem = [...views.values()].some(
    (v) => v !== active && !v.window.isDestroyed() && v.window.isVisible() && (!v.theme || v.theme === "system"),
  );
  const theme = followSystem ? "system" : (active?.theme ?? "system");
  if (nativeTheme.themeSource !== theme) nativeTheme.themeSource = theme;
}
function attach(v: View) {
  const { window } = v;
  window.on("focus", () => {
    active = v;
    syncFrameTheme();
    void refreshAccount(v.target, true);
  });
  window.on("hide", syncFrameTheme);
  window.on("close", (event) => {
    if (quitting) return;
    if (checkingExit) {
      event.preventDefault();
      return;
    }
    cancelLogin(v);
    if ((tray && prefs.tray) || BrowserWindow.getAllWindows().some((w) => w !== window && w.isVisible())) {
      event.preventDefault();
      window.hide();
      return;
    }
    event.preventDefault();
    quit();
  });
  window.on("closed", () => {
    cancelLogin(v);
    if (v.target && ![...views.values()].some((s) => s.target?.key === v.target?.key)) dismiss(v.target.key + "/");
    if (active === v) active = undefined;
    syncFrameTheme();
    publish();
  });
  window.webContents.on("render-process-gone", () => {
    if (!quitting) {
      window.destroy();
      run(() => open());
    }
  });
  window.webContents.on("page-title-updated", (event) => {
    if (!v.target) return;
    event.preventDefault();
    window.setTitle(v.target.name + " · AgentBot Workspace");
  });
}
async function open(target?: Target, command?: Open, own = false) {
  if (quitting) return;
  const gen = ++sequence,
    key = target?.key ?? "launcher";
  const current = own
    ? undefined
    : [...views.values()].find(
        (v) =>
          v.target?.key === target?.key &&
          v.target?.legacyInstance === target?.legacyInstance &&
          !v.window.isDestroyed(),
      );
  let view = current;
  if (!view) {
    if (target?.legacyInstance) await target.access();
    const promise = opens.get(key) ?? createView(cloud, prefs, target, attach).finally(() => opens.delete(key));
    opens.set(key, promise);
    view = await promise;
  }
  if (gen !== sequence || view.window.isDestroyed()) return;
  if (command) {
    view.pending = command;
    deliver(view);
  } else if (!target) view.window.webContents.send("desktop:command", { type: "refresh" });
  if (!own && active && active !== view && !active.window.isDestroyed()) {
    const previous = active.window;
    if (!previous.isMinimized() && !previous.isFullScreen()) {
      if (view.window.isMaximized() && !previous.isMaximized()) view.window.unmaximize();
      if (!view.window.isMaximized()) view.window.setBounds(previous.getNormalBounds());
      if (previous.isMaximized() && !view.window.isMaximized()) view.window.maximize();
    }
    active.window.hide();
  }
  active = view;
  syncFrameTheme();
  present(view);
}
async function select(key: string, data: z.infer<typeof selection>) {
  const t = targets.get(key);
  if (!t?.online) throw new Error("执行环境不可用，请刷新列表");
  if(t.lan)await t.access();
  await open(t, data.text !== undefined || data.task ? { type: "open", ...data } : undefined);
}
async function localTarget() {
  const previous = [...targets.values()].find((t) => t.home === home);
  const primary = (previous && (await host.discover(home, previous))) || (await host.defaultTarget());
  targets.set(primary.key, primary);
  return primary;
}
async function enter(view: View, skip: boolean) {
  if (view.target) throw new Error("请从启动页进入。");
  if (skip) cancelLogin(view);
  if (!skip && !account.signedIn) return { login: true };
  try {
    const primary = await localTarget();
    await refreshAccount(primary);
    if (!view.window.isDestroyed() && view === active) await open(primary);
    return {};
  } catch (error) {
    const reason = error instanceof Error ? error.message : "本机服务暂时不可用。";
    if (skip || !cloud.signedIn) return { error: reason, allowLogin: !cloud.signedIn };
    const online = (await list()).targets.filter((t) => t.remote && t.online);
    if (online.length === 1 && view === active) {
      await select(online[0]!.key, {});
      return {};
    }
    return { error: reason, online };
  }
}
async function newWindow() {
  if (active?.target) return open(active.target, undefined, true);
  return open(undefined, undefined, true);
}
let checkingExit = false;
function quit(install?: () => void) {
  if (quitting || checkingExit) return;
  checkingExit = true;
  run(async () => {
    try {
      if (await prepareExit(active, !!install)) finishExit(install);
    } finally {
      checkingExit = false;
    }
  });
}
function finishExit(install?: () => void) {
  if (active && !active.window.isDestroyed()) {
    const { width, height } = active.window.getNormalBounds();
    prefs.width = width;
    prefs.height = height;
  }
  save();
  quitting = true;
  loginAbort?.abort();
  cloud.cancelLogin();
  dismiss();
  tray?.destroy();
  for (const v of views.values()) v.window.destroy();
  if (install) install();
  else app.quit();
}
function cancelLogin(view: View) {
  if (currentLogin !== view) return;
  loginAbort?.abort();
  cloud.cancelLogin();
}
async function login(view: View) {
  if (currentLogin) throw new Error("请先完成当前授权");
  if (account.remoteAccess) throw new Error("已经登录。");
  if (cloud.signedIn) throw new Error("暂时无法验证本机账号，请检查云端连接后重试。");
  currentLogin = view;
  const abort = (loginAbort = new AbortController());
  menus();
  let registration: Awaited<ReturnType<typeof prepareRegistration>>;
  try {
    let local: Target | undefined;
    try {
      local = await localTarget();
    } catch {
      /* A client-only installation can still access remote devices. */
    }
    abort.signal.throwIfAborted();
    if (local) registration = await prepareRegistration(local, origin, abort.signal);
    abort.signal.throwIfAborted();
    await cloud.login((url) => shell.openExternal(url), registration?.id);
    if (active === view && !view.window.isDestroyed()) present(view);
    if (registration && !(await registration.completed())) throw new Error("本机注册尚未完成，请稍后重试。");
    if (local) await account.sync(local, true);
  } catch (error) {
    if (cloud.signedIn && !account.remoteAccess) await cloud.logout().catch(() => undefined);
    if (!cloud.signedIn) await registration?.cancel();
    if (abort.signal.aborted) throw new Error("登录已取消");
    throw error;
  } finally {
    currentLogin = undefined;
    loginAbort = undefined;
    if (!quitting) menus();
  }
}
function menuState() {
  return {
    trayAvailable: !!tray,
    tray: !!tray && prefs.tray,
    notifications: prefs.notifications,
    startupAvailable: app.isPackaged,
    startup: startAtLogin(),
    ...account.display,
    loginPending: !!currentLogin,
    host: host.available,
    toolbar: prefs.toolbar,
    version: app.getVersion(),
  };
}
function setPreference(name: "notifications" | "tray" | "startup", enabled: boolean) {
  if (name === "startup") {
    if (app.isPackaged) startAtLogin(enabled);
  } else {
    if (name === "tray" && !tray) return;
    prefs[name] = enabled;
    save();
    if (name === "notifications" && !enabled) dismiss();
  }
  menus();
}
function desktopAction(name: unknown, value: unknown) {
  switch (name) {
    case "state":
      return menuState();
    case "refresh-account":
      return refreshAccount();
    case "new-window":
      return newWindow();
    case "update":
      return desktopUpdate(quit, readyForInstall);
    case "quit":
      return quit();
    case "toolbar":
      prefs.toolbar = toolbarOrder.parse(value);
      save();
      menus();
      return;
    case "notifications":
    case "tray":
    case "startup":
      return setPreference(name, z.boolean().parse(value));
    default:
      throw new Error("不支持的桌面操作");
  }
}
ipcMain.on("desktop:context", (event) => {
  const view = ownedFrame(event.sender, event.senderFrame);
  event.returnValue = view ? { context: context(view), drafts: view.drafts?.load() } : null;
});
ipcMain.handle("desktop", async (event, action, ...args) => {
  const view = ownedFrame(event.sender, event.senderFrame);
  if (!view) throw new Error("无效窗口");
  switch (action) {
    case "saveDrafts":
      return view.drafts?.save(args[0]);
    case "readDraftFiles":
      return view.drafts?.readAttachments(args[0]);
    case "writeDraftFiles":
      return view.drafts?.saveAttachments(args[0], args[1]);
    case "window":
      return controlWindow(view.window, args[0]);
    case "desktopAction":
      return desktopAction(args[0], args[1]);
    case "session": {
      if(!view.target?.device)throw new Error("Invalid account scope");
      const info=await cloud.status();
      if(info.accountId!==view.target.accountId)throw new Error("账号已变更");
      return info;
    }
    case "list":
      return list();
    case "pairLan": {
      if(!view.target || pairing.has(view))throw Error("请先完成当前配对");
      const cancel=new AbortController();
      const stop=()=>cancel.abort();
      pairing.set(view,cancel);
      event.sender.once("destroyed",stop);
      event.sender.once("did-start-navigation",stop);
      try {
        const link=z.string().min(1).max(8192).parse(args[0]);
        const t=await lan.pair(link,id=>sendControls(event.sender,{type:"lan-request",id}),cancel.signal);
        targets.set(t.key,t);
        return summary(t);
      }finally{
        event.sender.off("destroyed",stop);
        event.sender.off("did-start-navigation",stop);
        pairing.delete(view);
      }
    }
    case "cancelPair":
      pairing.get(view)?.abort();
      return;
    case "updateLanAddress":
    case "forgetLan":{
      const key=handle.parse(args[0]);
      if([...views.values()].some(v=>v.target?.key===key))throw Error("请先关闭这台设备的工作台窗口");
      if(action==="updateLanAddress"){
        await lan.relocate(key,z.string().max(128).parse(args[1]));
      }else{
        lan.forget(key);
        targets.delete(key);
      }
      menus();
      return;
    }
    case "select":
      return select(handle.parse(args[0]), selection.parse(args[1]));
    case "login":
      return login(view);
    case "cancel":
      cancelLogin(view);
      return;
    case "logout":
      if (currentLogin || signingOut) throw new Error("登录状态正在更新。");
      signingOut = true;
      try {
        await account.logout();
      } finally {
        signingOut = false;
        menus();
      }
      return;
    case "account":
      return shell.openExternal(
        origin + "/#" + z.enum(["workspace", "security", "account-tools"]).default("workspace").parse(args[0]),
      );
    case "enter":
      return enter(view, z.boolean().parse(args[0]));
    case "manage":
      return host.manage();
    default:
      throw new Error("不支持的操作");
  }
});
ipcMain.on("desktop:event", (event, action, value) => {
  const v = ownedFrame(event.sender, event.senderFrame);
  if (!v?.target) return;
  if (action === "browser") return v.browser?.handle(value);
  if (action === "exitReply") return exitReply(v, value);
  if (action === "theme" && (value === "light" || value === "dark" || value === "system")) {
    v.theme = value;
    syncFrameTheme();
  }
  if (action === "ready") {
    v.ready = true;
    setImmediate(() => {
      if (!v.window.isDestroyed()) {
        deliver(v);
        publish();
      }
    });
  }
  if (action === "recent") {
    const data = z
      .array(z.object({ id: taskId, title: z.string().max(160) }))
      .max(16)
      .safeParse(value);
    if (data.success) {
      v.tasks = data.data;
      publish();
    }
  }
  if (action === "activity") notify(v, value, prefs, save, (task) => run(() => open(v.target, { type: "open", task })));
});

async function readyForInstall() {
  try {
    for (const t of new Set([...views.values()].map((v) => v.target))) {
      if (!t) continue;
      const access = await t.access();
      const reply = await fetch(access.origin + t.prefix + "/workspace/protocol", {
        headers: authorization(access),
        signal: AbortSignal.timeout(5000),
        redirect: "error",
      });
      if (!reply.ok) return false;
    }
    return true;
  } catch {
    return false;
  }
}
function menus() {
  const state = menuState();
  for (const view of views.values()) sendControls(view.window.webContents, { type: "settings", state });
  if (process.platform === "win32") return;
  const actions: Electron.MenuItemConstructorOptions[] = [
    {
      label: "新建任务",
      accelerator: "CmdOrCtrl+Shift+N",
      click: () => {
        if (active?.target && !active.window.isDestroyed()) {
          present(active);
          sendControls(active.window.webContents, { type: "new-task" });
        } else show();
      },
    },
    { label: "新窗口", accelerator: "CmdOrCtrl+N", click: () => run(newWindow) },
    { label: "管理在线账号", click: () => run(() => shell.openExternal(origin + "/")) },
    {
      label: "退出登录",
      enabled: account.signedIn,
      click: () => {
        const view = active?.target ? active : [...views.values()].find((v) => v.target);
        if (view) {
          present(view);
          sendControls(view.window.webContents, { type: "sign-out" });
        }
      },
    },
    { type: "separator" },
    ...[...targets.values()].map((t) => ({
      label: t.name + "  " + t.detail,
      enabled: t.online,
      click: () => run(() => open(t)),
    })),
    { type: "separator" },
    { label: "管理本机服务", enabled: host.available, click: () => run(() => host.manage()) },
    {
      label: "桌面通知",
      type: "checkbox",
      checked: prefs.notifications,
      click: (item) => setPreference("notifications", item.checked),
    },
    {
      label: "关闭窗口后保留托盘",
      enabled: !!tray,
      type: "checkbox",
      checked: prefs.tray && !!tray,
      click: (item) => setPreference("tray", item.checked),
    },
    {
      label: "开机启动桌面端",
      type: "checkbox",
      enabled: app.isPackaged,
      checked: state.startup,
      click: (item) => setPreference("startup", item.checked),
    },
    { label: "检查桌面更新", click: () => run(() => desktopUpdate(quit, readyForInstall)) },
    { label: "退出", accelerator: "CmdOrCtrl+Q", click: () => quit() },
  ];
  if (process.platform === "darwin")
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        { label: "AgentBot", submenu: actions },
        { role: "editMenu" },
        {
          label: "视图",
          submenu: [{ role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { role: "togglefullscreen" }],
        },
        { role: "windowMenu" },
      ]),
    );
  tray?.setContextMenu(Menu.buildFromTemplate(actions));
}
function show() {
  if (active && !active.window.isDestroyed()) present(active);
  else run(() => open());
}
async function deepLink(input: string) {
  const url = new URL(input);
  if (
    url.protocol !== scheme + ":" ||
    url.host !== "task" ||
    (url.pathname !== "" && url.pathname !== "/") ||
    url.username ||
    url.password ||
    url.hash ||
    url.searchParams.size !== 2
  )
    throw new Error("无效任务链接");
  const key = handle.parse(url.searchParams.get("target")),
    task = taskId.parse(url.searchParams.get("id"));
  await list();
  await select(key, { task });
}
let link = process.argv.find((arg) => arg.startsWith(scheme + "://"));
app.on("open-url", (event, url) => {
  event.preventDefault();
  if (cloud) run(() => deepLink(url));
  else link = url;
});
app.on("second-instance", (_e, args) => {
  const url = args.find((arg) => arg.startsWith(scheme + "://"));
  if (url) run(() => deepLink(url));
  else show();
});
app.on("activate", () => {
  if (cloud) show();
});
app.on("before-quit", (event) => {
  if (!quitting && cloud) {
    event.preventDefault();
    quit();
  }
});
app.on("window-all-closed", () => {
  if (!quitting && !tray && cloud) run(() => open());
});
if (!app.requestSingleInstanceLock()) app.quit();
else
  run(async () => {
    await app.whenReady();
    if (process.platform !== "darwin") Menu.setApplicationMenu(null);
    app.setAppUserModelId("com.agentbot.workspace");
    if (app.isPackaged) app.setAsDefaultProtocolClient(scheme);
    lan=new LanDirectory(folder,home);
    host = new HostManager(folder, home);
    cloud = new Cloud(origin, profileVault(home,origin), invalidated);
    account = new ProfileAccount(cloud);
    if (!hidden)
      try {
        const icon = nativeImage.createFromPath(path.join(root, "icon.png")).resize({ width: 20, height: 20 });
        if (!icon.isEmpty()) {
          tray = new Tray(icon);
          tray.setToolTip("AgentBot Workspace");
          tray.on("click", show);
          if (process.platform === "win32")
            tray.on("right-click", () =>
              run(async () => {
                if (active && !active.window.isDestroyed()) present(active);
                else await open();
                if (active) sendControls(active.window.webContents, { type: "menu" });
              }),
            );
        }
      } catch {
        tray = undefined;
      }
    menus();
    powerMonitor.on("resume", () =>
      run(async () => {
        await refreshAccount(undefined, true);
        await list();
        for (const view of views.values()) view.window.webContents.send("desktop:command", { type: "resume" });
      }),
    );

    if (link) {
      try {
        await deepLink(link);
        return;
      } catch (e) {
        showError(e);
      }
    }
    const running = await host.discover(home).catch(() => undefined);
    if (running) targets.set(running.key, running);
    await refreshAccount(running, true);
    if (account.signedIn) {
      try {
        await open(running ?? (await localTarget()));
        return;
      } catch {
        /* Launcher shows retry and remote recovery. */
      }
    }
    await open();
  });
