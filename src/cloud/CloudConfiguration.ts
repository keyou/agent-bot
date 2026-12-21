import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { z } from "zod";
import type { CloudServerOptions } from "./CloudServer.js";
import { iceConfigurationSchema } from "./IceConfiguration.js";
import { secretEnvironment } from "../config/secretEnvironment.js";
import { accountsSettingsSchema } from "./PasswordAccounts.js";
import { managementSettingsSchema } from "./CloudManagementServer.js";
import { recoverySettingsSchema } from './RecoveryAdmission.js';
import { isIpRange } from '../utils/IpAllowList.js';
const schema = z.object({
  origin: z.string().url(), additionalOrigins: z.array(z.string().url()).optional(),
  host: z.string().default("127.0.0.1"), port: z.number().int().min(1).max(65535).default(8787),
  sqlitePath: z.string().default("./data/cloud.sqlite"), development: z.boolean().default(false),
  oidc: z.object({ issuer: z.string().url(), clientId: z.string().min(1), clientSecret: z.string().min(1).optional() }).strict().optional(),
  accounts: accountsSettingsSchema.optional(),
  management: managementSettingsSchema.optional(),
  tls: z.object({ cert: z.string(), key: z.string() }).strict().optional(),
  webrtc: iceConfigurationSchema.optional(),
  recovery: recoverySettingsSchema,
  trustedProxies: z.array(z.string().refine(isIpRange)).max(16).default([]),
}).strict();
export function loadCloudConfiguration(filename: string): CloudServerOptions {
  const config = schema.parse(YAML.parse(fs.readFileSync(filename, "utf8")));
  const base = path.dirname(path.resolve(filename));
  return { ...config, sqlitePath: path.resolve(base, config.sqlitePath),
    management: config.management ? { ...config.management, publicKey: path.resolve(base, config.management.publicKey) } : undefined,
    oidc: config.oidc ? { ...config.oidc, clientSecret: secretEnvironment("AGENT_BOT_OIDC_CLIENT_SECRET", config.oidc.clientSecret) } : undefined,
    webrtc: config.webrtc ? {...config.webrtc, turn: config.webrtc.turn ? {...config.webrtc.turn,
      secret: secretEnvironment("AGENT_BOT_TURN_SECRET", config.webrtc.turn.secret)} : undefined} : undefined,
    tls: config.tls ? { cert: path.resolve(base, config.tls.cert), key: path.resolve(base, config.tls.key) } : undefined };
}
