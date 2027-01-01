import { expect, test, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { Cloud } from "../../src/connection/ProfileCloud.js";
import { profileVault } from "../../src/connection/ProfileVault.js";

test("a refresh token on its own does not authorize a Profile session", () => {
  const vault = profileVault(os.tmpdir(), "https://workspace.example.com", () => ({
    getPassword: () => "a".repeat(43),
    setPassword: vi.fn(),
    deleteCredential: vi.fn(),
  }));
  expect(vault.read()).toBeUndefined();
});

test("two Profile clients share a rotation without replaying refresh or crossing accounts", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-profile-"));
  const origin = "https://workspace.example.com";
  const secrets = new Map<string, string>();
  const provider = (key: string) => ({
    getPassword: () => secrets.get(key) ?? null,
    setPassword: (value: string) => {
      secrets.set(key, value);
    },
    deleteCredential: () => secrets.delete(key),
  });
  try {
    const first = profileVault(home, origin, provider),
      second = profileVault(home, origin, provider);
    const expired = {
      token_type: "Bearer" as const,
      access_token: "a".repeat(43),
      refresh_token: "b".repeat(43),
      expires_at: 1,
    };
    first.write({ family: "f".repeat(43), credentials: expired });
    expect(profileVault(home, "https://other.example.com", provider).read()).toBeUndefined();
    const invalid = vi.fn();
    const a = new Cloud(origin, first, invalid),
      b = new Cloud(origin, second, invalid);
    const next = {
      ...expired,
      expires_at: Date.now() + 600000,
      access_token: "c".repeat(43),
      refresh_token: "d".repeat(43),
    };
    const exchange = vi.fn(async (_url: string, options: RequestInit) => {
      expect(JSON.parse(String(options.body)).refresh_token).toBe(expired.refresh_token);
      return Response.json(next);
    });
    vi.stubGlobal("fetch", exchange);
    expect(await Promise.all([a.bearer(), b.bearer()])).toEqual([next.access_token, next.access_token]);
    expect(exchange).toHaveBeenCalledTimes(1);
    expect(invalid).not.toHaveBeenCalled();
    expect(fs.readdirSync(path.join(home, "data"))).toEqual([]);
    first.write({ family: "e".repeat(43), credentials: expired });
    await expect(b.bearer()).rejects.toMatchObject({ status: 401 });
    expect(invalid).toHaveBeenCalledOnce();
    expect(first.read()).toEqual({ family: "e".repeat(43), credentials: expired });
    first.write({ family: "e".repeat(43), credentials: next });
    b.reload();
    expect(await b.bearer()).toBe(next.access_token);
    expect(exchange).toHaveBeenCalledTimes(1);
    first.write();
    a.reload();
    expect(a.signedIn).toBe(false);
  } finally {
    vi.unstubAllGlobals();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
