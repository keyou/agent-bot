import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { setupHtml } from "../installer/build.mjs";

test("installer UI uses native state and keeps the current tip after installation", async (t) => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 928, height: 536 }, reducedMotion: "reduce" });
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("request", (req) => { if (!req.url().startsWith("data:")) errors.push(req.url()); });
  await page.clock.install();
  await page.evaluate(() => {
    window.requests = [];
    window.chrome.webview = {
      postMessage(message) { window.requests.push(message); },
      addEventListener(type, callback) { if (type === "message") window.receive = (data) => callback({ data }); },
    };
  });
  await page.setContent(setupHtml());
  const send = (data) => page.evaluate((value) => window.receive(value), data);
  const last = () => page.evaluate(() => window.requests.at(-1));
  const click = (selector) => page.locator(selector).click({ timeout: 3000 });
  const ready = { type: "ready", path: "D:\\Apps\\工作台", shortcut: true, login: false, version: "1.0.1", complete: true };
  assert.deepEqual(await last(), { action: "ready" });
  const tip = async (index) => {
    const article = page.locator(".tip-copy article").nth(index);
    assert.equal(await article.getAttribute("aria-hidden"), "false");
    assert.equal(await page.locator("#pager button").nth(index).getAttribute("aria-pressed"), "true");
    assert.equal(await page.locator(".example").nth(index).isVisible(), true);
    assert.equal(await page.locator(".example:visible").count(), 1);
  };
  for (const theme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme: theme });
    await send(ready);
    assert.deepEqual(await page.evaluate(() =>
      [document.documentElement, document.body].map((el) => getComputedStyle(el).backgroundColor)
    ), ["rgba(0, 0, 0, 0)", "rgba(0, 0, 0, 0)"]);
    assert.deepEqual(await page.locator("#window").evaluate((el) => [
      getComputedStyle(el).borderRadius,
      getComputedStyle(el, "::after").borderRadius,
      getComputedStyle(el).overflow,
    ]), ["16px", "16px", "hidden"]);
    await click("#home [data-action=options]");
    await click("[data-action=browse]");
    assert.deepEqual(await last(), { action: "browse", path: ready.path });
    const path = "D:\\测试目录\\AgentBot Workspace";
    await send({ type: "folder", path });
    assert.deepEqual(await last(), { action: "check", path });
    await send({ type: "check", path, hint: "需要 370 MB", valid: true });
    assert.equal(await page.locator("#path-hint").textContent(), "需要 370 MB");
    await click("#shortcut");
    await click("#login");
    await click("#options [data-action=begin]");
    const install = { action: "install", path, shortcut: false, login: true };
    assert.deepEqual(await last(), install);
    await send({ type: "error", title: "空间不足", detail: "请清理磁盘后重试。" });
    assert.equal(await page.locator("#error-title").innerText(), "空间不足");
    await click("[data-action=retry]");
    assert.deepEqual(await last(), install);
    await send({ type: "progress", phase: "正在解压", percent: 53 });
    assert.equal(await page.locator("#chrome button:visible").count(), 1);
    assert.equal(await page.locator("#chrome button:visible").getAttribute("data-action"), "minimize");
    await page.keyboard.press("Escape");
    assert.deepEqual(await last(), install);
    await tip(0);
    await page.clock.fastForward(5100);
    await tip(1);
    await page.clock.fastForward(5100);
    await tip(2);
    assert.equal(await page.locator("#percent").innerText(), "53%");
    await send({ type: "complete" });
    await page.clock.fastForward(30000);
    await tip(2);
    assert.deepEqual(await last(), install);
    assert.equal(await page.locator("#pager button").count(), 8);
    for (let i = 0; i < 8; i++) {
      await page.locator("#pager button").nth(i).click();
      await tip(i);
      const picture = await page.locator(".examples").boundingBox();
      const text = await page.locator("#features").boundingBox();
      assert(text.x + text.width <= picture.x);
      assert(text.y + text.height <= (await page.locator("#meta").boundingBox()).y);
    }
    await page.keyboard.press("ArrowRight");
    await tip(0);
    await click("[data-action=launch]");
    assert.deepEqual(await last(), { action: "launch" });
  }
  await send({ ...ready, previous: "1.0.0", complete: false, login: true, shortcut: false });
  assert.equal(await page.locator("#edition").innerText(), "客户端版");
  assert.match(await page.locator("#detected").innerText(), /1\.0\.0/);
  await click("#home [data-action=options]");
  assert.equal(await page.locator("#folder-input").isEditable(), false);
  assert.equal(await page.locator("#login").isChecked(), true);
  assert.equal(await page.locator("#shortcut").isChecked(), false);
  assert.deepEqual(errors, []);
});
