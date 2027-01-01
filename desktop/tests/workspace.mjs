import {profileVault} from "../../src/connection/ProfileVault.ts";
import {Cloud as ProfileCloud} from "../../src/connection/ProfileCloud.ts";
import { LanService } from "../../src/lan/LanService.ts";
import QRCode from "qrcode";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { _electron, chromium } from "playwright-core";
import { checkTitlebar, checkTitlebarLayout, openTerminal } from "./windowControls.mjs";
import { checkSidebarBrowser } from "./sidebarBrowser.mjs";
import pino from "pino";
import { StateStore } from "../../src/state/StateStore.ts";
import { Companion } from "../../src/pet/Companion.ts";
import { LocalFileViewerServer } from "../../src/local-files/LocalFileViewerServer.ts";
import { WorkspaceSessions } from "../../src/local-files/WorkspaceSessions.ts";
import { LocalControlServer } from "../../src/cli/LocalControlServer.ts";
import { controlEndpoint } from "../../src/cli/controlProtocol.ts";
import { publishDesktopAccess } from "../../src/cli/DesktopAccess.ts";
import { TerminalServer } from "../../src/terminal/TerminalServer.ts";
import { CloudServer } from "../../src/cloud/CloudServer.ts";
import { DeviceClient } from "../../src/connection/DeviceClient.ts";
import { DeviceCredentialStore } from "../../src/connection/DeviceCredentialStore.ts";
import { enrollDevice } from "../../src/connection/DeviceEnrollment.ts";
import { mockIdentityProvider } from "../../tests/cloud/MockIdentityProvider.ts";
import { csrfToken } from "../../src/cloud/HttpSecurity.ts";
const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-electron-"));
const logger = pino({ level: "silent" }),
  cleanup = [],
  sent = [],
  errors = [];
