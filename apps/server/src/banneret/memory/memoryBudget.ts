// Banneret Hub: what memory adds to one turn of a chat, against the chat's context window
// (docs/hub/prd/PRD-MEM-memory-parity.md, S34). At the warn limit the chat shows a warning, and past the
// index-only limit the chat summary and path-scoped notes stop. The person's limits live in
// `<state>/banneret/memory-budget.json`; a company may lower them and never raise them.
import {
  DEFAULT_MEMORY_BUDGET_LIMITS,
  type MemoryBudgetLimits,
  type MemoryBudgetState,
  type MemoryBudgetView,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import { ServerConfig } from "../../config.ts";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { hubServes } from "./access.ts";
import { agentAccess, readsNotes } from "./agentAccess.ts";
import { chatMemory, chatMemoryHeader } from "./chatMemory.ts";
import { chatMemoryDir } from "./chatSummary.ts";
import { layeredIndex } from "./layers.ts";
import { standingRulesLabel } from "./store.ts";

/** The company's ceiling on the limits, when a relay sends one. Nothing sends one yet. */
export const MemoryBudgetCeiling = Context.Reference<MemoryBudgetLimits | undefined>(
  "banneret/MemoryBudgetCeiling",
  { defaultValue: () => undefined },
);

/** A token is about four bytes of text. A measure for a limit, not a provider's own count. */
export const tokensOf = (bytes: number) => Math.ceil(bytes / 4);

/** The person's limits held down by the company's ceiling, which they never exceed. */
export function effectiveLimits(
  person: MemoryBudgetLimits,
  ceiling: MemoryBudgetLimits | undefined,
): MemoryBudgetLimits {
  if (!ceiling) return person;
  const indexOnlyPercent = Math.min(person.indexOnlyPercent, ceiling.indexOnlyPercent);
  return {
    indexOnlyPercent,
    warnPercent: Math.max(
      1,
      Math.min(person.warnPercent, ceiling.warnPercent, indexOnlyPercent - 1),
    ),
  };
}

export function budgetState(percent: number | null, limits: MemoryBudgetLimits): MemoryBudgetState {
  if (percent === null) return "ok";
  if (percent >= limits.indexOnlyPercent) return "indexOnly";
  return percent >= limits.warnPercent ? "warn" : "ok";
}

/** Splits the delivered index at the standing rules label: what comes before is the index, after are the rules. */
export function splitIndexBytes(parts: ReadonlyArray<string>) {
  const text = parts.join("\n");
  const at = text.indexOf(standingRulesLabel);
  if (at < 0) return { index: Buffer.byteLength(text), rules: 0 };
  return {
    index: Buffer.byteLength(text.slice(0, at)),
    rules: Buffer.byteLength(text.slice(at)),
  };
}

export function budgetView(input: {
  readonly bytes: { rules: number; index: number; summary: number; paths: number };
  readonly window: number | null;
  readonly limits: MemoryBudgetLimits;
}): MemoryBudgetView {
  const parts = {
    rules: tokensOf(input.bytes.rules),
    index: tokensOf(input.bytes.index),
    summary: tokensOf(input.bytes.summary),
    paths: tokensOf(input.bytes.paths),
  };
  const tokens = tokensOf(
    input.bytes.rules + input.bytes.index + input.bytes.summary + input.bytes.paths,
  );
  const percent = input.window ? Math.round((tokens / input.window) * 1000) / 10 : null;
  return {
    measured: true,
    tokens,
    window: input.window,
    percent,
    state: budgetState(percent, input.limits),
    parts,
  };
}

const Stored = Schema.fromJsonString(
  Schema.Struct({ warnPercent: Schema.Int, indexOnlyPercent: Schema.Int }),
);

const encodeStored = Schema.encodeEffect(Stored);

const file = Effect.gen(function* () {
  return `${(yield* ServerConfig).stateDir}/banneret/memory-budget.json`;
});

/** The person's own limits, before any ceiling. */
const readPersonLimits = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(yield* file).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Stored)),
    Effect.filterOrFail(
      (stored) =>
        stored.warnPercent >= 1 &&
        stored.indexOnlyPercent <= 100 &&
        stored.warnPercent < stored.indexOnlyPercent,
    ),
    Effect.catchCause(() => Effect.succeed<MemoryBudgetLimits>(DEFAULT_MEMORY_BUDGET_LIMITS)),
  );
});

