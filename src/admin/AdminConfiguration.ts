import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { z } from "zod";
import { requireSecureUrl } from "../cloud/HttpSecurity.js";
export const adminConfigurationSchema = z.object({
  origin: z.string().url(), cloudOrigin: z.string().url(), host: z.enum(["127.0.0.1", "::1"]).default("127.0.0.1"), port: z.number().int().min(1).max(65535).default(8791),
  sqlitePath: z.string(), signingKey: z.string(), encryptionKey: z.string(), managementUrl: z.string().url().default("http://127.0.0.1:8790"),
  development: z.boolean().default(false), tls: z.object({ cert: z.string(), key: z.string() }).strict().optional(),
}).strict();
export type AdminConfiguration = z.infer<typeof adminConfigurationSchema>;
export function validateAdminConfiguration(config: AdminConfiguration): AdminConfiguration {
  const origin = requireSecureUrl(config.origin, config.development), cloud = requireSecureUrl(config.cloudOrigin, config.development), management = new URL(config.managementUrl);
  if (origin.pathname !== "/" || cloud.pathname !== "/") throw new Error("Admin and cloud origins must not include paths.");
  if (origin.hostname === cloud.hostname) throw new Error("Admin and public cloud must use different hostnames. Cookies are not isolated by port.");
  if (management.origin !== config.managementUrl || management.hostname !== "127.0.0.1" || management.protocol !== "http:") throw new Error("Management URL must address the private loopback listener.");
  return config;
}
export function loadAdminConfiguration(filename: string): AdminConfiguration {
  const config = adminConfigurationSchema.parse(YAML.parse(fs.readFileSync(filename, "utf8"))), base = path.dirname(path.resolve(filename));
  return validateAdminConfiguration({ ...config, sqlitePath: path.resolve(base, config.sqlitePath), signingKey: path.resolve(base, config.signingKey), encryptionKey: path.resolve(base, config.encryptionKey),
    tls: config.tls ? { cert: path.resolve(base, config.tls.cert), key: path.resolve(base, config.tls.key) } : undefined });
}
