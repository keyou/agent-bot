import http, { type IncomingMessage } from "node:http";
import https from "node:https";
import { authorization, type Target, type Access } from "./targets.js";
export const APP_ORIGIN = "agentbot-app://workspace";
export const trusted = (url: URL) =>
  url.protocol === "agentbot-app:" && url.host === "workspace" && !url.username && !url.password;
export type PageRole = "workspace" | "terminal" | "preview";
export interface BoundRequest {
  path: string;
  route: string;
}
export function scope(raw: string, origin: string, prefix: string) {
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\") || raw.includes("#") || /[\0-\x1f]/u.test(raw))
    throw new Error("Invalid route");
  const url = new URL(raw, origin);
  if (
    url.protocol !== new URL(origin).protocol ||
    url.host !== new URL(origin).host ||
    url.pathname !== raw.split("?")[0] ||
    /%(2f|5c|2e|00)/i.test(url.pathname)
  )
    throw new Error("Invalid path");
  const route = url.pathname.startsWith(prefix + "/") ? url.pathname.slice(prefix.length) : undefined;
  return { url, route };
}
const operations = new Set(
  "image directory attachment protocol session visualization updates device-name connection-mode network-settings wishes device-login approval pet reveal project-directories directory-panel events tasks home-stats skills task-fork task-agents display-settings task-list-settings draft-responses usage-statistics draft-statistics draft-suggestion-settings input-prediction-settings input-prediction draft-suggestion agent-quota draft-settings stashes task-creation task-title task-clone task-archive chat-access task-settings task-reply/read task-prompts subagent task safe-restart/pause safe-restart/force safe-restart-prompt task-feishu-group reset-history focus queue queue/edit queue/send schedules schedules/runs schedules/runs/viewed schedules/action answer turn-action prompt-edit detail tool operation".split(
    " ",
  ),
);
export const mediaRoute = (route: string) =>
  /^\/(?:preview|turn-preview|view|raw)\/[\w-]+(?:\/[\w-]+)*$/.test(route) ||
  /^\/workspace\/(image|attachment|visualization|directory)$/.test(route);
export function resolveOperation(target: Target, raw: string, method: string, role: PageRole): BoundRequest {
  const { route, url } = scope(raw, APP_ORIGIN, target.prefix);
  if (route) {
    const read = method === "GET" || method === "HEAD";
    const scoped =
      read &&
      role === "workspace" &&
      route === "/workspace" &&
      url.searchParams.has("api") &&
      url.searchParams.has("scope");
    const common =
      (route === "/workspace/protocol" && read) ||
      (route === "/connection" && !!target.device && (method === "GET" || method === "POST"));
    const terminal =
      role === "terminal" &&
      ((method === "socket" && route === "/terminal/socket" && !url.search) ||
        (method === "POST" && /^\/terminal\/api\/(request|status|close)$/.test(route)));
    const operation =
      role === "workspace" && method !== "socket" && route.startsWith("/workspace/") && operations.has(route.slice(11));
    if (scoped || common || terminal || operation || (read && role !== "terminal" && mediaRoute(route)))
      return { path: url.pathname + url.search, route };
  }
  throw new Error("Unsupported operation");
}
const permitted = [
  "accept",
  "accept-language",
  "content-type",
  "range",
  "if-none-match",
  "last-event-id",
  "x-workspace-protocol",
  "x-workspace-csrf",
];
export function connectRequest(
  target: Target,
  access: Access,
  dest: BoundRequest,
  method: string,
  input: Record<string, string>,
) {
  const headers = authorization(access);
  for (const name of permitted) if (typeof input[name] === "string") headers[name] = input[name];
  if (!target.device && !target.lan) headers.origin = access.origin;
  const client = access.origin.startsWith("https:") ? https : http;
  return client.request(access.origin + dest.path, { ...access.tls, method, headers });
}
export function responseHeaders(res: IncomingMessage) {
  const headers: Record<string, string> = {};
  for (const name of [
    "content-type",
    "content-length",
    "content-range",
    "accept-ranges",
    "content-disposition",
    "etag",
    "last-modified",
    "retry-after",
    "content-security-policy",
    "x-agentbot-workspace-instance",
    "x-agentbot-workspace-revision",
    "x-workspace-protocol",
  ]) {
    const value = res.headers[name];
    if (typeof value === "string") headers[name] = value;
  }
  return headers;
}
