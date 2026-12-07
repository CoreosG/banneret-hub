import { expect, it } from "@effect/vitest";
import {
  AuthSessionId,
  CommandId,
  MessageId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  type AuthClientSession,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ServerCommand,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as ServerConfig from "../config.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import { prepareEvent } from "./orchestratorHooks.ts";
import { personStartedTurn } from "./plugins/threadSettings.ts";
import { providerPromptAuthority } from "./providerTurn.ts";
import { eventSinkPrivacy } from "./safety/eventSinkPrivacy.ts";
import { DispatchSchedule, installScheduleRevisions } from "./scheduleRevision.ts";
import { webSocketProvenance } from "./webSocketThreadIntake.ts";
import { currentWorkAuthority } from "./workAuthority.ts";

const threadId = ThreadId.make("authority-thread");
const runId = RunId.make("opening-run");
const messageId = MessageId.make("opening-message");
const personSession = AuthSessionId.make("verified-desktop");
const cliSession = AuthSessionId.make("unconfirmed-cli");
const services = Layer.merge(
  Sqlite.layerMemory,
  ServerConfig.layerTest(process.cwd(), { prefix: "work-authority-" }).pipe(
    Layer.provide(NodeServices.layer),
  ),
).pipe(Layer.provideMerge(NodeServices.layer));

const auth = {
  listClientSessions: (current: AuthSessionId) =>
    Effect.succeed([
      {
        sessionId: personSession,
        current: current === personSession,
        subject: "desktop-bootstrap",
        client: { deviceType: "desktop" },
      },
      {
        sessionId: cliSession,
        current: current === cliSession,
        subject: "cli-issued-session",
        client: { deviceType: "bot" },
      },
    ] as AuthClientSession[]),
};

const world = Effect.fn("test.WorkAuthority.world")(function* (scheduled: boolean) {
  const sql = yield* SqlClient.SqlClient;
  const normalized = yield* eventSinkPrivacy;
  const taskId = ScheduledTaskId.make("held-schedule");
  if (scheduled) {
    yield* installScheduleRevisions;
    yield* sql`INSERT INTO scheduled_tasks (
      task_id, title, prompt, enabled, schedule_json, project_id, thread_id, workspace_strategy_json,
      model_selection_json, runtime_mode, interaction_mode, created_by, creation_source,
      created_at, updated_at, last_run_status, run_count
    ) VALUES (${taskId}, 'Timer', 'Work', 1, '{}', 'project', ${threadId}, '{}', '{}',
      'full-access', 'default', 'verified-user', 'web', '2026-01-01', '2026-01-01', 'idle', 0)`;
  }
  const threads = {
    getThreadShell: () => Effect.succeed({ ...liveThreadShell(threadId), activeRunId: runId }),
    getThreadRecords: () =>
      Effect.succeed({ runs: [{ id: runId, userMessageId: messageId }], messages: [] }),
    getMessagesById: () =>
      Effect.succeed(
        new Map([
          [
            messageId,
            {
              createdBy: "user",
              personVerified: true,
              ...(scheduled && { scheduledTaskId: taskId }),
            },
          ],
        ]),
      ),
  } as never;
  let commandOrdinal = 0;
  const send = (
    sessionId: AuthSessionId,
    command: OrchestrationV2ServerCommand,
    event: Omit<OrchestrationV2DomainEvent, "id">,
  ) =>
    webSocketProvenance({ sessionId }, auth, {
      launchThread: () => Effect.void,
      dispatchCommand: (input) =>
        prepareEvent(input, event).pipe(
          Effect.flatMap((stamped) =>
            sql.withTransaction(
              normalized.normalizeEvents([stamped as OrchestrationV2DomainEvent], Effect.succeed, {
                concurrency: 1,
              }),
            ),
          ),
        ),
    }).dispatchCommand(
      {
        ...command,
        commandId: CommandId.make(`${command.commandId}:${commandOrdinal++}`),
      } as never,
      { managesProviders: false },
    );
  const opening = send(
    personSession,
    { type: "message.dispatch", threadId, messageId, commandId: CommandId.make("open") } as never,
    { type: "run.created", threadId, runId, payload: { id: runId } } as never,
  );
  if (scheduled) {
    const [row] = yield* sql<{
      revision: number;
    }>`SELECT revision FROM banneret_schedule_revisions WHERE task_id = ${taskId}`;
    yield* opening.pipe(
      Effect.provideService(DispatchSchedule, { id: taskId, revision: row!.revision }),
    );
  } else {
    yield* opening;
  }
  return {
    send,
    taskId,
    authorized: personStartedTurn(threads, threadId),
  };
});

it.effect("an unconfirmed CLI resume takes authority away from a held scheduled run", () =>
  Effect.gen(function* () {
    const { send, authorized } = yield* world(true);
    const resume = { type: "queue.resume", commandId: CommandId.make("resume"), threadId } as const;
    const released = {
      type: "run.updated",
      threadId,
      runId,
      payload: { id: runId, queueHeld: false },
    } as never;
    expect(yield* authorized).toBe(true);
    yield* send(cliSession, resume, released);
    expect(yield* authorized).toBe(false);
    yield* send(personSession, resume, released);
    expect(yield* authorized).toBe(true);
  }).pipe(Effect.provide(services)),
);

it.effect("an unconfirmed continuation cannot inherit the original provider prompt authority", () =>
  Effect.gen(function* () {
    const { send } = yield* world(false);
    const decide = yield* providerPromptAuthority;
    const authorized = decide({ id: runId, threadId }, {});
    const resume = {
      type: "message.dispatch",
      commandId: CommandId.make("resume-with-unsent-message"),
      threadId,
      messageId,
    } as OrchestrationV2ServerCommand;
    const continuation = {
      type: "run.created",
      threadId,
      payload: { id: runId, manualContinuationOfRunId: RunId.make("unsent-run") },
    } as never;
    expect(yield* authorized).toBe(true);
    yield* send(cliSession, resume, continuation);
    expect(yield* authorized).toBe(false);
  }).pipe(Effect.provide(services)),
);

it.effect(
  "an unconfirmed steer supersedes the verified opening until a verified steer reauthorizes it",
  () =>
    Effect.gen(function* () {
      const { send, authorized } = yield* world(false);
      const canIssueProviderCommand = yield* providerPromptAuthority;
      const providerCommand = canIssueProviderCommand({ id: runId, threadId }, {});
      const steer = {
        type: "message.dispatch",
        commandId: CommandId.make("steer"),
        threadId,
        messageId: MessageId.make("steering-message"),
        createdBy: "user",
        creationSource: "web",
      } as OrchestrationV2ServerCommand;
      const accepted = {
        type: "turn-item.updated",
        threadId,
        runId,
        payload: { type: "user_message", inputIntent: "steer" },
      } as never;
      expect(yield* authorized).toBe(true);
      expect(yield* providerCommand).toBe(true);
      yield* send(cliSession, steer, accepted);
      expect(yield* authorized).toBe(false);
      expect(yield* providerCommand).toBe(false);
      yield* send(personSession, steer, accepted);
      expect(yield* authorized).toBe(true);
      expect(yield* providerCommand).toBe(true);
    }).pipe(Effect.provide(services)),
);

it.effect.each([
  {
    title: "provider switch on queued work",
    type: "provider.switch",
    event: { type: "thread.metadata-updated", threadId, payload: {} },
  },
  {
    title: "workspace preparation release",
    type: "prepared-run.release",
    event: { type: "run.updated", threadId, runId, payload: { id: runId, status: "starting" } },
  },
  {
    title: "a newly introduced command",
    type: "test.future-work.command",
    event: { type: "thread.metadata-updated", threadId, payload: {} },
  },
])("requires fresh authority after $title", ({ type, event }) =>
  Effect.gen(function* () {
    const { send, authorized } = yield* world(false);
    const read = currentWorkAuthority(threadId, runId);
    const command = { type, threadId, commandId: CommandId.make(type) } as never;
    expect(yield* authorized).toBe(true);
    const first = yield* read;
    yield* send(cliSession, command, event as never);
    expect(yield* authorized).toBe(false);
    const denied = yield* read;
    expect(denied).toMatchObject({ actor: "agent", personVerified: false });
    expect(denied!.revision).toBeGreaterThan(first!.revision);
    yield* send(personSession, command, event as never);
    expect(yield* authorized).toBe(true);
    const confirmed = yield* read;
    expect(confirmed).toMatchObject({ actor: "user", personVerified: true });
    expect(confirmed!.revision).toBeGreaterThan(denied!.revision);
  }).pipe(Effect.provide(services)),
);

it.effect("a verified edit authorizes a queued provider sign-out", () =>
  Effect.gen(function* () {
    const { send } = yield* world(false);
    const decide = yield* providerPromptAuthority;
    const senderThreadId = ThreadId.make("local-sender");
    const run = { threadId, id: runId };
    const edit = {
      type: "queued-run.edit",
      threadId,
      runId,
      commandId: CommandId.make("edit-sign-out"),
    } as never;
    const event = {
      type: "message.updated",
      threadId,
      runId,
      payload: { role: "user", createdBy: "agent", senderThreadId, text: "/logout" },
    } as never;
    yield* send(cliSession, edit, event);
    expect(yield* decide(run, { senderThreadId })).toBe(false);
    const [edited] = yield* send(personSession, edit, event);
    expect(edited).toMatchObject({
      payload: { text: "/logout", createdBy: "user", personVerified: true },
    });
    if (edited?.type !== "message.updated") throw new Error("Expected the edited prompt.");
    expect(yield* decide(run, edited.payload)).toBe(true);
  }).pipe(Effect.provide(services)),
);

it.effect("an already queued schedule keeps only the revision it was dispatched with", () =>
  Effect.gen(function* () {
    const { taskId, authorized } = yield* world(true);
    const sql = yield* SqlClient.SqlClient;
    expect(yield* authorized).toBe(true);
    yield* sql`UPDATE scheduled_tasks SET created_by = 'agent' WHERE task_id = ${taskId}`;
    expect(yield* authorized).toBe(false);
    yield* sql`UPDATE scheduled_tasks SET created_by = 'verified-user' WHERE task_id = ${taskId}`;
    expect(yield* authorized).toBe(false);
  }).pipe(Effect.provide(services)),
);

it.effect("an unconfirmed read receipt preserves the run revision", () =>
  Effect.gen(function* () {
    const { send, authorized } = yield* world(false);
    const read = currentWorkAuthority(threadId, runId);
    const before = yield* read;
    yield* send(
      cliSession,
      { type: "thread.visit", threadId, commandId: CommandId.make("visit") } as never,
      { type: "thread.metadata-updated", threadId, payload: {} } as never,
    );
    expect(yield* read).toEqual(before);
    expect(yield* authorized).toBe(true);
  }).pipe(Effect.provide(services)),
);
