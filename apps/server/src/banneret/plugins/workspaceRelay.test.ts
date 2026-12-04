import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  banneretFeatureEnabled,
  banneretFeatureValue,
  EnvironmentId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
  WORKSPACE_RELAY_WS_METHODS,
  type BanneretFeature,
  type BanneretFeaturePolicy,
  type OrchestrationProjectShell,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../config.ts";
import { ServerEnvironmentIdentity } from "../../environment/ServerEnvironment.ts";
import { liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { Features, type FeatureService } from "../Features.ts";
import * as Workspaces from "../Workspaces.ts";
import {
  allowsWithoutCard,
  coveredCall,
  personStartedTurn,
  rpcHandlers,
} from "./workspaceRelay.ts";

const ENVIRONMENT = "env-relay-access";
const ORIGIN = "https://relay.example.test";
const company = ProjectId.make("company-app");
const personal = ProjectId.make("personal-app");
const unclaimed = ProjectId.make("unclaimed-app");

interface Turn {
  readonly createdBy?: "user" | "agent" | "system";
  readonly creationSource?: "web" | "server" | "mcp";
  readonly messageId?: string;
  readonly senderThreadId?: string;
  readonly linkedSender?: boolean;
  /** The sender finished: its last turn is not active any more. */
  readonly idle?: boolean;
}

const project = (id: ProjectId, root: string) =>
  ({ id, workspaceRoot: root, repositoryIdentity: null }) as unknown as OrchestrationProjectShell;
const projects = new Map([
  [company, project(company, "/work/company")],
  [personal, project(personal, "/work/solo")],
  [unclaimed, project(unclaimed, "/elsewhere")],
]);

function world(
  threads: Record<
    string,
    {
      projectId?: ProjectId;
      turn?: Turn;
      guestShared?: boolean;
    } & Partial<OrchestrationV2ThreadShell>
  >,
) {
  const shells = new Map<string, OrchestrationV2ThreadShell>();
  const shared = new Set<string>();
  const turns = new Map<string, Turn>();
  for (const [name, { turn, projectId, guestShared, ...patch }] of Object.entries(threads)) {
    if (guestShared) shared.add(name);
    const runId = RunId.make("run-" + name);
    shells.set(name, {
      ...liveThreadShell(ThreadId.make(name)),
      projectId: projectId ?? personal,
      activeRunId: turn?.idle ? null : runId,
      latestRunId: runId,
      ...patch,
    });
    if (turn) turns.set(name, turn);
  }
  const messageIdOf = (name: string) => turns.get(name)?.messageId ?? "message-" + name;
  return Layer.mock(ThreadManagementService)({
    getThreadShell: (id) => Effect.succeed(shells.get(id) ?? null),
    getThreadRecords: ((id: ThreadId) =>
      Effect.succeed({
        ...(shared.has(id) && { thread: { guestShare: { id: "share" } } }),
        runs: turns.has(id)
          ? [{ id: RunId.make("run-" + id), userMessageId: MessageId.make(messageIdOf(id)) }]
          : [],
      })) as never,
    getMessagesById: ((id: ThreadId) => {
      const turn = turns.get(id);
      return Effect.succeed(
        new Map(
          turn
            ? [
                [
                  messageIdOf(id),
                  {
                    createdBy: turn.createdBy ?? "user",
                    creationSource: turn.creationSource ?? "web",
                    ...(turn.senderThreadId && { senderThreadId: turn.senderThreadId }),
                    ...(turn.linkedSender && {
                      linkedSender: {
                        environmentId: EnvironmentId.make("other"),
                        threadId: ThreadId.make("far"),
                        title: "Far",
                      },
                    }),
                  },
                ],
              ]
            : [],
        ),
      );
    }) as never,
  });
}

/** Feature answers built from a company policy, as the Features service builds them. */
const features = (policy: BanneretFeaturePolicy | undefined): FeatureService => ({
  enabled: (feature: BanneretFeature, origin?: string) =>
    Effect.succeed(
      banneretFeatureEnabled(feature, (key) =>
        banneretFeatureValue(key, origin === ORIGIN ? policy : undefined, undefined),
      ),
    ),
  set: () => Effect.void,
  watch: Stream.empty,
  changes: Stream.make(undefined),
});

const layer = (threads: Parameters<typeof world>[0], dir: string) =>
  Layer.mergeAll(
    world(threads),
    Layer.mock(ProjectService)({
      getShell: (id) => Effect.succeed(Option.fromNullishOr(projects.get(id))),
    }),
    Layer.succeed(ServerEnvironmentIdentity, {
      getEnvironmentId: Effect.succeed(EnvironmentId.make(ENVIRONMENT)),
    }),
  ).pipe(
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), dir)),
    Layer.provideMerge(NodeServices.layer),
  );

