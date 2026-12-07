import { expect, it } from "@effect/vitest";
import {
  AuthSessionId,
  CommandId,
  MessageId,
  RunId,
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
import { webSocketProvenance } from "./webSocketThreadIntake.ts";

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
  const taskId = "held-schedule";
  if (scheduled) {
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
    }).dispatchCommand(command as never, { managesProviders: false });
  return {
    send,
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
    const authorized = decide({ id: runId, threadId }, { personVerified: true });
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
      const providerCommand = canIssueProviderCommand(
        { id: runId, threadId },
        { personVerified: true },
      );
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
      expect(yield* canIssueProviderCommand({ id: runId, threadId }, {})).toBe(false);
      yield* send(cliSession, steer, accepted);
      expect(yield* authorized).toBe(false);
      expect(yield* providerCommand).toBe(false);
      yield* send(personSession, steer, accepted);
      expect(yield* authorized).toBe(true);
      expect(yield* providerCommand).toBe(true);
    }).pipe(Effect.provide(services)),
);