export const writePersonLimits = Effect.fn("BanneretMemory.budget.write")(function* (
  limits: MemoryBudgetLimits,
) {
  const fs = yield* FileSystem.FileSystem;
  const target = yield* file;
  yield* fs.makeDirectory(target.slice(0, target.lastIndexOf("/")), { recursive: true });
  yield* fs.writeFileString(target, yield* encodeStored(limits));
});

export const limitsInForce = Effect.gen(function* () {
  return effectiveLimits(yield* readPersonLimits, yield* MemoryBudgetCeiling);
});

/** The view when the cost could not be worked out: never under the limit, so only the index is sent. */
export const unmeasuredBudget: MemoryBudgetView = {
  measured: false,
  tokens: 0,
  window: null,
  percent: null,
  state: "indexOnly",
  parts: { rules: 0, index: 0, summary: 0, paths: 0 },
};

type Access = Effect.Success<ReturnType<typeof agentAccess>>;

/** Bytes of path-scoped notes already delivered to the thread, from each ticked layer and from none that is off. */
export const pathBytesAcross = Effect.fn("BanneretMemory.budget.paths")(function* (
  access: Pick<Access, "notes" | "personal" | "open" | "openPersonal">,
  thread: ThreadId,
) {
  const read = (store: { pathDeliveredBytes: (thread: string) => number }) =>
    store.pathDeliveredBytes(thread);
  const shared = access.notes ? yield* access.open(read, "watcher") : 0;
  const own = access.personal ? yield* access.openPersonal(read, "watcher") : 0;
  return shared + own;
});

/**
 * What memory adds to the chat's next turn: the index with the standing rules, the chat summary when This
 * chat is ticked, and the path-scoped notes already delivered. A layer that is off adds nothing and is not
 * read; a chat memory does not serve measures as nothing.
 */
const measure = Effect.fn("BanneretMemory.budget.measure")(function* (thread: ThreadId) {
  const environment = yield* (yield* ServerEnvironment).getEnvironmentId;
  const bytes = { rules: 0, index: 0, summary: 0, paths: 0 };
  let window: number | null = null;
  if (yield* hubServes(thread, environment, "memory")) {
    const threads = yield* ThreadManagementService;
    const access = yield* agentAccess(thread, environment);
    const records = yield* threads.getThreadRecords(thread, ["providerThreads"]);
    const { activeProviderThreadId, providerInstanceId } = records.thread;
    const mine = records.providerThreads.filter((p) => p.providerInstanceId === providerInstanceId);
    const active = mine.find((p) => p.id === activeProviderThreadId);
    // A provider can have several sessions after a hand-off. Only the current one owns this window.
    window = active?.contextUsage?.maxTokens ?? null;
    if (readsNotes(access.boxes)) {
      const { parts } = yield* layeredIndex(
        access,
        { thread, driver: active?.driver ?? mine.at(-1)?.driver },
        "preview",
      );
      Object.assign(bytes, splitIndexBytes(parts));
      bytes.paths = yield* pathBytesAcross(access, thread);
    }
    if (access.boxes.includes("chat")) {
      const text = chatMemory(yield* chatMemoryDir).read(thread)?.text;
      if (text) bytes.summary = Buffer.byteLength(chatMemoryHeader + "\n" + text);
    }
  }
  return budgetView({ bytes, window, limits: yield* limitsInForce });
});

/** Measures the chat's budget; when that fails the answer is the unmeasured view, never "under the limit". */
export const closedOnFailure = <E, R>(measured: Effect.Effect<MemoryBudgetView, E, R>) =>
  measured.pipe(Effect.catchCause(() => Effect.succeed(unmeasuredBudget)));

export const measureBudget = (thread: ThreadId) => closedOnFailure(measure(thread));

/** Whether the chat is past its index-only limit, where the summary and path-scoped notes stop. */
export const pastIndexOnlyLimit = (thread: ThreadId) =>
  Effect.map(measureBudget(thread), (view) => view.state === "indexOnly");
