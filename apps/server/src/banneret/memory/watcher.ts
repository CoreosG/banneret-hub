import {
  CommandId,
  MessageId,
  type ThreadId,
  type RunId,
  type OrchestrationV2DomainEvent,
  sameBoxes,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as DateTime from "effect/DateTime";
import { OrchestratorV2 } from "../../orchestration-v2/Orchestrator.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import * as TextGenerators from "../../textGeneration/TextGenerators.ts";
import { withMemoryModel } from "./memoryModels.ts";
import { safeMemoryPayload } from "./files.ts";
import { allowsLearnedRules } from "./modeLaunch.ts";
import { providerRules, rulesOwnedBy } from "./providerRules.ts";
import { hubServes, memoryAccess } from "./access.ts";
import { agentAccess, agentMemoryBoxes, notesFor, readsNotes } from "./agentAccess.ts";
import { setupChatMemory } from "./chatSummary.ts";
import { pastIndexOnlyLimit } from "./memoryBudget.ts";
import { setupMemoryModels } from "./memoryModelAccess.ts";
import { indexExclusions, losesClash } from "./layers.ts";
import { fileMatchingEnabled, heldByProvider, setupProviderMatching } from "./providerMatch.ts";
import { personalMessage } from "./corrections.ts";
import { effectiveWorkAuthor } from "../workAuthority.ts";
import {
  candidates,
  reminderPrompt,
  selectedNotes,
  failOpen,
  selectedReminders,
  activityCheckLimit,
  turnCheckLimit,
} from "./reminders.ts";
import { readDesignations } from "../OrchestratorState.ts";

import {
  bothHooks,
  installHook,
  memorySteer,
  reminderDelivery,
  type PromptHook,
} from "./promptHook.ts";
import { setupSwitchNote } from "./providerSwitch.ts";
import { setupIndexHook } from "./indexDelivery.ts";
import { touchedPaths } from "./pathActivity.ts";
import { modelOutput } from "./modelOutput.ts";
function activityOf(event: OrchestrationV2DomainEvent) {
  if (event.type === "plan.updated") {
    const plan = event.payload;
    return plan.kind === "proposed_plan" ? plan.markdown : JSON.stringify(plan.steps);
  }
  if (event.type !== "turn-item.updated") return;
  const item = event.payload;
  switch (item.type) {
    case "assistant_message":
      return item.text;
    case "command_execution":
      return item.input;
    case "dynamic_tool":
      return item.toolName?.startsWith("banneret_memory_")
        ? undefined
        : item.toolName + " " + JSON.stringify(item.input);
    case "file_change":
      return [item.fileName, ...(item.changes ?? []).map((f) => f.path)].join(" ");
    case "file_search":
      return item.pattern;
    case "web_search":
      return item.patterns?.join(" ");
  }
}

export const setupWatcher = Effect.gen(function* () {
  const engine = yield* OrchestratorV2;
  const threads = yield* ThreadManagementService;
  const environment = yield* (yield* ServerEnvironment).getEnvironmentId;
  const check = Effect.fn("BanneretMemory.checkReminder")(
    function* (
      thread: ThreadId,
      run: RunId,
      event: string,
      activity: Effect.Effect<string | undefined>,
      tool: boolean,
      compareRules: boolean,
    ) {
      const designations = yield* readDesignations;
      if (
        !Object.values(designations).some(
          (role) => role.main === thread || Object.values(role.projects).includes(thread),
        )
      )
        return [];
      if (!(yield* hubServes(thread, environment, "memory"))) return [];
      const access = yield* agentAccess(thread, environment);
      if (!access.orchestrator || !access.notes) return [];
      if (!(yield* access.open((s) => s.reminders(thread).enabled(), "watcher"))) return [];
      const content = yield* activity;
      if (!content) return [];
      const scan = yield* access.secretScan;
      yield* Effect.sync(() => scan(content));
      const value = content.slice(0, 2000);
      const runProvider = Effect.gen(function* () {
        const { runs, providerThreads } = yield* threads.getThreadRecords(
          thread,
          ["runs", "providerThreads"],
          { runIds: [run] },
        );
        const active = runs.find(({ id }) => id === run);
        if (!active || active.providerInstanceId !== access.providerInstanceId) return undefined;
        const session = providerThreads.find(({ id }) => id === active.providerThreadId);
        const instance =
          session ??
          providerThreads.find((p) => p.providerInstanceId === active.providerInstanceId);
        if (!instance || instance.providerInstanceId !== active.providerInstanceId)
          return undefined;
        return {
          driver: instance.driver,
          learned:
            !!session &&
            allowsLearnedRules(thread, session.providerInstanceId, session.providerSessionId),
        };
      });
      const root = access.root;
      const matching = yield* fileMatchingEnabled;
      const provider = matching || (compareRules && root) ? yield* runProvider : undefined;
      const includeLearned = compareRules && !!root && !!provider?.learned;
      const rules =
        compareRules && root
          ? yield* Effect.promise(() => providerRules(root, value, undefined, scan, includeLearned))
          : [];
      // The reminder model may differ from the chat provider. Match against the chat's files.
      const held =
        matching && provider
          ? yield* heldByProvider({ ...access, personal: false }, thread, provider.driver)
          : undefined;
      const currentScan = yield* access.secretScan;
      const { notes, recent } = yield* access.open((s) => {
        const watcher = s.reminders(thread);
        const notes =
          watcher.remaining(run) > 0
            ? candidates(
                s
                  .list(false)
                  .filter((note) => !s.isScoped(note.key) && !held?.workspace.has(note.key)),
                value,
                watcher.muted(),
                currentScan,
              ).filter((n) => tool || !watcher.recent(n.key))
            : [];
        return { notes, recent: notes.filter((n) => watcher.recent(n.key)).map((n) => n.key) };
      }, "watcher");
      if (!notes.length || !safeMemoryPayload(value, currentScan)) return [];
      const providers = rules.filter((rule) => safeMemoryPayload(rule, currentScan));
      const prompt = reminderPrompt(value, notes, recent, providers, currentScan);
      if (!prompt) return [];
      const checkedPrompt = yield* modelOutput(thread, environment, (current) =>
        Effect.gen(function* () {
          if (includeLearned && !(yield* runProvider)?.learned)
            throw new Error("Memory mode changed.");
          return yield* current.open((store) => {
            if (
              current.storeId !== access.storeId ||
              notes.some((note) => !store.modelNote(note.key, { thread }))
            )
              throw new Error("Memory changed.");
            return prompt;
          }, "watcher");
        }),
      );
      const answer = yield* withMemoryModel(thread, (ask, entry, { sameProviderOnly, driver }) => {
        const sent = sameProviderOnly ? rulesOwnedBy(providers, driver) : providers;
        return ask(entry, {
          schema: Schema.Struct({
            conflicts: Schema.Array(Schema.Struct({ a: Schema.String, b: Schema.String })).check(
              Schema.isMaxLength(8),
            ),
            keys: Schema.Array(Schema.String).check(Schema.isMaxLength(8)),
          }),
          prompt:
            sent.length === providers.length
              ? checkedPrompt.value
              : // Fewer excerpts than the prompt already checked, so nothing new goes out.
                reminderPrompt(value, notes, recent, sent, currentScan)!,
        }).pipe(Effect.map((reply) => ({ ...reply, sent })));
      });
      if (!answer) return [];
      const { keys, conflicts, sent } = answer;
      const authorized = yield* agentAccess(thread, environment);
      if (
        !authorized.orchestrator ||
        !sameBoxes(authorized.boxes, access.boxes) ||
        !(yield* hubServes(thread, environment, "memory"))
      )
        return [];
      const deliveryScan = yield* authorized.secretScan;
      return yield* authorized.open((s) => {
        const watcher = s.reminders(thread);
        if (!watcher.enabled()) return [];
        const live = s.list(false);
        const selected = selectedNotes(
          live,
          notes,
          notes.map((n) => n.key),
          deliveryScan,
        );
        return selectedReminders(
          watcher,
          run,
          event,
          selected,
          sent.map((rule) => (safeMemoryPayload(rule, deliveryScan) ? rule : undefined)),
          keys,
          compareRules ? conflicts : [],
          recent,
          deliveryScan,
        );
      }, "watcher");
    },
    (effect, _thread, _run, _event, _activity, _tool, compareRules) =>
      failOpen(effect, compareRules ? activityCheckLimit : turnCheckLimit),
  );
  /** Threads with an activity check in flight: more activity does not start another model beside it. */
  const checking = new Set<ThreadId>();
  const context = yield* Effect.context<Effect.Services<ReturnType<typeof check>>>();
  const hook: PromptHook = (thread, run, id) =>
    check(
      thread,
      run,
      id,
      engine.getMessagesById(thread, [id]).pipe(
        Effect.flatMap((rows) => {
          const m = rows.get(id);
          return m && personalMessage(m)
            ? effectiveWorkAuthor(thread, run).pipe(
                Effect.map((author) => (author === "agent" ? undefined : m.text)),
              )
            : Effect.undefined;
        }),
        Effect.orElseSucceed(() => undefined),
      ),
      false,
      false,
    ).pipe(
      Effect.provideContext(context),
      Effect.flatMap((notes) =>
        Effect.gen(function* () {
          if (!notes.length) return [];
          const updatedAt = DateTime.formatIso(yield* DateTime.now);
          const output = yield* modelOutput(thread, environment, (access) =>
            access.open(
              (store) =>
                notes
                  .filter((note) => {
                    const current = store.modelNote(note.key, { thread });
                    return (
                      current &&
                      ["confirmed", "pinned", "trusted"].includes(String(current.trust)) &&
                      note.text.includes(String(current.text))
                    );
                  })
                  .map((note) => ({
                    key: "banneret_memory_rule_" + note.key,
                    text: note.text,
                    updatedAt,
                  })),
              "watcher",
            ),
          );
          return output.value;
        }).pipe(Effect.provideContext(context), failOpen),
      ),
    );
  yield* setupMemoryModels;
  yield* setupProviderMatching;
  const chat = yield* setupChatMemory;
  const index = yield* setupIndexHook(chat);
  yield* installHook(bothHooks(bothHooks(yield* setupSwitchNote(chat), index), hook), index);
  const afterTool = Effect.fn("BanneretMemory.afterTool")(
    function* (event: OrchestrationV2DomainEvent) {
      if (event.type !== "plan.updated" && event.type !== "turn-item.updated") return;
      const run = event.payload.runId;
      if (
        !run ||
        (event.type === "turn-item.updated" &&
          ((event.payload.status !== "completed" &&
            !(
              event.payload.status === "pending" &&
              (event.payload.type === "command_execution" || event.payload.type === "dynamic_tool")
            )) ||
            ![
              "assistant_message",
              "dynamic_tool",
              "command_execution",
              "file_change",
              "web_search",
              "file_search",
            ].includes(event.payload.type)))
      )
        return;
      if (!(yield* hubServes(event.threadId, environment, "memory"))) return;
      const access = yield* memoryAccess(event.threadId, environment);
      const touched = access.root ? touchedPaths(event, access.root) : [];
      // Path rules are notes, so they reach only a thread whose boxes read notes.
      const boxes = touched.length
        ? (yield* agentMemoryBoxes(event.threadId, environment)).boxes
        : [];
      // Past the budget's index-only limit, path-scoped notes stop (S34).
      const paths =
        readsNotes(boxes) && touched.length && !(yield* pastIndexOnlyLimit(event.threadId))
          ? touched
          : [];
      const scoped: { key: string; text: string; layer: "workspace" | "personal" }[] = [];
      let driver: string | undefined;
      if (paths.length) {
        const { runs, providerThreads } = yield* threads.getThreadRecords(
          event.threadId,
          ["runs", "providerThreads"],
          { runIds: [run] },
        );
        const instance = runs.find(({ id }) => id === run)?.providerInstanceId;
        driver = providerThreads.find(
          (provider) => provider.providerInstanceId === instance,
        )?.driver;
        if (driver && instance === access.providerInstanceId) {
          const scope = notesFor(boxes);
          if (scope)
            scoped.push(
              ...(yield* access.open(
                (store) => store.pathRules(event.threadId, driver!, paths),
                "watcher",
                scope,
              )).map((note) => ({ ...note, layer: "workspace" as const })),
            );
          if (boxes.includes("personal"))
            scoped.push(
              ...(yield* access.openPersonal(
                (store) => store.pathRules(event.threadId, driver!, paths),
                "watcher",
              )).map((note) => ({ ...note, layer: "personal" as const })),
            );
        }
      }
      // Use the same winning layer and provider matches as the prompt index.
      const held = scoped.length
        ? yield* agentAccess(event.threadId, environment).pipe(
            Effect.flatMap((current) =>
              indexExclusions(current, { thread: event.threadId, driver }, "delivery"),
            ),
            Effect.orElseSucceed(() => undefined),
          )
        : undefined;
      const busy = checking.has(event.threadId);
      checking.add(event.threadId);
      const notes = busy
        ? []
        : yield* check(
            event.threadId,
            run,
            event.payload.id,
            Effect.sync(() => activityOf(event)),
            event.type === "turn-item.updated",
            true,
          ).pipe(Effect.ensuring(Effect.sync(() => checking.delete(event.threadId))));
      for (const note of [
        ...scoped
          .filter((note) => held && !held[note.layer].has(note.key))
          .map((note) => ({
            key: note.key,
            text: `Standing rule confirmed by the person (${note.key})\n${note.text}`,
            summary: "Memory for this path",
            scoped: true,
            layer: note.layer,
          })),
        ...notes.map((note) => ({ ...note, scoped: false, layer: "workspace" as const })),
      ]) {
        const id = note.scoped
          ? `memory-path:${run}:${event.payload.id}:${note.key}`
          : `memory:${run}:${event.payload.id}:${note.key}`;
        const messageId = MessageId.make(id);
        const resolve = modelOutput(event.threadId, environment, (current) =>
          Effect.gen(function* () {
            if (
              current.storeId !== access.storeId ||
              current.root !== access.root ||
              current.providerInstanceId !== access.providerInstanceId
            )
              return null;
            if (note.scoped && (yield* losesClash(current, note.key, note.layer))) return null;
            return yield* (note.layer === "personal" ? current.openPersonal : current.open)(
              (store) => {
                if (note.scoped) {
                  // Recheck the path, provider, trust and delivery state when the provider asks.
                  const rule = store
                    .pathRules(event.threadId, driver!, paths)
                    .find(({ key }) => key === note.key);
                  return rule
                    ? `Standing rule confirmed by the person (${note.key})\n${rule.text}`
                    : null;
                }
                const live = store.modelNote(note.key, { thread: event.threadId, driver, paths });
                if (!live || !["confirmed", "pinned", "trusted"].includes(String(live.trust)))
                  return null;
                return note.text.includes(String(live.text)) ? note.text : null;
              },
              "watcher",
            );
          }),
        ).pipe(
          Effect.map(({ value }) => value),
          Effect.catchCause(() => Effect.succeed(null)),
          Effect.provideContext(context),
        );
        if (!(yield* resolve)) continue;
        const accept = note.scoped
          ? memoryAccess(event.threadId, environment).pipe(
              Effect.flatMap((current) =>
                current.storeId === access.storeId
                  ? (note.layer === "personal" ? current.openPersonal : current.open)(
                      (store) => store.markPathRule(event.threadId, note.key),
                      "watcher",
                    )
                  : Effect.void,
              ),
              Effect.ignoreCause,
              Effect.provideContext(context),
            )
          : Effect.void;
        yield* memorySteer.register(messageId, resolve, accept);
        const command = {
          type: "message.dispatch",
          commandId: CommandId.make(id),
          messageId,
          threadId: event.threadId,
          text: note.summary,
          attachments: [],
          createdBy: "agent",
          creationSource: "server",
          dispatchMode: { type: "steer_active", targetRunId: run },
          notification: {
            source: { kind: "system" },
            outcome: "updated",
            summary: note.summary,
            detail: note.summary,
          },
        } as const;
        yield* engine.dispatch(command).pipe(Effect.provideService(reminderDelivery, messageId));
      }
    },
    (effect) => Effect.ignoreCause(effect),
  );
  return (event: OrchestrationV2DomainEvent) =>
    Effect.andThen(afterTool(event), chat.afterTurn(event));
}).pipe(Effect.provide(TextGenerators.layer));
