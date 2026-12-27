import { BlockList, isIP } from "node:net";

export const LOOPBACK_NETWORKS: readonly string[] = Object.freeze(["127.0.0.0/8", "::1/128"]);
export const ALL_NETWORKS: readonly string[] = Object.freeze(["0.0.0.0/0", "::/0"]);

// Older installations may already listen on a LAN address without an explicit policy.
export function defaultAllowFrom(host: string): readonly string[] {
  return host === "127.0.0.1" ? ALL_NETWORKS : LOOPBACK_NETWORKS;
}

function parseRange(value: string) {
  const [address, prefix, extra] = value.split("/"), family = isIP(address ?? "");
  if (!family || extra !== undefined || value.includes("%") || (prefix !== undefined && !/^(?:0|[1-9]\d*)$/u.test(prefix))) {
    throw new Error("Expected an IP address or CIDR network.");
  }
  const bits = prefix === undefined ? (family === 4 ? 32 : 128) : Number(prefix);
  if (bits > (family === 4 ? 32 : 128)) throw new Error("Invalid CIDR prefix length.");
  return { address: address!, bits, family: family === 4 ? "ipv4" as const : "ipv6" as const };
}

export function isIpRange(value: string): boolean {
  try { parseRange(value); return true; } catch { return false; }
}

/** Separate families prevent ::/0 from implicitly trusting IPv4-mapped peers. */
export class IpAllowList {
  private readonly ipv4 = new BlockList();
  private readonly ipv6 = new BlockList();

  constructor(ranges: readonly string[]) {
    for (const value of ranges) {
      const { address, bits, family } = parseRange(value);
      this[family].addSubnet(address, bits, family);
    }
  }

  includes(address: string): boolean {
    const family = isIP(address);
    return family === 4 ? this.ipv4.check(address, "ipv4") : family === 6 && this.ipv6.check(address, "ipv6");
  }
}
