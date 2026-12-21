import { afterEach, expect, test } from "vitest";
import { NativeLoginCallback } from "../../src/connection/NativeLoginCallback.js";
import { opaqueToken } from "../../src/cloud/CloudStore.js";
import http from "node:http";
const callbacks: NativeLoginCallback[] = [];
afterEach(async () => { for (const callback of callbacks.splice(0)) { callback.cancel(new Error("Test ended")); await callback.close(); } });

test("loopback confirmation enforces state, issuer, cookie, Origin and CSRF before completing once", async () => {
  const state = opaqueToken(), code = opaqueToken(), origin = "https://cloud.test";
  let completions = 0;
  const callback = new NativeLoginCallback({ state, origin, name: "Test device", exchange: async value => {
    expect(value).toBe(code);
    return { account: { id: "account-a", name: "<script>untrusted</script>" }, complete: async () => {
      completions++; return { deviceId: "device-a", accountId: "account-a", accountName: "Alice" };
    } };
  } }); callbacks.push(callback);
  const redirect = await callback.start(), local = new URL(redirect).origin;
  const target = new URL(redirect); target.search = new URLSearchParams({ state, code, iss: origin }).toString();
  const wrongHost = await new Promise<number | undefined>((resolve, reject) => {
    http.get(target, { headers: { host: "evil.example" } }, response => { response.resume(); resolve(response.statusCode); }).once("error", reject);
  });
  expect(wrongHost).toBe(403);
  const wrongState = new URL(target); wrongState.searchParams.set("state", opaqueToken());
  expect((await fetch(wrongState, { redirect: "manual" })).status).toBe(400);
  const wrongIssuer = new URL(target); wrongIssuer.searchParams.set("iss", "https://evil.example");
  expect((await fetch(wrongIssuer, { redirect: "manual" })).status).toBe(400);
  const accepted = await fetch(target, { redirect: "manual" }); expect(accepted.status).toBe(303);
  expect(accepted.headers.getSetCookie()[0]).toContain("HttpOnly; SameSite=Lax;");
  const cookie = accepted.headers.getSetCookie()[0]!.split(";")[0]!;
  expect((await fetch(target, { redirect: "manual" })).status).toBe(409);
  expect((await fetch(local + "/confirm")).status).toBe(403);
  const page = await fetch(local + "/confirm", { headers: { cookie } }), html = await page.text();
  expect(page.headers.get("referrer-policy")).toBe("same-origin");
  expect(html).toContain("&lt;script&gt;"); expect(html).not.toContain("<script>");
  const csrf = /name="csrf" value="([^"]+)"/u.exec(html)![1]!;
  const post = (requestOrigin: string, token: string) => fetch(local + "/confirm", { method: "POST",
    headers: { cookie, origin: requestOrigin, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ csrf: token, decision: "allow" }) });
  expect((await post("null", csrf)).status).toBe(403);
  expect((await post("https://evil.example", csrf)).status).toBe(403);
  expect((await post(local, "wrong")).status).toBe(403); expect(completions).toBe(0);
  expect((await post(local, csrf)).status).toBe(200);
  await expect(callback.result).resolves.toEqual({ deviceId: "device-a", accountId: "account-a", accountName: "Alice" }); expect(completions).toBe(1);
  expect((await post(local, csrf)).status).toBe(409);
});
