import { app, BrowserWindow, session, shell, type WebContents, type Session } from "electron";
import { randomUUID } from "node:crypto";
import { release } from "node:os";
import path from "node:path";
import {APP_ORIGIN,trusted,type PageRole} from "./workspaceRoutes.js";
import {installResources,entryFor} from "./appResources.js";
import {WorkspacePorts} from "./workspacePorts.js";
import type { Cloud } from "./ProfileCloud.js";
import { summary, type Target } from "./targets.js";
import { bindWindowControls, windowState } from "./windowControls.js";
import { DesktopDrafts, draftScope } from "./drafts.js";
import { SidebarBrowser } from "./sidebarBrowser.js";

export type Open = { type: "open"; text?: string; task?: string };
export type View = {
  window: BrowserWindow;
  cloud: Cloud;
  session: Session;
  target?: Target;
  drafts?: DesktopDrafts;
  browser?: SidebarBrowser;
  ready: boolean;
  pending?: Open;
  theme?: Electron.NativeTheme["themeSource"];
  tasks: { id: string; title: string }[];
};
export const views = new Map<number, View>();
function workspaceAddress(url: URL) {
  if (!/^(?:127\.|(?:.*\.)?localhost\.?$|0\.0\.0\.0$|\[::1?\]$|\[::ffff:7f)/i.test(url.hostname)) return false;
  for (const {target} of views.values()) if(target?.localOrigin && new URL(target.localOrigin).port===url.port)return true;
  return false;
}
const supportsMica = process.platform === "win32" && Number(release().split(".")[2]) >= 22621;
export const root = path.resolve(import.meta.dirname, "../resources");
export const hidden =
  process.env.AGENTBOT_DESKTOP_TEST === "1" && !process.resourcesPath.includes("app.asar") && process.defaultApp;
export function present(view: View) {
  if (hidden) return;
  if (view.window.isMinimized()) view.window.restore();
  view.window.show();
  view.window.focus();
}
export function context(view: View) {
  const { target, cloud } = view;
  return {
    platform: process.platform,
    window: windowState(view.window),
    cloudServer: cloud.origin,
    target: target ? summary(target) : undefined,
    pairedOrigin:target?.pairedOrigin,
    ...(target?.device ? { device: target.device } : { root: "", appBase: entryFor(target) }),
  };
}
export function ownedFrame(sender: WebContents, frame: Electron.WebFrameMain | null) {
  const view = views.get(sender.id);
  if (!view || !frame || frame !== sender.mainFrame || frame.detached) return;
  if (!URL.canParse(frame.url)) return;
  const url = new URL(frame.url);
  return trusted(url) && url.pathname === entryFor(view.target) && !url.searchParams.has("api")
    ? view
    : undefined;
}
export async function createView(
  cloud: Cloud,
  size: { width: number; height: number },
  target: Target | undefined,
  bind: (view: View) => void,
) {
  const address = APP_ORIGIN+entryFor(target);
  const isolated = session.fromPartition("desktop-" + randomUUID(), { cache: false });
  installResources(isolated,path.join(root,"web"),target);
  const window = new BrowserWindow({
    width: size.width,
    height: size.height,
    minWidth: 620,
    minHeight: 480,
    // Let DWM draw the full system shadow outside the custom frame on Windows 11 22H2+.
    ...(supportsMica ? { backgroundMaterial: "mica" as const } : {}),
    ...(process.platform === "darwin"
      ? { titleBarStyle: "hidden" as const, trafficLightPosition: { x: 15, y: 15 } }
      : { frame: false }),
    show: false,
    title: "AgentBot Workspace",
    icon: path.join(root, "icon.png"),
    backgroundColor: "#202124",
    webPreferences: {
      session: isolated,
      preload: path.join(import.meta.dirname, "preload.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      webviewTag: false,
      spellcheck: false,
      backgroundThrottling: !hidden,
    },
  });
  const view: View = { window, cloud, session: isolated, target, ready: false, tasks: [] };
  if (target) {
    view.browser = new SidebarBrowser(window, target.key, workspaceAddress);
    const scope = draftScope(target);
    const slots = new Set([...views.values()].filter((v) => v.drafts?.scope === scope).map((v) => v.drafts!.slot));
    let slot = 0;
    while (slots.has(slot)) slot++;
    view.drafts = new DesktopDrafts(app.getPath("userData"), scope, slot);
  }
  const contents = window.webContents,
    id = contents.id;
  if (hidden) contents.on("did-fail-load", (_e, code, reason) => process.emitWarning(String(code) + reason));
  views.set(id, view);
  bindWindowControls(window);
  const approved = new Set([id]);
  isolated.setPermissionRequestHandler((_c, _p, callback) => callback(false));
  isolated.setPermissionCheckHandler(() => false);
  isolated.webRequest.onBeforeRequest((details,callback)=>{
    const url=new URL(details.url);
    if(["blob:","data:"].includes(url.protocol))return callback({});
    const allowed=trusted(url)&&!!details.webContentsId&&approved.has(details.webContentsId)&&
      (details.resourceType!=="script"||/^\/assets\/[\w.-]+\.js$/.test(url.pathname));
    callback({cancel:!allowed});
  });
  const protect = (browser: BrowserWindow, child = false) => {
    const web = browser.webContents;
    const childId = web.id;
    approved.add(childId);
    if(target) bindPorts(web,target,child);
    browser.on("closed", () => approved.delete(childId));
    web.on("will-attach-webview", (event) => event.preventDefault());
    web.on("will-navigate", (event, url) => {
      const next = new URL(url);
      if (
        !trusted(next) ||
        (!child && (next.pathname !== entryFor(target) || next.searchParams.has("api")))
      )
        event.preventDefault();
    });
    web.setWindowOpenHandler(({ url }) => {
      let dest: URL;
      try {
        dest = new URL(url);
      } catch {
        return { action: "deny" };
      }
      if (trusted(dest) && target) {
        if (dest.pathname === entryFor(target) && dest.searchParams.has("task")) {
          const task = dest.searchParams.get("task");
          if (task && task.length <= 512) contents.send("desktop:command", { type: "open", task });
          return { action: "deny" };
        }
        const relative = dest.pathname.startsWith(target.prefix + "/") ? dest.pathname.slice(target.prefix.length) : "";
        if (/^\/(preview|view|raw|turn-preview|terminal|workspace)(\/|$)/.test(relative)) {
          const popup = new BrowserWindow({
            show: false,
            width: 960,
            height: 740,
            parent: window,
            webPreferences: {
              session: isolated,
              preload:path.join(import.meta.dirname,"preload.cjs"),
              sandbox: true,
              nodeIntegration: false,
              contextIsolation: true,
              webSecurity: true,
            },
          });
          protect(popup, true);
          void popup
            .loadURL(dest.href)
            .then(() => {
              if (!hidden) popup.show();
            })
            .catch(() => popup.destroy());
        }
      } else if (["https:", "http:"].includes(dest.protocol) && !dest.password && !dest.username) {
        void shell.openExternal(dest.href).catch(() => undefined);
      }
      return { action: "deny" };
    });
  };
  protect(window);
  contents.on("did-start-navigation", (_event, _url, inPlace, main) => {
    if (main && !inPlace) view.ready = false;
  });
  window.on("closed", () => {
    views.delete(id);
    isolated.protocol.unhandle("agentbot-app");
    isolated.webRequest.onBeforeRequest(null);
    void isolated.closeAllConnections();
  });
  bind(view);
  try {
    const entry = new URL(address);
    const selected = view.drafts?.load().selected;
    if (selected) entry.searchParams.set("task", selected);
    await window.loadURL(entry.href);
    return view;
  } catch (error) {
    window.destroy();
    throw error;
  }
}

function pageRole(pathname:string,target:Target): PageRole|undefined{
  if(!pathname.startsWith(target.prefix+'/'))return;
  const relative=pathname.slice(target.prefix.length);
  if(/^\/terminal\/[\w-]{8}$/.test(relative))return "terminal";
  if(/^\/(preview|view|turn-preview)\/[\w-]+$/.test(relative))return "preview";
}
function bindPorts(web:WebContents,target:Target,popup:boolean){
  const channels=new WorkspacePorts(target);
  web.on("did-start-navigation",(_e,_url,inPlace,main)=>{if(main&&!inPlace)channels.close();});
  web.on("render-process-gone",()=>channels.close());
  web.on("destroyed",()=>channels.close());
  web.ipc.on("workspace:port",(event,data)=>{
    const port=event.ports[0];
    if(!port)return;
    const frame=event.senderFrame;
    if(frame!==web.mainFrame||frame.detached||!URL.canParse(frame.url))return port.close();
    const url=new URL(frame.url);
    if(!trusted(url))return port.close();
    let role:PageRole|undefined;
    if(popup)role=pageRole(url.pathname,target);
    else if(ownedFrame(web,frame)?.target===target){
      role=typeof data?.child==="string"?pageRole(data.child,target):"workspace";
    }
    if(!role)return port.close();
    channels.attach(port,data?.request,role);
  });
}
