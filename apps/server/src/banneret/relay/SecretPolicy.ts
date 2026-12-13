// oxlint-disable effecttsgo/node-builtin-import -- node:crypto hashes the fetched pattern document.
import * as NodeCrypto from "node:crypto";

import {
  CHAT_SECRET_SCAN_FLAG,
  ChatSecretPatterns,
  SecretPatternVersion,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { builtInSecrets, compileSecretPatterns, type SecretScanner } from "../safety/secretScan.ts";
import {
  type RelayReply,
  type RelayCallError,
  scanRelayBody,
  secretPatternsUnavailable as unavailable,
} from "./RelayClient.ts";

const decode = Schema.decodeUnknownOption(ChatSecretPatterns);
const version = Schema.decodeUnknownOption(SecretPatternVersion);
const advertisement = Schema.decodeUnknownOption(
  Schema.Struct({
    sections: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          kind: Schema.String,
          flags: Schema.optionalKey(Schema.Array(Schema.String)),
        }),
      ),
    ),
    chat: Schema.optionalKey(
      Schema.Struct({
        secretPatternVersion: Schema.optionalKey(Schema.Unknown),
        secretPatternDigest: Schema.optionalKey(Schema.Unknown),
      }),
    ),
  }),
);

type Policy =
  | { machineId: string; kind: "built-in" }
  | { machineId: string; kind: "pending"; previous?: SecretScanner }
  | { machineId: string; kind: "unavailable" }
  | {
      machineId: string;
      kind: "published";
      version: string;
      /** `sha256:` + hex of the exact pattern response bytes, bound into the capabilities answer. */
      digest: string | undefined;
      scanner?: SecretScanner;
      /** The scanner in force before this version; used if the new document fails its digest. */
      previous?: SecretScanner;
    };

const sha256 = (bytes: Uint8Array) =>
  "sha256:" + NodeCrypto.createHash("sha256").update(bytes).digest("hex");

// In memory per enrolment. A valid capability read selects built-ins or a published version.
// A matching reply loads that version. A failed read leaves it pending. A new version keeps the
// previous list only for a document that fails its signed digest; a new machine drops it. A restart
// waits for discovery again.
export function makeSecretPolicy() {
  let policy: Policy | undefined;
  let revision = 0;
  const snapshot = (selected: Policy, scanner: SecretScanner) => ({
    scanner,
    checkBody(bytes: Uint8Array) {
      if (selected !== policy) return unavailable();
      return scanRelayBody(scanner, bytes);
    },
  });
  const reads = Semaphore.makeUnsafe(1);
  // The published list last installed for this machine, carried across version changes.
  const previousScanner = (machineId: string) =>
    policy?.machineId !== machineId
      ? undefined
      : policy.kind === "published"
        ? (policy.scanner ?? policy.previous)
        : policy.kind === "pending"
          ? policy.previous
          : undefined;
  return {
    revision: () => revision,
    currentScanner: () =>
      policy?.kind === "built-in"
        ? builtInSecrets
        : policy?.kind === "published"
          ? policy.scanner
          : undefined,
    pending: (machineId: string) => policy?.machineId === machineId && policy.kind === "pending",
    /** `pinned`: the answer was signed, so a published list must carry its digest. */
    advertise(machineId: string, body: unknown, pinned = false) {
      const invalidAdvertisement = () => {
        if (policy?.machineId !== machineId || policy.kind !== "pending")
          policy = { machineId, kind: "unavailable" };
      };
      const caps = advertisement(body);
      if (Option.isNone(caps)) return invalidAdvertisement();
      const chat = caps.value.sections?.find((section) => section.kind === "chat");
      if (!chat?.flags?.includes(CHAT_SECRET_SCAN_FLAG)) {
        if (policy?.machineId !== machineId || policy.kind !== "built-in")
          policy = { machineId, kind: "built-in" };
        return;
      }
      const advertised = version(caps.value.chat?.secretPatternVersion);
      const digest = version(caps.value.chat?.secretPatternDigest);
      if (Option.isNone(advertised) || (pinned && Option.isNone(digest)))
        return invalidAdvertisement();
      const next = Option.getOrUndefined(digest);
      if (
        policy?.machineId !== machineId ||
        policy.kind !== "published" ||
        policy.version !== advertised.value ||
        policy.digest !== next
      ) {
        const previous = previousScanner(machineId);
        policy = {
          machineId,
          kind: "published",
          version: advertised.value,
          digest: next,
          ...(previous && { previous }),
        };
      }
    },
    invalidate(machineId: string) {
      revision++;
      const previous = previousScanner(machineId);
      policy = { machineId, kind: "pending", ...(previous && { previous }) };
    },
    clear() {
      revision++;
      policy = undefined;
    },
    scanner(
      machineId: string,
      discover: Effect.Effect<RelayReply, RelayCallError>,
      fetchPatterns: Effect.Effect<RelayReply, RelayCallError>,
    ): Effect.Effect<ReturnType<typeof snapshot>, RelayCallError> {
      return reads
        .withPermits(1)(
          Effect.gen(function* () {
            if (policy?.machineId !== machineId || policy.kind === "unavailable") yield* discover;
            const selected = policy;
            if (
              selected?.machineId !== machineId ||
              selected.kind === "unavailable" ||
              selected.kind === "pending"
            )
              return yield* unavailable();
            if (selected.kind === "built-in") return snapshot(selected, builtInSecrets);
            if (selected.scanner) return snapshot(selected, selected.scanner);
            const reply = yield* fetchPatterns;
            const document = decode(reply.body);
            if (selected !== policy) return yield* unavailable();
            // A document that does not match the signed digest is never installed: the last list
            // stays in force, and a first install fails closed.
            if (selected.digest !== undefined && sha256(reply.bytes) !== selected.digest)
              return selected.previous
                ? snapshot(selected, selected.previous)
                : yield* unavailable();
            if (Option.isNone(document) || document.value.version !== selected.version)
              return yield* unavailable();
            const scanner = yield* Effect.try({
              try: () => compileSecretPatterns(document.value.patterns),
              catch: unavailable,
            });
            selected.scanner = scanner;
            return snapshot(selected, scanner);
          }),
        )
        .pipe(Effect.mapError(unavailable));
    },
  };
}
