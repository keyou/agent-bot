import { createPrivateKey, X509Certificate } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { lock } from "proper-lockfile";
import { z } from "zod";
import { profileKey } from "../connection/ProfileVault.js";
import { lanIssuerName, type LanOptions } from "../protocol/Lan.js";
import { writePrivate } from "./LanPairings.js";

const day = 86400000;
export const renewalWindow = 7 * day;
const authorityRecord = z
  .object({ version: z.literal(2), hostId: z.uuid(), profileId: z.string(), ca: z.string() })
  .strict();
type KeyStore = Pick<import("@napi-rs/keyring").Entry, "getPassword" | "setPassword">;
export type LanKeyProvider = (home: string, hostId: string, profileId: string) => KeyStore;

export function lanKeyEntry(home: string, hostId: string, profileId: string) {
  const { Entry } = createRequire(import.meta.url)("@napi-rs/keyring") as typeof import("@napi-rs/keyring");
  return new Entry("AgentBot LAN CA", profileKey(home, lanIssuerName(hostId, profileId)), {
    linux: { store: "secret-service" },
  });
}

export interface LanCertificate {
  cert: string;
  private: string;
  ca?: X509Certificate;
}
export function validateCertificate(credentials: LanCertificate, settings: LanOptions, now = Date.now()) {
  const cert = new X509Certificate(credentials.cert);
  if (
    !(settings.hostname ? cert.checkHost(settings.hostname) : cert.checkIP(settings.host)) ||
    !cert.checkPrivateKey(createPrivateKey(credentials.private)) ||
    Date.parse(cert.validFrom) > now ||
    Date.parse(cert.validTo) <= now
  )
    throw Error("证书与局域网地址或私钥不匹配，或证书已过期");
  return cert;
}

function credential<T>(operation: () => T) {
  try {
    return operation();
  } catch {
    throw Error("无法使用系统凭据库保存或读取局域网 CA 私钥，请解锁凭据库后重试");
  }
}

export class LanCertificates {
  constructor(
    private readonly home: string,
    private readonly profileId: string,
    private readonly provider: LanKeyProvider = lanKeyEntry,
  ) {}
  private async authority(hostId: string, now: number) {
    const dir = path.join(this.home, "data", "lan");
    const file = path.join(dir, "identity.json");
    const pending = path.join(dir, "pending-authority.json");
    const release = await lock(dir, { lockfilePath: path.join(dir, "authority.lock"), retries: 3 });
    try {
      const previous = fs.existsSync(file)
        ? authorityRecord.parse(JSON.parse(fs.readFileSync(file, "utf8")))
        : undefined;
      if (previous && (previous.hostId !== hostId || previous.profileId !== this.profileId))
        throw Error("局域网 CA 不属于当前电脑或 Profile");
      const entry = credential(() => this.provider(this.home, hostId, this.profileId));
      let key = credential(() => entry.getPassword());
      const name = lanIssuerName(hostId, this.profileId);
      let pem: string;
      if (previous) {
        pem = previous.ca;
        if (!key) throw Error("找不到此 Profile 的局域网 CA 私钥，请恢复系统凭据库");
      } else if (key) {
        // A previous write may have reached the credential store but not the final rename.
        if (!fs.existsSync(pending)) throw Error("缺少与凭据库匹配的局域网 CA 记录，请恢复 identity.json");
        const staged = authorityRecord.parse(JSON.parse(fs.readFileSync(pending, "utf8")));
        if (staged.hostId !== hostId || staged.profileId !== this.profileId)
          throw Error("待恢复的局域网 CA 不属于当前 Profile");
        pem = staged.ca;
      } else {
        const { generate } = await import("selfsigned");
        const issuer = await generate([{ name: "commonName", value: name }], {
          keyType: "ec",
          curve: "P-256",
          algorithm: "sha256",
          notBeforeDate: new Date(now - 300000),
          notAfterDate: new Date(now + 3650 * day),
          extensions: [
            { name: "basicConstraints", cA: true },
            { name: "keyUsage", keyCertSign: true, cRLSign: true },
          ],
        });
        pem = issuer.cert;
        writePrivate(pending, { version: 2, hostId, profileId: this.profileId, ca: pem });
        credential(() => entry.setPassword(issuer.private));
        key = credential(() => entry.getPassword());
        if (!key || key !== issuer.private) throw Error("无法确认局域网 CA 私钥已保存");
      }
      const ca = new X509Certificate(pem);
      if (
        !ca.ca ||
        ca.subject !== "CN=" + name ||
        !ca.verify(ca.publicKey) ||
        !ca.checkPrivateKey(createPrivateKey(key))
      )
        throw Error("局域网 CA 与凭据库私钥不匹配");
      if (Date.parse(ca.validFrom) > now || Date.parse(ca.validTo) <= now) throw Error("局域网 CA 已过期或尚未生效");
      if (!previous) fs.renameSync(pending, file);
      return { ca, key };
    } finally {
      await release();
    }
  }

  async issue(hostId: string, settings: LanOptions, now = Date.now()): Promise<LanCertificate> {
    if (settings.cert && settings.key) {
      return { cert: fs.readFileSync(settings.cert, "utf8"), private: fs.readFileSync(settings.key, "utf8") };
    }
    const { ca, key } = await this.authority(hostId, now);
    const { generate } = await import("selfsigned");
    const leaf = await generate([{ name: "commonName", value: settings.host }], {
      ca: { key, cert: ca.toString() },
      keyType: "ec",
      curve: "P-256",
      algorithm: "sha256",
      notBeforeDate: new Date(now - 300000),
      notAfterDate: new Date(Math.min(now + 30 * day, Date.parse(ca.validTo))),
      extensions: [
        { name: "basicConstraints", cA: false },
        { name: "keyUsage", digitalSignature: true },
        { name: "extKeyUsage", serverAuth: true },
        { name: "subjectAltName", altNames: [{ type: 7, ip: settings.host }] },
      ],
    });
    return { ca, cert: leaf.cert, private: leaf.private };
  }
}
