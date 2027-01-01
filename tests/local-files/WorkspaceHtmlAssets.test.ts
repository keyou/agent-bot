import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseHTML } from "linkedom";
import { afterEach, expect, test } from "vitest";
import { LocalFileViewerServer } from "../../src/local-files/LocalFileViewerServer.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });

async function fixture() {
  const parent = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "workspace-preview-")));
  const root = path.join(parent, "project"), dir = path.join(root, "pages"), file = path.join(dir, "index.html");
  const server = new LocalFileViewerServer({ host: "127.0.0.1", port: 0, stateDirectory: parent, getTurnSnapshot: () => undefined });
  cleanups.push(async () => { await server.close(); fs.rmSync(parent, { recursive: true, force: true }); });
  fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
  fs.writeFileSync(file, "");
  await server.start();
  const workspace = new URL(server.createWorkspaceUrl(root)!);
  workspace.searchParams.set("api", "render-html");
  workspace.searchParams.set("entry", "pages/index.html");
  const standalone = new URL(server.createFileUrl(file)!);
  standalone.searchParams.set("render", "html");
  return { root, dir, file, workspace, standalone, parent };
}
const base64 = (text: string) => Buffer.from(text).toString("base64");
const png = (text: string) => "data:image/png;base64," + base64(text);
const decoded = (url: string) => Buffer.from(url.split(",")[1]!, "base64").toString();

test("HTML previews load sibling, child and project assets without granting network or same-origin privileges", async () => {
  const { root, dir, file, workspace, standalone } = await fixture();
  fs.writeFileSync(path.join(dir, "图 1.png"), "one");
  fs.writeFileSync(path.join(dir, "assets", "2.png"), "two");
  fs.writeFileSync(path.join(root, "3.png"), "three");
  fs.writeFileSync(path.join(dir, "a.mp4"), "video");
  const html = '<!doctype html><a href="assets/2.png"><img src="图%201.png?v=1" srcset="assets/2.png 1x, ../3.png 2x"></a>' +
    '<img src=/3.png><img src="../3.png"><video poster="assets/2.png"><source src="a.mp4"></video>' +
    '<script>window.example = \'<img src="assets/2.png">\'</script><!-- <img src="assets/2.png"> -->';
  fs.writeFileSync(file, html);
  const res = await fetch(workspace);
  const policy = res.headers.get("content-security-policy");
  for (const part of ["sandbox allow-scripts;", "default-src 'none'", "connect-src 'none'", "frame-src 'none'",
    "form-action 'none'", "base-uri 'none'", "img-src data: blob:"]) expect(policy).toContain(part);
  expect(policy).not.toMatch(/allow-same-origin|https?:/u);
  const body = await res.text();
  const { document } = parseHTML(body);
  expect(document.querySelector("a")?.getAttribute("href")).toBe("assets/2.png");
  expect([...document.querySelectorAll("img")].map(el => el.getAttribute("src"))).toEqual([png("one"), png("three"), png("three")]);
  expect(document.querySelector("img")?.getAttribute("srcset")).toBe(png("two") + " 1x, " + png("three") + " 2x");
  expect(document.querySelector("video")?.getAttribute("poster")).toBe(png("two"));
  expect(document.querySelector("source")?.getAttribute("src")).toBe("data:video/mp4;base64," + base64("video"));
  expect(body).toContain(html.slice(html.indexOf("<script>")));
  const single = await (await fetch(standalone)).text();
  expect(single).toContain(png("one"));
  expect(single).toContain(png("two"));
  expect(single).not.toContain(png("three"));
  workspace.searchParams.set("api", "raw");
  expect(await (await fetch(workspace)).text()).toBe(html);
});

