import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  CommandId,
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2GetThreadProjectionError,
  ProviderInstanceId,
  RunId,
  ThreadId,
  WS_METHODS,
  WsRpcGroup,
} from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as RpcTest from "effect/rpc/RpcTest";
import { HttpServerResponse } from "effect/http";
import { layerMemory } from "../../persistence/Sqlite.ts";
import { installRecipeRpcPrivacy, installThreadRpcPrivacy } from "./recipeSetupWs.ts";
import { makeRecipeSetupImportFilter } from "./recipeSetupImports.ts";
import { layer, RPC_REQUIRED_SCOPES } from "../../auth/RpcAuthorization.ts";
import {
  onlySetupOwnerShell,
  onlySetupOwnerThread,
  publicThread,
  setupRpcAccess,
  withSetupHttpPrivacy,
} from "./recipeSetupPrivacy.ts";

const threadId = ThreadId.make("recipe-setup-00000000-0000-4000-8000-000000000001");
const method = ORCHESTRATION_V2_WS_METHODS.getThreadProjection;
const group = WsRpcGroup.omit(
  ...[...WsRpcGroup.requests.keys()].filter(
    (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof method> => tag !== method,
  ),
);

it.effect.each([false, true])(
  "gates setup thread reads before accessing content (verified: %s)",
  (verified) =>
    Effect.gen(function* () {
      let reads = 0;
      const handlers = group.of({
        [method]: () =>
          Effect.suspend(() => {
            reads++;
            return Effect.fail(
              new OrchestrationV2GetThreadProjectionError({
                threadId,
                message: "Owner-only handler",
                cause: "test",
              }),
            );
          }),
      });
      installRecipeRpcPrivacy(handlers, Effect.succeed(verified));
      const client = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(Layer.merge(group.toLayer(handlers), layer([AuthOrchestrationReadScope]))),
      );
      const error = yield* client[method]({ threadId }).pipe(Effect.flip);
      expect(error._tag).toBe(
        verified ? "OrchestrationV2GetThreadProjectionError" : "EnvironmentAuthorizationError",
      );
      expect(reads).toBe(verified ? 1 : 0);
    }),
);

it.effect("refuses an agent's outside-chat retry before dispatch", () =>
  Effect.gen(function* () {
    const dispatch = ORCHESTRATION_V2_WS_METHODS.dispatchCommand;
    const dispatchGroup = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof dispatch> =>
          tag !== dispatch,
      ),
    );
    let runs = 0;
    let verified = false;
    const handlers = dispatchGroup.of({
      [dispatch]: () => Effect.sync(() => ({ sequence: ++runs })),
    });
    installThreadRpcPrivacy(
      handlers,
      Effect.sync(() => verified),
    );
    const client = yield* RpcTest.makeClient(dispatchGroup).pipe(
      Effect.provide(
        Layer.merge(dispatchGroup.toLayer(handlers), layer([AuthOrchestrationOperateScope])),
      ),
    );
    const retry = {
      type: "prepared-run.retry",
      commandId: CommandId.make("retry"),
      threadId: ThreadId.make("outside-sandbox-00000000-0000-4000-8000-000000000001"),
      runId: RunId.make("run"),
    } as const;
    expect((yield* Effect.flip(client[dispatch](retry)))._tag).toBe(
      "EnvironmentAuthorizationError",
    );
    expect(runs).toBe(0);
    expect(yield* client[dispatch]({ ...retry, threadId: ThreadId.make("ordinary") })).toEqual({
      sequence: 1,
    });
    verified = true;
    expect(yield* client[dispatch](retry)).toEqual({ sequence: 2 });
  }),
);

