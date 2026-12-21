import { expect, test } from "vitest";
import { generateKeyPair } from "jose";
import { randomUUID } from "node:crypto";
import { ManagementVerifier, signManagementRequest } from "../../src/cloud/ManagementProof.js";
test("management proofs bind actor, path, method and body and reject replay or another service key", async () => {
  const key = await generateKeyPair("ES256"), wrong = await generateKeyPair("ES256"), verifier = new ManagementVerifier(key.publicKey), actor = randomUUID();
  const proof = await signManagementRequest(key.privateKey, actor, "POST", "/policy", '{"invitations":true}');
  await expect(verifier.verify(proof, "POST", "/policy", '{"invitations":false}')).rejects.toThrow("authentication");
  await expect(verifier.verify(proof, "POST", "/restart", '{"invitations":true}')).rejects.toThrow("authentication");
  await expect(verifier.verify(proof, "GET", "/policy", '{"invitations":true}')).rejects.toThrow("authentication");
  expect(await verifier.verify(proof, "POST", "/policy", '{"invitations":true}')).toBe(actor);
  await expect(verifier.verify(proof, "POST", "/policy", '{"invitations":true}')).rejects.toThrow("authentication");
  await expect(verifier.verify(await signManagementRequest(wrong.privateKey, actor, "GET", "/status", ""), "GET", "/status", "")).rejects.toThrow("authentication");
});
