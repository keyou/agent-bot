import assert from "node:assert/strict";

export async function openTerminal(page) {
  await page.locator(".dt-main").click();
  await page.getByRole("menuitem", { name: "视图", exact: true }).click();
  await page.getByRole("menuitemcheckbox", { name: "终端", exact: true }).click();
}

export async function checkTitlebar(electron, page, { launcher = false, remote = false } = {}) {
  const bar = page.locator(".dt-bar");
  const main = bar.locator(".dt-main");
  await main.waitFor();
  assert.equal(await bar.locator(".dt-logo, .dt-terminal, [data-tool=terminal]").count(), 0);
  const apple = process.platform === "darwin";
  if (!apple) {
    assert.equal(await electron.evaluate(({ Menu }) => Menu.getApplicationMenu() === null), true);
    assert.equal(await bar.locator(".dt-buttons button").count(), 3);
  }
  assert.equal(await bar.evaluate((node) => getComputedStyle(node).appRegion), "drag");
  assert.equal(await main.evaluate((node) => getComputedStyle(node).appRegion), "no-drag");
  const invalid = await page.evaluate(async () => {
    try {
      await window.agentbotDesktop.windowAction("unregistered-action");
      return false;
    } catch {
      return true;
    }
  });
  assert.equal(invalid, true);
  const esc = () => page.keyboard.press("Escape");
  const menu = page.locator('.dt-menu[aria-label="AgentBot Workspace"]');
  await main.click();
  await menu.waitFor();
  await menu.getByRole("menuitem", { name: "视图", exact: true }).hover();
  const view = page.locator('.dt-menu[aria-label="视图"]');
  await view.waitFor();
  assert.equal(await view.getByText("实际大小").isVisible(), true);
  await esc();
  await esc();
  await menu.waitFor({ state: "hidden" });
  const account = bar.locator(".dt-account");
  if (launcher) {
    assert.equal(await account.count(), 0);
    return;
  }
  await account.waitFor();
  assert.equal(await account.evaluate((node) => getComputedStyle(node).appRegion), "no-drag");
  assert.equal(await bar.locator(".dt-device, .desktop-environment, .dt-center, .dt-heading, kbd").count(), 0);
  const search = bar.locator(".dt-start .open-command-palette");
  assert.equal(await search.innerText(), "");
  assert.equal(await search.locator("svg").isVisible(), true);
  assert.equal(await bar.locator(".workspace-title").isVisible(), false);
  if (remote) {
    assert.equal(await account.getAttribute("data-mode"), "signed-in");
    await bar.getByRole("button", { name: "账号与设备", exact: true }).click();
    await page.locator(".workspace-account-menu:popover-open").getByText("退出登录", { exact: true }).waitFor();
    assert.equal(await page.getByRole("menuitem", { name: "选择执行环境" }).count(), 0);
    await esc();
    return;
  }
  assert.equal(await account.innerText(), "登录");
  // Hidden test windows do not poll for pet updates. Load the real home after the title bar mounts.
  await page.evaluate(async () => {
    const life = document.querySelector("agentbot-workspace").sessions.pet.life;
    life.receive(await life.request({ op: "open" }));
  });
  const home = bar.locator(".pet-sill");
  await home.waitFor();
  assert.equal(await home.evaluate((node) => getComputedStyle(node).appRegion), "no-drag");
  await checkTitlebarLayout(page);
  if (process.platform === "win32") {
    const original = await page.evaluate(() => document.querySelector("agentbot-workspace").themePreference);
    for (const preference of ["dark", "light", null, original]) {
      await page.evaluate((value) => {
        const app = document.querySelector("agentbot-workspace");
        app.themePreference = value;
        app.applyTheme();
      }, preference);
      await page.evaluate(() => window.agentbotDesktop.desktopAction("state"));
      assert.equal(await electron.evaluate(({ nativeTheme }) => nativeTheme.themeSource), preference || "system");
    }
  }
  await main.focus();
  await page.keyboard.press("Enter");
  await menu.waitFor();
  await menu.locator("button").filter({ hasText: "桌面设置" }).focus();
  await page.keyboard.press("ArrowRight");
  const prefs = page.locator('.dt-menu[aria-label="桌面设置"]');
  await prefs.waitFor();
  const flag = prefs.getByRole("menuitemcheckbox", { name: "桌面通知" });
  assert.equal(await flag.getAttribute("aria-checked"), "true");
  await flag.click();
  assert.equal(
    await page.evaluate(async () => (await window.agentbotDesktop.desktopAction("state")).notifications),
    false,
  );
  await page.evaluate(() => window.agentbotDesktop.desktopAction("notifications", true));
  await bar.locator(".dt-status").click();
  await page.locator(".dt-extras:popover-open").waitFor();
  await esc();
  await page.locator(".dt-extras:popover-open").waitFor({ state: "hidden" });
  const palette = page.locator("#" + (await search.getAttribute("aria-controls")));
  for (const open of [() => search.click(), () => page.keyboard.press(apple ? "Meta+p" : "Control+p")]) {
    await open();
    await palette.waitFor();
    await esc();
    await palette.waitFor({ state: "hidden" });
  }
  await page.locator(".session-new-draft-tools .desktop-environment").click();
  const popup = page.locator(".desktop-environments");
  await popup.getByText("本机", { exact: true }).waitFor();
  const box = await popup.boundingBox();
  assert.ok(box.y + box.height <= (await page.locator(".desktop-environment").boundingBox()).y);
  await esc();
  await popup.waitFor({ state: "detached" });
  const initialWidth = await page.evaluate(() => window.innerWidth);
  await page.evaluate(() => window.agentbotDesktop.windowAction("zoomIn"));
  await page.waitForFunction((width) => window.innerWidth < width, initialWidth);
  await checkTitlebarLayout(page);
  await page.evaluate(() => window.agentbotDesktop.windowAction("resetZoom"));
  await page.waitForFunction((width) => window.innerWidth === width, initialWidth);
  assert.equal(await bar.locator(".workspace-account-toggle").count(), 1);
  assert.equal(await bar.locator(".dt-extras .workspace-account-toggle").count(), 0);
  const tool = (key) => bar.locator('[data-tool="' + key + '"]');
  const drag = async (name, dest, after = false) => {
    if (!(await tool(name).isVisible())) {
      await bar.locator(".dt-status").click();
      await bar.locator('.dt-status[aria-expanded="true"]').waitFor();
    }
    await tool(name).hover();
    const from = await tool(name).boundingBox();
    assert.ok(from, name);
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2 + 8, { steps: 3 });
    await page.locator(".dt-extras:popover-open").waitFor();
    const to = await tool(dest).boundingBox();
    assert.ok(to, dest);
    await page.mouse.move(to.x + (after ? to.width - 4 : 4), to.y + to.height / 2, { steps: 8 });
    await page.mouse.up();
    return page.evaluate(async () => (await window.agentbotDesktop.desktopAction("state")).toolbar);
  };
  assert.deepEqual((await drag("theme", "files")).pinned, ["theme", "files"]);
  assert.deepEqual((await drag("files", "theme")).pinned, ["files", "theme"]);
  assert.deepEqual((await drag("theme", "network")).pinned, ["files"]);
  const order = (await drag("network", "theme")).more;
  assert.equal(order.indexOf("network") + 1, order.indexOf("theme"));
  assert.deepEqual((await drag("theme", "files", true)).pinned, ["files", "theme"]);
  await page.evaluate(() =>
    window.agentbotDesktop.desktopAction("toolbar", { pinned: ["files"], more: [] }),
  );
  await esc();
  assert.equal(await page.locator(".dt-bar").count(), 1);
  if (!apple) {
    const window = await electron.browserWindow(page);
    await window.evaluate(({ webContents }) => {
      for (const type of ["keyDown", "keyUp"]) webContents.sendInputEvent({ type, keyCode: "F", modifiers: ["alt"] });
    });
    await window.dispose();
    await menu.waitFor();
    await esc();
    await bar.evaluate((el) =>
      el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 250, clientY: 24 })),
    );
    await page.locator('.dt-menu[aria-label="窗口操作"]').getByText("关闭窗口").waitFor();
    await esc();
  }
}

