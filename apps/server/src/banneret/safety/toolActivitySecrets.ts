import { makeScratchCreation } from "../scratchCreation.ts";
import {
  chatToolHistoryInput,
  OrchestrationV2TurnItem,
  TurnItemId,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { redactLaneBriefFields } from "../chat/LaneText.ts";
import {
  LocalSecretPolicy,
  maskSecretValues,
  noteMaskedText,
  redactSecretFields,
  UNCHECKED_NOTICE,
  WITHHELD_NOTICE,
} from "./localSecretPolicy.ts";
import { redactRecordEvent, storedRecords } from "./recordSecrets.ts";
import { SentMessages } from "./sentMessages.ts";
import { HeldOriginals } from "./heldOriginals.ts";
import type { SecretScanner } from "./secretScan.ts";
import type { ProjectionStoreV2 } from "../../orchestration-v2/ProjectionStore.ts";
import type { PendingOrchestrationEffectV2 } from "../../orchestration-v2/EffectOutbox.ts";

const isTurnItem = Schema.is(OrchestrationV2TurnItem);

// Ids name records and hold no content, so a pattern that matches one does not hide the item.
const IDENTITY_KEY = /^(?:id|type|status|nativeItemRef)$|Ids?$/;

// Where a reader is told that part of an item was masked: the first of these fields that was.
// Other items, such as tool activity, show only the `[redacted]` marks.
const NOTED_FIELDS: Partial<Record<OrchestrationV2TurnItem["type"], ReadonlyArray<string>>> = {
  user_message: ["text"],
  assistant_message: ["text"],
  proposed_plan: ["markdown"],
  subagent: ["result", "prompt"],
  system_notice: ["message"],
  secret_request: ["reason"],
  link_request: ["reason"],
};

function noteMaskedItem(
  safe: OrchestrationV2TurnItem,
  record: OrchestrationV2TurnItem,
): OrchestrationV2TurnItem {
  // A streaming text is still being written, so the line waits for its last update.
  if ("streaming" in safe && safe.streaming) return safe;
  const after: Record<string, unknown> = safe;
  const before: Record<string, unknown> = record;
  const field = NOTED_FIELDS[safe.type]?.find((name) => after[name] !== before[name]);
  const text = field === undefined ? undefined : after[field];
  return typeof text === "string" ? { ...safe, [field!]: noteMaskedText(text) } : safe;
}

function itemBase(item: OrchestrationV2TurnItem) {
  return {
    id: item.id,
    threadId: item.threadId,
    runId: item.runId,
    nodeId: item.nodeId,
    providerThreadId: item.providerThreadId ?? null,
    providerTurnId: item.providerTurnId ?? null,
    nativeItemRef: item.nativeItemRef ?? null,
    parentItemId: item.parentItemId,
    ordinal: item.ordinal,
    status: item.status,
    title: null,
    startedAt: item.startedAt,
    completedAt: item.completedAt,
    updatedAt: item.updatedAt,
  };
}

// Stands in for an item that cannot be masked. Messages and task results keep their kind, so
// they stay where the reader and the sender look for them.
function withheldItem(item: OrchestrationV2TurnItem): OrchestrationV2TurnItem {
  const base = itemBase(item);
  switch (item.type) {
    case "user_message":
      return {
        ...base,
        type: item.type,
        createdBy: item.createdBy,
        creationSource: item.creationSource,
        messageId: item.messageId,
        ...(item.senderThreadId === undefined ? {} : { senderThreadId: item.senderThreadId }),
        inputIntent: item.inputIntent,
        text: WITHHELD_NOTICE,
        attachments: [],
      };
    case "assistant_message":
      return {
        ...base,
        type: item.type,
        messageId: item.messageId,
        text: WITHHELD_NOTICE,
        streaming: item.streaming,
      };
    case "subagent":
      return {
        ...base,
        type: item.type,
        subagentId: item.subagentId,
        origin: item.origin,
        driver: item.driver,
        providerInstanceId: item.providerInstanceId,
        childThreadId: item.childThreadId,
        prompt: WITHHELD_NOTICE,
        result: item.result === null ? null : WITHHELD_NOTICE,
      };
    default:
      return { ...base, type: "system_notice", message: WITHHELD_NOTICE, level: "warning" };
  }
}

// Nothing can be checked, so nothing from the item is stored. The notice has its own id, which
// leaves whatever was already stored for the item as it was.
function uncheckedNotice(item: OrchestrationV2TurnItem): OrchestrationV2TurnItem {
  return {
    ...itemBase(item),
    id: TurnItemId.make(`${item.id}:unchecked`),
    nativeItemRef: null,
    status: "completed",
    type: "system_notice",
    message: UNCHECKED_NOTICE,
    level: "warning",
  };
}

function maskedItem(
  input: OrchestrationV2TurnItem,
  scanners: readonly SecretScanner[],
): OrchestrationV2TurnItem | undefined {
  const matches = (json: string) => scanners.some((scanner) => scanner.has(json));
  // Most items match nothing. The serialized form can contain matches spanning keys and values.
  if (redactSecretFields(input, scanners) === input && !matches(JSON.stringify(input)))
    return input;
  const record = redactLaneBriefFields(input) as OrchestrationV2TurnItem;
  const entries = Object.entries(record);
  const content = Object.fromEntries(entries.filter(([key]) => !IDENTITY_KEY.test(key)));
  const masked = maskSecretValues(content, scanners) as typeof content;
  // Booleans and nulls hold nothing, yet a field name before one can match.
  const json = JSON.stringify(masked, (_key, value: unknown) =>
    typeof value === "boolean" || value === null ? "" : value,
  );
  if (matches(json)) return;
  if (masked === content) return record;
  const safe = {
    ...Object.fromEntries(entries.filter(([key]) => IDENTITY_KEY.test(key))),
    ...masked,
  };
  return isTurnItem(safe) ? noteMaskedItem(safe, record) : undefined;
}

export const makeToolActivityRedactor = Effect.gen(function* () {
  const secrets = yield* LocalSecretPolicy;
  const sentMessages = yield* SentMessages;
  const originals = yield* HeldOriginals;
  const beforeCreation = yield* makeScratchCreation;
  // Never drops an item: it is stored as it was, masked, or as a notice that says why not.
  const item = (original: OrchestrationV2TurnItem): OrchestrationV2TurnItem => {
    const input =
      original.type === "dynamic_tool"
        ? { ...original, input: chatToolHistoryInput(original.toolName, original.input) }
        : original;
    const scanners = secrets.scanners();
    if (!scanners) return uncheckedNotice(input);
    try {
      return maskedItem(input, scanners) ?? withheldItem(input);
    } catch {
      // An unreadable provider payload is withheld.
      return withheldItem(input);
    }
  };
  /** `stored` is what the records already hold, read only while nothing can be checked. */
  const events = (
    incoming: ReadonlyArray<OrchestrationV2DomainEvent>,
    checked: {
      readonly scanners: readonly SecretScanner[] | undefined;
      readonly stored?: ReadonlyMap<OrchestrationV2DomainEvent, unknown>;
    } = { scanners: secrets.scanners() },
  ) =>
    incoming.map<OrchestrationV2DomainEvent>((event) =>
      event.type === "turn-item.updated"
        ? { ...event, payload: item(event.payload) }
        : redactRecordEvent(event, checked.scanners, checked.stored?.get(event)),
    );
  return {
    item,
    events,
    effects: (pending: ReadonlyArray<PendingOrchestrationEffectV2>) => {
      const scanners = secrets.scanners();
      return pending.map((effect) => originals.holdResponse(effect, scanners));
    },
    normalizeEvents: <A, E, R>(
      incoming: ReadonlyArray<OrchestrationV2DomainEvent>,
      normalize: (event: OrchestrationV2DomainEvent) => Effect.Effect<A, E, R>,
      options: { readonly concurrency: 1 },
      projection?: Pick<ProjectionStoreV2["Service"], "getThreadRecords">,
    ) =>
      beforeCreation(incoming).pipe(
        Effect.andThen(
          Effect.suspend(() => {
            // Read once: a list that goes away midway must not skip reading what is stored.
            const scanners = secrets.scanners();
            return scanners || !projection
              ? Effect.succeed({ scanners })
              : Effect.map(storedRecords(incoming, projection), (stored) => ({ scanners, stored }));
          }),
        ),
        Effect.flatMap((checked) => {
          const safe = events(incoming, checked);
          incoming.forEach((event, index) => {
            const stored = safe[index]!;
            originals.hold(event, stored);
            if (event.type === "thread.deleted") sentMessages.forget(event.threadId);
            else if (
              event.type === "message.updated" &&
              stored.type === "message.updated" &&
              event.payload.role === "user"
            )
              sentMessages.hold(event.payload, stored.payload);
          });
          return Effect.forEach(safe, normalize, options);
        }),
      ),
  };
});
