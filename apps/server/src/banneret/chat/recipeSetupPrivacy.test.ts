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
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as RpcTest from "effect/rpc/RpcTest";
import { HttpServerResponse } from "effect/http";
import * as ServerConfig from "../../config.ts";
import { layerMemory } from "../../persistence/Sqlite.ts";
import { installRecipeRpcPrivacy, installThreadRpcPrivacy } from "./recipeSetupWs.ts";
import { makeRecipeSetupImportFilter } from "./recipeSetupImports.ts";
import { layer, RPC_REQUIRED_SCOPES } from "../../auth/RpcAuthorization.ts";
import {
  makePersonaDelegates,
  onlySetupOwnerShell,
  onlySetupOwnerThread,
  publicThread,
  setupRpcAccess,
  withSetupHttpPrivacy,
  type PersonaDelegates,
} from "./recipeSetupPrivacy.ts";
import { personaChatsPath } from "../personas/chatsPath.ts";

const threadId = ThreadId.make("recipe-setup-00000000-0000-4000-8000-000000000001");
const method = ORCHESTRATION_V2_WS_METHODS.getThreadProjection;
const noDelegates: PersonaDelegates = () => Effect.succeed(new Set<string>());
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
      installRecipeRpcPrivacy(handlers, Effect.succeed(verified), noDelegates);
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
      noDelegates,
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
      const status = (path: string) =>
        Effect.map(
          withSetupHttpPrivacy({ url: url + path }, verifier, effect, noDelegates),
          (response) => response.status,
        );
      expect(yield* status("/history?cursor=x")).toBe(owner ? 200 : 404);
      expect(yield* status("/transcript")).toBe(404);
    }
  }),
);

it.effect("keeps live setup shell events out of other sessions", () =>
  Effect.gen(function* () {
    const event = { kind: "thread.removed", threadId, sequence: 4, location: "active" } as const;
    const seenBy = (owner: boolean) =>
      Stream.runCollect(
        onlySetupOwnerShell(Stream.make(event), Effect.succeed(owner), noDelegates),
      );
    expect(yield* seenBy(false)).toEqual([]);
    expect(yield* seenBy(true)).toEqual([event]);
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
    expect(
      yield* Stream.runCollect(onlySetupOwnerThread(threadId, owner, noDelegates)(messages)),
    ).toEqual(["first"]);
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

it.effect.each([false, true])(
  "reads a persona chat's delegated thread only as the chat's person (verified: %s)",
  (verified) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const chat = "persona-chat-00000000-0000-4000-8000-000000000001";
      const child = ThreadId.make("thread:subagent:of-a-persona");
      const ordinary = ThreadId.make("thread:subagent:of-an-ordinary-chat");
      for (const [id, rootThreadId] of [
        [child, chat],
        [ordinary, "ordinary-chat"],
      ] as const) {
        yield* sql`
          INSERT INTO orchestration_v2_projection_threads
            (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
             created_at, updated_at, payload_json)
          VALUES
            (${id}, 'project', 'Subagent', 'codex', 'full-access', 'default', '', '',
             json_object('lineage', json_object('rootThreadId', ${rootThreadId})))
        `;
      }
      const delegatesOf = yield* makePersonaDelegates;
      const person = Effect.succeed(verified);

      const reached: Array<string> = [];
      const handlers = group.of({
        [method]: (input) =>
          Effect.suspend(() => {
            reached.push(input.threadId);
            return Effect.fail(
              new OrchestrationV2GetThreadProjectionError({
                threadId: input.threadId,
                message: "Reached the handler",
                cause: "test",
              }),
            );
          }),
      });
      installRecipeRpcPrivacy(handlers, person, delegatesOf);
      const client = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(Layer.merge(group.toLayer(handlers), layer([AuthOrchestrationReadScope]))),
      );
      yield* client[method]({ threadId: child }).pipe(Effect.flip);
      yield* client[method]({ threadId: ordinary }).pipe(Effect.flip);
      expect(reached).toEqual(verified ? [child, ordinary] : [ordinary]);

      const status = (id: string) =>
        Effect.map(
          withSetupHttpPrivacy(
            { url: "/api/orchestration/threads/" + encodeURIComponent(id) + "/history" },
            person,
            Effect.succeed(HttpServerResponse.text("messages")),
            delegatesOf,
          ),
          (response) => response.status,
        );
      expect(yield* status(child)).toBe(verified ? 200 : 404);
      expect(yield* status(ordinary)).toBe(200);

      const live = (id: string) =>
        Stream.runCollect(onlySetupOwnerThread(id, person, delegatesOf)(Stream.make("message")));
      expect(yield* live(child)).toEqual(verified ? ["message"] : []);
      expect(yield* live(ordinary)).toEqual(["message"]);

      const changes = [child, ordinary].flatMap((id) => [
        {
          kind: "thread.patched",
          sequence: 1,
          location: "active",
          threadId: id,
          patch: {},
        } as const,
        { kind: "thread.removed", sequence: 2, location: "active", threadId: id } as const,
      ]);
      const listed = yield* Stream.runCollect(
        onlySetupOwnerShell(Stream.fromIterable(changes), person, delegatesOf),
      );
      expect(listed).toEqual(verified ? changes : changes.slice(2));

      expect(
        setupRpcAccess(WS_METHODS.threadHandoffStart, { threadId: child }, new Set([child])),
      ).toBe("deny");
    }).pipe(Effect.provide(layerMemory)),
);

