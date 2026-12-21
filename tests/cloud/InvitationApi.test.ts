import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import net, { type AddressInfo } from "node:net";
import { expect, test } from "vitest";
import { CloudServer } from "../../src/cloud/CloudServer.js";
import { tokenHash } from "../../src/cloud/CloudTokens.js";
import { isBrowserPortAllowed } from "../../src/utils/browserPort.js";
async function freePort(): Promise<number> {
  const server = net.createServer(); await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port; await new Promise<void>(resolve => server.close(() => resolve()));
  return isBrowserPortAllowed(port) ? port : freePort();
}
test("invitation APIs enforce authentication, CSRF and owner-scoped registration lists", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "agentbot-invite-api-")), port = await freePort(), origin = "http://127.0.0.1:" + port;
  const cloud = new CloudServer({ origin, host: "127.0.0.1", port, development: true, sqlitePath: path.join(root, "cloud.sqlite"), accounts: { enabled: true, registration: "open" } });
  try {
    await cloud.start();
    const alice = cloud.store.account("https://issuer.test", "alice", "Alice"), bob = cloud.store.account("https://issuer.test", "bob", "Bob");
    const headers = { Cookie: "agentbot-dev-session=" + cloud.store.createSession(alice.id).token };
    const bobHeaders = { Cookie: "agentbot-dev-session=" + cloud.store.createSession(bob.id).token };
    expect((await fetch(origin + "/api/invitations/registrations")).status).toBe(401);
    expect((await fetch(origin + "/api/invitations", { method: "POST", headers })).status).toBe(403);
    const session = await (await fetch(origin + "/auth/session", { headers })).json() as { csrf: string };
    const invitation = await (await fetch(origin + "/api/invitations", { method: "POST", headers: { ...headers, Origin: origin, "X-AgentBot-CSRF": session.csrf } })).json() as { code: string; maxUses: number; expiresAt: number };
    expect(invitation.maxUses).toBe(100);
    expect(invitation.expiresAt - Date.now()).toBeGreaterThan(7 * 86400_000 - 5000);
    const guest = cloud.store.accounts.provision({ provider: "oidc", issuer: "https://issuer.test", subject: "guest", name: "<img src=x>" }, tokenHash(invitation.code));
    const response = await fetch(origin + "/api/invitations/registrations", { headers });
    expect(await response.json()).toMatchObject({ total: 1, items: [{ id: guest.id, name: "<img src=x>" }] });
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await (await fetch(origin + "/api/invitations/registrations?accountId=" + alice.id, { headers: bobHeaders })).json()).toMatchObject({ total: 0, items: [] });
    expect((await fetch(origin + "/api/invitations/registrations?offset=-1", { headers })).status).toBe(400);
  } finally { await cloud.close(); await fs.rm(root, { recursive: true, force: true }); }
});
