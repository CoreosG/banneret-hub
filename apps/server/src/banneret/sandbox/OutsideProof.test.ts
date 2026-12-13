// oxlint-disable effecttsgo/node-builtin-import -- test the host signature and file ownership using real files.
import packageJson from "../../../package.json" with { type: "json" };
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import { expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import { outsideChatProof, verifyOutsideProof } from "./OutsideProof.ts";

const host = NodeCrypto.generateKeyPairSync("ed25519");
const runId = "pool-host-" + "0".repeat(32);
const payload = {
  test: "outside-no-seat",
  result: "passed",
  host: "pool-one",
  relayOrigin: "https://relay.example.test",
  runId,
  hubVersion: packageJson.version,
  bookingId: "booking",
  sandboxMachineId: "sandbox",
  at: "2026-12-07T00:00:00Z",
};
const trust = {
  host: payload.host,
  relayOrigin: payload.relayOrigin,
  runId,
  hostPublicKey: host.publicKey
    .export({ type: "spki", format: "der" })
    .subarray(-32)
    .toString("base64"),
};
const sign = (body: typeof payload, key = host.privateKey) => {
  const text = JSON.stringify(body);
  return {
    payload: text,
    signature: NodeCrypto.sign(
      null,
      Buffer.from("banneret-outside/attended/v1\n" + text),
      key,
    ).toString("base64"),
  };
};

it("accepts only the trusted host signature for the configured run, relay and Hub version", () => {
  expect(verifyOutsideProof(sign(payload), trust, payload.hubVersion)).toEqual(payload);
  expect(
    verifyOutsideProof(sign({ ...payload, host: "other" }), trust, payload.hubVersion),
  ).toBeUndefined();
  expect(
    verifyOutsideProof(
      sign({ ...payload, relayOrigin: "https://other.example.test" }),
      trust,
      payload.hubVersion,
    ),
  ).toBeUndefined();
  expect(
    verifyOutsideProof(
      sign({ ...payload, runId: "pool-host-" + "1".repeat(32) }),
      trust,
      payload.hubVersion,
    ),
  ).toBeUndefined();
  expect(verifyOutsideProof(sign(payload), trust, "0.0.0-other")).toBeUndefined();
  expect(
    verifyOutsideProof(
      sign(payload, NodeCrypto.generateKeyPairSync("ed25519").privateKey),
      trust,
      payload.hubVersion,
    ),
  ).toBeUndefined();
  expect(
    verifyOutsideProof(
      { ...sign(payload), payload: JSON.stringify({ ...payload, bookingId: "other" }) },
      trust,
      payload.hubVersion,
    ),
  ).toBeUndefined();
});

it.effect("refuses a correctly signed record taken from a writable directory", () =>
  Effect.gen(function* () {
    const dir = yield* Effect.promise(() =>
      NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "outside-proof-test-")),
    );
    const proofFile = NodePath.join(dir, "proof.json");
    const trustFile = NodePath.join(dir, "trust.json");
    try {
      yield* Effect.promise(() =>
        NodeFSP.writeFile(proofFile, JSON.stringify(sign(payload)), { mode: 0o600 }),
      );
      yield* Effect.promise(() =>
        NodeFSP.writeFile(trustFile, JSON.stringify(trust), { mode: 0o600 }),
      );
      vi.stubEnv("BANNERET_OUTSIDE_CHAT", "on");
      vi.stubEnv("BANNERET_OUTSIDE_CHAT_PROOF", proofFile);
      vi.stubEnv("BANNERET_OUTSIDE_CHAT_TRUST", trustFile);
      expect(yield* outsideChatProof()).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
      yield* Effect.promise(() => NodeFSP.rm(dir, { recursive: true, force: true }));
    }
  }),
);
