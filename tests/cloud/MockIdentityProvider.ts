import http from "node:http";
import { isBrowserPortAllowed } from "../../src/utils/browserPort.js";
import type { AddressInfo } from "node:net";
import { randomUUID, createHash } from "node:crypto";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

/** Test-only OIDC issuer exercising discovery, PKCE exchange and ID-token validation. */
export async function mockIdentityProvider() {
  const keys = await generateKeyPair("RS256"), publicKey = { ...await exportJWK(keys.publicKey), kid: "test-key", alg: "RS256", use: "sig" };
  const grants = new Map<string, { challenge: string; nonce: string; redirect: string; clientId: string }>();
  let origin = "";
  const server = http.createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url!, origin);
      const json = (value: unknown, status = 200) => { response.writeHead(status, { "content-type": "application/json" }); response.end(JSON.stringify(value)); };
      if (url.pathname === "/.well-known/openid-configuration") {
        json({ issuer: origin, authorization_endpoint: origin + "/authorize", token_endpoint: origin + "/token", jwks_uri: origin + "/jwks",
          response_types_supported: ["code"], subject_types_supported: ["public"], id_token_signing_alg_values_supported: ["RS256"],
          token_endpoint_auth_methods_supported: ["none"], code_challenge_methods_supported: ["S256"] }); return;
      }
      if (url.pathname === "/jwks") { json({ keys: [publicKey] }); return; }
      if (url.pathname === "/authorize") {
        if (url.searchParams.get("code_challenge_method") !== "S256") { json({ error: "PKCE required" }, 400); return; }
        const code = randomUUID(), redirect = url.searchParams.get("redirect_uri")!;
        grants.set(code, { challenge: url.searchParams.get("code_challenge")!, nonce: url.searchParams.get("nonce")!, redirect, clientId: url.searchParams.get("client_id")! });
        const callback = new URL(redirect); callback.searchParams.set("code", code); callback.searchParams.set("state", url.searchParams.get("state")!);
        response.writeHead(302, { location: callback.href }); response.end(); return;
      }
      if (url.pathname === "/token") {
        const parts: Buffer[] = []; for await (const bytes of request) parts.push(Buffer.from(bytes));
        const body = new URLSearchParams(Buffer.concat(parts).toString()), code = body.get("code")!, grant = grants.get(code); grants.delete(code);
        if (!grant || body.get("redirect_uri") !== grant.redirect || createHash("sha256").update(body.get("code_verifier") ?? "").digest("base64url") !== grant.challenge) {
          json({ error: "invalid_grant" }, 400); return;
        }
        const idToken = await new SignJWT({ nonce: grant.nonce, name: "Test user", email: "test-user@gmail.com", email_verified: true }).setProtectedHeader({ alg: "RS256", kid: "test-key" })
          .setIssuer(origin).setAudience(grant.clientId).setSubject("alice").setIssuedAt().setExpirationTime("5m").sign(keys.privateKey);
        json({ access_token: "test-access-token", token_type: "Bearer", expires_in: 300, id_token: idToken }); return;
      }
      json({ error: "Not found" }, 404);
    })().catch(() => { response.writeHead(500); response.end(); });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  while (!isBrowserPortAllowed((server.address() as AddressInfo).port)) {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  }
  origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  return { origin, close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }) };
}
