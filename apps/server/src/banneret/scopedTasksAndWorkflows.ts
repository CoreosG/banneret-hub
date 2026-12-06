// Banneret Hub: scheduled tasks and workflow runs name threads, and outside clients list them over
// MCP. Each is shown only when the caller may discover every thread it names
// (agentWorkspaceThreads.ts); a hidden one reads as missing. Without a caller nothing is shown. A
// task bound to no thread is shown by who created it, kept here when it is created over MCP.
import { ThreadId, WorkflowReferenceKind } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import { McpInvocationContext } from "../mcp/McpInvocationContext.ts";
import { ScheduledTaskService } from "../scheduledTasks/ScheduledTaskService.ts";
import * as Workflows from "../workflows/Workflows.ts";
import { type TaskCreator, ThreadDiscovery } from "./agentWorkspaceThreads.ts";

const discoverableBy = (discovery: ThreadDiscovery["Service"]) =>
  Effect.fn("Banneret.discoverable")(function* (items: ReadonlyArray<ReadonlyArray<ThreadId>>) {
    const caller = Option.getOrUndefined(yield* Effect.serviceOption(McpInvocationContext));
    if (caller === undefined) return items.map(() => false);
    return yield* discovery.discoverableItems(caller, items);
  });

/** The first creator of each task wins: a replayed create keeps the task's creator. */
const taskCreators = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS banneret_scheduled_task_creators (
    task_id TEXT PRIMARY KEY NOT NULL,
    thread_id TEXT,
    link_id TEXT
  )`.pipe(Effect.catch((cause) => Effect.logWarning("Could not prepare task creators.", cause)));
  return {
    record: (taskId: string, creator: TaskCreator) =>
      sql`INSERT OR IGNORE INTO banneret_scheduled_task_creators (task_id, thread_id, link_id)
          VALUES (${taskId}, ${creator.threadId}, ${creator.linkId})`,
    forget: (taskId: string) =>
      sql`DELETE FROM banneret_scheduled_task_creators WHERE task_id = ${taskId}`,
    // An unreadable table records no creator: links then find none, local callers go by project.
    all: sql<{
      readonly task_id: string;
      readonly thread_id: string | null;
      readonly link_id: string | null;
    }>`SELECT task_id, thread_id, link_id FROM banneret_scheduled_task_creators`.pipe(
      Effect.map(
        (rows) =>
          new Map(
            rows.map((row): [string, TaskCreator] => [
              row.task_id,
              {
                threadId: row.thread_id === null ? null : ThreadId.make(row.thread_id),
                linkId: row.link_id,
              },
            ]),
          ),
      ),
      Effect.orElseSucceed(() => new Map<string, TaskCreator>()),
    ),
  };
});

export const scopedScheduledTasks = Layer.effect(
  ScheduledTaskService,
  Effect.gen(function* () {
    const tasks = yield* ScheduledTaskService;
    const discovery = yield* ThreadDiscovery;
    const discoverable = discoverableBy(discovery);
    const creators = yield* taskCreators;
    const callerScope = Effect.map(
      Effect.serviceOption(McpInvocationContext),
      Option.getOrUndefined,
    );
    return ScheduledTaskService.of({
      ...tasks,
      // Update, delete and run-now find their task through this list too.
      list: Effect.fn("Banneret.scopedScheduledTasks.list")(function* () {
        const result = yield* tasks.list();
        const caller = yield* callerScope;
        const shown = yield* discoverable(
          result.tasks.map((task) => (task.threadId === null ? [] : [task.threadId])),
        );
        const unbound = result.tasks.filter((task) => task.threadId === null);
        const recorded = unbound.length === 0 || !caller ? new Map() : yield* creators.all;
        const unboundShown =
          caller === undefined
            ? []
            : yield* discovery.discoverableUnbound(
                caller,
                unbound.map((task) => ({ ...task, creator: recorded.get(task.id) })),
              );
        const shownUnbound = new Set(unbound.filter((_, index) => unboundShown[index]));
        return {
          ...result,
          tasks: result.tasks.filter((task, index) =>
            task.threadId === null ? shownUnbound.has(task) : shown[index],
          ),
        };
      }),
      upsert: Effect.fn("Banneret.scopedScheduledTasks.upsert")(function* (input) {
        const result = yield* tasks.upsert(input);
        const caller = yield* callerScope;
        if (input.id === undefined && caller !== undefined) {
          yield* creators
            .record(result.task.id, yield* discovery.creatorOf(caller))
            .pipe(
              Effect.catch((cause) =>
                Effect.logWarning("Could not record who created a scheduled task.", cause),
              ),
            );
        }
        return result;
      }),
      delete: Effect.fn("Banneret.scopedScheduledTasks.delete")(function* (input) {
        const result = yield* tasks.delete(input);
        yield* creators.forget(input.id).pipe(Effect.ignore);
        return result;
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
