// Banneret Hub: learning from idle chats (docs/hub/prd/PRD-MEM-memory-parity.md, S36). Once a chat has been
// quiet for the set time, a memory model reads it and what it finds goes through the funnel. Off unless the
// person turns it on in `<state>/banneret/memory-capture.json`.
import type {
  OrchestrationV2ThreadShell,
  ThreadId,
  UsageGuardAccountView,
  UsageGuardState,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { UsageGuard } from "../usageGuard/Guard.ts";
import { accountKeysOf } from "../usageGuard/rules.ts";
import { hubServes, memoryAccess } from "./access.ts";
import { agentMemoryBoxes, readsNotes } from "./agentAccess.ts";
import { agentAuthored, captureRequest, captureSchema, raiseCaptured } from "./capture.ts";
import { readCaptureSettings } from "./captureSettings.ts";
import { chatMemory } from "./chatMemory.ts";
import { chatMemoryDir } from "./chatSummary.ts";
import { personalMessage } from "./corrections.ts";
import { funnelRoute } from "./funnel.ts";
import { nextMemoryModel, withMemoryModel } from "./memoryModels.ts";
import { memoryEnabled } from "./settings.ts";

/** A chat quiet for longer than this past the idle time is left alone, so turning it on reads no backlog. */
export const idleHorizonMs = 24 * 60 * 60 * 1000;
/** Chats given to a model in one pass. The rest wait for the next. */
const idleChatsPerPass = 2;

const millis = (at: DateTime.Utc | null | undefined) => (at ? DateTime.toEpochMillis(at) : 0);

/** When the chat last did something; null for one that is working, waiting, gone or never ran. */
function quietSince(shell: OrchestrationV2ThreadShell) {
  if (
    shell.deletedAt ||
    shell.archivedAt ||
    shell.activeRunId ||
    shell.activityRunStatus ||
    shell.pendingRuntimeRequest ||
    !shell.latestRunId
  )
    return null;
  return (
    Math.max(
      millis(shell.latestRunCompletedAt),
      millis(shell.latestUserAuthoredMessageAt ?? shell.latestUserMessageAt),
    ) || null
  );
}

/** The chats idle for the set time and not yet past the horizon, longest quiet first. */
export function idleChats(
  shells: ReadonlyArray<OrchestrationV2ThreadShell>,
  now: number,
  idleMinutes: number,
) {
  const idle = idleMinutes * 60_000;
  return shells
    .flatMap((shell) => {
      const since = quietSince(shell);
      return since !== null && now - since >= idle && now - since < idle + idleHorizonMs
        ? [{ shell, since }]
        : [];
    })
    .sort((a, b) => a.since - b.since);
}

const lowStates: ReadonlySet<UsageGuardState> = new Set(["warned", "stopped", "switched"]);

/** The usage guard says an account is running low: past its warning in any workspace, or further. */
export const allowanceIsLow = (
  accounts: ReadonlyArray<UsageGuardAccountView>,
  accountKey: string,
) =>
  accounts.some(
    (account) =>
      account.accountKey === accountKey &&
      account.workspaces.some((workspace) => lowStates.has(workspace.state)),
  );

export const setupIdleLearning = Effect.gen(function* () {
  const threads = yield* ThreadManagementService;
  const registry = yield* ProviderRegistry;
  const guard = yield* UsageGuard;
  const environment = yield* (yield* ServerEnvironment).getEnvironmentId;
  const chats = chatMemory(yield* chatMemoryDir);
  /** The quiet spells already looked at, so each is read once. After a restart each is checked again. */
  const looked = new Map<ThreadId, number>();

  const low = Effect.fn("BanneretMemory.idle.low")(function* (entry: {
    readonly instanceId: string;
  }) {
    const providers = yield* registry.getProviders;
    const key = accountKeysOf(providers).get(entry.instanceId);
    return key !== undefined && allowanceIsLow((yield* guard.status).accounts, key);
  });

  /** "later" leaves the chat for another pass; "asked" counts toward this pass's limit. */
  const learn = Effect.fn("BanneretMemory.idle.learn")(function* (
    shell: OrchestrationV2ThreadShell,
  ) {
    const thread = shell.id;
    if (!(yield* hubServes(thread, environment, "memory"))) return "nothing" as const;
    const { boxes } = yield* agentMemoryBoxes(thread, environment);
    if (!readsNotes(boxes)) return "nothing" as const;
    const access = yield* memoryAccess(thread, environment);
    if ((yield* funnelRoute(thread, environment)).kind === "none") return "nothing" as const;
    // Before anything is read: with a low allowance nothing is read, and the chat is tried again.
    const next = yield* nextMemoryModel(thread);
    if (next && (yield* low(next))) return "later" as const;
    const { messages, runs } = yield* threads.getThreadRecords(thread, ["messages", "runs"]);
    const last = messages.filter(personalMessage).at(-1);
    const learned = chats.learned(thread);
    if (!last?.runId || last.id === learned) return "nothing" as const;
    if (yield* agentAuthored(thread, last.runId)) return "nothing" as const;
    const source = runs.find(({ id }) => id === last.runId)?.providerInstanceId;
    if (!source) return "nothing" as const;
    // Only the turns that provider ran, so "Same provider only" holds across a switch.
    const seen = new Set(
      runs.filter((run) => run.providerInstanceId === source).map((run) => run.id),
    );
    const request = yield* captureRequest(
      messages.filter((message) => !!message.runId && seen.has(message.runId)),
      yield* access.secretScan,
    );
    if (!request) return "nothing" as const;
    const read = new Set<string>(
      messages.slice(0, messages.findIndex(({ id }) => id === learned) + 1).map(({ id }) => id),
    );
    const sources = new Set([...request.sources].filter((id) => !read.has(id)));
    if (!sources.size) return "nothing" as const;
    let held = false;
    const found = yield* withMemoryModel(
      thread,
      (ask, entry) => ask(entry, { schema: captureSchema, prompt: request.prompt }),
      {
        source,
        hold: (entry) =>
          low(entry).pipe(
            Effect.tap((isLow) =>
              Effect.sync(() => {
                held ||= isLow;
              }),
            ),
          ),
      },
    );
    if (held) return "later" as const;
    if (
      found &&
      (yield* raiseCaptured({
        thread,
        environment,
        storeId: access.storeId,
        title: shell.title,
        turn: last.runId,
        sources,
        notes: found.notes,
      }))
    )
      chats.markLearned(thread, last.id);
    return "asked" as const;
  });

  /** One pass over the idle chats. */
  return Effect.gen(function* () {
    const settings = yield* readCaptureSettings;
    if (!settings.enabled || !settings.idleLearning || !(yield* memoryEnabled)) return;
    const now = yield* Clock.currentTimeMillis;
    const snapshot = yield* threads.getShellSnapshot({ location: "active" });
    let asked = 0;
    for (const { shell, since } of idleChats(snapshot.threads, now, settings.idleMinutes)) {
      if (asked >= idleChatsPerPass) break;
      if (looked.get(shell.id) === since) continue;
      const outcome = yield* learn(shell).pipe(
        Effect.catchCause(() => Effect.succeed("nothing" as const)),
      );
      if (outcome === "later") continue;
      looked.set(shell.id, since);
      if (outcome === "asked") asked++;
    }
  }).pipe(Effect.ignoreCause);
});
