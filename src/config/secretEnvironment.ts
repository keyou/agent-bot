import fs from "node:fs";

/** Supports file-mounted container secrets without putting their values in process arguments. */
export function secretEnvironment(name: string, fallback?: string): string | undefined {
  const value = process.env[name], filename = process.env[name + "_FILE"];
  if (value && filename) throw new Error(`Configure only ${name} or ${name}_FILE, not both.`);
  if (!filename) return value || fallback;
  const stat = fs.statSync(filename);
  if (!stat.isFile() || stat.size < 1 || stat.size > 16_384) throw new Error(`${name}_FILE must name a non-empty secret file of at most 16 KiB.`);
  const secret = fs.readFileSync(filename, "utf8").replace(/\r?\n$/u, "");
  if (!secret) throw new Error(`${name}_FILE contains an empty secret.`);
  return secret;
}
