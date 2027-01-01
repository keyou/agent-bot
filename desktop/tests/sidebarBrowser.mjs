import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";

export async function checkSidebarBrowser(electron, page) {
  const requests = [];
  const server = createServer((req, res) => {
    requests.push({ path: req.url, window: req.headers["x-agentbot-window"], auth: req.headers.authorization });
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "frame-ancestors 'none'",
      "X-Frame-Options": "DENY",
      "Set-Cookie": "sidebar=ok; Path=/; SameSite=Strict",
    });
    const title = req.url === "/next" ? "Second" : "First";
    res.end("<title>" + title + '</title><a href="/next">Next</a><input id="search">');
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const origin = "http://127.0.0.1:" + server.address().port;
    const browser = () =>
      electron.evaluate(async ({ BrowserWindow }, origin) => {
        for (const w of BrowserWindow.getAllWindows()) {
          const page = w.contentView.children.find((child) => child.webContents?.getURL().startsWith(origin + "/"));
          if (!page) continue;
          const web = page.webContents;
          return {
            visible: page.getVisible(),
            bounds: page.getBounds(),
            isolated: web.session !== w.webContents.session,
            state: await web.executeJavaScript(
              "({top: self === top, bridge: typeof window.agentbotDesktop, node: typeof process, require: typeof require, cookie: document.cookie, title: document.title})",
            ),
          };
        }
      }, origin);
    const visible = async (expected) => {
      for (let i = 0; i < 75; i++) {
        if ((await browser())?.visible === expected) return;
        await wait(80);
      }
      assert.equal((await browser())?.visible, expected);
    };
    await page.evaluate((url) => document.querySelector("agentbot-workspace").openQuoteWeb(url), origin + "/");
    await page.waitForFunction(
      () =>
        document.querySelector(".tab-name") &&
        document.querySelector("agentbot-workspace").filesPanel.addressPicker?.tab?.pageTitle === "First",
    );
    const initial = await browser();
    assert.ok(initial.visible && initial.isolated);
    assert.deepEqual(initial.state, {
      top: true,
      bridge: "undefined",
      node: "undefined",
      require: "undefined",
      cookie: "sidebar=ok",
      title: "First",
    });
    assert.equal(await page.locator("iframe.workspace-frame:not([hidden]),.frame-hint:visible").count(), 0);
    assert.equal(await page.evaluate(() => document.cookie.includes("sidebar=ok")), false);
    const rect = await page.locator(".desktop-browser-slot").boundingBox();
    for (const key of ["x", "y", "width", "height"]) assert.ok(Math.abs(initial.bounds[key] - rect[key]) < 2, key);
    const site = electron.windows().find((w) => w.url() === origin + "/");
    assert.ok(site);
    await site.getByRole("link", { name: "Next" }).click();
    const at = (path) =>
      page.waitForFunction(
        (url) => document.querySelector("agentbot-workspace").filesPanel.addressInput.value === url,
        origin + path,
      );
    await at("/next");
    await page.locator(".navigation-back:visible").click();
    await at("/");
    await page.locator(".navigation-forward:visible").click();
    await at("/next");
    await page.locator(".refresh-address:visible").click();
    for (let i = 0; i < 60 && requests.filter((r) => r.path === "/next").length < 2; i++) await wait(70);
    assert.ok(requests.filter((r) => r.path === "/next").length >= 2);
    assert.ok(requests.every((r) => !r.window && !r.auth));
    await page.evaluate(() => {
      const modal = document.createElement("dialog");
      modal.id = "sidebar-test";
      document.body.append(modal);
      modal.showModal();
    });
    await visible(false);
    await page.evaluate(() => document.querySelector("#sidebar-test").remove());
    await visible(true);
    await page.evaluate(() => document.querySelector("agentbot-workspace").filesPanel.openNew());
    await visible(false);
    await page.locator('[data-kind="web"] .tab-name').filter({ hasText: "Second" }).first().click();
    await visible(true);
    await at("/next");
    await page.evaluate(() => {
      const files = document.querySelector("agentbot-workspace").filesPanel;
      files.removeTabs([files.tabs.get(files.activeKey)]);
    });
    await visible(undefined);
    console.info("sidebar browser: top-level navigation, isolation, history, overlays, tab restore and disposal OK");
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
