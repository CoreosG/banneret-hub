// Banneret Hub: scheduled tasks and workflow runs name threads, and outside clients list them over
// MCP. Each is shown only when the caller may discover every thread it names
// (agentWorkspaceThreads.ts); a hidden one reads as missing. Without a caller nothing is shown.
import { ThreadId, WorkflowReferenceKind } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { McpInvocationContext } from "../mcp/McpInvocationContext.ts";
import { ScheduledTaskService } from "../scheduledTasks/ScheduledTaskService.ts";
import * as Workflows from "../workflows/Workflows.ts";
import { ThreadDiscovery } from "./agentWorkspaceThreads.ts";

const discoverableBy = (discovery: ThreadDiscovery["Service"]) =>
  Effect.fn("Banneret.discoverable")(function* (items: ReadonlyArray<ReadonlyArray<ThreadId>>) {
    const caller = Option.getOrUndefined(yield* Effect.serviceOption(McpInvocationContext));
    if (caller === undefined) return items.map(() => false);
    return yield* discovery.discoverableItems(caller, items);
  });

export const scopedScheduledTasks = Layer.effect(
  ScheduledTaskService,
  Effect.gen(function* () {
    const tasks = yield* ScheduledTaskService;
    const discoverable = discoverableBy(yield* ThreadDiscovery);
    return ScheduledTaskService.of({
      ...tasks,
      // Update, delete and run-now find their task through this list too.
      list: Effect.fn("Banneret.scopedScheduledTasks.list")(function* () {
        const result = yield* tasks.list();
        const shown = yield* discoverable(
          result.tasks.map((task) => (task.threadId === null ? [] : [task.threadId])),
        );
        return { ...result, tasks: result.tasks.filter((_, index) => shown[index]) };
      }),
    });
  }),
);

type RunDetail = Effect.Success<ReturnType<Workflows.Workflows["Service"]["get"]>>;

/** Agent steps' threads, and a thread the run is about or touched. */
const threadsOfRun = ({ run, steps, references }: RunDetail) =>
  [
    ...steps.flatMap((step) => (step.threadId === null ? [] : [step.threadId])),
    ...[run.subject, ...references].flatMap((reference) =>
      reference?.kind === WorkflowReferenceKind.thread ? [reference.key] : [],
    ),
  ].map((id) => ThreadId.make(id));

export const scopedWorkflows = Layer.effect(
  Workflows.Workflows,
  Effect.gen(function* () {
    const workflows = yield* Workflows.Workflows;
    const discoverable = discoverableBy(yield* ThreadDiscovery);
    const shownAmong = (details: ReadonlyArray<RunDetail>) =>
      discoverable(details.map(threadsOfRun));
    // A run is shown whole or not at all: its title, result and questions can quote its agents.
    const visibleRuns = Effect.fn("Banneret.scopedWorkflows.visibleRuns")(function* (
      runIds: ReadonlyArray<string>,
    ) {
      const details = (yield* Effect.forEach(new Set(runIds), (runId) =>
        workflows.get(runId).pipe(Effect.option),
      )).flatMap(Option.toArray);
      const shown = yield* shownAmong(details);
      return new Set(details.filter((_, index) => shown[index]).map(({ run }) => run.runId));
    });
    const onlyVisible = <A extends { readonly runId: string }>(items: ReadonlyArray<A>) =>
      Effect.map(visibleRuns(items.map((item) => item.runId)), (ids) =>
        items.filter((item) => ids.has(item.runId)),
      );
    const get = Effect.fn("Banneret.scopedWorkflows.get")(function* (runId: string) {
      const detail = yield* workflows.get(runId);
      const [shown] = yield* shownAmong([detail]);
      if (shown !== true) return yield* new Workflows.WorkflowRunNotFoundError({ runId });
      return detail;
    });
    // A change to a run the caller cannot see is refused before it is made.
    const visible = (runId: string) => Effect.asVoid(get(runId));
    return Workflows.Workflows.of({
      ...workflows,
      get,
      resume: Effect.fn("Banneret.scopedWorkflows.resume")(function* (runId) {
        yield* visible(runId);
        return yield* workflows.resume(runId);
      }),
      cancel: Effect.fn("Banneret.scopedWorkflows.cancel")(function* (runId, reason) {
        yield* visible(runId);
        return yield* workflows.cancel(runId, reason);
      }),
      withdraw: Effect.fn("Banneret.scopedWorkflows.withdraw")(function* (runId, name, options) {
        yield* visible(runId);
        return yield* workflows.withdraw(runId, name, options);
      }),
      signal: Effect.fn("Banneret.scopedWorkflows.signal")(function* (address, value, options) {
        if ("runId" in address) {
          yield* visible(address.runId).pipe(
            Effect.mapError((error) =>
              error._tag === "WorkflowInputError"
                ? error
                : new Workflows.WorkflowInputError({ problem: error.message }),
            ),
          );
        }
        return yield* workflows.signal(address, value, options);
      }),
      list: Effect.fn("Banneret.scopedWorkflows.list")(function* (filter) {
        return yield* onlyVisible(yield* workflows.list(filter));
      }),
      about: Effect.fn("Banneret.scopedWorkflows.about")(function* (item) {
        const { runs, questions } = yield* workflows.about(item);
        return { runs: yield* onlyVisible(runs), questions: yield* onlyVisible(questions) };
      }),
      questions: Effect.flatMap(workflows.questions, onlyVisible),
    });
  }),
);
