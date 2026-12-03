import {
  CHAT_SECRET_SCAN_FLAG,
  CHAT_SECRET_PATTERNS_NOTICE,
  SECRET_PATTERNS_UNAVAILABLE,
  ChatSecretPatterns,
  SecretPatternVersion,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { builtInSecrets, compileSecretPatterns, type SecretScanner } from "../safety/secretScan.ts";
import { type RelayReply, RelayCallError } from "./RelayClient.ts";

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
      Schema.Struct({ secretPatternVersion: Schema.optionalKey(Schema.Unknown) }),
    ),
  }),
);

const unavailable = () =>
  new RelayCallError({
    status: 0,
    code: SECRET_PATTERNS_UNAVAILABLE,
    message: CHAT_SECRET_PATTERNS_NOTICE,
    retryable: false,
  });

type Policy =
  | { machineId: string; kind: "built-in" }
  | { machineId: string; kind: "pending" }
  | { machineId: string; kind: "unavailable" }
  | { machineId: string; kind: "published"; version: string; scanner?: SecretScanner };

// In memory per enrolment. A valid capability read selects built-ins or a published version.
// A matching reply loads that version. A failed read leaves it pending. A new machine/version
// drops the previous list. A restart waits for discovery again.
export function makeSecretPolicy() {
  let policy: Policy | undefined;
  let revision = 0;
  const reads = Semaphore.makeUnsafe(1);
  return {
    revision: () => revision,
    pending: (machineId: string) => policy?.machineId === machineId && policy.kind === "pending",
    advertise(machineId: string, body: unknown) {
      const invalidAdvertisement = () => {
        if (policy?.machineId !== machineId || policy.kind !== "pending")
          policy = { machineId, kind: "unavailable" };
      };
      const caps = advertisement(body);
      if (Option.isNone(caps)) return invalidAdvertisement();
      const chat = caps.value.sections?.find((section) => section.kind === "chat");
      if (!chat?.flags?.includes(CHAT_SECRET_SCAN_FLAG)) {
        policy = { machineId, kind: "built-in" };
        return;
      }
      const advertised = version(caps.value.chat?.secretPatternVersion);
      if (Option.isNone(advertised)) return invalidAdvertisement();
      if (
        policy?.machineId !== machineId ||
        policy.kind !== "published" ||
        policy.version !== advertised.value
      ) {
        policy = { machineId, kind: "published", version: advertised.value };
      }
    },
    invalidate(machineId: string) {
      revision++;
      policy = { machineId, kind: "pending" };
    },
    clear() {
      revision++;
      policy = undefined;
    },
    scanner(
      machineId: string,
      discover: Effect.Effect<RelayReply, RelayCallError>,
      fetchPatterns: Effect.Effect<RelayReply, RelayCallError>,
    ): Effect.Effect<SecretScanner, RelayCallError> {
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
            if (selected.kind === "built-in") return builtInSecrets;
            if (selected.scanner) return selected.scanner;
            const reply = yield* fetchPatterns;
            const document = decode(reply.body);
            if (
              selected !== policy ||
              Option.isNone(document) ||
              document.value.version !== selected.version
            )
              return yield* unavailable();
            const scanner = yield* Effect.try({
              try: () => compileSecretPatterns(document.value.patterns),
              catch: unavailable,
            });
            selected.scanner = scanner;
            return scanner;
          }),
        )
        .pipe(Effect.mapError(unavailable));
    },
  };
}

const chatContentFields: ReadonlyArray<readonly [RegExp, readonly string[]]> = [
  [/^POST messages$/, ["conversationId", "threadRootId", "text", "key", "taskRef", "card"]],
  [/^PATCH messages\/[^/]+$/, ["text", "card"]],
  [/^PUT messages\/[^/]+\/progress$/, ["text", "steps"]],
  [
    /^POST asks$/,
    [
      "threadRootId",
      "question",
      "context",
      "doneWhen",
      "key",
      "taskRef",
      "parentAskId",
      "pr",
      "choices",
      "receipt",
    ],
  ],
  [/^POST asks\/[^/]+\/answer$/, ["text", "choice", "reason", "receipt"]],
  [/^POST asks\/[^/]+\/confirm$/, ["text"]],
  [/^POST asks\/[^/]+\/decision$/, ["reason"]],
  [/^POST conversations\/[^/]+\/requests$/, ["note"]],
  [/^POST handoffs$/, ["taskId", "key", "branch", "headSha", "note", "receipt"]],
  [/^POST handoffs\/[^/]+\/(?:decline|withdraw)$/, ["reason"]],
  [/^POST handoffs\/[^/]+\/accept$/, ["receipt"]],
];

export function chatWriteContent(method: string, path: string, body: unknown) {
  if (!body || typeof body !== "object") return [];
  const fields = chatContentFields.find(([route]) => route.test(method + " " + path))?.[1];
  const values = body as Record<string, unknown>;
  const content = fields?.map((field) => values[field]) ?? [];
  if (method === "POST" && path === "asks") {
    const { to } = values;
    if (to && typeof to === "object" && "person" in to) content.push(to.person);
  }
  return content.filter((value) => value != null && value !== "");
}
