import {
  DEFAULT_WORKSPACE_LABEL,
  type AuthSessionId,
  type BanneretWorkspace,
  CAPABILITIES_PATH,
  OrchestratorMcpThreadListResult,
  RelayMe,
  type ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import { SqlClient } from "effect/sql/SqlClient";
import { Flag, GlobalFlag } from "effect/cli";
import { McpSchema, type McpServer } from "effect/ai";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { BanneretEnrolment } from "./relay/Enrolment.ts";

export const threadWorkspaceFlag = GlobalFlag.Setting("banneret-thread-workspace")({
  flag: Flag.String("workspace").pipe(
    Flag.withSchema(TrimmedNonEmptyString),
    Flag.withDescription(
      `Limit local thread and workflow commands to a workspace id, or use personal for the ${DEFAULT_WORKSPACE_LABEL} workspace.`,
    ),
    Flag.optional,
  ),
});

const registry = Effect.gen(function* () {
  const sql = yield* SqlClient;
  return {
    ready: sql`CREATE TABLE IF NOT EXISTS banneret_local_thread_cli (
      session_id TEXT PRIMARY KEY NOT NULL,
      workspace TEXT
    )`,
    add: Effect.fn("Banneret.localThreadCli.add")(function* (
      sessionId: AuthSessionId,
      workspace: string | null,
    ) {
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* sql`DELETE FROM banneret_local_thread_cli WHERE NOT EXISTS (
          SELECT 1 FROM auth_sessions AS s
          WHERE s.session_id = banneret_local_thread_cli.session_id
            AND s.revoked_at IS NULL AND s.expires_at > ${now}
        )`;
      yield* sql`INSERT INTO banneret_local_thread_cli (session_id, workspace)
          VALUES (${sessionId}, ${workspace})`;
    }, sql.withTransaction),
    remove: (sessionId: AuthSessionId) =>
      sql`DELETE FROM banneret_local_thread_cli WHERE session_id = ${sessionId}`,
    lookup: (sessionId: string) =>
      sql<{ readonly workspace: string | null }>`
        SELECT workspace FROM banneret_local_thread_cli WHERE session_id = ${sessionId}`.pipe(
        Effect.map((rows) => rows[0]?.workspace),
      ),
  };
});

/** The local command binds its workspace after issuing its own bearer session. No MCP input can bind one. */
export const bindLocalThreadCli = Effect.fn("Banneret.bindLocalThreadCli")(function* (
  sessionId: AuthSessionId,
) {
  const requested = yield* Effect.serviceOption(threadWorkspaceFlag);
  const sql = yield* Effect.serviceOption(SqlClient);
  if (Option.isNone(requested) || Option.isNone(sql)) return;
  const store = yield* registry.pipe(Effect.provideService(SqlClient, sql.value));
  yield* store.ready;
  yield* Effect.acquireRelease(store.add(sessionId, Option.getOrNull(requested.value)), () =>
    store.remove(sessionId).pipe(Effect.ignore({ log: true })),
  );
});

export const makeLocalThreadCliScope = Effect.gen(function* () {
  const store = yield* registry;
  yield* store.ready.pipe(Effect.ignore({ log: true }));
  return (caller: McpInvocationScope) =>
    mayBeLocalThreadCli(caller)
      ? store
          .lookup(caller.client.sessionId)
          .pipe(Effect.orElseSucceed((): typeof localCliLookupFailed => localCliLookupFailed))
      : Effect.undefined;
});

const mayBeLocalThreadCli = (
  caller: Pick<McpInvocationScope, "thread" | "client">,
): caller is typeof caller & { client: NonNullable<McpInvocationScope["client"]> } =>
  caller.thread === undefined && caller.client?.access === "full-access" && !caller.client.linked;

export const localCliLookupFailed = Symbol("Hub CLI workspace lookup failed");
export type LocalCliWorkspaceSelection = string | null | typeof localCliLookupFailed;

/** Launch runs outside the scoped thread service, so check the same registry before it can create. */
export const readLocalCliLaunchScope = Effect.fn("Banneret.readLocalCliLaunchScope")(function* (
  caller: Pick<McpInvocationScope, "thread" | "client">,
) {
  if ((yield* LocalThreadCliCall) === undefined || !mayBeLocalThreadCli(caller)) return undefined;
  const sql = yield* Effect.serviceOption(SqlClient);
  if (Option.isNone(sql)) return localCliLookupFailed;
  const store = yield* registry.pipe(Effect.provideService(SqlClient, sql.value));
  return yield* store
    .lookup(caller.client.sessionId)
    .pipe(Effect.orElseSucceed((): typeof localCliLookupFailed => localCliLookupFailed));
});

export const LocalThreadCliCall = Context.Reference<
  | {
      readonly target: string | undefined;
      /** The call names a workflow run, so each thread of it is a named one. */
      readonly namesRun?: boolean;
      readonly outsideWorkspace: Ref.Ref<boolean>;
      readonly lookupFailed: Ref.Ref<boolean>;
      readonly targetRefusal?: Ref.Ref<string | undefined>;
      readonly listWorkspaceNames?: Map<ThreadId, string>;
    }
  | undefined
>("banneret/LocalThreadCliCall", { defaultValue: () => undefined });

const memberCapabilities = Schema.is(Schema.Struct({ me: RelayMe }));

const currentMemberWorkspace = Effect.fn("Banneret.localCliMemberWorkspace")(function* (
  origin: string,
) {
  const relay = yield* (yield* BanneretEnrolment).relay(origin);
  if (relay === undefined) return undefined;
  const before = yield* relay.status;
  if (before.state !== "configured" || before.machineId === undefined) return undefined;
  const reply = yield* relay.signedGet(CAPABILITIES_PATH).pipe(Effect.option);
  if (
    Option.isNone(reply) ||
    !memberCapabilities(reply.value.body) ||
    reply.value.body.me.admission !== "member"
  )
    return undefined;
  const after = yield* relay.status;
  return after.state === "configured" &&
    after.health === "healthy" &&
    after.machineId === before.machineId &&
    after.me?.admission === "member" &&
    after.me.id === reply.value.body.me.id
    ? after.workspaceId
    : undefined;
});

/** A saved workspace is only a claim. Read the joined relay for each authorization. */
export const localCliWorkspaceAllowed = Effect.fn("Banneret.localCliWorkspaceAllowed")(function* (
  workspace: BanneretWorkspace | null,
) {
  if (workspace?.kind !== "enterprise") return true;
  const origin = workspace.relay?.origin;
  return origin !== undefined && (yield* currentMemberWorkspace(origin)) === workspace.id;
});

const cliTools = new Set([
  "t3_thread_list",
  "t3_thread_read",
  "t3_thread_send",
  "t3_thread_wait",
  "t3_thread_launch",
  // `thread send` asks it whether the thread waits on a question, and answers with it.
  "t3_pending_request",
  // `t3 workflow`: a run is reached through the threads it names.
  "t3_workflow",
]);
type Registration = Parameters<McpServer.McpServer["Service"]["addTool"]>[0];
const isCallToolResult = Schema.is(McpSchema.CallToolResult);
const isThreadListResult = Schema.is(OrchestratorMcpThreadListResult);

/** Only these tools see the scope. Other calls using the same bearer keep their usual authority. */
export function withLocalThreadCliCall(registration: Registration): Registration {
  if (!cliTools.has(registration.tool.name)) return registration;
  return {
    ...registration,
    handle: Effect.fn("Banneret.localThreadCli.call")(function* (
      args: Parameters<Registration["handle"]>[0],
    ) {
      const target =
        typeof args === "object" &&
        args !== null &&
        "threadId" in args &&
        typeof args.threadId === "string"
          ? args.threadId
          : undefined;
      const namesRun =
        registration.tool.name === "t3_workflow" &&
        typeof args === "object" &&
        args !== null &&
        "runId" in args &&
        typeof args.runId === "string";
      const outsideWorkspace = yield* Ref.make(false);
      const lookupFailed = yield* Ref.make(false);
      const targetRefusal = yield* Ref.make<string | undefined>(undefined);
      const listWorkspaceNames =
        registration.tool.name === "t3_thread_list" ? new Map<ThreadId, string>() : undefined;
      const result = yield* registration.handle(args).pipe(
        Effect.provideService(LocalThreadCliCall, {
          target,
          namesRun,
          outsideWorkspace,
          lookupFailed,
          targetRefusal,
          ...(listWorkspaceNames && { listWorkspaceNames }),
        }),
        Effect.result,
      );
      if (yield* Ref.get(lookupFailed)) {
        return new McpSchema.CallToolResult({
          isError: true,
          content: [{ type: "text", text: "Local CLI workspace access is unavailable." }],
        });
      }
      if (result._tag === "Failure" || ("isError" in result.success && result.success.isError)) {
        const message = (yield* Ref.get(outsideWorkspace))
          ? `That ${namesRun ? "run" : "thread"} is in another workspace. Omit --workspace or select its workspace.`
          : yield* Ref.get(targetRefusal);
        if (message !== undefined)
          return new McpSchema.CallToolResult({
            isError: true,
            content: [{ type: "text", text: message }],
          });
      }
      if (result._tag === "Failure") return yield* result.failure;
      const reply = result.success;
      if (
        listWorkspaceNames?.size &&
        isCallToolResult(reply) &&
        !reply.isError &&
        isThreadListResult(reply.structuredContent)
      ) {
        const workspaceNames = Object.fromEntries(
          reply.structuredContent.threads.flatMap(({ threadId }) => {
            const name = listWorkspaceNames.get(threadId);
            return name === undefined ? [] : [[threadId, name]];
          }),
        );
        return new McpSchema.CallToolResult({
          ...reply,
          structuredContent: { ...reply.structuredContent, workspaceNames },
        });
      }
      return reply;
    }),
  };
}
