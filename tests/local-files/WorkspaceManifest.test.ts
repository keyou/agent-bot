import fs from "node:fs/promises";
import net, { type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { parseHTML } from "linkedom";
import { afterEach, expect, test } from "vitest";
import { CloudServer } from "../../src/cloud/CloudServer.js";
import { LocalFileViewerServer } from "../../src/local-files/LocalFileViewerServer.js";
import { isBrowserPortAllowed } from "../../src/utils/browserPort.js";
import type { workspaceManifest } from "../../src/local-files/WorkspaceManifest.js";

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
async function directory() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "agentbot-install-"));
  cleanup.push(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}
async function freePort(): Promise<number> {
  const server = net.createServer(); await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port; await new Promise<void>(resolve => server.close(() => resolve()));
  return isBrowserPortAllowed(port) ? port : freePort();
}

async function expectTransparentIcon(bytes: Buffer) {
  const { data, info: { width, height } } = await sharp(bytes).ensureAlpha().extractChannel("alpha").raw().toBuffer({ resolveWithObject: true });
  expect([data[0], data[width - 1], data[data.length - width], data.at(-1)]).toEqual([0, 0, 0, 0]);
  expect(data[Math.floor(height / 2) * width + Math.floor(width / 2)]).toBe(255);
}

async function manifestAt(origin: string, scope: string, start: string) {
  const url = origin + scope + "manifest.webmanifest", response = await fetch(url);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("application/manifest+json");
  expect(response.headers.get("cache-control")).toBe("no-cache");
  expect(response.headers.get("set-cookie")).toBeNull();
  const manifest = await response.json() as ReturnType<typeof workspaceManifest>;
  expect(manifest).toMatchObject({ id: start, start_url: start, scope, display: "standalone" });
  expect(manifest.icons[0]).toMatchObject({ type: "image/svg+xml", sizes: "any" });
  expect(manifest.icons.every(icon => icon.purpose === "any")).toBe(true);
  expect(manifest.icons.map(icon => icon.sizes))
    .toEqual(["any", "48x48", "96x96", "128x128", "192x192", "256x256", "384x384", "512x512", "1024x1024"]);
  expect(new URL(manifest.start_url, url).search).toBe("");
  const head = await fetch(url, { method: "HEAD" });
  expect(head.status).toBe(200);
  expect(await head.text()).toBe("");
  expect(head.headers.get("content-length")).toBe(response.headers.get("content-length"));
  for (const icon of manifest.icons) {
    const image = await fetch(new URL(icon.src, url));
    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toBe(icon.type);
    const bytes = Buffer.from(await image.arrayBuffer());
    await expectTransparentIcon(bytes);
    const metadata = await sharp(bytes).metadata();
    if (icon.type === "image/svg+xml") {
      expect(icon.sizes).toBe("any"); expect(metadata.format).toBe("svg");
      expect(bytes).toEqual(await fs.readFile(new URL("../../assets/kaka.svg", import.meta.url)));
    } else expect(`${metadata.width}x${metadata.height}`).toBe(icon.sizes);
  }
  const touch = await fetch(origin + scope + "assets/app-icon-touch.png");
  const touchBytes = Buffer.from(await touch.arrayBuffer());
  expect((await sharp(touchBytes).metadata()).width).toBe(180);
  await expectTransparentIcon(touchBytes);
  const responseIcon = await fetch(origin + scope + "assets/agent-bot.ico");
  expect(responseIcon.status).toBe(200);
  expect(responseIcon.headers.get("content-type")).toBe("image/x-icon");
  const ico = Buffer.from(await responseIcon.arrayBuffer()), sizes: number[] = [];
  expect(ico.readUInt16LE(2)).toBe(1);
  for (let index = 0; index < ico.readUInt16LE(4); index++) {
    const entry = 6 + index * 16, size = ico[entry] || 256, offset = ico.readUInt32LE(entry + 12);
    const frame = ico.subarray(offset, offset + ico.readUInt32LE(entry + 8));
    await expectTransparentIcon(frame);
    const metadata = await sharp(frame).metadata();
    expect(metadata.width).toBe(size);
    expect(metadata.height).toBe(size);
    sizes.push(size);
  }
  expect(sizes).toEqual([16, 24, 32, 48, 64, 128, 256]);
}