it.effect("only serves history to the owner and refuses transcript exports for everyone", () =>
  Effect.gen(function* () {
    const effect = Effect.succeed(HttpServerResponse.text("private"));
    const url = "/api/orchestration/threads/" + threadId;
    for (const owner of [false, true]) {
      const verifier = Effect.succeed(owner);
      expect(
        (yield* withSetupHttpPrivacy({ url: url + "/history?cursor=x" }, verifier, effect)).status,
      ).toBe(owner ? 200 : 404);
      expect(
        (yield* withSetupHttpPrivacy({ url: url + "/transcript" }, verifier, effect)).status,
      ).toBe(404);
    }
  }),
);

it.effect("keeps live setup shell events out of other sessions", () =>
  Effect.gen(function* () {
    const event = { kind: "thread.removed", threadId, sequence: 4, location: "active" } as const;
    expect(
      yield* Stream.runCollect(onlySetupOwnerShell(Stream.make(event), Effect.succeed(false))),
    ).toEqual([]);
    expect(
      yield* Stream.runCollect(onlySetupOwnerShell(Stream.make(event), Effect.succeed(true))),
    ).toEqual([event]);
    expect(
      setupRpcAccess(ORCHESTRATION_V2_WS_METHODS.dispatchCommand, {
        type: "thread.fork",
        sourceThreadId: threadId,
      }),
    ).toBe("deny");
  }),
);

it.effect("stops an open setup stream when its session stops counting as the owner", () =>
  Effect.gen(function* () {
    let reads = 0;
    const owner = Effect.sync(() => reads++ === 0);
    const messages = Stream.make("first", "private after access was revoked");
    expect(yield* Stream.runCollect(onlySetupOwnerThread(threadId, owner)(messages))).toEqual([
      "first",
    ]);
  }),
);

it("keeps a persona chat with its person, in its own folder", () => {
  const persona = ThreadId.make("persona-chat-00000000-0000-4000-8000-000000000001");
  const dispatch = ORCHESTRATION_V2_WS_METHODS.dispatchCommand;
  expect(setupRpcAccess(method, { threadId: persona })).toBe("owner");
  expect(setupRpcAccess(dispatch, { type: "message.send", threadId: persona })).toBe("owner");
  expect(setupRpcAccess(dispatch, { type: "thread.fork", sourceThreadId: persona })).toBe("deny");
  expect(setupRpcAccess(WS_METHODS.threadHandoffStart, { threadId: persona })).toBe("deny");
  expect(setupRpcAccess(WS_METHODS.threadsMoveWorkspace, { threadId: persona })).toBe("deny");
  expect(setupRpcAccess(WS_METHODS.projectsCreateFromThread, { threadId: persona })).toBe("deny");
  expect(publicThread({ id: persona })).toBe(false);
  expect(publicThread({ id: "child", lineage: { rootThreadId: persona } })).toBe(false);
  expect(publicThread({ id: "child", lineage: { rootThreadId: "ordinary" } })).toBe(true);
});

it.effect("cannot re-import a private setup chat from its native provider history", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const instance = ProviderInstanceId.make("codex");
    yield* sql`
      INSERT INTO orchestration_v2_projection_provider_threads
        (provider_thread_id, thread_id, provider, provider_instance_id, status, updated_at, payload_json)
      VALUES
        ('private-native', ${threadId}, 'codex', ${instance}, 'stopped', '',
         '{"nativeThreadRef":{"nativeId":"private-session"}}')
    `;
    const outcome = (providerSessionId: string, providerInstanceId = instance) =>
      ({
        _tag: "Duplicate",
        source: {
          provider: "codex",
          providerInstanceId,
          providerSessionId,
          filePath: "/test/chat.jsonl",
          size: 12,
          mtimeMs: null,
          device: 1,
          inode: null,
          birthtimeMs: null,
        },
      }) as const;
    const omitSetup = yield* makeRecipeSetupImportFilter;
    expect(
      yield* Stream.runCollect(
        omitSetup(
          Stream.make(
            outcome("private-session"),
            outcome("private-session", ProviderInstanceId.make("alternate-codex")),
            outcome("public-session"),
          ),
        ),
      ),
    ).toEqual([outcome("public-session")]);
  }).pipe(Effect.provide(layerMemory)),
);
