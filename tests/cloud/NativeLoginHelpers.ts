import { expect } from "vitest";

export async function confirmNativeLogin(origin: string, cookie: string, csrf: string, accountId: string, request: { requestId: string; thumbprint: string }) {
  const review = await fetch(origin + "/api/device-login?request=" + request.requestId, { headers: { cookie } });
  expect(review.status).toBe(200); expect((await review.json()).thumbprint).toBe(request.thumbprint);
  const approval = await fetch(origin + "/api/device-login/authorize", { method: "POST", headers: { cookie, origin, "x-agentbot-csrf": csrf, "content-type": "application/json" },
    body: JSON.stringify({ ...request, accountId, allow: true }) });
  expect(approval.status, await approval.clone().text()).toBe(200);
  expect(await approval.json()).toEqual({ status: "approved" });
}