const workspaces = Workspaces.put({
  workspaces: [
    {
      id: "ent-company",
      name: "Company",
      kind: "enterprise",
      projectKeys: [`path:${ENVIRONMENT}:/work/company`],
      updatedAt: "2100-01-01T00:00:00.000Z",
      relay: { origin: ORIGIN, displayName: "Example Company" },
    },
    {
      id: "solo-personal",
      name: "Personal",
      kind: "solo",
      projectKeys: [`path:${ENVIRONMENT}:/work/solo`],
      updatedAt: "2100-01-01T00:00:00.000Z",
    },
  ],
});

const set = (threadId: string | null, value: "ask" | "allow") =>
  rpcHandlers[WORKSPACE_RELAY_WS_METHODS.set]({
    target: threadId === null ? null : { threadId: ThreadId.make(threadId) },
    value,
  });
const state = (threadId: string, projectId?: ProjectId) =>
  rpcHandlers[WORKSPACE_RELAY_WS_METHODS.watch]({
    target: { threadId: ThreadId.make(threadId), ...(projectId && { projectId }) },
  }).pipe(Stream.runHead, Effect.map(Option.getOrThrow));
const allows = (threadId: string, name = "banneret_chat_post", args: unknown = {}) =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService;
    return yield* allowsWithoutCard(threads, ThreadId.make(threadId), name, args);
  });

