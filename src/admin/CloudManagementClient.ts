import { type CryptoKey } from "jose";
import { signManagementRequest } from "../cloud/ManagementProof.js";
import { HttpError } from "../cloud/HttpSecurity.js";
export class CloudManagementClient {
  constructor(private readonly origin: string, private readonly key: CryptoKey) {}
  async request(actor: string, method: string, target: string, data?: unknown): Promise<{ status: number; value: unknown }> {
    const body = data === undefined ? "" : JSON.stringify(data), proof = await signManagementRequest(this.key, actor, method, target, body);
    try {
      const response = await fetch(this.origin + target, { method, headers: { Authorization: "Bearer " + proof, "Content-Type": "application/json" }, body: method === "POST" ? body : undefined, redirect: "error", signal: AbortSignal.timeout(10_000) });
      return { status: response.status, value: await response.json() };
    } catch { throw new HttpError(503, "云端管理接口暂时不可用。"); }
  }
}
