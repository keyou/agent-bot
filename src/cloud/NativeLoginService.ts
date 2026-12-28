import { z } from "zod";
import { wishRequestSchema } from "../protocol/WorkspaceWishes.js";
import { CloudStore, opaqueToken, tokenHash, type DeviceRecord } from "./CloudStore.js";
import { HttpError, secureEqual } from "./HttpSecurity.js";
import { DEVICE_PROOF_REPLAY_TTL_MS, devicePublicKeySchema, validateDeviceKey, verifyDeviceProof } from "./DeviceProof.js";
import { isBrowserPortAllowed } from "../utils/browserPort.js";
import { clientNonceSchema } from "../protocol/CloudIdentity.js";
import { deviceNameSchema, deviceStatusRequestSchema, type DeviceAuthorizationStatus } from "../protocol/DeviceStatusProtocol.js";

export const opaqueSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/u);
export const loopbackRedirectSchema = z.string().url().refine(value => {
  const url = new URL(value);
  return url.protocol === "http:" && url.hostname === "127.0.0.1" && Number(url.port) >= 1024
    && isBrowserPortAllowed(Number(url.port)) && url.pathname === "/callback" && !url.username && !url.password && !url.search && !url.hash;
}, "Expected an ephemeral loopback callback.");
const startFields = { publicKey: devicePublicKeySchema, name: deviceNameSchema,
  profileId: z.string().min(1).max(200), nonce: opaqueSchema, proof: z.string().max(4096) };
const startSchema = z.object({ ...startFields,
  callback: z.object({ redirectUri: loopbackRedirectSchema, state: opaqueSchema, codeChallenge: opaqueSchema }).strict().optional(),
}).strict();
const exchangeSchema = z.object({ requestId: opaqueSchema, code: opaqueSchema, verifier: opaqueSchema,
  redirectUri: loopbackRedirectSchema, proof: z.string().max(4096) }).strict();
const completeSchema = z.object({ requestId: opaqueSchema, grant: opaqueSchema, proof: z.string().max(4096) }).strict();
const pollSchema = z.object({ requestId: opaqueSchema, deviceCode: opaqueSchema, proof: z.string().max(4096) }).strict();

function publicIds({ deviceNumber, userNumber, profileNumber }: DeviceRecord) {
  return { deviceNumber, userNumber, profileNumber };
}