test("nested styles, fonts and literal module imports resolve from the referencing file and cycles stop", async () => {
  const { dir, file, workspace } = await fixture();
  fs.writeFileSync(path.join(dir, "assets", "main.css"), '@import "child.css"; .a{background:url(../a.png)}');
  fs.writeFileSync(path.join(dir, "assets", "child.css"), '@import url("main.css"); @font-face{src:url(font.woff2)}');
  fs.writeFileSync(path.join(dir, "assets", "font.woff2"), "font");
  fs.writeFileSync(path.join(dir, "assets", "main.js"), 'import value from "../value.mjs"; window.result = value;');
  fs.writeFileSync(path.join(dir, "value.mjs"), "export default 123;");
  fs.writeFileSync(path.join(dir, "a.png"), "image");
  fs.writeFileSync(file, '<link rel="stylesheet" href="assets/main.css"><style>body { background:url("a.png") }</style>' +
    '<p style="background-image:url(a.png)">test</p><script type="module" src="assets/main.js"></script>' +
    '<script type="module">import("./value.mjs")</script>');
  const { document } = parseHTML(await (await fetch(workspace)).text());
  const css = decoded(document.querySelector("link")!.getAttribute("href")!);
  expect(css).toContain(png("image"));
  const child = decoded(css.split('"')[1]!);
  expect(child).toContain("data:font/woff2;base64," + base64("font"));
  expect(child).toContain('url("main.css")');
  expect(document.querySelector("style")?.textContent).toContain(png("image"));
  expect(document.querySelector("p")?.getAttribute("style")).toContain(png("image"));
  const js = decoded(document.querySelector("script[src]")!.getAttribute("src")!);
  const value = "data:text/javascript;base64," + base64("export default 123;");
  expect(js).toContain('from "' + value + '"');
  expect(document.querySelector("script[type=module]:not([src])")?.textContent).toBe('import("' + value + '")');
});

test("HTML asset resolution rejects traversal, linked directories, Git metadata, wrong types and network URLs", async () => {
  const { root, dir, file, workspace, parent } = await fixture();
  fs.mkdirSync(path.join(root, ".git"));
  fs.mkdirSync(path.join(parent, "outside"));
  const hidden = path.join(parent, "outside", "private.png");
  for (const p of [hidden, path.join(root, ".git", "private.png"), path.join(dir, "file.txt"), path.join(dir, "private.js")])
    fs.writeFileSync(p, "private-data");
  fs.symlinkSync(path.dirname(hidden), path.join(dir, "escape"), "junction");
  const refs = ["../../outside/private.png", "%2e%2e/%2e%2e/outside/private.png", pathToFileURL(hidden).href, "escape/private.png",
    "../.git/private.png", "file.txt", "private.js", "https://example.test/a.png", "//example.test/a.png", "file://server/share/a.png"];
  const html = refs.map(ref => '<img src="' + ref + '">').join("") + '<script src="file.txt"></script>';
  fs.writeFileSync(file, html);
  const body = await (await fetch(workspace)).text();
  expect(body).toContain(html);
  expect(body).not.toContain(base64("private-data"));
});

test("dynamic media stays bound to a valid HTML preview and cannot read other files or URLs", async () => {
  const { dir, file, workspace, parent } = await fixture();
  fs.writeFileSync(file, "<html></html>");
  fs.writeFileSync(path.join(dir, "a.png"), "picture");
  fs.writeFileSync(path.join(dir, "app.js"), "script");
  fs.writeFileSync(path.join(parent, "outside.png"), "private-data");
  const asset = (ref: string, kind = "image") => {
    const target = new URL(workspace);
    target.searchParams.set("htmlAsset", ref);
    target.searchParams.set("htmlKind", kind);
    return fetch(target);
  };
  expect(await (await asset("a.png")).json()).toEqual({ data: png("picture") });
  for (const ref of ["app.js", "https://example.org/a.png", "../../outside.png", "..%2F..%2Foutside.png"])
    expect((await asset(ref)).status).toBe(404);
  expect((await asset("app.js", "script")).status).toBe(400);
  workspace.searchParams.set("entry", "pages/app.js");
  expect((await asset("a.png")).status).toBe(400);
});

test("preserves HTML across stream boundaries and keeps standalone UTF-16 encoding and HEAD length", async () => {
  const { dir, file, standalone } = await fixture();
  fs.writeFileSync(path.join(dir, "x.png"), "x");
  const html = "<!doctype html>" + "x".repeat(32745) + '<img src="x.png" alt="中文">' + "y".repeat(32760) + "<style>p{background:url(x.png)}</style>";
  fs.writeFileSync(file, "\ufeff" + html, "utf16le");
  const expected = Buffer.from("\ufeff" + html.replace('src="x.png"', 'src="' + png("x") + '"').replace("url(x.png)", 'url("' + png("x") + '")'), "utf16le");
  const res = await fetch(standalone);
  const bytes = Buffer.from(await res.arrayBuffer());
  expect(bytes.equals(expected)).toBe(true);
  expect((await fetch(standalone, { method: "HEAD" })).headers.get("content-length")).toBe(String(expected.length));
});
