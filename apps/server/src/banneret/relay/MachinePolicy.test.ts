// @effect-diagnostics nodeBuiltinImport:off - signs fixtures with node:crypto, as an admin would.
import * as NodeCrypto from "node:crypto";

import { describe, expect, it } from "@effect/vitest";
import { machinePolicySignaturePrefix } from "@t3tools/contracts";

import * as MachinePolicy from "./MachinePolicy.ts";
import { keyFromSeed } from "./RelaySigning.ts";

const ORIGIN = "https://relay.example";
const admin = keyFromSeed(new Uint8Array(32).fill(7));
const other = keyFromSeed(new Uint8Array(32).fill(8));
const IMAGE = `sha256:${"a".repeat(64)}`;
const document = { schemaVersion: 1, revision: 2, sandboxImages: [IMAGE] };

const bytesOf = (value: object) => Buffer.from(JSON.stringify(value));
const sign = (value: object, key = admin, origin = ORIGIN) => ({
  document: bytesOf(value).toString("base64"),
  signature: NodeCrypto.sign(
    null,
    Buffer.concat([Buffer.from(machinePolicySignaturePrefix(origin)), bytesOf(value)]),
    key.privateKey,
  ).toString("base64"),
});
const applied = MachinePolicy.receivePolicy({ publicKey: admin.publicKey }, ORIGIN, sign(document));

describe("signed machine policy", () => {
  it("applies a policy the admin signed for this relay", () => {
    expect(applied).toMatchObject({ applied: { revision: 2, sandboxImages: [IMAGE] } });
    expect(applied.refused).toBeUndefined();
  });

  it.each([
    ["signed by another key", sign(document, other), "bad_signature"],
    ["signed for another relay", sign(document, admin, "https://other.example"), "bad_signature"],
    [
      "altered after signing",
      { ...sign(document), document: bytesOf({ ...document, revision: 3 }).toString("base64") },
      "bad_signature",
    ],
    [
      "with a key this build cannot enforce",
      sign({ ...document, revision: 3, limits: { maxRuntimeMode: "auto" } }),
      "unsupported",
    ],
    ["older than the applied one", sign({ ...document, revision: 1 }), "older_revision"],
  ])("refuses a policy %s and keeps the applied one", (_, served, refusal) => {
    expect(MachinePolicy.receivePolicy(applied, ORIGIN, served)).toEqual({
      ...applied,
      refused: refusal,
    });
  });

  it("does not take the relay's own key as the admin key", () => {
    expect(
      MachinePolicy.isUsableOfferedKey({
        machinePolicyPublicKey: other.publicKey,
        capabilitiesPublicKey: other.publicKey,
      }),
    ).toBe(false);
  });
});