test("the static site uses the same transparent SVG and a transparent PNG fallback", async () => {
  const url = new URL("../../site/manifest.webmanifest", import.meta.url);
  const { icons } = JSON.parse(await fs.readFile(url, "utf8")) as ReturnType<typeof workspaceManifest>;
  expect(icons[0]).toMatchObject({ type: "image/svg+xml", sizes: "any" });
  expect(icons[1]).toMatchObject({ type: "image/png", sizes: "512x512" });
  for (const icon of icons) {
    const bytes = await fs.readFile(new URL(icon.src, url));
    await expectTransparentIcon(bytes);
    if (icon.type === "image/svg+xml") {
      expect(bytes).toEqual(await fs.readFile(new URL("../../assets/kaka.svg", import.meta.url)));
      const { document } = parseHTML(bytes.toString("utf8"));
      expect(document.querySelector("svg")?.style.getPropertyValue("color-scheme")).toBe("only light");
    } else expect((await sharp(bytes).metadata()).width).toBe(512);
  }
});

function shortcutIcons(html: string, scope: string) {
  const { document } = parseHTML(html);
  expect(document.querySelector('link[rel="icon"][href$=".ico"]')).toBeNull();
  const vector = document.querySelector('link[rel="icon"][type="image/svg+xml"]');
  expect(vector?.getAttribute("sizes")).toBe("any");
  expect(new URL(vector!.getAttribute("href")!, "https://test.example/").pathname).toBe(scope + "assets/kaka.svg");
  const links = [...document.querySelectorAll('link[rel="icon"][type="image/png"]')];
  expect(links.map(link => link.getAttribute("sizes"))).toEqual(["32x32", "48x48", "192x192", "512x512", "1024x1024"]);
  for (const link of links) {
    const size = link.getAttribute("sizes")!.split("x")[0];
    expect(new URL(link.getAttribute("href")!, "https://test.example/").pathname).toBe(scope + "assets/app-icon-" + size + ".png");
  }
  expect(document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute("sizes")).toBe("180x180");
}

test("cloud installation resources work before login and launch the device list", async () => {
  const root = await directory(), port = await freePort(), origin = "http://127.0.0.1:" + port;
  const cloud = new CloudServer({ origin, host: "127.0.0.1", port, sqlitePath: path.join(root, "cloud.sqlite"), development: true,
    accounts: { enabled: true, registration: "open" } });
  cleanup.push(() => cloud.close()); await cloud.start();
  await manifestAt(origin, "/", "/");
  for (const route of ["/", "/workspace?device=example&profile=example"]) {
    const response = await fetch(origin + route), html = await response.text();
    expect(html).toContain('rel="manifest" href="/manifest.webmanifest"');
    expect(html).toContain('rel="apple-touch-icon"');
    shortcutIcons(html, "/");
    expect(response.headers.get("content-security-policy")).toContain("default-src 'self'");
  }
  expect((await fetch(origin + "/manifest.webmanifest", { method: "POST" })).status).toBe(405);
  expect((await fetch(origin + "/api/devices")).status).toBe(401);
});

test.each(["", "/agentbot/viewer"])("local installation preserves the %s deployment prefix without saving task links", async prefix => {
  const root = await directory();
  const viewer = new LocalFileViewerServer({ host: "127.0.0.1", port: 0, stateDirectory: root, publicBaseUrl: "https://workspace.example" + prefix });
  cleanup.push(() => viewer.close());
  const address = await viewer.start(), origin = "http://127.0.0.1:" + address.port;
  viewer.enableWorkspaceApp(prefix + "/workspace");
  await manifestAt(origin, prefix + "/", prefix + "/workspace");
  const pageUrl = new URL(viewer.createWorkspaceUrl(root)!); pageUrl.searchParams.set("task", "private-task");
  const response = await fetch(origin + pageUrl.pathname + pageUrl.search), html = await response.text();
  expect(html).toContain('rel="manifest" href="' + prefix + '/manifest.webmanifest"');
  shortcutIcons(html, prefix + "/");
  expect(response.headers.get("content-security-policy")).toContain("manifest-src 'self'");
  const manifest = await (await fetch(origin + prefix + "/manifest.webmanifest")).text();
  expect(manifest).not.toContain("private-task");
  expect(manifest).not.toContain(pageUrl.searchParams.get("scope")!);
  expect((await fetch(origin + prefix + "/manifest.webmanifest", { method: "POST" })).status).toBe(405);
});
