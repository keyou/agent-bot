import { readFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import type { Session } from "electron";
import type { Target } from "./targets.js";
import { APP_ORIGIN, connectRequest, mediaRoute, responseHeaders, scope, trusted } from "./workspaceRoutes.js";

const types: Record<string, string> = {
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".html": "text/html",
};
const policy =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self' data:; media-src 'self' blob: data:; connect-src 'self'; frame-src 'self' blob: data:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'";
export function entryFor(target?: Target) {
  return target ? (target.device ? "" : target.prefix) + "/workspace" : "/";
}

export function installResources(session: Session, root: string, target?: Target) {
  session.protocol.handle("agentbot-app", async (request) => {
    const denied = () => new Response(null, { status: 403 });
    const url = new URL(request.url);
    if (!trusted(url) || !["GET", "HEAD"].includes(request.method)) return denied();
    try {
      const { route } = scope(url.pathname + url.search, APP_ORIGIN, target?.prefix ?? "");
      const asset = /^\/assets\/([\w.-]+)$/.exec(url.pathname) || /^\/assets\/([\w.-]+)$/.exec(route ?? "");
      let file: string | undefined;
      if (asset) {
        if (!types[path.extname(asset[1])] || (asset[1].endsWith(".html") && asset[1] !== "kaka-canvas.html"))
          return denied();
        file = "assets/" + asset[1];
      } else if (url.pathname === entryFor(target) && !url.searchParams.has("api"))
        file = target ? "workspace.html" : "launcher.html";
      else if (target && route) {
        if (/^\/terminal\/[\w-]{8}$/.test(route)) file = "workspace-terminal.html";
        else if (
          /^\/(preview|turn-preview|view)\/[\w-]+$/.test(route) &&
          !["format", "events", "detail", "segment", "raw", "render"].some((k) => url.searchParams.has(k))
        )
          file = route.startsWith("/turn-preview/") ? "turn-preview.html" : "viewer.html";
        else if (
          (mediaRoute(route) ||
            (route === "/workspace" && url.searchParams.has("scope") && url.searchParams.has("api"))) &&
          !url.searchParams.has("events")
        ) {
          return await media(request, target, route, url.pathname + url.search);
        }
      }
      if (!file) return denied();
      return new Response(request.method === "HEAD" ? null : new Uint8Array(await readFile(path.join(root, file))), {
        headers: {
          "content-type": types[path.extname(file)],
          "content-security-policy": policy,
          "x-content-type-options": "nosniff",
          "referrer-policy": "no-referrer",
          "cache-control": "no-store",
        },
      });
    } catch {
      return new Response(null, { status: 404 });
    }
  });
}

// Only passive media can enter through a DOM URL. JSON and writes use WorkspacePorts.
async function media(req: Request, target: Target, route: string, path: string) {
  const access = await target.access();
  req.signal.throwIfAborted();
  return new Promise<Response>((resolve, reject) => {
    const out = connectRequest(
      target,
      access,
      { route, path },
      req.method,
      req.headers.has("range") ? { range: req.headers.get("range")! } : {},
    );
    const abort = () => out.destroy();
    req.signal.addEventListener("abort", abort, { once: true });
    out.on("close", () => req.signal.removeEventListener("abort", abort));
    out.on("error", reject);
    out.on("response", (res) => {
      const status = res.statusCode ?? 502,
        headers = responseHeaders(res);
      const mime = headers["content-type"] || "";
      if (status < 200 || status >= 300 || /(?:json|event-stream|javascript|css)/i.test(mime)) {
        res.destroy();
        resolve(new Response(null, { status: status === 416 ? 416 : 403 }));
        return;
      }
      headers["x-content-type-options"] = "nosniff";
      headers["content-security-policy"] = [
        headers["content-security-policy"],
        "sandbox; default-src 'none'; img-src data: blob:; media-src data: blob:; style-src 'unsafe-inline'",
      ]
        .filter(Boolean)
        .join(", ");
      const body = req.method === "HEAD" || status === 204 ? null : (Readable.toWeb(res) as ReadableStream<Uint8Array>);
      if (!body) res.resume();
      resolve(new Response(body, { status, headers }));
    });
    out.end();
  });
}