const brokenDatabase = Layer.mergeAll(
  NodeSqliteClient.layer({ filename: ":memory:" }),
  ServerConfig.layerTest(process.cwd(), { prefix: "banneret-thread-privacy-" }).pipe(
    Layer.provideMerge(NodeServices.layer),
  ),
);

const madePersonaChat = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const file = yield* personaChatsPath;
  yield* fs.makeDirectory((yield* Path.Path).dirname(file), { recursive: true });
  yield* fs.writeFileString(file, '{"chats":{}}');
});

const otherSessionStatus = (delegatesOf: PersonaDelegates) => (id: string) =>
  Effect.map(
    withSetupHttpPrivacy(
      { url: "/api/orchestration/threads/" + encodeURIComponent(id) },
      Effect.succeed(false),
      Effect.succeed(HttpServerResponse.text("messages")),
      delegatesOf,
    ),
    (response) => response.status,
  );

it.effect.each([false, true])(
  "with a lookup that never worked, refuses another session on a Hub with persona chats (%s)",
  (personaChats) =>
    Effect.gen(function* () {
      if (personaChats) yield* madePersonaChat;
      const status = otherSessionStatus(yield* makePersonaDelegates);
      const refused = personaChats ? 404 : 200;
      // An ordinary-looking id could be a fork of a persona's thread.
      expect(yield* status("00000000-0000-4000-8000-00000000000a")).toBe(refused);
      expect(yield* status("thread:subagent:0123456789abcdef")).toBe(refused);
    }).pipe(Effect.provide(brokenDatabase)),
);

it.effect.each([false, true])(
  "with a lookup that stops working, still knows a persona's forks (persona chats here: %s)",
  (personaChats) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      if (personaChats) yield* madePersonaChat;
      const fork = "00000000-0000-4000-8000-00000000000f";
      for (const [id, rootThreadId] of [
        [fork, "persona-chat-00000000-0000-4000-8000-000000000001"],
        ["ordinary-chat", "ordinary-chat"],
      ] as const) {
        yield* sql`
          INSERT INTO orchestration_v2_projection_threads
            (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
             created_at, updated_at, payload_json)
          VALUES
            (${id}, 'project', 'Thread', 'codex', 'full-access', 'default', '', '',
             json_object('lineage', json_object('rootThreadId', ${rootThreadId})))
        `;
      }
      const status = otherSessionStatus(yield* makePersonaDelegates);
      // Any first lookup reads the list; this one names neither thread.
      yield* status("another-chat");
      yield* sql`ALTER TABLE orchestration_v2_projection_threads RENAME TO unreadable_threads`;

      expect(yield* status(fork)).toBe(personaChats ? 404 : 200);
      expect(yield* status("ordinary-chat")).toBe(200);
      expect(yield* status("thread:subagent:0123456789abcdef")).toBe(personaChats ? 404 : 200);
    }).pipe(
      Effect.provide(
        Layer.merge(
          layerMemory,
          ServerConfig.layerTest(process.cwd(), { prefix: "banneret-thread-privacy-" }).pipe(
            Layer.provideMerge(NodeServices.layer),
          ),
        ),
      ),
    ),
);

it.effect.each([false, true])(
  "lists an archived persona chat for its person only (verified: %s)",
  (verified) =>
    Effect.gen(function* () {
      const chat = "persona-chat-00000000-0000-4000-8000-000000000001";
      const threads = [
        { id: chat, lineage: { rootThreadId: chat } },
        { id: "delegated", lineage: { rootThreadId: chat } },
        { id: threadId, lineage: { rootThreadId: threadId } },
        { id: "ordinary", lineage: { rootThreadId: "ordinary" } },
      ];
      const archived = ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot;
      const handlers = { [archived]: () => Effect.succeed({ threads }) };
      installRecipeRpcPrivacy(handlers, Effect.succeed(verified), noDelegates);
      const listed = (yield* handlers[archived]()).threads.map((thread) => thread.id);
      expect(listed).toEqual(verified ? [chat, "delegated", "ordinary"] : ["ordinary"]);
    }),
);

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
