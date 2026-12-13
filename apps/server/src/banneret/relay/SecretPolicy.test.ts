// oxlint-disable effecttsgo/node-builtin-import -- node:crypto computes the expected digest.
import * as NodeCrypto from "node:crypto";

import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { makeSecretPolicy } from "./SecretPolicy.ts";
import type { RelayReply } from "./RelayClient.ts";

const reply = (body: unknown): RelayReply => ({
  status: 200,
  etag: undefined,
  bytes: new Uint8Array(),
  body,
});

it.effect("discards the previous list when the relay advertises a different version", () =>
  Effect.gen(function* () {
    const policy = makeSecretPolicy();
    const machine = "fixture-machine";
    const oldVersion = "sha256:" + "1".repeat(64);
    const newVersion = "sha256:" + "2".repeat(64);
    const capabilities = (version: string) => ({
      sections: [{ kind: "chat", flags: ["secret_scan"] }],
      chat: { secretPatternVersion: version },
    });
    const first = {
      version: oldVersion,
      patterns: [{ id: "fixture", pattern: "test-marker", ignoreCase: false }],
    };
    const choose = (document: unknown) =>
      policy.scanner(
        machine,
        Effect.die("Capabilities already loaded"),
        Effect.succeed(reply(document)),
      );
    policy.advertise(machine, capabilities(oldVersion));
    expect((yield* choose(first)).scanner.has("test-marker")).toBe(true);
    policy.advertise(machine, capabilities(newVersion));
    expect(yield* choose(first).pipe(Effect.flip)).toMatchObject({
      code: "secret_patterns_unavailable",
    });
    expect((yield* choose({ version: newVersion, patterns: [] })).scanner.has("test-marker")).toBe(
      false,
    );
  }),
);

it.effect("installs only a pattern document whose bytes match the signed digest", () =>
  Effect.gen(function* () {
    const policy = makeSecretPolicy();
    const machine = "fixture-machine";
    const digestOf = (text: string) =>
      "sha256:" + NodeCrypto.createHash("sha256").update(text).digest("hex");
    const document = (version: string, pattern: string) =>
      JSON.stringify({ version, patterns: [{ id: "fixture", pattern, ignoreCase: false }] });
    const capabilities = (version: string, digest?: string) => ({
      sections: [{ kind: "chat", flags: ["secret_scan"] }],
      chat: {
        secretPatternVersion: version,
        ...(digest !== undefined && { secretPatternDigest: digest }),
      },
    });
    const served = (text: string): RelayReply => ({
      status: 200,
      etag: undefined,
      bytes: new TextEncoder().encode(text),
      body: JSON.parse(text),
    });
    const choose = (text: string) =>
      // Discovery is a no-op here: each case advertises first.
      policy.scanner(machine, Effect.succeed(served(text)), Effect.succeed(served(text)));
    const v1 = "sha256:" + "1".repeat(64);
    const v2 = "sha256:" + "2".repeat(64);
    const first = document(v1, "first-marker");

    // Pinned: a published list without a digest is refused.
    policy.advertise(machine, capabilities(v1), true);
    expect(yield* choose(first).pipe(Effect.flip)).toMatchObject({
      code: "secret_patterns_unavailable",
    });
    // A first install fails closed when the bytes do not match.
    policy.advertise(machine, capabilities(v1, digestOf(first + " ")), true);
    expect(yield* choose(first).pipe(Effect.flip)).toMatchObject({
      code: "secret_patterns_unavailable",
    });
    policy.advertise(machine, capabilities(v1, digestOf(first)), true);
    expect((yield* choose(first)).scanner.has("first-marker")).toBe(true);
    // A new version whose document does not match keeps the installed list, also after invalidation.
    const second = document(v2, "second-marker");
    policy.invalidate(machine);
    policy.advertise(machine, capabilities(v2, digestOf(second)), true);
    const kept = yield* choose(document(v2, "tampered-marker"));
    expect(kept.scanner.has("first-marker")).toBe(true);
    expect(kept.scanner.has("tampered-marker")).toBe(false);
    expect((yield* choose(second)).scanner.has("second-marker")).toBe(true);
  }),
);
