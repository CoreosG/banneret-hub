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
