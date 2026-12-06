// @effect-diagnostics nodeBuiltinImport:off - starts an isolated test signer with an ephemeral key.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import { expect, it } from "vite-plus/test";

import { signApproval, verifiesApproval, type ApprovalChallenge } from "./personAuthority.ts";

function signInCompanion(challenge: ApprovalChallenge) {
  const program = `
    import { generateKeyPairSync } from "node:crypto";
    import { readFileSync } from "node:fs";
    import { signApproval } from ${JSON.stringify(new URL("./personAuthority.ts", import.meta.url).href)};

    const challenge = JSON.parse(readFileSync(0, "utf8"));
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    process.stdout.write(JSON.stringify({
      publicKey: publicKey.export({ type: "spki", format: "pem" }),
      proof: signApproval(privateKey, challenge).toString("base64"),
    }));
  `;
  // The fixture driver stands in for a trusted operator on stdin. The child exposes no listener.
  const signed: { publicKey: string; proof: string } = JSON.parse(
    NodeChildProcess.execFileSync(process.execPath, ["--input-type=module", "--eval", program], {
      input: JSON.stringify(challenge),
      timeout: 5000,
      encoding: "utf8",
    }),
  );
  return {
    key: NodeCrypto.createPublicKey(signed.publicKey),
    proof: Buffer.from(signed.proof, "base64"),
  };
}

it("binds a companion's approval to one environment, request, action and target", () => {
  const action = { kind: "grant", threadId: "thread-a", linkId: "link-a" } as const;
  const pending = { audience: "environment-a", requestId: "request-a", expiresAt: 2000, action };
  const { key, proof } = signInCompanion(pending);

  expect(verifiesApproval(key, pending, proof, 1999)).toBe(true);
  for (const changed of [
    { ...pending, audience: "environment-b" },
    { ...pending, requestId: "request-b" },
    { ...pending, expiresAt: 3000 },
    { ...pending, action: { ...action, linkId: null } },
    { ...pending, action: { ...action, threadId: "thread-b" } },
    { ...pending, action: { ...action, kind: "revoke" } },
    { ...pending, action: { kind: "confirm-device", sessionId: "device-a" } },
  ] satisfies ApprovalChallenge[]) {
    expect(verifiesApproval(key, changed, proof, 1999)).toBe(false);
  }
  expect(verifiesApproval(key, pending, proof, 2000)).toBe(false);
  const otherKey = NodeCrypto.generateKeyPairSync("ed25519");
  const forgedProof = signApproval(otherKey.privateKey, pending);
  expect(verifiesApproval(key, pending, forgedProof, 1999)).toBe(false);
});

it("a device confirmation names the exact session", () => {
  const pending = {
    audience: "environment-a",
    requestId: "confirm-a",
    expiresAt: 2000,
    action: { kind: "confirm-device", sessionId: "session-a" },
  } as const;
  const { key, proof } = signInCompanion(pending);
  expect(verifiesApproval(key, pending, proof, 1999)).toBe(true);
  expect(
    verifiesApproval(
      key,
      { ...pending, action: { ...pending.action, sessionId: "session-b" } },
      proof,
      1999,
    ),
  ).toBe(false);
});