import { DeviceConnection } from "../../src/connection/DeviceConnection.ts";
let hostConnection;
const initialLogin = process.env.AGENTBOT_TEST_FIRST_LOGIN === "1";
const legacy = process.env.AGENTBOT_TEST_LEGACY === "1";
async function fixture(name) {
  const home = path.join(root, name),
    db = path.join(home, "data", "agent-bot.sqlite");
  fs.mkdirSync(path.dirname(db), { recursive: true });
  fs.writeFileSync(path.join(home, "README.md"), "# " + name);
  const store = new StateStore(db),
    profile = store.identity.profile.id;
  cleanup.unshift(() => store.close());
  const create = (id, owner, title, agent, cwd) => {
    store.createSession({
      localSessionId: id,
      contextKey: "workspace:" + id,
      agentName: agent,
      cwd: cwd || home,
      status: "ready",
    });
    store.updateRuntimeSession(id, {
      runtimeKind: "codex",
      remoteSessionId: name + "-" + id,
      title: title || "新任务",
    });
  };
  create("existing-task", profile, name, name, home);
  const viewer = new LocalFileViewerServer({
    host: "127.0.0.1",
    port: 0,
    stateDirectory: path.join(home, "files"),
    createWorkspaceTerminalUrl: (directory, instance, request) =>
      terminal.createWorkspaceUrl(directory, instance, request),
  });
  const local = await viewer.start();
  cleanup.unshift(() => viewer.close());
  const controller = {
    controlWorkspaceFeishuContext: () => undefined,
    controlWorkspaceChatAccess: async () => ({ occupied: false }),
    controlWorkspaceAgents: () => ({ agents: [{ name, title: name }], defaultAgent: name }),
    controlWorkspaceDraftSettings: async () => ({ models: [], providers: [] }),
    controlTaskSettings: async (id) => ({
      session: store.getSession(id),
      models: [],
      reasoningOptions: [],
      providers: [],
      permissionModes: [],
    }),
    controlWorkspaceQuota: async () => ({ plan: "test", buckets: [] }),
    controlCreateWorkspaceTask: create,
    controlSendTaskPrompt: async (id, text, hooks) => {
      sent.push({ id, text, name, files: hooks.files });
      hooks.onSubmitting();
      hooks.onPosted();
      return "accepted";
    },
  };
  const pet = new Companion(path.join(home, "pet"));
  cleanup.unshift(() => pet.close());
  const service = new WorkspaceSessions(viewer, {
    store,
    controller,
    owner: () => profile,
    canSubmit: () => true,
    deviceConnection: {
      get loginState() {
        return name === "local" && hostConnection ? hostConnection.loginState : { signedIn: false, pending: false };
      },
      beginLogin: (owner) => hostConnection.beginLogin(owner),
      get accountId() {
        return name === "local" ? hostConnection?.accountId : undefined;
      },
      logout: () => hostConnection.logout(),
      cancelLogin: (owner) => hostConnection.cancelLogin(owner),
      wishes: async () => ({ status: 200, data: { hasUnread: false } }),
    },
    pet,
    inboundImageDirectory: path.join(home, "images"),
    logger,
  });
  const base = service.start();
  viewer.enableWorkspaceApp(base);
  let commandStatus = "idle";
  const terminal = new TerminalServer({
    stateDirectory: path.join(home, "terminal"),
    ownerId: () => profile,
    logger,
    workspaceAccess: (request, origin) => service.terminalAccess(request, origin),
    spawn: async () => {
      let data;
      return {
        write: (value) => data?.(value),
        resize() {},
        kill() {},
        onData: (l) => {
          data = l;
          return { dispose() {} };
        },
        onExit: () => ({ dispose() {} }),
        commandState: () => ({ status: commandStatus }),
      };
    },
  });
  await terminal.start(viewer);
  const endpoint = controlEndpoint(db);
  const legacyHost = legacy && name === "local";
  if (legacyHost)
    fs.copyFileSync(path.resolve(import.meta.dirname, "../../config.example.yaml"), path.join(home, "config.yaml"));
  const access = legacyHost ? undefined : publishDesktopAccess(home, endpoint, profile);
  const pipe = new LocalControlServer(endpoint, async (request) => {
    if (request.action === "health") {
      const { target } = viewer.connectionEndpoint();
      return {
        ok: true,
        data: {
          ready: true,
          profileId: profile,
          workspaceUrl: new URL(base, target).href,
          workspace: { port: Number(target.port) },
          desktopAccess: access ? 1 : undefined,
        },
      };
    }
    return access?.accepts(request.proof) ? { ok: true, data: service.issueDesktopGrant() } : { ok: false };
  });
  await pipe.start();
  cleanup.unshift(
    () => pipe.close(),
    () => access?.dispose(),
  );
  return {
    home,
    profile,
    local,
    base,
    viewer,
    store,
    setCommandStatus: (value) => {
      commandStatus = value;
    },
  };
}
const observe = (page) => {
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("response", (res) => {
    if (res.status() >= 400) console.info(res.status(), new URL(res.url()).pathname);
  });
  page.setDefaultTimeout(10000);
};
let electron;
try {
  const first = await fixture("local"),
    second = await fixture("remote");
  const server = net.createServer();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  await new Promise((r) => server.close(r));
  const origin = "http://127.0.0.1:" + port,
    issuer = await mockIdentityProvider();
  cleanup.unshift(issuer.close);
  const cloud = new CloudServer({
    origin,
    webrtc: { enabled: process.env.AGENTBOT_TEST_RELAY !== "1" },
    host: "127.0.0.1",
    port,
    sqlitePath: path.join(root, "cloud.sqlite"),
    development: true,
    oidc: { issuer: issuer.origin, clientId: "workspace-test" },
    onError: (error) => console.warn(error.message),
  });
  await cloud.start();
  cleanup.unshift(() => cloud.close());
  const account = cloud.store.account(issuer.origin, "alice", "测试"),
    { token } = cloud.store.createSession(account.id);
  const headers = {
    cookie: "agentbot-dev-session=" + token,
    origin,
    "x-agentbot-csrf": csrfToken(token),
    "content-type": "application/json",
  };
  const credentials = new DeviceCredentialStore(path.join(root, "device.json"));
  await enrollDevice({
    origin,
    profileId: second.profile,
    name: "Desktop Test",
    credentials,
    development: true,
    signal: AbortSignal.timeout(15000),
    onVerification: async ({ requestId, thumbprint }) => {
      const response = await fetch(origin + "/api/device-login/authorize", {
        method: "POST",
        headers,
        body: JSON.stringify({ requestId, thumbprint, accountId: account.id, allow: true, method: "device" }),
      });
      assert.equal(response.status, 200);
    },
  });
  const device = new DeviceClient({
    credentials,
    profileId: second.profile,
    target: new URL("http://127.0.0.1:" + second.local.port),
    basePath: second.base.slice(0, -10),
    registry: second.viewer.remoteRequests,
    development: true,
    onError: (e) => console.warn(e.message),
  });
  await device.start();
  cleanup.unshift(() => device.close());
  hostConnection = new DeviceConnection({
    credentials: new DeviceCredentialStore(path.join(first.home, "device.json")),
    profileId: first.profile,
    server: origin,
    development: true,
    target: new URL("http://127.0.0.1:" + first.local.port),
    basePath: first.base.slice(0, -10),
    registry: first.viewer.remoteRequests,
    onError: (err) => console.warn(err.message),
  });
  cleanup.unshift(() => hostConnection.close());
  const remoteOnly = process.env.AGENTBOT_TEST_REMOTE_ONLY === "1";
  const toolbarLogin = !remoteOnly && !initialLogin && process.env.AGENTBOT_TEST_TOOLBAR_LOGIN === "1";
  const env = {
    ...process.env,
    AGENTBOT_DESKTOP_TEST: "1",
    AGENT_BOT_HOME: remoteOnly ? path.join(root, "unconfigured") : first.home,
    AGENTBOT_DESKTOP_SERVER: origin,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.AGENT_BOT_CONFIG;
  if (remoteOnly) env.AGENT_BOT_CONFIG = path.join(root, "unconfigured", "missing.yaml");
  const testHome=env.AGENT_BOT_HOME;
  const vault=profileVault(testHome,origin);
  cleanup.unshift(()=>{if(vault.read())vault.write();});
  const launch = (client = "client") =>
    _electron.launch({
      executablePath: createRequire(import.meta.url)("electron"),
      args: ["--user-data-dir=" + path.join(root, client), path.resolve(import.meta.dirname, "..")],
      env,
      timeout: 20000,
    });
  electron = await launch();
  electron.process().stderr.on("data", (d) => {
    if (String(d).includes("Warning")) console.info(String(d).slice(0, 200));
  });
  await wait(1600);
  assert.equal(
    await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.isVisible())),
    false,
  );
  let page = await electron.firstWindow({ timeout: 9000 });
  await checkTitlebar(electron, page, { launcher: true });
  const launcher = page;
  await launcher.locator("#login").waitFor();
  assert.equal(await launcher.locator("#profile,#local,#start,.device").count(), 0);
  assert.equal(await launcher.locator("#skip").innerText(), "跳过登录");
  if (!remoteOnly && !initialLogin) {
    if (process.env.AGENTBOT_TEST_SKIP_PENDING === "1") {
      await electron.evaluate(({ shell }) => {
        shell.openExternal = async (url) => {
          globalThis.pendingDesktopAuth = url;
        };
      });
      await launcher.locator("#login").click();
      for (let n = 0; n < 100 && !(await electron.evaluate(() => globalThis.pendingDesktopAuth)); n++) await wait(80);
      assert.equal(hostConnection.loginState.pending, true);
    }
    const opened = electron.waitForEvent("window", { timeout: 20000 });
    await launcher.locator("#skip").click();
    page = await opened;
    for (let n = 0; n < 100 && hostConnection.loginState.pending; n++) await wait(80);
    assert.equal(hostConnection.loginState.pending, false);
    assert.equal(hostConnection.loginState.signedIn, false);
  }
  observe(page);
  await page.waitForLoadState("domcontentloaded");
  if (!remoteOnly && !initialLogin) {
    await page.waitForFunction(() => document.querySelector("agentbot-workspace")?.sessions?.csrf);
    const shared = await page.evaluate(async () =>
      JSON.stringify(await document.querySelector("agentbot-workspace").sessions.fetch("/tasks")).includes("existing-task"),
    );
    assert.ok(shared, "Desktop should show the existing CLI task");
    assert.equal((await page.context().cookies()).length, 0);
    await page.evaluate(() => document.querySelector("agentbot-workspace").sessions.openNewTask());
    const badge = page.locator(".desktop-environment");
    await badge.waitFor();
    assert.equal(await badge.innerText(), "本机");
    assert.equal(await page.evaluate(() => document.cookie), "");
    await checkTitlebar(electron, page);
    assert.equal(new URL(page.url()).protocol, "agentbot-app:");
    assert.equal(await page.evaluate(async()=> (await fetch("/workspace/tasks")).status),403);
    console.info("local auth OK", await badge.boundingBox());
    const windowHandle = await electron.browserWindow(page);
    for (const width of [620, 680, 742, 952, 1032, 1122, 1540, 1260]) {
      await windowHandle.evaluate((window, value) => window.setContentSize(value, 800), width);
      await wait(400);
      await checkTitlebarLayout(page);
      const metrics = await page.evaluate(() => {
        const target = document.querySelector(".desktop-environment").getBoundingClientRect();
        const project = document.querySelector(".session-draft-project").getBoundingClientRect();
        return {
          width: innerWidth,
          visible:
            target.width > 30 &&
            target.left >= 0 &&
            project.right <= innerWidth &&
            (target.right <= project.left || target.bottom <= project.top),
        };
      });
      assert.ok(metrics.visible, JSON.stringify(metrics));
    }
    await windowHandle.dispose();
    await checkSidebarBrowser(electron, page);
    if(process.env.AGENTBOT_TEST_LAN==="1"){
      let storedKey=null;
      const lan=new LanService(second.home,{
        target:new URL("http://127.0.0.1:"+second.local.port),basePath:second.base.slice(0,-10),
        registry:second.viewer.remoteRequests,profileId:second.profile,
      },false,{keys:()=>({getPassword:()=>storedKey,setPassword:value=>{storedKey=value;}})});
      cleanup.unshift(()=>lan.close());
      await lan.control({op:"enable",options:{host:"127.0.0.1",port:0}});
      const {link}=await lan.control({op:"invite"});
      await badge.click();
      await page.getByText("配对局域网电脑",{exact:true}).click();
      const form=page.locator(".lan-pairing");
      assert.ok(await form.evaluate(node=>node.scrollWidth<=node.clientWidth && node.getBoundingClientRect().top>=0));
      await form.locator('input[type="file"]').setInputFiles({name:"invite.png",mimeType:"image/png",buffer:await QRCode.toBuffer(link,{width:800})});
      await page.waitForFunction(()=>document.querySelector('.lan-pairing input').value.startsWith('agentbot-pair:'));
      await form.getByText("申请配对").click();
      let pending;
      for(let i=0;i<100&&!pending;i++){
        await wait(100);
        pending=(await lan.control({op:"status"})).pending[0];
      }
      assert.ok(pending);
      await page.getByText(pending.id,{exact:false}).waitFor();
      await lan.control({op:"approve",id:pending.id});
      await page.locator('.lan-target [title="更新局域网地址"]').waitFor();
      await lan.control({op:"disable"});
      const moved=await lan.control({op:"enable",options:{host:"127.0.0.2",port:0}});
      await page.locator('.lan-target [title="更新局域网地址"]').click();
      await page.getByLabel("新的局域网地址").fill(moved.origin);
      await page.getByText("验证并保存",{exact:true}).click();
      await page.locator(".lan-target").getByText("127.0.0.2",{exact:true}).waitFor({timeout:12000});
      assert.deepEqual(moved.devices.map(item=>item.id),[pending.id]);
      assert.deepEqual((await lan.control({op:"status"})).pending,[]);
      const opening=electron.waitForEvent("window",{timeout:12000});
      await page.locator(".lan-target").getByText("127.0.0.2",{exact:true}).click();
      const direct=await opening;
      await direct.waitForFunction(()=>document.querySelector("agentbot-workspace")?.sessions?.csrf,undefined,{timeout:10000});
      assert.ok(await direct.evaluate(async()=>JSON.stringify(await document.querySelector("agentbot-workspace").sessions.fetch("/tasks")).includes("existing-task")));
      assert.equal((await direct.context().cookies()).length,0);
      await direct.evaluate(()=>document.querySelector("agentbot-workspace").sessions.choose("existing-task"));
      await openTerminal(direct);
      const editor=direct.frameLocator(".workspace-terminal-frame").locator(".xterm-helper-textarea");
      await editor.waitFor({state:"attached",timeout:10000});
      await editor.focus();
      await direct.keyboard.type("lan-pty");
      const terminalFrame=direct.frames().find(f=>f.url().includes("/terminal/"));
      await terminalFrame.waitForFunction(()=>document.querySelector(".xterm-rows")?.textContent.includes("lan-pty"),null,{timeout:8000});
      await direct.evaluate(async()=>{
        const api=window.agentbotDesktop;
        const local=(await api.list()).targets.find(t=>!t.lan&&!t.remote);
        await api.select(local.key,{});
      });
      await (await electron.browserWindow(direct)).evaluate(w=>w.destroy());
      await badge.click();
      await page.locator('.lan-target [title="从本机移除配对记录"]').click();
      await page.locator(".lan-target").waitFor({state:'detached'});
      await page.keyboard.press("Escape");
      await lan.control({op:"disable"});
      console.info("LAN QR, approval, pinned HTTPS, WSS terminal, isolated tasks, switch back and forget OK");
    }
  }
  await electron.evaluate(({ shell }) => {
    shell.openExternal = async (url) => {
      globalThis.authURL = url;
    };
  });
  const text = "跨设备草稿 " + randomUUID();
  if (remoteOnly || initialLogin) {
    await page.locator("#login").click();
    await page.locator("#login").filter({ hasText: "取消登录" }).waitFor();
  } else {
    const draft = page.locator("textarea[aria-label='发送给 Agent 的消息']");
    await draft.fill(text);
    if (toolbarLogin) {
      const login = page.locator('.dt-account[data-mode="login"]');
      const cancel = page.locator('.dt-account[data-mode="cancel"]');
      for (const action of ["click", "Escape"]) {
        await login.click();
        await cancel.waitFor();
        for (let i = 0; i < 100 && !(await electron.evaluate(() => !!globalThis.authURL)); i++) await wait(60);
        assert.ok(await electron.evaluate(() => globalThis.authURL));
        if (action === "click") await cancel.click();
        else await page.keyboard.press("Escape");
        await login.waitFor();
        assert.equal(await draft.inputValue(), text);
        await electron.evaluate(() => {
          delete globalThis.authURL;
        });
      }
      console.info("title bar login cancelled by click and Escape without losing draft");
      await login.click();
      await cancel.waitFor();
    } else {
      await page.locator(".desktop-environment").click();
      await page.getByText("登录并选择远程设备").click();
    }
  }
  let url;
  for (let i = 0; i < 60 && !url; i++) {
    url = await electron.evaluate(() => globalThis.authURL);
    await wait(50);
  }
  assert.equal(new URL(url).origin, origin);
  const consent = await fetch(url, { redirect: "manual" });
  assert.equal(consent.status, 303);
  const payload = new URL(consent.headers.get("location"), origin).searchParams.get("desktop");
  const approval = JSON.parse(payload);
  assert.equal(!!approval.device_request, !remoteOnly);
  if (approval.device_request) {
    const info = await fetch(origin + "/api/device-login?request=" + approval.device_request, { headers }).then((r) =>
      r.json(),
    );
    assert.equal(info.profileId, first.profile);
    const noReview = await fetch(origin + "/desktop/authorize", { method: "POST", headers, body: payload });
    assert.equal(noReview.status, 409);
    approval.review = { accountId: account.id, thumbprint: info.thumbprint };
  }
  if (process.env.AGENTBOT_CHROME_CHANNEL) {
    const chrome = await chromium.launch({ channel: process.env.AGENTBOT_CHROME_CHANNEL, headless: true });
    cleanup.unshift(() => chrome.close());
    const browser = await chrome.newContext();
    const newSession = process.env.AGENTBOT_TEST_BROWSER_SIGNIN === "1";
    if (!newSession)
      await browser.addCookies([{ name: "agentbot-dev-session", value: token, url: origin, httpOnly: true }]);
    const signInPage = await browser.newPage();
    signInPage.setDefaultTimeout(12000);
    await signInPage.goto(url);
    if (newSession) await signInPage.locator("#oidc-login").click();
    await signInPage.getByText("已收到授权", { exact: false }).waitFor();
    console.info("browser returned automatically without a confirmation click");
  } else {
    const auth = await fetch(origin + "/desktop/authorize", {
      method: "POST",
      headers,
      body: JSON.stringify(approval),
    });
    assert.equal(auth.status, 200);
    const { redirectUri } = await auth.json();
    const wrong = new URL(redirectUri);
    wrong.searchParams.set("state", "bad");
    assert.equal((await fetch(wrong)).status, 400);
    assert.equal((await fetch(redirectUri)).status, 200);
  }
  if (initialLogin || !remoteOnly) {
    for (let i = 0; i < 150 && !hostConnection.loginState.signedIn; i++) await wait(100);
    assert.equal(hostConnection.accountId, account.id);
    console.info("default Profile registered in one desktop login");
  }
  if (initialLogin) {
    for (let i = 0; i < 100 && electron.windows().length < 2; i++) await wait(80);
    page = electron.windows().find((w) => w !== launcher);
    observe(page);
    await page.waitForFunction(() => document.querySelector("agentbot-workspace")?.sessions?.csrf);
    await page.evaluate(() => document.querySelector("agentbot-workspace").sessions.openNewTask());
    await page.locator("textarea[aria-label='发送给 Agent 的消息']").fill(text);
  }
  if (toolbarLogin) {
    await page.locator('.dt-account[data-mode="signed-in"]').waitFor();
    assert.equal(await page.locator("textarea[aria-label='发送给 Agent 的消息']").inputValue(), text);
  }
  if (initialLogin || toolbarLogin) {
    const environment = page.locator(".desktop-environment");
    assert.equal(await environment.innerText(), "本机");
    await environment.click();
    await page.locator(".desktop-environments").getByText("远程设备", { exact: true }).click();
  }
  const deviceButton = page.locator(".desktop-environments").getByText("Desktop Test", { exact: true });
  if (!remoteOnly) await deviceButton.waitFor();
  if (!remoteOnly && !initialLogin && !toolbarLogin) {
    const placement = await page.evaluate(() => {
      const bounds = (s) => document.querySelector(s).getBoundingClientRect();
      const badge = bounds(".desktop-environment"),
        project = bounds(".session-draft-project"),
        menu = bounds(".desktop-environments");
      return (
        badge.right <= project.left &&
        menu.bottom <= badge.top &&
        menu.top >= 0 &&
        menu.left >= 0 &&
        menu.right <= innerWidth
      );
    });
    assert.equal(placement, true);
    const colors = await page.evaluate(() => {
      const panel = document.querySelector(".desktop-environments");
      const app = document.querySelector("agentbot-workspace");
      const original = app.themePreference;
      const values = ["light", "dark"].map((theme) => {
        app.themePreference = theme;
        app.applyTheme();
        const { backgroundColor, color } = getComputedStyle(panel);
        return { backgroundColor, color, scheme: getComputedStyle(panel).colorScheme };
      });
      app.themePreference = original;
      app.applyTheme();
      return values;
    });
    console.info("selector contrast", colors);
    assert.notEqual(colors[0].backgroundColor, colors[1].backgroundColor);
    assert.ok(colors.every((c) => c.backgroundColor !== c.color && c.backgroundColor !== "rgba(0, 0, 0, 0)"));
  }
  if (!remoteOnly) await deviceButton.click();
  const remoteWindow = () => electron.windows().find((w) => w !== page && w !== launcher);
  for (let i = 0; i < 100 && !remoteWindow(); i++) await wait(100);
  const other = remoteWindow();
  assert.ok(other);
  observe(other);
  if (remoteOnly) {
    await other.waitForFunction(() => document.querySelector("agentbot-workspace")?.sessions?.csrf);
    await other.evaluate(() => document.querySelector("agentbot-workspace").sessions.openNewTask());
    await other.locator("textarea[aria-label='发送给 Agent 的消息']").fill(text);
    assert.ok(!fs.existsSync(path.join(root, "unconfigured", "config.yaml")));
    console.info("Remote only, no local Host OK");
  }
  await other.waitForFunction(
    (value) => document.querySelector("agentbot-workspace")?.sessions?.input?.value === value,
    text,
  );
  assert.equal(await other.locator(".desktop-environment").innerText(), "Desktop Test");
  await checkTitlebar(electron, other, { remote: true });
  assert.equal(await other.evaluate(() => document.cookie), "");
  assert.equal(sent.length, 0);
  await other.waitForFunction(() => document.querySelector("agentbot-workspace").sessions.newDraft.agent === "remote");
  await other.evaluate(() => {
    const s = document.querySelector("agentbot-workspace").sessions;
    const fetch = s.fetch.bind(s);
    window.confirm = () => true;
    window.created = window.recovered = 0;
    s.fetch = async (route, options) => {
      const value = await fetch(route, options);
      if (route === "/tasks" && options?.body && !window.created++) throw new TypeError("lost creation response");
      if (route === "/task-creation") window.recovered++;
      return value;
    };
    s.submit("send");
  });
  for (let n = 0; n < 110 && !sent.length; n++) await wait(80);
  assert.equal(sent.length, 1);
  assert.deepEqual(await other.evaluate(() => [window.created, window.recovered]), [1, 1]);
  assert.equal(sent[0].name, "remote");
  assert.equal(sent[0].text, text);
  assert.equal(first.store.getSession(sent[0].id), undefined);
  if (!remoteOnly)
    assert.equal(await page.evaluate(() => document.querySelector("agentbot-workspace").sessions.input.value), text);
  await other.waitForFunction(() => document.querySelector("agentbot-workspace").sessions.task?.agent === "remote");
  assert.equal(await other.locator(".desktop-environment").isDisabled(), true);
  const size = process.env.AGENTBOT_TEST_LARGE_UPLOAD === "1" ? 50 * 1024 * 1024 : 6;
  const attachment = await other.evaluate(
    async ({ task, size }) => {
      const sessions = document.querySelector("agentbot-workspace").sessions;
      const body = {
        task,
        request: crypto.randomUUID(),
        action: "send",
        text: "file",
        files: [{ name: "hello.txt", data: btoa("x".repeat(size)) }],
      };
      return sessions.fetch("/operation", { body, timeout: 120000 });
    },
    { task: sent[0].id, size },
  );
  assert.equal(sent.length, 2, JSON.stringify(attachment));
  assert.equal(fs.statSync(sent[1].files[0].filePath).size, size);
  if (size > 6) {
    const status = await other.evaluate(
      async ({ task, size }) => {
        const s = document.querySelector("agentbot-workspace").sessions;
        const body = {
          task,
          request: crypto.randomUUID(),
          action: "send",
          text: "reject",
          files: [{ name: "large.txt", data: btoa("x".repeat(size + 1)) }],
        };
        return s.fetch("/operation", { body, timeout: 120000 }).then(
          () => 200,
          (error) => error.status || 0,
        );
      },
      { task: sent[0].id, size },
    );
    assert.ok(status !== 200);
    assert.equal(sent.length, 2);
    console.info("50 MiB accepted, oversized upload rejected", status);
  }
  const fileUrl = second.viewer.createFileUrl(path.join(second.home, "README.md"));
  const viewer = await other.evaluate(async (href) => {
    const t = window.agentbotDesktop.context.target;
    const d = window.agentbotDesktop.context.device;
    const url = new URL(href);
    const path = url.pathname.slice(url.pathname.indexOf("/preview/"));
    const frame = document.createElement("iframe");
    frame.id = "test-viewer";
    frame.src = "/api/devices/" + d.id + "/profiles/" + encodeURIComponent(d.profileId) + path + url.search;
    document.body.append(frame);
    await new Promise((resolve) => (frame.onload = resolve));
    return [!!frame.contentWindow.agentbotDesktop, t.remote];
  }, fileUrl);
  assert.deepEqual(viewer, [false, true]);
  await other.frameLocator("#test-viewer").getByText("remote", { exact: true }).first().waitFor({ state: "attached" });
  await other.evaluate(() => document.querySelector("#test-viewer").remove());
  console.info("attachment upload and sandboxed viewer OK");
  await openTerminal(other);
  const terminal = other.frameLocator(".workspace-terminal-frame");
  await terminal.locator(".xterm-helper-textarea").waitFor({ state: "attached" });
  await terminal.locator(".xterm-helper-textarea").focus();
  await other.keyboard.type("desktop-pty");
  const frame = other.frames().find((f) => f.url().includes("/terminal/"));
  await frame.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent.includes("desktop-pty"), null, {
    timeout: 7000,
  });
  const transport = await other.evaluate(() => document.querySelector("agentbot-workspace").sessions.stream.transport);
  console.info("remote terminal OK", transport);
  assert.equal(transport, process.env.AGENTBOT_TEST_RELAY === "1" ? "relay" : "webrtc");
  second.setCommandStatus("running");
  const requestExit = (p) => p.evaluate(() => window.agentbotDesktop.desktopAction("quit"));
  const confirm = other.locator("dialog.dt-exit[open]");
  await requestExit(other);
  await confirm.waitFor();
  assert.equal(await other.evaluate(() => document.activeElement.className), "dt-exit-back");
  await other.keyboard.press("Escape");
  await confirm.waitFor({ state: "detached" });
  await terminal.locator(".xterm-helper-textarea").focus();
  await other.keyboard.type("-after-cancel");
  await frame.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent.includes("-after-cancel"));
  console.info("cancelled exit kept the remote terminal connected");
  if (initialLogin && process.platform === "win32") {
    const registered = hostConnection.registeredDeviceId;
    await page.evaluate((value) => {
      const s = document.querySelector("agentbot-workspace").sessions;
      if (!s.newDraft) s.openNewTask();
      s.input.value = value;
      s.input.dispatchEvent(new Event("input", { bubbles: true }));
      s.addDraftAttachments(s.newDraft.id, [
        { file: new File(["attachment content"], "notes.txt", { type: "text/plain" }) },
        { reference: { kind: "chat", quote: "quoted text" } },
        { annotation: { kind: "chat", quote: "original", note: "review comment" } },
      ]);
    }, text);
    const task = await other.evaluate(() => document.querySelector("agentbot-workspace").sessions.task.id);
    const message = "task draft " + randomUUID();
    await other.locator("textarea[aria-label='发送给 Agent 的消息']").fill(message);
    await other.evaluate(async () => {
      const api = window.agentbotDesktop;
      const target = (await api.list()).targets.find((t) => !t.remote && t.online);
      await api.select(target.key, {});
    });
    const localDialog = page.locator("dialog.dt-exit[open]");
    const layout = { pinned: ["theme", "files"], more: ["wishes", "network", "pet"] };
    await page.evaluate((value) => window.agentbotDesktop.desktopAction("toolbar", value), layout);
    await electron.evaluate(({ app }) => app.quit());
    await localDialog.waitFor();
    await requestExit(page);
    assert.equal(await localDialog.count(), 1);
    await localDialog.locator(".dt-exit-back").click();
    await localDialog.waitFor({ state: "detached" });
    console.info("a running command in a background window prompted once");
    await requestExit(page);
    await localDialog.waitFor();
    const closed = electron.waitForEvent("close", { timeout: 12000 });
    await localDialog
      .locator(".dt-exit-leave")
      .click()
      .catch(() => {});
    await closed;
    electron = await launch();
    page = await electron.firstWindow({ timeout: 15000 });
    await page.waitForSelector(".desktop-environment", { timeout: 12000 });
    assert.equal(await page.locator(".desktop-environment").innerText(), "本机");
    assert.equal(await page.locator("#login").count(), 0);
    assert.equal(hostConnection.registeredDeviceId, registered);
    assert.equal((await page.evaluate(() => window.agentbotDesktop.desktopAction("state"))).signedIn, true);
    console.info("persisted desktop login opened default profile instead of previous remote target");
    assert.deepEqual(
      await page.evaluate(async () => (await window.agentbotDesktop.desktopAction("state")).toolbar),
      layout,
    );
    await page.waitForFunction(
      (value) => {
        const s = document.querySelector("agentbot-workspace")?.sessions;
        return s?.newDraft && s.input.value === value && s.images(s.newDraft.id).length === 3;
      },
      text,
      { timeout: 12000 },
    );
    assert.deepEqual(
      await page.evaluate(async () => {
        const s = document.querySelector("agentbot-workspace").sessions;
        const [attachment, reference, annotation] = s.images(s.newDraft.id);
        return [
          attachment.file.name,
          await attachment.file.text(),
          reference.reference.quote,
          annotation.annotation.note,
        ];
      }),
      ["notes.txt", "attachment content", "quoted text", "review comment"],
    );
    const opening = electron.waitForEvent("window", { timeout: 15000 });
    await page.evaluate(async () => {
      const api = window.agentbotDesktop;
      const target = (await api.list()).targets.find((t) => t.remote && t.online);
      await api.select(target.key, {});
    });
    const restored = await opening;
    await restored.waitForFunction(
      ({ task, message }) => {
        const s = document.querySelector("agentbot-workspace")?.sessions;
        return s?.task?.id === task && s.input.value === message;
      },
      { task, message },
      { timeout: 15000 },
    );
    console.info("local new draft, attachment, reference, annotation and remote task draft restored");
    await electron.evaluate(({ app }) => app.exit(0)).catch(() => undefined);
    await electron.close().catch(() => undefined);
    const cliAccount=new ProfileCloud(origin,vault,()=>{});
    assert.equal(cliAccount.signedIn,true);
    assert.equal((await cliAccount.status()).accountId,hostConnection.accountId);
    electron = await launch("fresh-client");
    page = await electron.firstWindow({ timeout: 15000 });
    await page.locator('.dt-account[data-mode="signed-in"]').waitFor({ timeout: 14000 });
    assert.equal(await page.locator(".workspace-account-toggle").count(), 1);
    assert.equal(await page.locator(".dt-extras .workspace-account-toggle,#login").count(), 0);
    const shared = await page.evaluate(() => window.agentbotDesktop.list());
    assert.equal(shared.signedIn, true);
    assert.equal(shared.remoteAccess, true);
    assert.equal(await page.locator(".dt-account").getAttribute("data-name"), hostConnection.loginState.account.name);
    await page.waitForFunction(() => document.querySelector("agentbot-workspace")?.sessions?.csrf);
    await page.evaluate(() => document.querySelector("agentbot-workspace").sessions.openNewTask());
    await page.locator(".desktop-environment").click();
    await page.locator(".desktop-environments").getByText("远程设备", {exact:true}).waitFor();
    await page.keyboard.press("Escape");
    console.info("fresh desktop session picked up the signed-in local account without a second login");
  }
  if (toolbarLogin) {
    await page.locator(".dt-account").click();
    await page.locator(".workspace-account-menu:popover-open").getByText("退出登录", { exact: true }).click();
    await page.locator("dialog.workspace-account-dialog[open]").getByText("退出登录", { exact: true }).click();
  } else await page.evaluate(() => window.agentbotDesktop.logout());
  if (!remoteOnly) await page.locator('.dt-account[data-mode="login"]').waitFor();
  assert.equal(hostConnection.loginState.signedIn, false);
  await wait(500);
  assert.equal(other.isClosed(), true);
  assert.ok(cloud.store.session(token));
  assert.equal((await page.evaluate(() => window.agentbotDesktop.list())).signedIn, false);
  if (!remoteOnly) {
    await page.evaluate(async () => {
      const s = document.querySelector("agentbot-workspace").sessions;
      if (s.newDraft) s.leaveDraft(false);
      await s.choose("existing-task");
    });
    await openTerminal(page);
    await page
      .frameLocator(".workspace-terminal-frame")
      .locator(".xterm-helper-textarea")
      .waitFor({ state: "attached" });
    await page.locator("textarea[aria-label='发送给 Agent 的消息']").fill("idle with a draft");
    const closed = electron.waitForEvent("close", { timeout: 10000 });
    await requestExit(page).catch(() => {});
    await closed;
    console.info("idle terminal and unsent draft exited without a prompt");
  }
  assert.deepEqual(errors, []);
  console.info("desktop login, target switching and first message OK");
} catch (error) {
  for (const p of electron?.windows() ?? [])
    for (const f of p.frames())
      console.warn(
        await f
          .evaluate(() => ({
            path: location.pathname,
            text: document.body?.innerText.slice(-300),
            preload: !!window.agentbotDesktop,
          }))
          .catch(() => null),
      );
  console.warn(errors, error);
  throw error;
} finally {
  if (electron) await electron.evaluate(({ app }) => app.exit(0)).catch(() => undefined);
  await electron?.close().catch(() => undefined);
  for (const fn of cleanup) await fn();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
