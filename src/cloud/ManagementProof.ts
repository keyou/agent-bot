import { SignJWT, jwtVerify, type CryptoKey } from "jose";
import { randomUUID } from "node:crypto";
import { tokenHash } from "./CloudTokens.js";
import { HttpError } from "./HttpSecurity.js";
export const MANAGEMENT_AUDIENCE = "urn:agentbot:cloud-management:v1";
export async function signManagementRequest(key: CryptoKey, actor: string, method: string, target: string, body: string): Promise<string> {
  return new SignJWT({ method, target, digest: tokenHash(body) }).setProtectedHeader({ alg: "ES256", typ: "agentbot-management+jwt" })
    .setIssuer("agentbot-admin").setAudience(MANAGEMENT_AUDIENCE).setSubject(actor).setJti(randomUUID()).setIssuedAt().setExpirationTime("30s").sign(key);
}
export class ManagementVerifier {
  private readonly used = new Map<string, number>();
  constructor(private readonly key: CryptoKey) {}
  async verify(proof: string, method: string, target: string, body: string): Promise<string> {
    try {
      const { payload } = await jwtVerify(proof, this.key, { algorithms: ["ES256"], issuer: "agentbot-admin", audience: MANAGEMENT_AUDIENCE, typ: "agentbot-management+jwt", maxTokenAge: 30, requiredClaims: ["exp", "iat", "jti", "sub"] });
      const now = Date.now();
      for (const [id, expiry] of this.used) if (expiry <= now) this.used.delete(id);
      if (payload.method !== method || payload.target !== target || payload.digest !== tokenHash(body) || !payload.jti || !payload.sub
        || !/^[a-f0-9-]{36}$/u.test(payload.sub) || payload.exp! - payload.iat! > 30 || this.used.has(payload.jti) || this.used.size >= 8192) throw new Error("Invalid request binding");
      this.used.set(payload.jti, payload.exp! * 1000); return payload.sub;
    } catch { throw new HttpError(401, "Management authentication failed."); }
  }
}
