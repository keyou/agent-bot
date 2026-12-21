import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { expect, test } from "vitest";
import { isDirectWorkspaceRequest } from "../../src/local-files/WorkspaceOrigin.js";
import { IpAllowList, isIpRange } from "../../src/utils/IpAllowList.js";

function request(peer: string, local = "192.168.1.10", headers: IncomingMessage["headers"] = {}) {
  const socket = new Socket();
  Object.defineProperties(socket, { remoteAddress: { value: peer }, localAddress: { value: local }, localPort: { value: 8080 } });
  const request = new IncomingMessage(socket);
  request.headers = { host: `${local.includes(":") ? `[${local}]` : local}:8080`, ...headers };
  return request;
}

test("default direct access only permits physical loopback peers", () => {
  expect(isDirectWorkspaceRequest(request("127.0.0.1", "127.0.0.1"))).toBe(true);
  expect(isDirectWorkspaceRequest(request("::ffff:127.0.0.1", "127.0.0.1"))).toBe(true);
  expect(isDirectWorkspaceRequest(request("::1", "::1"))).toBe(true);
  expect(isDirectWorkspaceRequest(request("192.168.1.20"))).toBe(false);
});

test("configured IPs and CIDRs authorize only their physical peers", () => {
  const policy = new IpAllowList(["192.168.1.0/24", "10.2.3.4", "2001:db8:1234::/48"]);
  for (const peer of ["192.168.1.20", "::ffff:192.168.1.20", "10.2.3.4", "2001:db8:1234::abc"]) {
    expect(isDirectWorkspaceRequest(request(peer), policy), peer).toBe(true);
  }
  for (const peer of ["192.168.2.20", "10.2.3.5", "127.0.0.1", "2001:db8:1235::1"]) {
    expect(isDirectWorkspaceRequest(request(peer), policy), peer).toBe(false);
  }
  expect(isDirectWorkspaceRequest(request("127.0.0.1"), new IpAllowList([]))).toBe(false);
});

test("IPv4 wildcard does not silently enable IPv6 or treat a bind address as a CIDR", () => {
  expect(isDirectWorkspaceRequest(request("203.0.113.5"), new IpAllowList(["0.0.0.0/0"]))).toBe(true);
  expect(isDirectWorkspaceRequest(request("2001:db8::1"), new IpAllowList(["0.0.0.0/0"]))).toBe(false);
  expect(isDirectWorkspaceRequest(request("203.0.113.5"), new IpAllowList(["::/0"]))).toBe(false);
  expect(isDirectWorkspaceRequest(request("203.0.113.5"), new IpAllowList(["0.0.0.0"]))).toBe(false);
});

test.each([
  { forwarded: "for=192.168.1.20" }, { "x-forwarded-for": "192.168.1.20" }, { "x-real-ip": "192.168.1.20" },
  { via: "proxy" }, { "x-agentbot-relay-authorization": "forged" }, { origin: "https://attacker.test" },
  { host: "attacker.test:8080" }, { host: "192.168.1.10:8081" }, { "sec-fetch-site": "cross-site" },
])("wildcard direct access still rejects spoofing and cross-origin headers: %j", headers => {
  expect(isDirectWorkspaceRequest(request("192.168.1.20", "192.168.1.10", headers), new IpAllowList(["0.0.0.0/0"]))).toBe(false);
});

test.each(["*", "localhost", "10.0.0.0/33", "::/129", "10.0.0.1/-1", "10.0.0.1/", "::/1/2", "fe80::1%eth0"])("rejects invalid IP policy %s", value => {
  expect(isIpRange(value)).toBe(false);
  expect(() => new IpAllowList([value])).toThrow();
});
