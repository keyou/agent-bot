import { element, icon, TitleMenu } from "./title-menu.js";
import { handleExit } from "./exit.js";
import { installToolbar } from "./toolbar.js";

if (window.agentbotDesktop) mount(window.agentbotDesktop);

function mount(api) {
  const { platform, target } = api.context;
  const mac = platform === "darwin",
    mod = mac ? "⌘" : "Ctrl";
  const appRoot = document.documentElement;
  appRoot.dataset.desktop = platform;
  let state = api.context.window,
    settings = {},
    workspace;
  const notify = element("div", "dt-notice");
  notify.setAttribute("role", "status");
  notify.hidden = true;
  document.body.append(notify);
  let clear;
  function message(text) {
    notify.textContent = text;
    notify.hidden = false;
    clearTimeout(clear);
    clear = setTimeout(() => {
      notify.hidden = true;
    }, 4000);
  }
  async function run(action) {
    try {
      await action();
    } catch (error) {
      message(error.message.replace(/^Error invoking remote method 'desktop': (?:Error: )?/, ""));
    }
  }
  const menu = new TitleMenu(run);
  const desktop = (name) => () => api.desktopAction(name);
  const win = (name) => () => api.windowAction(name);
  const item = (icon, label, run, keys, disabled = false) => ({ icon, label, run, keys, disabled });
  const branch = (icon, label, children) => ({ icon, label, children });
  const option = (icon, label, checked, run, disabled = false) => ({ icon, label, checked, run, disabled });
  const preference = (glyph, label, key, disabled) =>
    option(glyph, label, !!settings[key], () => api.desktopAction(key, !settings[key]), disabled);
  const isDark = () =>
    appRoot.dataset.workspaceTheme
      ? appRoot.dataset.workspaceTheme === "dark"
      : matchMedia("(prefers-color-scheme: dark)").matches;

  function button(name, label, glyph, action) {
    const el = element("button", "dt-button dt-" + name);
    el.type = "button";
    el.setAttribute("aria-label", label);
    el.dataset.tooltip = label;
    if (glyph) el.append(icon(glyph));
    if (action) el.onclick = (e) => run(() => action(e));
    return el;
  }
  function title(el, label) {
    el.setAttribute("aria-label", label);
    el.dataset.tooltip = label;
  }
  function mark(el, active) {
    const next = String(active);
    if (el.getAttribute("aria-pressed") !== next) el.setAttribute("aria-pressed", next);
  }

  const bar = element("div", "dt-bar"),
    start = element("div", "dt-start"),
    end = element("div", "dt-end");
  const main = button("main", "主菜单", "Menu", (e) => openMenu(!e.detail));
  main.setAttribute("aria-haspopup", "menu");
  main.setAttribute("aria-expanded", "false");
  main.onmousedown = (e) => e.preventDefault();
  start.append(main);
  const previous = button("back", "后退", "ChevronLeft", win("back"));
  const forward = button("forward", "前进", "ChevronRight", win("forward"));
  const maximize = button("maximize", "最大化", "Square", win("maximize"));
  const buttons = element("div", "dt-buttons");
  if (!mac)
    buttons.append(
      button("minimize", "最小化", "Minus", win("minimize")),
      maximize,
      button("close", "关闭窗口", "X", win("close")),
    );
  const tools = element("div", "dt-tools");
  let signingIn = false;
  let account, toolbar;
  function syncAccount() {
    if (!account || settings.signedIn === undefined) return;
    const pending = signingIn || settings.loginPending;
    const mode = settings.signedIn ? "signed-in" : pending ? (signingIn ? "cancel" : "waiting") : "login";
    const name = settings.accountName?.trim() || "";
    const label = { login: "登录", cancel: "取消登录", waiting: "登录中", "signed-in": "账号与设备" }[mode];
    const menu = workspace.accountMenu;
    if (
      account.dataset.mode === mode &&
      account.dataset.name === name &&
      menu.account?.avatar === settings.accountAvatar &&
      !!menu.account?.local === settings.localAccount
    )
      return;
    menu.close();
    menu.renderAccount(
      settings.signedIn
        ? { name: name || "在线用户", avatar: settings.accountAvatar, local: settings.localAccount }
        : undefined,
    );
    workspace.dispatchEvent(new Event("workspace-device-login"));
    account.dataset.mode = mode;
    account.dataset.name = name;
    account.disabled = mode === "waiting";
    title(account, label);
    if (settings.signedIn) {
      account.dataset.tooltip = name ? name + " · 账号与设备" : label;
      account.setAttribute("aria-haspopup", "menu");
      account.setAttribute("aria-expanded", "false");
    } else {
      account.removeAttribute("aria-haspopup");
      account.removeAttribute("aria-expanded");
      account.dataset.tooltip = pending
        ? signingIn
          ? "取消登录 · Esc"
          : "请在发起登录的窗口中完成登录"
        : "登录后自动注册本机，可从其他设备继续工作";
      account.replaceChildren(icon(pending ? "LoaderCircle" : "User"), element("span", "", signingIn ? "取消" : label));
    }
  }
  end.append(tools, buttons);
  bar.append(start, end);
  if (!target) bar.append(element("span", "dt-heading", "AgentBot Workspace"));
  document.body.prepend(bar);

  function updateWindow(next) {
    state = next;
    previous.disabled = !state.back;
    forward.disabled = !state.forward;
    appRoot.toggleAttribute("data-native-fullscreen", state.fullscreen);
    const restore = state.maximized || state.fullscreen;
    title(maximize, state.fullscreen ? "退出全屏" : restore ? "还原窗口" : "最大化");
    maximize.replaceChildren(icon(restore ? "Copy" : "Square"));
  }

  let sidebar, files, extras, extrasToggle;
  const showFiles = () =>
    innerWidth <= 950 ? workspace.dataset.pane === "files" : workspace.dataset.filesCollapsed === "false";
  const showSidebar = () =>
    innerWidth <= 650
      ? workspace.dataset.pane === "tasks"
      : workspace.taskToggle.getAttribute("aria-pressed") === "true";
  function setPane(name) {
    workspace.navigate(() => workspace.selectPane(name));
  }
  function toggleTerminal() {
    const panel = workspace.filesPanel;
    if (!panel?.fileApi) return message("请先打开一个项目。");
    const visible = showFiles() && (innerWidth > 650 || panel.dataset.view === "content");
    if (!visible) {
      setPane("files");
      if (panel.dataset.view !== "content") {
        panel.dataset.view = "content";
        panel.syncFrames();
      }
    }
    if (visible || panel.terminalPanelButton.getAttribute("aria-pressed") !== "true") panel.terminalPanelButton.click();
  }

  function installWorkspace(app) {
    workspace = app;
    if (platform === "win32") {
      const syncTheme = () => api.theme(app.themePreference || "system");
      new MutationObserver(syncTheme).observe(appRoot, { attributes: true, attributeFilter: ["data-workspace-theme"] });
      syncTheme();
    }
    const header = app.querySelector(".workspace-header");
    sidebar = app.taskToggle;
    const originalSide = sidebar.onclick;
    sidebar.onclick = (event) =>
      innerWidth <= 650 ? setPane(showSidebar() ? "chat" : "tasks") : originalSide.call(sidebar, event);
    header.querySelector(".workspace-title").hidden = true;
    const search = header.querySelector(".open-command-palette");
    start.append(element("div", "dt-divider"), sidebar, search, previous, forward);
    files = header.querySelector(".toggle-files");
    const originalFiles = files.onclick;
    files.onclick = (event) =>
      innerWidth <= 950 ? setPane(showFiles() ? "chat" : "files") : originalFiles.call(files, event);
    account = app.accountMenu.button;
    account.classList.add("dt-button", "dt-account");
    const openAccount = account.onclick;
    account.onclick = () => run(() => (settings.signedIn ? openAccount() : signingIn ? api.cancel() : signIn()));
    account.oncontextmenu = (event) => {
      event.preventDefault();
      if (settings.signedIn) app.accountMenu.open();
    };
    extras = app.statusBar.bar;
    extras.classList.add("dt-extras");
    extras.popover = "manual";
    extrasToggle = button("status", "更多", "Ellipsis");
    extrasToggle.popoverTargetElement = extras;
    extrasToggle.setAttribute("aria-controls", extras.id);
    extrasToggle.setAttribute("aria-expanded", "false");
    // The pet inserts its home immediately before the status bar, including on session reconnect.
    const sill = header.querySelector(".pet-sill-slot");
    if (sill) start.append(sill);
    start.append(extras);
    tools.after(extrasToggle, account);
    syncAccount();
    header.classList.add("dt-bar");
    header.append(start, end);
    bar.remove();
    toolbar = installToolbar({
      app,
      tools,
      more: extras,
      toggle: extrasToggle,
      save: (order) => run(() => api.desktopAction("toolbar", order)),
    });
    toolbar.update(settings.toolbar);
    function sync() {
      if (innerWidth <= 950) {
        mark(files, showFiles());
        title(files, showFiles() ? "切换到聊天" : "切换到文件工作区");
      }
      if (innerWidth <= 650) {
        mark(sidebar, showSidebar());
        title(sidebar, showSidebar() ? "切换到聊天" : "打开任务侧栏");
      }
    }
    const watch = new MutationObserver(sync);
    watch.observe(app, {
      attributes: true,
      attributeFilter: ["data-pane", "data-files-collapsed", "data-task-sidebar"],
    });
    window.addEventListener("resize", sync);
    sync();
  }

  function windowItems(system = false) {
    const expanded = state.fullscreen || state.maximized;
    return [
      !system && item("AppWindow", "新窗口", desktop("new-window"), mod + " N"),
      item("Minus", "最小化", win("minimize")),
      item(
        expanded ? "Copy" : "Square",
        state.fullscreen ? "退出全屏" : expanded ? "还原窗口" : "最大化",
        win("maximize"),
      ),
      !system &&
        item(
          state.fullscreen ? "Minimize" : "Maximize",
          state.fullscreen ? "退出全屏" : "全屏",
          win("fullscreen"),
          mac ? "⌃ ⌘ F" : "F11",
        ),
      null,
      item("X", "关闭窗口", win("close"), mac ? "⌘ W" : "Alt F4"),
    ];
  }
  function editItems() {
    return [
      item("Undo", "撤销", win("undo"), mod + " Z"),
      item("Redo", "重做", win("redo"), mac ? "⌘ Shift Z" : "Ctrl Y"),
      null,
      item("Scissors", "剪切", win("cut"), mod + " X"),
      item("Copy", "复制", win("copy"), mod + " C"),
      item("Clipboard", "粘贴", win("paste"), mod + " V"),
      item("ListChecks", "全选", win("selectAll"), mod + " A"),
    ];
  }
  function openExtras(selector) {
    const tool = workspace.querySelector(selector);
    if (extras.contains(tool) && !extras.matches(":popover-open")) extras.showPopover();
    tool?.click();
  }
  function viewItems() {
    const pet = workspace?.querySelector(".workspace-pet-toggle");
    const wishes = workspace?.querySelector(".workspace-wishes-toggle");
    const terminal = workspace?.filesPanel?.terminalPanelButton;
    return [
      ...(workspace
        ? [
            option("PanelLeft", "任务侧栏", showSidebar(), () => sidebar.click()),
            option("PanelRight", "文件工作区", showFiles(), () => files.click()),
            option(
              "TerminalSquare",
              "终端",
              showFiles() && terminal?.getAttribute("aria-pressed") === "true",
              toggleTerminal,
              !terminal || terminal.disabled,
            ),
            null,
            item(isDark() ? "Sun" : "Moon", isDark() ? "切换到浅色" : "切换到深色", () =>
              workspace.themeToggle.click(),
            ),
            item("Ellipsis", "更多工具", () => extras.showPopover()),
            item("RefreshCw", "重置标题栏工具", () => toolbar.reset()),
            !!wishes && item("Star", "许愿墙", () => wishes.click()),
            !!pet && item("PawPrint", "工作台宠物", () => openExtras(".workspace-pet-toggle")),
            null,
          ]
        : []),
      item("ZoomIn", "放大", win("zoomIn"), mod + " +"),
      item("ZoomOut", "缩小", win("zoomOut"), mod + " −"),
      item("Scan", "实际大小", win("resetZoom"), mod + " 0"),
    ];
  }
  function preferences() {
    return [
      preference("Bell", "桌面通知", "notifications"),
      preference("Monitor", "关闭窗口后保留托盘", "tray", !settings.trayAvailable),
      preference("Power", "开机启动桌面端", "startup", !settings.startupAvailable),
      null,
      !!workspace && item("Settings", "工作台设置", () => workspace.accountMenu.settings()),
      item("TerminalSquare", "管理本机服务", () => api.manage(), null, !settings.host),
      item("RefreshCw", "检查桌面更新", desktop("update")),
    ];
  }
  function accounts() {
    return [
      item("ExternalLink", "管理在线账号", () => api.account("account-tools")),
      settings.signedIn
        ? item("LogOut", "退出登录", () => workspace.accountMenu.signOut.click())
        : item("LogIn", "在浏览器中登录", signIn, undefined, signingIn || settings.loginPending),
    ];
  }
  function openMenu(keyboard = false) {
    const ready = !!workspace?.sessions?.csrf;
    menu.open(
      main,
      [
        ready && item("SquarePen", "新建任务", () => workspace.sessions.openNewTask(), mod + " Shift N"),
        !!workspace && item("Search", "命令面板", () => workspace.commandPalette.open("overview"), mod + " P"),
        null,
        branch("Pencil", "编辑", editItems),
        branch("Eye", "视图", viewItems),
        branch("AppWindow", "窗口", () => windowItems()),
        branch("SlidersHorizontal", "桌面设置", preferences),
        null,
        !!workspace && branch("User", "账号与设备", accounts),
        item("Keyboard", "帮助与快捷键", help),
        null,
        item("LogOut", "退出 Workspace", desktop("quit"), mod + " Q"),
      ],
      { keyboard, title: "AgentBot Workspace" },
    );
  }
  async function signIn() {
    if (settings.signedIn || signingIn || settings.loginPending) return;
    signingIn = true;
    syncAccount();
    message("请在浏览器中登录，按 Esc 可取消。");
    const cancel = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      void run(() => api.cancel());
    };
    window.addEventListener("keydown", cancel, true);
    try {
      await api.login();
      message("已登录 AgentBot Workspace");
    } finally {
      signingIn = false;
      syncAccount();
      window.removeEventListener("keydown", cancel, true);
    }
  }
  function help() {
    const dialog = element("dialog", "dt-help");
    const close = button("dismiss", "关闭", "X", () => dialog.close());
    dialog.append(close, element("strong", "", "AgentBot Workspace · " + settings.version));
    for (const [name, keys] of [
      ["主菜单", mac ? "点击菜单按钮" : "Alt F"],
      ["命令面板", mod + " P"],
      ["新建任务", mod + " Shift N"],
      ["新窗口", mod + " N"],
      ["全屏", mac ? "⌃ ⌘ F" : "F11"],
      ["退出", mod + " Q"],
    ]) {
      const line = element("div", "", name);
      line.append(element("kbd", "", keys));
      dialog.append(line);
    }
    dialog.append(
      element("p", "", "拖动标题栏空白处可移动窗口。工具可在标题栏和「更多」之间拖动、排序，右键也可调整。"),
    );
    dialog.onclose = () => dialog.remove();
    document.body.append(dialog);
    dialog.showModal();
  }
  function systemMenu(point) {
    menu.open(main, windowItems(true), { point, keyboard: !point });
  }
  document.addEventListener(
    "contextmenu",
    (e) => {
      const tool = e.target.closest(".dt-bar [data-tool]");
      if (tool) {
        e.preventDefault();
        const key = tool.dataset.tool;
        menu.open(
          main,
          [
            item("Ellipsis", tools.contains(tool) ? "移到更多" : "固定到标题栏", () => toolbar.move(key)),
            item("RefreshCw", "重置标题栏工具", () => toolbar.reset()),
          ],
          { point: { x: e.clientX, y: e.clientY } },
        );
        return;
      }
      if (!e.target.closest(".dt-bar") || extras?.contains(e.target) || account?.contains(e.target)) return;
      e.preventDefault();
      systemMenu({ x: e.clientX, y: e.clientY });
    },
    true,
  );

  updateWindow(state);
  api.controls((event) => {
    switch (event.type) {
      case "exit-check":
      case "exit-confirm":
      case "exit-save":
        if (event.type === "exit-confirm") menu.close();
        void handleExit(api, event, workspace);
        break;
      case "state":
        updateWindow(event);
        break;
      case "settings":
        settings = event.state;
        syncAccount();
        toolbar?.update(settings.toolbar);
        break;
      case "system-menu":
        systemMenu(event.x == null ? undefined : event);
        break;
      case "menu":
        openMenu(true);
        break;
      case "sign-out":
        workspace?.accountMenu.signOut.click();
        break;
      case "notice":
        message(event.message);
        break;
      case "new-task":
        if (workspace?.sessions?.csrf) workspace.sessions.openNewTask();
        break;
      case "new-window":
      case "quit":
        run(desktop(event.type));
        break;
    }
  });
  run(async () => {
    settings = await api.desktopAction("state");
    syncAccount();
    toolbar?.update(settings.toolbar);
  });

  if (target) {
    // The remote entry attaches the Workspace only after negotiation completes.
    customElements.whenDefined("agentbot-workspace").then(() => {
      const ready = () => {
        const app = document.querySelector("agentbot-workspace");
        if (!app?.statusBar) return;
        observer.disconnect();
        installWorkspace(app);
      };
      const observer = new MutationObserver(ready);
      observer.observe(document.body, { childList: true });
      ready();
    });
  }
}
