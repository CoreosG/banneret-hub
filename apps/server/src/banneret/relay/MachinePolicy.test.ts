// oxlint-disable effecttsgo/node-builtin-import -- signs fixtures with node:crypto, as an admin would.
import * as NodeCrypto from "node:crypto";

import { describe, expect, it } from "@effect/vitest";
import { machinePolicyKeyRotationMessage, machinePolicySignaturePrefix } from "@t3tools/contracts";

import * as MachinePolicy from "./MachinePolicy.ts";
import { keyFromSeed } from "./RelaySigning.ts";

const ORIGIN = "https://relay.example";
const admin = keyFromSeed(new Uint8Array(32).fill(7));
const other = keyFromSeed(new Uint8Array(32).fill(8));
const next = keyFromSeed(new Uint8Array(32).fill(9));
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
      sign({ ...document, revision: 3, settings: {} }),
      "unsupported",
    ],
    [
      // SAFE-05: no signed policy limits the permission mode.
      "that limits the permission mode",
      sign({ ...document, revision: 3, limits: { maxRuntimeMode: "auto" } }),
      "unsupported",
    ],
    [
      "with a machine-wide managed-policy key",
      sign({ ...document, revision: 3, limits: { connect: false } }),
      "unsupported",
    ],
    ["older than the applied one", sign({ ...document, revision: 1 }), "older_revision"],
  ])("refuses a policy %s and keeps the applied one", (_, served, refusal) => {
    expect(MachinePolicy.receivePolicy(applied, ORIGIN, served)).toEqual({
      ...applied,
      refused: refusal,
    });
  });

  it("applies the managed-policy keys, and a later refusal does not lift them", () => {
    const limits = {
      worktreeLayoutCommands: false,
      providers: { allowedDrivers: ["codex"] },
    };
    const limited = MachinePolicy.receivePolicy(
      applied,
      ORIGIN,
      sign({ schemaVersion: 1, revision: 3, limits }),
    );
    expect(limited.applied?.limits).toEqual(limits);
    expect(
      MachinePolicy.receivePolicy(limited, ORIGIN, sign({ schemaVersion: 1, revision: 4 }, other)),
    ).toEqual({ ...limited, refused: "bad_signature" });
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

describe("rotating the admin key", () => {
  const rotation = (from = admin, to = next, origin = ORIGIN) =>
    `${to.publicKey} ${NodeCrypto.sign(
      null,
      Buffer.from(machinePolicyKeyRotationMessage(origin, from.publicKey, to.publicKey)),
      from.privateKey,
    ).toString("base64")}`;
  const third = { schemaVersion: 1, revision: 3 };
  const rotated = MachinePolicy.receivePolicy(applied, ORIGIN, {
    ...sign(third, next),
    keyRotation: rotation(),
  });

  it("keeps the stored key while the policy is still signed with it", () => {
    expect(
      MachinePolicy.receivePolicy(applied, ORIGIN, { ...sign(third), keyRotation: rotation() }),
    ).toMatchObject({ publicKey: admin.publicKey, applied: { revision: 3 } });
  });

  it("stores the next key once a policy signed with it verifies", () => {
    expect(rotated).toMatchObject({ publicKey: next.publicKey, applied: { revision: 3 } });
    expect(rotated.refused).toBeUndefined();
    // The relay keeps sending the record; a machine that already moved ignores it.
    expect(
      MachinePolicy.receivePolicy(rotated, ORIGIN, {
        ...sign({ ...third, revision: 4 }, next),
        keyRotation: rotation(),
      }),
    ).toMatchObject({ publicKey: next.publicKey, applied: { revision: 4 } });
  });

  it("refuses the previous key after the overlap ends", () => {
    expect(MachinePolicy.receivePolicy(rotated, ORIGIN, sign({ ...third, revision: 4 }))).toEqual({
      ...rotated,
      refused: "bad_signature",
    });
  });

  const last = keyFromSeed(new Uint8Array(32).fill(10));
  it.each([
    ["without a record", sign(third, next)],
    ["whose record another key signed", { ...sign(third, next), keyRotation: rotation(other) }],
    [
      "whose record is for another relay",
      { ...sign(third, next), keyRotation: rotation(admin, next, "https://other.example") },
    ],
    [
      "signed by a key the record does not name",
      { ...sign(third, other), keyRotation: rotation() },
    ],
    // Two rotations passed: the record hands over from a key this machine never stored.
    ["after a missed rotation", { ...sign(third, last), keyRotation: rotation(next, last) }],
  ])("refuses a new key %s", (_, served) => {
    expect(MachinePolicy.receivePolicy(applied, ORIGIN, served)).toEqual({
      ...applied,
      refused: "bad_signature",
    });
  });

  it("never rotates to the relay's own key", () => {
    const served = { ...sign(third, next), keyRotation: rotation() };
    expect(MachinePolicy.receivePolicy(applied, ORIGIN, served, next.publicKey)).toEqual({
      ...applied,
      refused: "bad_signature",
    });
  });

  it("does not move to the next key for a policy it cannot apply", () => {
    const served = { ...sign({ ...third, settings: {} }, next), keyRotation: rotation() };
    expect(MachinePolicy.receivePolicy(applied, ORIGIN, served)).toEqual({
      ...applied,
      refused: "unsupported",
    });
  });
});
