import { generateKeyPairSync } from "node:crypto";
import { expect, test } from "vitest";
import { clientNonce, cloudSigner, serverProofSchema, verifyCloud } from "../../src/protocol/CloudIdentity.js";

test("server proofs bind both nonces, the exact entry, operation and advertised addresses", () => {
  const addresses = ["https://203.0.113.3", "https://one.example.com", "https://two.example.com"];
  const sign = cloudSigner(generateKeyPairSync("ed25519").privateKey, addresses);
  const challenge = { audience: addresses[0] + "/auth/device/challenge", clientNonce: clientNonce(), nonce: clientNonce() };
  const proof = serverProofSchema.parse(sign(challenge));
  const pinned = verifyCloud(proof, challenge);
  expect(proof).not.toHaveProperty("serverTime");
  const timed = serverProofSchema.parse(sign(challenge, true));
  expect(timed.serverTime).toBeTypeOf("number");
  expect(verifyCloud(timed, challenge, pinned)).toEqual(pinned);
  expect(() => verifyCloud({ ...timed, serverTime: timed.serverTime! + 1 }, challenge, pinned)).toThrow("Invalid cloud proof");
  expect(() => verifyCloud({ ...timed, serverTime: undefined }, challenge, pinned)).toThrow("Invalid cloud proof");
  expect(pinned.origins).toEqual(addresses);
  const socket = { ...challenge, audience: addresses[2] + "/device/connect" };
  expect(verifyCloud(sign(socket), socket, pinned)).toEqual(pinned);
  for (const changed of [{ nonce: clientNonce() }, { clientNonce: clientNonce() },
    { audience: addresses[1] + "/auth/device/challenge" }, { audience: addresses[0] + "/device/connect" }]) {
    expect(() => verifyCloud(proof, { ...challenge, ...changed }, pinned)).toThrow();
  }
  expect(() => verifyCloud({ ...proof, origins: [...addresses, "https://other.example.com"] }, challenge, pinned)).toThrow();
  const impostor = cloudSigner(generateKeyPairSync("ed25519").privateKey, addresses);
  expect(() => verifyCloud(impostor(challenge), challenge, pinned)).toThrow("identity changed");
});