const run = <A, E>(
  effect: Effect.Effect<A, E, Layer.Success<ReturnType<typeof layer>>>,
  threads: Parameters<typeof world>[0],
  policy?: BanneretFeaturePolicy,
) =>
  Effect.gen(function* () {
    const dir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    return yield* Effect.gen(function* () {
      yield* workspaces;
      return yield* effect;
    }).pipe(Effect.provideService(Features, features(policy)), Effect.provide(layer(threads, dir)));
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

it.effect("Ask first is the default, so a move waits for a card", () =>
  run(
    Effect.gen(function* () {
      expect(yield* state("mine")).toEqual({ value: "ask", chosen: "ask", defaultValue: "ask" });
      expect(
        yield* allows("mine", "banneret_thread_move", { action: "move", projectId: null }),
      ).toBe(false);
    }),
    { mine: { turn: {} } },
  ),
);

it.effect("Allow runs a non-sensitive move in the person's own turn without a card", () =>
  run(
    Effect.gen(function* () {
      expect((yield* set("mine", "allow")).value).toBe("allow");
      expect(
        yield* allows("mine", "banneret_thread_move", { action: "move", projectId: null }),
      ).toBe(true);
      expect(yield* allows("mine")).toBe(true);
    }),
    { mine: { turn: {} } },
  ),
);

it.effect("Allow applies to a turn another of the person's agent threads started", () =>
  run(
    Effect.gen(function* () {
      yield* set("worker", "allow");
      expect(yield* allows("worker")).toBe(true);
    }),
    {
      worker: { turn: { createdBy: "agent", creationSource: "mcp", senderThreadId: "lead" } },
      lead: { turn: { idle: true } },
    },
  ),
);

it.effect("Allow still asks in turns someone else started", () =>
  run(
    Effect.gen(function* () {
      for (const thread of [
        "answer",
        "delivery",
        "linked",
        "relayed",
        "review-abc",
        "system",
        "guest",
      ])
        yield* set(thread, "allow");
      // An answer to another person's agent.
      expect(yield* allows("answer")).toBe(false);
      // A relay chat message from another person.
      expect(yield* allows("delivery")).toBe(false);
      // A message from a linked environment.
      expect(yield* allows("linked")).toBe(false);
      // A local agent thread that is itself answering another person.
      expect(yield* allows("relayed")).toBe(false);
      // A review thread.
      expect(yield* allows("review-abc")).toBe(false);
      expect(yield* allows("system")).toBe(false);
      // A guest's message, sent on by the host.
      expect(yield* allows("guest")).toBe(false);
    }),
    {
      answer: {
        turn: { createdBy: "agent", creationSource: "server", messageId: "agent-ask:a1:d1" },
      },
      delivery: { turn: { createdBy: "agent", creationSource: "server" } },
      linked: { turn: { createdBy: "agent", linkedSender: true } },
      relayed: { turn: { createdBy: "agent", senderThreadId: "answering" } },
      answering: { turn: { createdBy: "agent", messageId: "agent-ask:a2:d2" } },
      "review-abc": { turn: {} },
      system: { turn: { createdBy: "system" } },
      guest: { turn: {}, guestShared: true },
    },
  ),
);

it.effect("personStartedTurn follows a chain of the person's threads, but not forever", () =>
  run(
    Effect.gen(function* () {
      const threads = yield* ThreadManagementService;
      expect(yield* personStartedTurn(threads, ThreadId.make("a"))).toBe(true);
      expect(yield* personStartedTurn(threads, ThreadId.make("loop"))).toBe(false);
      expect(yield* personStartedTurn(threads, ThreadId.make("far"))).toBe(false);
    }),
    {
      a: { turn: { createdBy: "agent", senderThreadId: "b" } },
      b: { turn: { createdBy: "agent", senderThreadId: "c", idle: true } },
      c: { turn: { idle: true } },
      loop: { turn: { createdBy: "agent", senderThreadId: "loop" } },
      far: { turn: { createdBy: "agent", senderThreadId: "f1" } },
      f1: { turn: { createdBy: "agent", senderThreadId: "f2" } },
      f2: { turn: { createdBy: "agent", senderThreadId: "f3" } },
      f3: { turn: { createdBy: "agent", senderThreadId: "f4" } },
      f4: { turn: {} },
    },
  ),
);

it.effect("a company lock forces Ask first and explains why", () =>
  run(
    Effect.gen(function* () {
      expect(yield* set("company", "allow").pipe(Effect.flip)).toMatchObject({
        message: "Your company keeps Workspace & relay on Ask first in this workspace.",
      });
      expect(yield* state("company")).toEqual({
        value: "ask",
        chosen: "ask",
        defaultValue: "ask",
        lockedReason: "Your company keeps Workspace & relay on Ask first in this workspace.",
      });
      expect(yield* allows("company")).toBe(false);
      // Personal is the person's own choice.
      expect((yield* set("mine", "allow")).value).toBe("allow");
    }),
    { company: { projectId: company, turn: {} }, mine: { turn: {} } },
    { workspaceRelayAllow: { enabled: false } },
  ),
);

it.effect("an unreadable company policy means Ask first", () =>
  run(
    Effect.gen(function* () {
      expect(yield* state("company")).toMatchObject({
        value: "ask",
        lockedReason: expect.any(String),
      });
    }),
    { company: { projectId: company, turn: {} } },
    null,
  ),
);

it.effect("a company lock left on does not force Allow", () =>
  run(
    Effect.gen(function* () {
      expect(yield* state("company")).toEqual({ value: "ask", chosen: "ask", defaultValue: "ask" });
    }),
    { company: { projectId: company, turn: {} } },
    { workspaceRelayAllow: { enabled: true } },
  ),
);

it.effect("a move into a locked workspace still asks", () =>
  run(
    Effect.gen(function* () {
      yield* set("mine", "allow");
      expect(
        yield* allows("mine", "banneret_thread_move", { action: "move", projectId: company }),
      ).toBe(false);
      expect(
        yield* allows("mine", "banneret_thread_move", { action: "move", projectId: personal }),
      ).toBe(true);
    }),
    { mine: { turn: {} } },
    { workspaceRelayAllow: { enabled: false } },
  ),
);

it.effect("moving another thread also needs that thread on Allow", () =>
  run(
    Effect.gen(function* () {
      yield* set("mine", "allow");
      const moveOther = { action: "move", projectId: personal, threadId: "other" };
      expect(yield* allows("mine", "banneret_thread_move", moveOther)).toBe(false);
      yield* set("other", "allow");
      expect(yield* allows("mine", "banneret_thread_move", moveOther)).toBe(true);
    }),
    { mine: { turn: {} }, other: {} },
  ),
);

it.effect("the Settings default applies to new threads, never to delegated or linked ones", () =>
  run(
    Effect.gen(function* () {
      expect((yield* set(null, "allow")).defaultValue).toBe("allow");
      // A draft that is not a thread yet starts with the default.
      expect((yield* state("draft-thread", personal)).value).toBe("allow");
      expect((yield* state("mine")).value).toBe("allow");
      expect((yield* state("delegated")).value).toBe("ask");
      expect((yield* state("linked")).value).toBe("ask");
      expect((yield* state("subagent")).value).toBe("ask");
      expect((yield* state("launched")).value).toBe("ask");
      // Each can still be set on its own thread.
      expect((yield* set("delegated", "allow")).value).toBe("allow");
    }),
    {
      mine: { turn: {} },
      delegated: {
        delegatedFrom: {
          environmentId: EnvironmentId.make(ENVIRONMENT),
          threadId: ThreadId.make("mine"),
          title: "Mine",
        },
      },
      linked: { linkOrigin: { sessionId: "s1", label: "Laptop" } },
      subagent: {
        lineage: {
          rootThreadId: ThreadId.make("mine"),
          parentThreadId: ThreadId.make("mine"),
          relationshipToParent: "subagent",
        },
      },
      launched: { creationSource: "mcp" },
    },
  ),
);

it.effect("a thread whose workspace is unknown asks first", () =>
  run(
    Effect.gen(function* () {
      expect(yield* state("ghost", ProjectId.make("missing"))).toMatchObject({ value: "ask" });
      yield* set("unclaimed", "allow");
      expect((yield* state("unclaimed")).value).toBe("allow");
    }),
    { unclaimed: { projectId: unclaimed, turn: {} } },
  ),
);

it("Allow covers only built-in writes that are not sensitive and carry no masked secret", () => {
  expect(coveredCall("banneret", false, false)).toBe(true);
  expect(coveredCall("banneret", true, false)).toBe(false);
  expect(coveredCall("banneret", false, true)).toBe(false);
  expect(coveredCall("plugin:tracker", false, false)).toBe(false);
});