export class NativeLoginService {
  private readonly challenges = new Map<string, { thumbprint: string; expiresAt: number }>();
  private readonly proofs = new Map<string, number>();
  constructor(private readonly store: CloudStore, private readonly origin: string, private readonly onRevoke: (id: string) => void = () => undefined,
    private readonly sign = store.serverSigner([origin])) {}
  prune(): void {
    const now = Date.now();
    for (const [nonce, entry] of this.challenges) if (entry.expiresAt <= now) this.challenges.delete(nonce);
    for (const [hash, expiry] of this.proofs) if (expiry <= now) this.proofs.delete(hash);
  }
  async client(route: string, input: unknown, options: { includeProfile?: boolean; includeTime?: boolean; includePublicIds?: boolean } = {}): Promise<unknown> {
    if (route === "challenge") {
      const { publicKey, clientNonce } = z.object({ publicKey: devicePublicKeySchema, clientNonce: clientNonceSchema }).strict().parse(input);
      const { thumbprint } = await validateDeviceKey(publicKey); this.prune();
      if (this.challenges.size >= 4096) throw new HttpError(429, "Device login is busy.");
      const nonce = opaqueToken(); this.challenges.set(nonce, { thumbprint, expiresAt: Date.now() + 60_000 });
      return { nonce, server: this.sign({ audience: this.origin + "/auth/device/challenge", clientNonce, nonce }, options.includeTime) };
    }
    if (route === "start") {
      const data = startSchema.parse(input), { key, thumbprint } = await validateDeviceKey(data.publicKey);
      const challenge = this.challenges.get(data.nonce); this.challenges.delete(data.nonce);
      if (!challenge || challenge.thumbprint !== thumbprint || challenge.expiresAt <= Date.now()) throw new HttpError(401, "Login challenge expired.");
      await this.proof(data.proof, key, route, thumbprint, data.nonce);
      const result = this.store.nativeLogins.create({ ...data, publicKey: JSON.stringify(key), thumbprint });
      return { ...result, verificationUri: this.origin + "/?login=" + result.requestId };
    }
    if (route === "status" || route === "wishes") {
      const data = route === "wishes" ? deviceStatusRequestSchema.extend({ request: z.unknown() }).parse(input)
        : deviceStatusRequestSchema.parse(input);
      const { key, thumbprint } = await validateDeviceKey(data.publicKey);
      const challenge = this.challenges.get(data.nonce); this.challenges.delete(data.nonce);
      if (!challenge || challenge.thumbprint !== thumbprint || challenge.expiresAt <= Date.now()) throw new HttpError(401, "Device status challenge rejected.");
      await this.proof(data.proof, key, route, data.deviceId, data.nonce);
      const device = this.store.device(data.deviceId);
      let status: DeviceAuthorizationStatus;
      if (!device) status = "not_registered";
      else if (device.thumbprint !== thumbprint || device.accountId !== data.accountId || device.profileId !== data.profileId) status = "credential_mismatch";
      else if (device.revokedAt !== null) status = "revoked";
      else if (!this.store.accounts.active(device.accountId)) status = "account_disabled";
      else status = "valid";
      if (route === "wishes") {
        if (status !== "valid") throw new HttpError(403, "Device is not authorized.");
        const request = wishRequestSchema.parse("request" in data ? data.request : undefined);
        const result = await this.store.wishes.request(request, data.accountId, () =>
          this.store.device(data.deviceId)?.revokedAt === null && this.store.accounts.active(data.accountId));
        return { result, nonce: data.nonce };
      }
      const response = { status, deviceId: data.deviceId, accountId: data.accountId, profileId: data.profileId, nonce: data.nonce,
        ...(options.includePublicIds && device && status !== "credential_mismatch" && publicIds(device)) };
      // Older clients strictly validate the status envelope. Only disclose display fields on explicit opt-in.
      if (status !== "valid" || !options.includeProfile) return response;
      const account = this.store.accountById(data.accountId)!;
      return { ...response, account: { name: account.name, avatar: this.store.accounts.avatar(data.accountId)?.toString("base64") } };
    }
    if (route === "revoke") {
      const data = z.object({ deviceId: z.uuid(), nonce: opaqueSchema, proof: z.string().max(4096) }).strict().parse(input);
      const device = this.store.device(data.deviceId), challenge = this.challenges.get(data.nonce); this.challenges.delete(data.nonce);
      if (!device || !challenge || challenge.thumbprint !== device.thumbprint || challenge.expiresAt <= Date.now()) throw new HttpError(401, "Device revocation challenge rejected.");
      await this.proof(data.proof, JSON.parse(device.publicKey), route, device.id, data.nonce);
      this.store.revokeDevice(device.id, device.accountId); this.onRevoke(device.id);
      return { revoked: true };
    }
    if (route === "poll" || route === "cancel") {
      const data = pollSchema.parse(input), row = this.store.nativeLogins.get(data.requestId);
      if (!row) return { status: "expired_token" };
      if (!secureEqual(row.deviceCodeHash, tokenHash(data.deviceCode))) throw new HttpError(401, "Invalid device login credential.");
      await this.proof(data.proof, JSON.parse(row.publicKey), route, row.thumbprint, data.deviceCode);
      this.prune();
      const hash = tokenHash(data.proof);
      if (this.proofs.has(hash)) throw new HttpError(401, "Device proof was already used.");
      if (this.proofs.size >= 8192) throw new HttpError(429, "Device login is busy.");
      this.proofs.set(hash, Date.now() + DEVICE_PROOF_REPLAY_TTL_MS);
      if (route === "cancel") {
        const deviceId = this.store.nativeLogins.cancel(data.requestId);
        if (deviceId) this.onRevoke(deviceId);
        return { status: "cancelled" };
      }
      const result = this.store.nativeLogins.poll(data.requestId);
      if (result.status !== "authorized") return result;
      const { device } = result;
      return { status: "authorized", device: { id: device.id, accountId: device.accountId, profileId: device.profileId,
        ...(options.includePublicIds && publicIds(device)) },
        account: this.accountSummary(device.accountId, options.includePublicIds) };
    }
    if (route === "exchange") {
      const data = exchangeSchema.parse(input), row = this.store.nativeLogins.get(data.requestId);
      if (!row) throw new HttpError(401, "Device login expired.");
      await this.proof(data.proof, JSON.parse(row.publicKey), route, row.thumbprint, data.code);
      const result = this.store.nativeLogins.exchange(data.requestId, data.code, data.verifier, data.redirectUri);
      if (!result) throw new HttpError(401, "Invalid or consumed authorization code.");
      return { ...result, account: this.accountSummary(result.accountId, options.includePublicIds) };
    }
    if (route === "complete") {
      const data = completeSchema.parse(input), row = this.store.nativeLogins.get(data.requestId);
      if (!row) throw new HttpError(401, "Device login expired.");
      await this.proof(data.proof, JSON.parse(row.publicKey), route, row.thumbprint, data.grant);
      const device = this.store.nativeLogins.complete(data.requestId, data.grant);
      if (!device) throw new HttpError(401, "Device authorization expired or was revoked.");
      return { id: device.id, accountId: device.accountId, profileId: device.profileId,
        ...(options.includePublicIds && publicIds(device)) };
    }
    throw new HttpError(404, "Unknown device login operation.");
  }
  review(requestId: string) {
    opaqueSchema.parse(requestId);
    const row = this.store.nativeLogins.get(requestId);
    if (!row || row.expiresAt <= Date.now() || row.accountId || row.deniedAt !== null) throw new HttpError(410, "This login request has expired or was already authorized. Start login again on the device.");
    return { requestId, callbackAvailable: !!row.redirectUri, name: row.name, profileId: row.profileId, thumbprint: row.thumbprint, expiresAt: row.expiresAt };
  }
  authorize(input: unknown, accountId: string, token: string) {
    const data = z.object({ requestId: opaqueSchema, accountId: z.uuid(), thumbprint: z.string().max(128), allow: z.boolean(),
      method: z.enum(["device", "callback"]).default("device") }).strict().parse(input);
    const row = this.store.nativeLogins.get(data.requestId);
    if (data.accountId !== accountId || row?.thumbprint !== data.thumbprint) throw new HttpError(409, "The account or device changed. Review this login again.");
    const result = this.store.nativeLogins.authorize(data.requestId, accountId, token, data.allow, data.method);
    if (!result) throw new HttpError(410, "This login request has expired or was already authorized.");
    if (typeof result !== "string") return { status: data.allow ? "approved" : "denied" };
    const target = new URL(result); target.searchParams.set("iss", this.origin);
    return { status: "redirect", redirectUri: target.href };
  }
  private async proof(value: string, key: Parameters<typeof verifyDeviceProof>[1], route: string, subject: string, nonce: string) {
    try { await verifyDeviceProof(value, key, { audience: this.origin + "/auth/device/" + route, subject, nonce }); }
    catch { throw new HttpError(401, "Device proof rejected."); }
  }
  private accountSummary(id: string, includePublicIds?: boolean) {
    const account = this.store.accountById(id);
    if (!account) throw new HttpError(401, "Account is unavailable.");
    return { id: account.id, name: account.name, ...(includePublicIds && { userNumber: account.userNumber }) };
  }
}
