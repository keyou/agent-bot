import { session, WebContentsView, type BrowserWindow, type Session, type WebContents } from "electron";
import { z } from "zod";
import { sendControls } from "./windowControls.js";

const coordinate = z.number().finite().min(-100000).max(100000);
const command = z
  .object({
    id: z.uuid(),
    action: z.enum(["show", "hide", "close", "back", "forward", "reload"]),
    url: z.string().max(4096).optional(),
    bounds: z.object({ x: coordinate, y: coordinate, width: coordinate, height: coordinate }).optional(),
  })
  .strict();

function webUrl(input: string) {
  if (!URL.canParse(input)) return;
  const url = new URL(input);
  if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password) return url;
}

const configured = new WeakSet<Session>();
function browserSession(key: string, internal: (url: URL) => boolean) {
  // Website cookies belong to this browser partition, never to a Workspace window.
  const isolated = session.fromPartition("sidebar-" + key);
  if (configured.has(isolated)) return isolated;
  configured.add(isolated);
  isolated.setPermissionRequestHandler((_web, _permission, reply) => reply(false));
  isolated.setPermissionCheckHandler(() => false);
  isolated.on("will-download", (event) => event.preventDefault());
  isolated.webRequest.onBeforeRequest(({ url, resourceType }, reply) => {
    if (!URL.canParse(url)) return reply({ cancel: true });
    const target = new URL(url);
    const allowed =
      resourceType === "mainFrame"
        ? !!webUrl(url)
        : ["https:", "http:", "wss:", "ws:", "blob:", "data:", "about:"].includes(target.protocol);
    reply({ cancel: !allowed || internal(target) });
  });
  return isolated;
}

const preferences = {
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  webSecurity: true,
  webviewTag: false,
  disableDialogs: true,
};

export class SidebarBrowser {
  private pages = new Map<string, WebContentsView>();
  private shown?: WebContentsView;
  constructor(
    private owner: BrowserWindow,
    private key: string,
    private internal: (url: URL) => boolean,
  ) {
    const clear = () => {
      for (const id of this.pages.keys()) this.close(id);
    };
    owner.on("closed", clear);
    owner.webContents.on("render-process-gone", clear);
    owner.webContents.on("did-start-navigation", (_e, _url, inPlace, main) => {
      if (main && !inPlace) clear();
    });
  }

  private close(id: string) {
    const page = this.pages.get(id);
    if (!page) return;
    this.pages.delete(id);
    if (page === this.shown) this.shown = undefined;
    if (!this.owner.isDestroyed()) this.owner.contentView.removeChildView(page);
    if (!page.webContents.isDestroyed()) page.webContents.close();
  }

  private create(id: string, url: string) {
    const isolated = browserSession(this.key, this.internal);
    const page = new WebContentsView({ webPreferences: { ...preferences, session: isolated } });
    const web = page.webContents;
    this.pages.set(id, page);
    page.setVisible(false);
    this.owner.contentView.addChildView(page);
    const update = () => {
      if (web.isDestroyed() || this.pages.get(id) !== page) return;
      const address = web.getURL();
      const history = web.navigationHistory;
      sendControls(this.owner.webContents, {
        type: "browser",
        id,
        url: webUrl(address)?.href || url,
        title: web.getTitle().slice(0, 200),
        back: history.canGoBack(),
        forward: history.canGoForward(),
      });
    };
    const failed = (reason: string) => {
      if (this.pages.get(id) !== page) return;
      this.close(id);
      sendControls(this.owner.webContents, { type: "browser", id, error: reason });
    };
    const protect = (contents: WebContents) => {
      const stop = (event: Electron.Event, address: string) => {
        const dest = webUrl(address);
        if (!dest || this.internal(dest)) event.preventDefault();
      };
      contents.on("will-navigate", stop);
      contents.on("will-redirect", (event, address, _inPlace, main) => {
        if (main) stop(event, address);
      });
      contents.on("will-attach-webview", (event) => event.preventDefault());
      contents.setWindowOpenHandler(() => ({ action: "deny" }));
    };
    protect(web);
    web.setWindowOpenHandler(({ url: href }) => {
      const dest = webUrl(href);
      if (this.shown !== page || !dest || this.internal(dest)) return { action: "deny" };
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          parent: this.owner,
          autoHideMenuBar: true,
          frame: true,
          webPreferences: { ...preferences, session: isolated },
        },
      };
    });
    web.on("did-create-window", (child) => protect(child.webContents));
    web.on("page-title-updated", update);
    web.on("did-navigate", update);
    web.on("did-navigate-in-page", update);
    web.on("did-stop-loading", update);
    web.on("did-fail-load", (_event, code, reason, _address, main) => {
      if (main && code !== -3) failed(reason);
    });
    web.on("render-process-gone", () => failed("网页进程已退出"));
    web.on("destroyed", () => failed("网页已关闭"));
    void web.loadURL(url).catch((error: Error) => {
      if (!error.message.includes("ERR_ABORTED")) failed("网页加载失败");
    });
    return page;
  }

  handle(value: unknown) {
    const request = command.safeParse(value);
    if (!request.success || this.owner.isDestroyed()) return;
    const { id, action, url, bounds } = request.data;
    const prior = this.pages.get(id);
    if (action === "close") return this.close(id);
    if (action === "hide") {
      if (prior && this.shown === prior) {
        prior.setVisible(false);
        this.shown = undefined;
      }
      return;
    }
    if (action === "show" && bounds && url) {
      const dest = webUrl(url);
      if (!dest || this.internal(dest)) {
        sendControls(this.owner.webContents, { type: "browser", id, error: "无法在侧栏访问此地址" });
        return;
      }
      const zoom = this.owner.webContents.getZoomFactor();
      const [w, h] = this.owner.getContentSize();
      const x = Math.max(0, Math.ceil(bounds.x * zoom));
      const y = Math.max(Math.ceil(44 * zoom), Math.ceil(bounds.y * zoom));
      const width = Math.min(w, Math.floor((bounds.x + bounds.width) * zoom)) - x;
      const height = Math.min(h, Math.floor((bounds.y + bounds.height) * zoom)) - y;
      if (width <= 0 || height <= 0) return;
      const page = prior ?? this.create(id, dest.href);
      if (this.shown !== page) this.shown?.setVisible(false);
      this.shown = page;
      page.setBounds({ x, y, width, height });
      page.setVisible(true);
      return;
    }
    if (!prior || prior.webContents.isDestroyed()) return;
    const web = prior.webContents;
    if (action === "reload") web.reload();
    if (action === "back" && web.navigationHistory.canGoBack()) web.navigationHistory.goBack();
    if (action === "forward" && web.navigationHistory.canGoForward()) web.navigationHistory.goForward();
  }
}
