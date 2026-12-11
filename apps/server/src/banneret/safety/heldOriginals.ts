// Banneret Hub: what is stored masked but still has to reach an agent, or be returned as data, as
// it was written. The originals are held in memory only, so after a restart a reader gets what was
// stored, or is told it was not kept. Sent messages are held the same way in sentMessages.ts.
import type {
  OrchestrationV2AppThread,
  OrchestrationV2ContextHandoff,
  OrchestrationV2DomainEvent,
  OrchestrationV2ProviderThread,
  OrchestrationV2Run,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";

import type {
  OrchestrationEffectRequestV2,
  PendingOrchestrationEffectV2,
} from "../../orchestration-v2/EffectOutbox.ts";
import { HELD_TEXT, mapText, redactResponse } from "./recordSecrets.ts";
import type { SecretScanner } from "./secretScan.ts";

export const OUTPUT_NOT_KEPT =
  "The Hub did not keep this turn's result as returned, because it held or may have held a secret. Ask for it again.";

type Response = Extract<OrchestrationEffectRequestV2, { readonly type: "runtime-request.respond" }>;

const keyOf = (threadId: string, id: string) => `${threadId}\n${id}`;

// At most `limit` entries of `maxLength` characters together; the oldest goes first.
function makeBounded<A>(limit: number, maxLength: number) {
  const held = new Map<string, { readonly value: A; readonly length: number }>();
  let length = 0;
  const drop = (key: string) => {
    length -= held.get(key)?.length ?? 0;
    held.delete(key);
  };
  return {
    get: (key: string) => held.get(key)?.value,
    set: (key: string, value: A, size: number) => {
      drop(key);
      if (size > maxLength) return;
      held.set(key, { value, length: size });
      length += size;
      for (const oldest of held.keys()) {
        if (held.size <= limit && length <= maxLength) break;
        drop(oldest);
      }
    },
    drop,
    forget: (threadId: string) => {
      for (const key of held.keys()) if (key.startsWith(`${threadId}\n`)) drop(key);
    },
  };
}

// The texts of one kind of record that were masked, each by its place in the record.
function makeRecordText(shape: Parameters<typeof mapText>[2], limit: number) {
  const held = makeBounded<ReadonlyMap<string, { written: string; stored: string }>>(
    limit,
    20_000_000,
  );
  return {
    hold: (key: string, incoming: unknown, stored: unknown) => {
      const before = held.get(key);
      const texts = new Map<string, { written: string; stored: string }>();
      let size = 0;
      mapText(incoming, stored, shape, (value, kept, path) => {
        const earlier = before?.get(path);
        // A record written again from storage carries the stored form, not a new text.
        const written = earlier && value === earlier.stored ? earlier.written : value;
        if (typeof written === "string" && typeof kept === "string" && written !== kept) {
          texts.set(path, { written, stored: kept });
          size += written.length + kept.length;
        }
        return value;
      });
      if (texts.size === 0) held.drop(key);
      else held.set(key, texts, size);
    },
    // A text still in its stored form stands for the text as it was written.
    asWritten: <A>(key: string, record: A): A => {
      const texts = held.get(key);
      if (!texts) return record;
      return mapText(record, undefined, shape, (value, _stored, path) => {
        const text = texts.get(path);
        return text && value === text.stored ? text.written : value;
      }) as A;
    },
    forget: held.forget,
  };
}

export function makeHeldOriginals(limit = 200) {
  // A thread's waiting guest messages.
  const threads = makeRecordText(HELD_TEXT.thread, limit);
  // A provider thread's goal.
  const goals = makeRecordText(HELD_TEXT.providerThread, limit);
  const handoffs = makeRecordText(HELD_TEXT.contextHandoff, limit);
  const outputs = makeBounded<{ readonly value: unknown }>(limit, 20_000_000);
  const responses = makeBounded<Pick<Response, "feedback" | "answers">>(limit, 5_000_000);
  const stores = [threads, goals, handoffs, outputs, responses];

  const providerThread = (threadId: ThreadId, record: OrchestrationV2ProviderThread) =>
    goals.asWritten(keyOf(threadId, record.id), record);
  const handoff = (threadId: ThreadId, record: OrchestrationV2ContextHandoff) =>
    handoffs.asWritten(keyOf(threadId, record.id), record);

  return {
    /** Takes each event as it is being written and as it will be stored. */
    hold: (incoming: OrchestrationV2DomainEvent, stored: OrchestrationV2DomainEvent): void => {
      const { threadId } = incoming;
      if (incoming.type === "thread.deleted") {
        for (const store of stores) store.forget(threadId);
      } else if (incoming.type === "run.output-submitted") {
        if (stored.type !== "run.output-submitted" || !stored.payload.output.masked) return;
        const { value } = incoming.payload.output;
        outputs.set(
          keyOf(threadId, incoming.payload.runId),
          { value },
          JSON.stringify(value).length,
        );
      } else if (incoming.type === "provider-thread.updated") {
        goals.hold(keyOf(threadId, incoming.payload.id), incoming.payload, stored.payload);
      } else if (incoming.type === "context-handoff.updated") {
        handoffs.hold(keyOf(threadId, incoming.payload.id), incoming.payload, stored.payload);
      } else if ("guestShare" in incoming.payload) {
        threads.hold(keyOf(threadId, "thread"), incoming.payload, stored.payload);
      }
    },
    thread: (record: OrchestrationV2AppThread): OrchestrationV2AppThread =>
      threads.asWritten(keyOf(record.id, "thread"), record),
    /** The records a turn starts from, with what the provider gets as it was written. */
    turnStart: <
      A extends {
        readonly providerThreads: ReadonlyArray<OrchestrationV2ProviderThread>;
        readonly contextHandoffs: ReadonlyArray<OrchestrationV2ContextHandoff>;
      },
    >(
      threadId: ThreadId,
      records: A,
    ): A => ({
      ...records,
      providerThreads: records.providerThreads.map((record) => providerThread(threadId, record)),
      contextHandoffs: records.contextHandoffs.map((record) => handoff(threadId, record)),
    }),
    /**
     * What a run returned. `null` when it gave nothing; `kept: false` when the stored value was
     * masked and the returned one is no longer held.
     */
    runOutput: (run: Pick<OrchestrationV2Run, "id" | "threadId" | "output">) => {
      const { output } = run;
      if (output === undefined) return null;
      if (!output.masked) return { kept: true, value: output.value } as const;
      const held = outputs.get(keyOf(run.threadId, run.id));
      return held
        ? ({ kept: true, value: held.value as typeof output.value } as const)
        : ({ kept: false } as const);
    },
    /** The effect as its outbox row may hold it. */
    holdResponse: (
      effect: PendingOrchestrationEffectV2,
      scanners: readonly SecretScanner[] | undefined,
    ): PendingOrchestrationEffectV2 => {
      const { request } = effect;
      if (request.type !== "runtime-request.respond") return effect;
      const safe = redactResponse(request, scanners);
      if (safe === request) return effect;
      const { feedback, answers } = request;
      responses.set(
        keyOf(effect.threadId, effect.id),
        {
          ...(feedback === undefined ? {} : { feedback }),
          ...(answers === undefined ? {} : { answers }),
        },
        JSON.stringify({ feedback, answers }).length,
      );
      return { ...effect, request: { ...safe, masked: true } };
    },
    /** The answer as given. `undefined` when it was stored masked and is no longer held. */
    response: (threadId: ThreadId, effectId: string, request: Response): Response | undefined => {
      if (!request.masked) return request;
      const held = responses.get(keyOf(threadId, effectId));
      return held && { ...request, ...held };
    },
    delivered: (threadId: ThreadId, effectId: string): void =>
      responses.drop(keyOf(threadId, effectId)),
  };
}

export class HeldOriginals extends Context.Reference<ReturnType<typeof makeHeldOriginals>>(
  "banneret/HeldOriginals",
  { defaultValue: () => makeHeldOriginals() },
) {}
