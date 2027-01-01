import { screen, type BrowserWindow, type WebContents } from "electron";
import { z } from "zod";

const editCommands = ["undo", "redo", "cut", "copy", "paste", "selectAll"] as const;
const command = z.enum([
  ...editCommands,
  "back",
  "forward",
  "minimize",
  "maximize",
  "close",
  "fullscreen",
  "zoomIn",
  "zoomOut",
  "resetZoom",
]);

export function windowState(win: BrowserWindow) {
  const history = win.webContents.navigationHistory;
  return {
    maximized: win.isMaximized(),
    fullscreen: win.isFullScreen(),
    back: history.canGoBack(),
    forward: history.canGoForward(),
  };
}

export function controlWindow(win: BrowserWindow, input: unknown) {
  const action = command.parse(input);
  const web = win.webContents,
    history = web.navigationHistory;
  switch (action) {
    case "minimize":
      return win.minimize();
    case "maximize":
      if (win.isFullScreen()) return win.setFullScreen(false);
      return win.isMaximized() ? win.unmaximize() : win.maximize();
    case "close":
      return win.close();
    case "fullscreen":
      return win.setFullScreen(!win.isFullScreen());
    case "back":
      if (history.canGoBack()) history.goBack();
      return;
    case "forward":
      if (history.canGoForward()) history.goForward();
      return;
    case "resetZoom":
      return web.setZoomLevel(0);
    case "zoomIn":
    case "zoomOut":
      return web.setZoomLevel(Math.min(3, Math.max(-3, web.getZoomLevel() + (action === "zoomIn" ? 0.5 : -0.5))));
    default:
      web[action]();
  }
}

export function sendControls(web: WebContents, data: object) {
  if (!web.isDestroyed()) web.send("desktop:controls", data);
}

export function bindWindowControls(win: BrowserWindow) {
  const web = win.webContents;
  const refresh = () => {
    if (!win.isDestroyed() && !web.isDestroyed()) sendControls(web, { type: "state", ...windowState(win) });
  };
  win.on("maximize", refresh);
  win.on("unmaximize", refresh);
  win.on("enter-full-screen", refresh);
  win.on("leave-full-screen", refresh);
  win.on("restore", refresh);
  web.on("did-navigate-in-page", (_event, _url, main) => {
    if (main) refresh();
  });
  web.on("did-finish-load", refresh);
  if (process.platform === "darwin") return;
  win.setMenu(null);
  win.on("system-context-menu", (event) => {
    event.preventDefault();
    const { x, y } = screen.getCursorScreenPoint();
    const bounds = win.getContentBounds();
    sendControls(web, {
      type: "system-menu",
      x: (x - bounds.x) / web.getZoomFactor(),
      y: (y - bounds.y) / web.getZoomFactor(),
    });
  });
  web.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown" || input.isComposing || input.meta) return;
    const key = input.key.toLowerCase();
    let action: string | undefined;
    if (input.alt && !input.control && !input.shift) {
      if (key === "f") action = "menu";
      if (key === " ") action = "system-menu";
    } else if (!input.alt && input.control) {
      if (input.shift) {
        if (key === "n") action = "new-task";
      } else {
        if (key === "n") action = "new-window";
        if (key === "q") action = "quit";
        if (key === "0") action = "resetZoom";
        if (key === "-") action = "zoomOut";
      }
      if (key === "+" || key === "=") action = "zoomIn";
    } else if (!input.alt && !input.shift && key === "f11") action = "fullscreen";
    if (!action) return;
    event.preventDefault();
    if (input.isAutoRepeat && !action.startsWith("zoom")) return;
    if (action === "resetZoom" || action === "zoomIn" || action === "zoomOut" || action === "fullscreen")
      controlWindow(win, action);
    else sendControls(web, { type: action });
  });
}
