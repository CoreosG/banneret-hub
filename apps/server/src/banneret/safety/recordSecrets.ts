// Banneret Hub: thread items' masking (toolActivitySecrets.ts) for every other stored event with
// free text, a run's structured result, and an answer waiting in the effect outbox. Only the fields
// named here are read, so ids stay. What an agent still has to get as written is delivered from
// memory: sentMessages.ts and heldOriginals.ts.
import {
  OrchestrationV2DomainEvent,
  type MessageId,
  type OrchestrationV2AppThread,
  type ProviderThreadId,
  type RunId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { ProjectionStoreV2 } from "../../orchestration-v2/ProjectionStore.ts";
import { redactLaneBriefFields, redactLaneBriefText } from "../chat/LaneText.ts";
import {
  maskSecretValues,
  noteMaskedText,
  UNCHECKED_NOTICE,
  WITHHELD_NOTICE,
} from "./localSecretPolicy.ts";
import type { SecretScanner } from "./secretScan.ts";

const isEvent = Schema.is(OrchestrationV2DomainEvent);

/** `true`: text a reader sees. `"values"`: free-form data, each value of which is. */
type Shape = true | "values" | { readonly [field: string]: Shape };

type Table =
  | "thread"
  | "messages"
  | "subagents"
  | "plans"
  | "runtimeRequests"
  | "providerSessions"
  | "providerThreads"
  | "runs"
  | "contextTransfers"
  | "contextHandoffs";

interface Text {
  readonly fields: { readonly [field: string]: Shape };
  /** Where the record is stored, for what it already holds. */
  readonly table?: Table;
  /** The first of these that was masked gets the line that says so. */
  readonly noted?: ReadonlyArray<string>;
  /** An agent's lane brief stays: it is part of what the agent was asked. */
  readonly keepsBrief?: true;
}

const element = {
  pageUrl: true,
  pageTitle: true,
  selector: true,
  htmlPreview: true,
  styles: true,
} as const;
// The free text of what is attached to a message.
const context: Shape = {
  guest: { text: true },
  records: {
    ...element,
    label: true,
    text: true,
    diff: true,
    comment: true,
    targetSummary: true,
    styleChanges: true,
    elements: element,
    styleChangeDetails: { previousValue: true, value: true },
  },
};
/** Stored masked and read back by an agent, so heldOriginals.ts keeps it as written. */
export const HELD_TEXT = {
  thread: { guestShare: { messages: { text: true } } },
  providerThread: { goal: { objective: true, lastCheck: true } },
  contextHandoff: { summaryText: true, history: { messages: { text: true } } },
} as const;

const message: Text = {
  fields: { text: true, context, notification: { summary: true, detail: true } },
  table: "messages",
  noted: ["text"],
};
// What was sent to a thread, which the agent still has to get.
const sentMessage: Text = { ...message, keepsBrief: true };
const thread: Text = {
  fields: { title: true, rollbackFailure: { message: true }, ...HELD_TEXT.thread },
  table: "thread",
};
const run: Text = { fields: { restartCancelledBackgroundWork: { label: true } }, table: "runs" };
const session: Text = {
  fields: { lastError: true, extensionStatuses: { text: true } },
  table: "providerSessions",
};
const transfer: Text = { fields: { error: true }, table: "contextTransfers" };
// An answer on its way to the provider.
const response: Text = { fields: { feedback: true, answers: "values" }, keepsBrief: true };

type EventType = OrchestrationV2DomainEvent["type"];
type ThreadEventType = Extract<
  OrchestrationV2DomainEvent,
  { readonly payload: OrchestrationV2AppThread }
>["type"];

// Every event type but those that carry the thread itself, so a new one has to be placed here.
// `null`: no text, or text that stays as written (see above).
const RECORDS: Record<Exclude<EventType, ThreadEventType>, Text | null> = {
  "message.updated": message,
  "subagent.updated": {
    fields: {
      prompt: true,
      title: true,
      progress: true,
      result: true,
      remoteChild: { title: true },
      workflow: {
        name: true,
        phases: { title: true },
        agents: { label: true, phaseTitle: true, prompt: true, result: true },
      },
    },
    table: "subagents",
    noted: ["result", "prompt"],
  },
  "plan.updated": {
    fields: { markdown: true, explanation: true, steps: { text: true } },
    table: "plans",
    noted: ["markdown", "explanation"],
  },
  "runtime-request.updated": {
    fields: { feedback: true, answers: "values", responseCapability: { reason: true } },
    table: "runtimeRequests",
    noted: ["feedback"],
  },
  "run.created": run,
  "run.updated": run,
  "run.background-work-cancelled": run,
  "provider-session.attached": session,
  "provider-session.updated": session,
  "provider-session.detached": { fields: { reason: true } },
  "provider-thread.updated": {
    fields: {
      pendingBackgroundTasks: { description: true },
      nativeMetadata: { title: true },
      ...HELD_TEXT.providerThread,
    },
    table: "providerThreads",
  },
  "context-transfer.created": transfer,
  "context-transfer.updated": transfer,
  // Masked by toolActivitySecrets.ts.
  "turn-item.updated": null,
  "context-handoff.updated": { fields: HELD_TEXT.contextHandoff, table: "contextHandoffs" },
  // Data rather than text: see redactRunOutput.
  "run.output-submitted": null,
  "run-attempt.created": null,
  "run-attempt.updated": null,
  "node.updated": null,
  "provider-turn.updated": null,
  "checkpoint-scope.created": null,
  "checkpoint.captured": null,
  "checkpoint.rollback-requested": null,
  "thread.pull-request-link-updated": null,
  "thread.visit-recorded": null,
};

function textOf(event: OrchestrationV2DomainEvent): Text | null {
  if (event.type === "message.updated" && event.payload.role === "user") return sentMessage;
  return event.type in RECORDS ? RECORDS[event.type as keyof typeof RECORDS] : thread;
}

type Leaf = (value: unknown, stored: unknown, path: string) => unknown;

const fieldsOf = (value: unknown) =>
  (value !== null && typeof value === "object" ? value : {}) as Record<string, unknown>;

// What tells the entries of a list apart.
const entryKey = (entry: unknown) => {
  const { id, taskId, contextId, itemId, key, index } = fieldsOf(entry);
  return id ?? taskId ?? contextId ?? itemId ?? key ?? index;
};

/**
 * Applies `leaf` to each text the shape names, with what is stored in the same place and a path
 * that names the place. Untouched values stay shared with the input.
 */
export function mapText(
  value: unknown,
  stored: unknown,
  shape: Shape,
  leaf: Leaf,
  path = "",
): unknown {
  if (value === null || value === undefined) return value;
  if (shape === "values") return leaf(value, stored, path);
  if (Array.isArray(value)) {
    const held: ReadonlyArray<unknown> = Array.isArray(stored) ? stored : [];
    const next = value.map((item, index) => {
      const key = entryKey(item);
      const same = key === undefined ? undefined : held.find((other) => entryKey(other) === key);
      return mapText(item, same, shape, leaf, `${path}[${String(key ?? index)}]`);
    });
    return next.some((item, index) => item !== value[index]) ? next : value;
  }
  if (shape === true)
    return typeof value === "string" && value !== "" ? leaf(value, stored, path) : value;
  if (typeof value !== "object") return value;
  let next: Record<string, unknown> | undefined;
  for (const [field, nested] of Object.entries(shape)) {
    const before = fieldsOf(value)[field];
    const after = mapText(before, fieldsOf(stored)[field], nested, leaf, `${path}.${field}`);
    if (after !== before) (next ??= { ...fieldsOf(value) })[field] = after;
  }
  return next ?? value;
}

/** The notice in place of a text, or of each value of free-form data under its own name. */
const replaced = (value: unknown, notice: string): unknown =>
  typeof value === "string"
    ? notice
    : Object.fromEntries(Object.keys(fieldsOf(value)).map((name) => [name, notice]));

const withoutLaneBriefs = (value: unknown) =>
  typeof value === "string" ? redactLaneBriefText(value) : redactLaneBriefFields(value);

const recordable = (value: unknown, text: Text) =>
  text.keepsBrief ? value : withoutLaneBriefs(value);

// A pattern can span entries. Booleans and nulls hold nothing, yet a name before one can match.
function stillMatches(value: unknown, scanners: readonly SecretScanner[]): boolean {
  const json = JSON.stringify(value, (_name, nested: unknown) =>
    typeof nested === "boolean" || nested === null ? "" : nested,
  );
  return scanners.some((scanner) => scanner.has(json));
}

function masked(value: unknown, text: Text, scanners: readonly SecretScanner[]): unknown {
  const record = recordable(value, text);
  if (typeof record === "string") return maskSecretValues(record, scanners);
  // The names are ids of what was asked, so they stay. A pattern can span a name and its value.
  let changed = false;
  const entries = Object.entries(fieldsOf(record)).map(([name, nested]) => {
    const [safe] = Object.values(fieldsOf(maskSecretValues({ [name]: nested }, scanners)));
    changed ||= safe !== nested;
    return [name, safe] as const;
  });
  const safe = changed ? Object.fromEntries(entries) : record;
  return stillMatches(safe, scanners) ? replaced(record, WITHHELD_NOTICE) : safe;
}

function withText(
  event: OrchestrationV2DomainEvent,
  text: Text,
  stored: unknown,
  leaf: Leaf,
): OrchestrationV2DomainEvent {
  const payload = mapText(event.payload, stored, text.fields, leaf);
  return payload === event.payload ? event : ({ ...event, payload } as OrchestrationV2DomainEvent);
}

function noteMasked(
  safe: OrchestrationV2DomainEvent,
  original: OrchestrationV2DomainEvent,
  text: Text,
): OrchestrationV2DomainEvent {
  const after = fieldsOf(safe.payload);
  // A streaming text is still being written, so the line waits for its last update.
  if (safe === original || after.streaming === true) return safe;
  const field = text.noted?.find(
    (name) =>
      typeof after[name] === "string" &&
      after[name] !== recordable(fieldsOf(original.payload)[name], text),
  );
  if (field === undefined) return safe;
  const payload = { ...after, [field]: noteMaskedText(after[field] as string) };
  return { ...safe, payload } as unknown as OrchestrationV2DomainEvent;
}

type RunOutputEvent = Extract<
  OrchestrationV2DomainEvent,
  { readonly type: "run.output-submitted" }
>;

function maskedData(value: unknown, scanners: readonly SecretScanner[] | undefined): unknown {
  if (!scanners) return UNCHECKED_NOTICE;
  try {
    const safe = maskSecretValues(withoutLaneBriefs(value), scanners);
    return stillMatches(safe, scanners) ? WITHHELD_NOTICE : safe;
  } catch {
    return WITHHELD_NOTICE;
  }
}

// A run's result can be any JSON, so it keeps its shape, and the record says it is not as returned.
function redactRunOutput(
  event: RunOutputEvent,
  scanners: readonly SecretScanner[] | undefined,
): OrchestrationV2DomainEvent {
  const { output } = event.payload;
  const value = maskedData(output.value, scanners) as typeof output.value;
  return value === output.value
    ? event
    : { ...event, payload: { ...event.payload, output: { ...output, value, masked: true } } };
}

/** An answer on its way to the provider, as its outbox row may hold it. */
export function redactResponse<A extends object>(
  request: A,
  scanners: readonly SecretScanner[] | undefined,
): A {
  return mapText(request, undefined, response.fields, (value) => {
    if (!scanners) return replaced(value, UNCHECKED_NOTICE);
    try {
      return masked(value, response, scanners);
    } catch {
      return replaced(value, WITHHELD_NOTICE);
    }
  }) as A;
}

/**
 * The event as it may be stored. Never drops or renames one. Without scanners, a record keeps the
 * text already stored for it, and text that was never stored becomes a notice.
 */
export function redactRecordEvent(
  event: OrchestrationV2DomainEvent,
  scanners: readonly SecretScanner[] | undefined,
  stored?: unknown,
): OrchestrationV2DomainEvent {
  if (event.type === "run.output-submitted") return redactRunOutput(event, scanners);
  const text = textOf(event);
  if (text === null) return event;
  if (!scanners)
    return withText(event, text, stored, (value, held) =>
      held === null || held === undefined || held === "" ? replaced(value, UNCHECKED_NOTICE) : held,
    );
  const withheld = () =>
    withText(event, text, undefined, (value) => replaced(value, WITHHELD_NOTICE));
  try {
    const safe = withText(event, text, undefined, (value) => masked(value, text, scanners));
    if (safe === event) return event;
    const noted = noteMasked(safe, event, text);
    return isEvent(noted) ? noted : withheld();
  } catch {
    // An unreadable payload is withheld.
    return withheld();
  }
}

/** What is already stored for each record these events write, by event. */
export const storedRecords = (
  events: ReadonlyArray<OrchestrationV2DomainEvent>,
  projection: Pick<ProjectionStoreV2["Service"], "getThreadRecords">,
) =>
  Effect.forEach(events, (event) => {
    const table = textOf(event)?.table;
    if (table === undefined) return Effect.succeed([event, undefined] as const);
    const payload = fieldsOf(event.payload);
    const id = event.type === "run.background-work-cancelled" ? payload.runId : payload.id;
    const only =
      table === "messages"
        ? { messageIds: [id as MessageId] }
        : table === "runs"
          ? { runIds: [id as RunId] }
          : table === "providerThreads"
            ? { providerThreadIds: [id as ProviderThreadId] }
            : undefined;
    return projection
      .getThreadRecords(event.threadId, table === "thread" ? [] : [table], only)
      .pipe(
        Effect.map((records) => {
          const found =
            table === "thread"
              ? records.thread
              : (fieldsOf(records)[table] as ReadonlyArray<{ readonly id: unknown }>).find(
                  (record) => record.id === id,
                );
          return [event, found as unknown] as const;
        }),
        // A thread being created has nothing stored.
        Effect.orElseSucceed(() => [event, undefined] as const),
      );
  }).pipe(Effect.map((found) => new Map(found)));
