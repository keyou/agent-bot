import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { agentBotHome } from "../dist/profilePaths.js";
import { authorization, local, profile, ProfileError, summary } from "../dist/targets.js";
import { legacyLocal } from "../dist/legacy.js";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { authorize, Cloud, serviceOrigin, digest } from "../dist/ProfileCloud.js";
import { scope } from "../dist/workspaceRoutes.js";
import { ProfileAccount } from "../dist/profileAccount.js";
const token = () => randomBytes(32).toString("base64url");

test("a Profile and Desktop share identity without treating a device login as remote access", async (t) => {
  const origin = "https://example.org";
  const profile = { name: "Alice", avatar: "test-avatar", origin };
  const signedIn = { enabled: true, signedIn: true, accountId: "A", account: profile };
  let state = signedIn;
  const server = http.createServer((req, res) => {
    assert.equal(req.headers.authorization, "Bearer test");
    if (req.url === "/workspace/session") return res.end(JSON.stringify({ csrf: "csrf" }));
    assert.equal(req.url, "/workspace/device-login");
    if (req.method === "POST") {
      assert.equal(req.headers["x-workspace-csrf"], "csrf");
      state = { enabled: true, signedIn: false };
    }
    res.end(JSON.stringify(state));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const target = {
    home: "profile",
    localProfileId: "profile",
    prefix: "",
    access: async () => ({ origin: "http://127.0.0.1:" + server.address().port, token: "test" }),
  };
  const cloud = {
    origin,
    signedIn: false,
    account: undefined,
    reload() {},
    async logout() {
      this.signedIn = false;
      this.account = undefined;
    },
    async devices() {
      return [{ profileId: "profile" }];
    },
  };
  const shared = new ProfileAccount(cloud);
  await shared.sync(target);
  assert.deepEqual(shared.display, {
    signedIn: true,
    localAccount: true,
    accountName: "Alice",
    accountAvatar: "test-avatar",
  });
  assert.equal(shared.remoteAccess, false);
  cloud.signedIn = true;
  cloud.account = { accountId: "B", account: { name: "Bob" } };
  await assert.rejects(shared.sync(target, true), /不一致/);
  assert.equal(shared.display.accountName, "Alice");
  assert.equal(shared.remoteAccess, false);
  assert.equal(cloud.signedIn, false);
  cloud.signedIn = true;
  cloud.account = { accountId: "A", account: profile };
  await shared.sync(target, true);
  assert.equal(shared.remoteAccess, true);
  state = { enabled: true, signedIn: false };
  await shared.sync(target);
  assert.equal(shared.signedIn, false);
  assert.equal(cloud.signedIn, false);
  state = { ...signedIn, accountId: undefined };
  cloud.signedIn = true;
  cloud.account = { accountId: "A", account: profile };
  await shared.sync(target, true);
  assert.equal(shared.remoteAccess, true);
  await shared.logout();
  assert.equal(state.signedIn, false);
  assert.equal(shared.signedIn, false);
});

test("only allow exact configured service origins and target prefixes", () => {
  for (const url of [
    "file:///x",
    "https://user@example.com/",
    "http://example.com",
    "https://example.com/api",
    "http://127.0.0.1:1234",
  ])
    assert.throws(() => serviceOrigin(url));
  const url = serviceOrigin("http://127.0.0.1:1234", true);
  for (const path of [
    "//example.net/workspace",
    "/x/../workspace",
    "/x/%2e%2e/workspace",
    "/x/%2fapi",
    "/x/\\example.net",
  ])
    assert.throws(() => scope(path, url, "/x"));
  assert.equal(scope("/xx/workspace", url, "/x").route, undefined);
  assert.equal(scope("/x/workspace/tasks?foo=bar", url, "/x").route, "/workspace/tasks");
});
test("bind callback to state, exact URI, PKCE and one transaction", async () => {
  let callback, auth;
  const grant = await authorize(
    "https://service.test",
    async (address) => {
      auth = new URL(address).searchParams;
      callback = new URL(auth.get("redirect_uri"));
      callback.search = new URLSearchParams({ state: token(), code: token() });
      assert.equal((await fetch(callback)).status, 400);
      callback.searchParams.set("state", auth.get("state"));
      assert.equal((await fetch(callback)).status, 200);
    },
    AbortSignal.timeout(5000),
  );
  assert.equal(digest(grant.code_verifier), auth.get("code_challenge"));
  assert.equal(grant.code, callback.searchParams.get("code"));
  await assert.rejects(fetch(callback));
});
test("cancelling browser consent closes the loopback listener", async () => {
  let callback;
  const abort = new AbortController();
  await assert.rejects(
    authorize(
      "https://service.test",
      async (address) => {
        callback = new URL(address).searchParams.get("redirect_uri");
        abort.abort();
      },
      abort.signal,
    ),
  );
  await assert.rejects(fetch(callback));
});
test("concurrent requests use one rotating refresh token, never a cookie", async () => {
  const initial = token(),
    access = token(),
    rotated = token();
  const family = token();
  let saved = {
      family,
      credentials: { token_type: "Bearer", refresh_token: initial, access_token: token(), expires_at: 1 },
    },
    count = 0,
    invalidations = 0;
  const service = http.createServer(async (req, res) => {
    assert.equal(req.headers.cookie, undefined);
    assert.equal(req.headers.origin, undefined);
    if (req.url === "/desktop/token") {
      count++;
      let data = "";
      for await (const chunk of req) data += chunk;
      assert.equal(JSON.parse(data).refresh_token, initial);
      res.end(
        JSON.stringify({
          access_token: access,
          refresh_token: rotated,
          token_type: "Bearer",
          expires_at: Date.now() + 300000,
        }),
      );
      return;
    }
    assert.equal(req.headers.authorization, "Bearer " + access);
    res.writeHead(401);
    res.end();
  });
  service.listen(0, "127.0.0.1");
  await once(service, "listening");
  try {
    const cloud = new Cloud(
      "http://127.0.0.1:" + service.address().port,
      {
        exclusive: (work) => work(),
        read: () => saved,
        write: (t) => {
          saved = t;
        },
      },
      () => invalidations++,
    );
    const results = await Promise.all(Array.from({ length: 24 }, () => cloud.bearer()));
    assert(results.every((r) => r === access));
    assert.equal(count, 1);
    assert.equal(saved.family, family);
    assert.equal(saved.credentials.refresh_token, rotated);
    await assert.rejects(cloud.status());
    assert.equal(saved, undefined);
    assert.equal(invalidations, 1);
    assert.equal(cloud.signedIn, false);
  } finally {
    service.close();
    service.closeAllConnections();
  }
});

test("default home and explicit CLI home match even without a running host", async (t) => {
  assert.equal(agentBotHome({}), path.join(os.homedir(), ".agent-bot"));
  assert.equal(agentBotHome({ AGENT_BOT_HOME: "~/profiles/dev" }), path.join(os.homedir(), "profiles/dev"));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-profile-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  assert.equal(profile(home), undefined);
  await assert.rejects(
    local(home, true),
    (error) => error instanceof ProfileError && !/ENOENT|lstat/.test(error.message),
  );
  assert.deepEqual(fs.readdirSync(home), []);
  fs.mkdirSync(path.join(home, "data"));
  fs.writeFileSync(path.join(home, "data/desktop.json"), "{invalid", { mode: 0o600 });
  assert.throws(() => profile(home), ProfileError);
});

test("compatibility stays on the CLI loopback port and shares only one private session", async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-legacy-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const cookie = "agentbot_workspace_1234567890abcdef=" + token();
  const logins = [];
  let instance = "initial",
    mode = "automatic";
  const server = http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/app/workspace/protocol") {
      res.end(JSON.stringify({ version: 1, host: { instance }, basePath: "/app" }));
    } else if (req.url === "/app/workspace/session") {
      res.setHeader("x-agentbot-workspace-instance", instance);
      res.end(JSON.stringify({ auth: mode, available: true }));
    } else if (req.url === "/app/workspace/login") {
      logins.push([req.method, req.headers.origin, req.headers.cookie]);
      res.setHeader("Set-Cookie", cookie + "; Path=/app; HttpOnly; SameSite=Strict; Max-Age=120");
      res.end(JSON.stringify({ auth: mode, csrf: token() }));
    } else res.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const { port } = server.address();
  const status = {
    ready: true,
    profileId: "profile:one",
    workspace: { port },
    workspaceUrl: "https://other.invalid/app/workspace",
  };
  await assert.rejects(legacyLocal(home, true, { ...status, desktopAccess: 1 }), ProfileError);
  await assert.rejects(legacyLocal(home, true, { ...status, ready: false }), ProfileError);
  const target = await legacyLocal(home, true, status);
  assert.equal(target.prefix, "/app");
  assert.equal(logins.length, 0);
  assert.equal(await legacyLocal(home, true, status, target), target);
  const [a, b] = await Promise.all([target.access(), target.access()]);
  assert.equal(a.origin, "http://127.0.0.1:" + port);
  assert.equal(a, b);
  assert.deepEqual(logins, [["POST", a.origin, undefined]]);
  assert.deepEqual(authorization(a), { cookie });
  assert.throws(() => authorization({ ...a, origin: "https://other.invalid" }));
  assert.ok(!JSON.stringify(summary(target)).includes(cookie));
  instance = "restarted";
  const next = await legacyLocal(home, true, status, target);
  assert.notEqual(next, target);
  mode = "disabled";
  await assert.rejects(next.access(), ProfileError);
  mode = "automatic";
  instance = "switched";
  await assert.rejects(next.access(), ProfileError);
  assert.equal(logins.length, 1);
});