export async function checkTitlebarLayout(page) {
  const metrics = await page.evaluate(() => {
    const rect = (s) => document.querySelector(s).getBoundingClientRect();
    const start = rect(".dt-start"),
      end = rect(".dt-end"),
      bar = rect(".dt-bar"),
      home = rect(".pet-sill");
    const controls = [
      ...document.querySelectorAll(".dt-bar :is(.dt-button, .pet-sill, .dt-tools button, .open-command-palette)"),
    ];
    return {
      innerWidth,
      height: bar.height,
      aligned: controls.every((button) => {
        const r = button.getBoundingClientRect();
        return (
          !r.width || (r.top >= bar.top && r.bottom <= bar.bottom && r.left >= bar.left && r.right <= bar.right + 0.1)
        );
      }),
      homeFits: home.width >= 38 && home.right <= end.left && home.left >= rect(".open-command-palette").right,
      gap: end.left - start.right,
      search: rect(".open-command-palette").width,
      login: rect(".dt-account span").width,
      loginFits: rect(".dt-account").right <= end.right && rect(".dt-account span").right <= rect(".dt-account").right,
      end: end.right,
    };
  });
  assert.ok(metrics.gap >= 8 && metrics.end <= metrics.innerWidth + 1, JSON.stringify(metrics));
  assert.ok(metrics.aligned && metrics.homeFits, JSON.stringify(metrics));
  assert.ok(metrics.login > 20 && metrics.loginFits, JSON.stringify(metrics));
  assert.ok(
    metrics.search >= 24 && metrics.search <= 36 && Math.abs(metrics.height - 44) < 0.05,
    JSON.stringify(metrics),
  );
}
