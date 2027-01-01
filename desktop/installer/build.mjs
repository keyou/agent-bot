import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const source = import.meta.dirname;
const readSource = (name) => fs.readFileSync(path.join(source, name), "utf8").replaceAll("\r\n", "\n");
const hash = (data) => createHash("sha256").update(data);
const sdk = "1.0.3179.45";
const checksum = "70bd381c5d67f97a6a80294001cde125ab5b24b6d36098ad901d8e15efd752d0";

// Keep the setup page offline. Only the exact script embedded in this build can run.
export function setupHtml() {
  let script = readSource("window.js");
  for (const [tag, file] of Object.entries({
    __KAKA__: "assets/kaka.svg",
    __NIGHT__: "web/kaka-night.webp",
    __DAY__: "web/kaka-day.webp",
    __FEISHU__: "assets/feishu-logo.png",
  })) script = script.replace(tag, fs.readFileSync(path.resolve(source, "../..", file)).toString("base64"));
  const html = readSource("index.html")
    .replace("__HASH__", hash(script).digest("base64"))
    .replace("__CSS__", () => readSource("window.css"))
    .replace("__JS__", () => script);
  if (Buffer.byteLength(html) >= 2 * 1024 * 1024) throw Error("Installer page exceeds WebView2 NavigateToString limit");
  return html;
}

export async function prepareSetup({ packager }) {
  const out = path.resolve(source, "../out/setup");
  fs.mkdirSync(out, { recursive: true });
  const pkg = path.join(out, "WebView2.nupkg");
  if (!fs.existsSync(pkg) || hash(fs.readFileSync(pkg)).digest("hex") !== checksum) {
    const url = "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/" + sdk + "/microsoft.web.webview2." + sdk + ".nupkg";
    const res = await fetch(url, { signal: AbortSignal.timeout(90000) });
    if (!res.ok) throw Error("WebView2 SDK download failed: " + res.status);
    const data = Buffer.from(await res.arrayBuffer());
    if (hash(data).digest("hex") !== checksum) throw Error("Unexpected WebView2 SDK checksum");
    fs.writeFileSync(pkg, data);
  }
  const refs = ["Microsoft.Web.WebView2.Core.dll", "Microsoft.Web.WebView2.Wpf.dll"];
  const files = [...refs.map((name) => "lib/net462/" + name), "runtimes/win-x64/native/WebView2Loader.dll", "LICENSE.txt"];
  const options = { cwd: out, windowsHide: true, stdio: "inherit" };
  execFileSync("tar.exe", ["-xf", pkg, ...files], options);
  for (const f of files) fs.copyFileSync(path.join(out, f), path.join(out, path.basename(f)));
  fs.writeFileSync(path.join(out, "setup.html"), setupHtml());
  const exe = path.join(out, "WorkspaceSetup.exe");
  const compiler = path.join(process.env.SystemRoot, "Microsoft.NET/Framework64/v4.0.30319/csc.exe");
  execFileSync(compiler, [
    "/nologo", "/target:winexe", "/platform:x64", "/optimize+", "/codepage:65001", "/out:" + exe,
    "/win32manifest:" + path.join(source, "app.manifest"), "/win32icon:" + await packager.getIconPath(),
    "/lib:" + path.join(path.dirname(compiler), "WPF"),
    "/reference:WindowsBase.dll,PresentationCore.dll,PresentationFramework.dll,System.Xaml.dll",
    "/resource:setup.html,setup.html", "/reference:System.Web.Extensions.dll", ...refs.map((f) => "/reference:" + f),
    ...(process.env.AGENTBOT_INCLUDE_HOST === "1" ? ["/define:COMPLETE"] : []),
    path.join(source, "Installer.cs"), path.join(source, "Window.cs"),
  ], options);
  await packager.signIf(exe);
}
