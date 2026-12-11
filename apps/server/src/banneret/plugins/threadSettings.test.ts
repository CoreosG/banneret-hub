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
  BANNERET_SETTINGS_WS_METHODS,
  type BanneretFeature,
  type BanneretFeaturePolicy,
  type ToolSettingValue,
  type MemoryBoxes,
  memoryChanged,
  type OrchestrationProjectShell,
  type OrchestrationV2ThreadShell,
  type SafeguardedTool,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../config.ts";
import { ServerEnvironmentIdentity } from "../../environment/ServerEnvironment.ts";
import { liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ProcessRunner, type ProcessRunOutput } from "../../processRunner.ts";
import { ProjectEnrichmentService } from "../../project/ProjectEnrichmentService.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import * as Sqlite from "../../persistence/Sqlite.ts";
import { recordTestPersonAuthority } from "../workAuthority.testkit.ts";
import { rememberDispatchingTurn } from "../dispatchingTurns.ts";
import { Features, type FeatureService } from "../Features.ts";
import { BanneretEnrolment, enterpriseWorkspaceId } from "../relay/Enrolment.ts";
import * as Workspaces from "../Workspaces.ts";
import { claimedBoxes, refuseMemory, withPendingGrant } from "../memory/memoryGrant.ts";
import {
  callSetting,
  companyRefusal,
  forgetThreadMemorySetting,
  OfferedBuiltins,
  personStartedTurn,
  registerBuiltinTool,
  rpcHandlers,
  threadMemoryBoxes,
  grantCreatedMemory,
  storedThreadMemory,
} from "./threadSettings.ts";
import { saveDesignations } from "../OrchestratorState.ts";

import { WorkspacePolicySource } from "../workspacePolicy.ts";

/** Approvals are on, and the role's list holds just these tools. */
const roleAsks = (...tools: ReadonlyArray<string>) =>
  Effect.provideService(WorkspacePolicySource, () => ({
    approvals: {
      expiryMinutes: 10 as const,
      asksFirst: ({ tool }: SafeguardedTool) => tools.includes(tool),
    },
    deviceConfirmation: true,
  }));
const withCompanyPolicy = roleAsks();

const ENVIRONMENT = "env-relay-access";
const ORIGIN = "https://relay.example.test";
const company = ProjectId.make("company-app");
const personal = ProjectId.make("personal-app");
const unclaimed = ProjectId.make("unclaimed-app");
/** A company project the workspace claims by its repository, which only the enrichment reads. */
const byRepository = ProjectId.make("repo-app");
/** A clone of that repository whose identity cannot be read: git fails or times out. */
const unreadable = ProjectId.make("unreadable-app");
/** The project behind a No project thread. */
const noProject = ProjectId.make("no-project");

interface Turn {
  readonly createdBy?: "user" | "agent" | "system";
  readonly creationSource?: "web" | "server" | "mcp";
  readonly messageId?: string;
  readonly senderThreadId?: string;
  readonly linkedSender?: boolean;
  /** The sender finished: its last turn is not active any more. */
  readonly idle?: boolean;
  /** A guest's message, sent on by the host, is in this turn; the share may have ended since. */
  readonly guestMessage?: boolean;
}

const project = (id: ProjectId, root: string) =>
  ({ id, workspaceRoot: root, repositoryIdentity: null }) as unknown as OrchestrationProjectShell;
const projects = new Map([
  [company, project(company, "/work/company")],
  [personal, project(personal, "/work/solo")],
  [unclaimed, project(unclaimed, "/elsewhere")],
  [byRepository, project(byRepository, "/work/clone")],
  [unreadable, project(unreadable, "/work/broken")],
  [noProject, { ...project(noProject, "/work/scratch"), legacyScratch: true }],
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
        messages: turns.get(id)?.guestMessage
          ? [{ id: MessageId.make("steered"), context: { version: 1, records: [], guest: {} } }]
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
                    personVerified:
                      turn.creationSource === undefined && (turn.createdBy ?? "user") === "user",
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
  toolPolicy: (origin?: string) =>
    Effect.succeed(
      origin !== ORIGIN ? undefined : policy === null ? null : (policy?.tools ?? undefined),
    ),
  memoryPolicy: (origin?: string) =>
    Effect.succeed(
      origin !== ORIGIN ? undefined : policy === null ? null : (policy?.memoryScopes ?? undefined),
    ),
  hostAllows: () => Effect.succeed(false),
  set: () => Effect.void,
  watch: Stream.empty,
  changes: Stream.make(undefined),
});

/** The tools a thread's relay offers, by thread; every thread is offered the registered tools unless listed. */
const offeredTo = new Map<string, ReadonlySet<string>>();
const everyTool = new Set([
  "banneret_chat_post",
  "banneret_lease_release",
  "banneret_skill_delete",
]);

const layer = (threads: Parameters<typeof world>[0], dir: string) =>
  Layer.mergeAll(
    world(threads),
    Layer.succeed(OfferedBuiltins, (id) => Effect.succeed(offeredTo.get(id) ?? everyTool)),
    Layer.mock(ProjectService)({
      getShell: (id) => Effect.succeed(Option.fromNullishOr(projects.get(id))),
    }),
    // `git remote`: no remote anywhere, except a timeout in the unreadable clone.
    Layer.mock(ProcessRunner)({
      run: (input) =>
        Effect.succeed({
          stdout: "",
          stderr: "",
          code: input.args[1] === "/work/broken" ? null : 0,
          timedOut: input.args[1] === "/work/broken",
        } as ProcessRunOutput),
    }),
    Layer.mock(ProjectEnrichmentService)({
      readRepositoryIdentity: (root) =>
        Effect.succeed(
          root === "/work/clone"
            ? ({ canonicalKey: "github.com/acme/app", locator: { remoteUrl: "" } } as never)
            : null,
        ),
    }),
    Layer.succeed(ServerEnvironmentIdentity, {
      getEnvironmentId: Effect.succeed(EnvironmentId.make(ENVIRONMENT)),
    }),
    SecureRandom.layerWebCrypto,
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
      projectKeys: [`path:${ENVIRONMENT}:/work/company`, "repo:github.com/acme/app"],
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

registerBuiltinTool("banneret_chat_post");
registerBuiltinTool("banneret_lease_release");
registerBuiltinTool("banneret_skill_delete");

const target = (threadId: string | null, projectId?: ProjectId) =>
  threadId === null ? null : { threadId: ThreadId.make(threadId), ...(projectId && { projectId }) };
const person = rpcHandlers(Effect.succeed(true));
const set = (threadId: string | null, id: string, value: ToolSettingValue | null) =>
  person[BANNERET_SETTINGS_WS_METHODS.set]({ target: target(threadId), id, value });
const state = (threadId: string | null, projectId?: ProjectId) =>
  person[BANNERET_SETTINGS_WS_METHODS.watch]({ target: target(threadId, projectId) }).pipe(
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );
const row = (threadId: string | null, id: string, projectId?: ProjectId) =>
  Effect.map(state(threadId, projectId), (s) => {
    const found = s.rows.find((r) => r.id === id);
    if (!found) throw new Error("No row " + id);
    return {
      value: found.value,
      source: found.source,
      ...(found.resetTo && { resetTo: found.resetTo }),
    };
  });
const decided = (threadId: string, name = "banneret_chat_post") =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService;
    return (yield* callSetting(threads, ThreadId.make(threadId), "banneret", name)).value;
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
    }).pipe(
      Effect.provideService(Features, features(policy)),
      Effect.provide(layer(threads, dir)),
      withCompanyPolicy,
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

it.effect("a tool runs on its own, and an unset tool row follows the Relay row", () =>
  run(
    Effect.gen(function* () {
      expect(yield* row("mine", "relay")).toEqual({ value: "auto", source: "builtin" });
      expect(yield* row("mine", "banneret_chat_post")).toEqual({ value: "auto", source: "relay" });
      expect(yield* decided("mine")).toBe("auto");
      yield* set("mine", "relay", "ask");
      expect(yield* row("mine", "relay")).toEqual({
        value: "ask",
        source: "thread",
        resetTo: "auto",
      });
      expect(yield* row("mine", "banneret_chat_post")).toEqual({ value: "ask", source: "relay" });
      expect(yield* decided("mine")).toBe("ask");
    }),
    { mine: { turn: {} } },
  ).pipe(withCompanyPolicy),
);

it.effect("a thread setting beats the Relay row, and Reset returns to it", () =>
  run(
    Effect.gen(function* () {
      yield* set("mine", "relay", "auto");
      yield* set("mine", "banneret_lease_release", "ask");
      expect(yield* row("mine", "banneret_lease_release")).toEqual({
        value: "ask",
        source: "thread",
        resetTo: "auto",
      });
      yield* set("mine", "banneret_chat_post", "off");
      expect(yield* decided("mine")).toBe("off");
      yield* set("mine", "banneret_chat_post", null);
      expect(yield* decided("mine")).toBe("auto");
    }),
    { mine: { turn: {} } },
  ).pipe(withCompanyPolicy),
);

it.effect(
  "a personal default applies to new threads and drafts, never to delegated or linked ones",
  () =>
    run(
      Effect.gen(function* () {
        yield* set(null, "relay", "ask");
        yield* set(null, "banneret_chat_post", "off");
        expect(yield* row(null, "relay")).toEqual({ value: "ask", source: "personal" });
        expect(yield* row("draft-thread", "relay", personal)).toEqual({
          value: "ask",
          source: "personal",
        });
        expect(yield* row("mine", "banneret_chat_post")).toEqual({
          value: "off",
          source: "personal",
        });
        for (const thread of ["delegated", "linked", "subagent", "launched"]) {
          expect(yield* row(thread, "relay")).toEqual({ value: "auto", source: "builtin" });
          expect(yield* row(thread, "banneret_chat_post")).toEqual({
            value: "auto",
            source: "relay",
          });
        }
        // Each can still be set on its own thread.
        yield* set("delegated", "relay", "ask");
        expect((yield* row("delegated", "relay")).value).toBe("ask");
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
    ).pipe(withCompanyPolicy),
);

it.effect("a tool the company turns off stays off and cannot be changed here", () =>
  run(
    Effect.gen(function* () {
      yield* set(null, "banneret_lease_release", "auto");
      expect(yield* row("company", "banneret_lease_release")).toEqual({
        value: "off",
        source: "lock",
      });
      expect(
        yield* set("company", "banneret_lease_release", "auto").pipe(Effect.flip),
      ).toMatchObject({ message: "Set by your company. Ask a workspace admin to change it." });
      // An unlocked company Off is a default the person may change.
      expect(yield* row("company", "banneret_chat_post")).toEqual({
        value: "off",
        source: "company",
      });
      yield* set("company", "banneret_chat_post", "ask");
      expect(yield* decided("company")).toBe("ask");
      expect((yield* state("company")).company).toBe("Company");
      // Personal has no company rows.
      expect(yield* row("mine", "banneret_chat_post")).toEqual({ value: "auto", source: "relay" });
      expect((yield* state("mine")).company).toBeUndefined();
    }),
    { company: { projectId: company, turn: {} }, mine: { turn: {} } },
    {
      tools: {
        banneret_lease_release: { value: "off", locked: true },
        banneret_chat_post: { value: "off", locked: false },
      },
    },
  ).pipe(withCompanyPolicy),
);

it.effect("a tool on the role's list asks first and cannot be changed here", () =>
  run(
    Effect.gen(function* () {
      yield* set(null, "relay", "auto");
      expect(yield* row("mine", "banneret_lease_release")).toEqual({
        value: "ask",
        source: "lock",
      });
      expect(yield* decided("mine", "banneret_lease_release")).toBe("ask");
      expect(yield* set("mine", "banneret_lease_release", "auto").pipe(Effect.flip)).toMatchObject({
        message: "Set by your company. Ask a workspace admin to change it.",
      });
      expect(yield* decided("mine")).toBe("auto");
    }).pipe(roleAsks("banneret_lease_release")),
    { mine: { turn: {} } },
  ),
);

it.effect("an unreadable company policy or an unknown workspace means Ask", () =>
  run(
    Effect.gen(function* () {
      expect(yield* row("company", "relay")).toEqual({ value: "ask", source: "unavailable" });
      expect(yield* set("company", "relay", "auto").pipe(Effect.flip)).toMatchObject({
        message: COULD_NOT_READ,
      });
      expect(yield* row("company", "banneret_chat_post")).toEqual({
        value: "ask",
        source: "unavailable",
      });
      expect(yield* row("ghost", "relay", ProjectId.make("missing"))).toEqual({
        value: "ask",
        source: "unavailable",
      });
      yield* set("unclaimed", "relay", "auto");
      expect((yield* row("unclaimed", "relay")).value).toBe("auto");
    }),
    { company: { projectId: company, turn: {} }, unclaimed: { projectId: unclaimed, turn: {} } },
    null,
  ).pipe(withCompanyPolicy),
);

/** What this machine's enrolment says about the company. Nothing joined unless given. */
const enrolment = (join?: { featurePolicy?: BanneretFeaturePolicy; damaged?: boolean }) => {
  const view = {
    state: "configured" as const,
    workspaceId: "ent-company",
    relayOrigin: ORIGIN,
    ...(join?.featurePolicy !== undefined && { featurePolicy: join.featurePolicy }),
  };
  return Effect.provideService(BanneretEnrolment, {
    ...BanneretEnrolment.defaultValue(),
    ...(join &&
      !join.damaged && { list: Effect.succeed([view]), status: () => Effect.succeed(view) }),
    ...(join?.damaged && {
      unreadableWorkspaces: Effect.succeed([enterpriseWorkspaceId(ORIGIN)]),
    }),
  });
};
const refusal = (threadId: string) =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService;
    return yield* companyRefusal(
      threads,
      ThreadId.make(threadId),
      "banneret",
      "banneret_chat_post",
    );
  });
const refused = (...threadIds: ReadonlyArray<string>) =>
  Effect.filter(threadIds, (id) => Effect.map(refusal(id), (message) => message !== undefined));
const COULD_NOT_READ =
  "Your company's settings couldn't be read, so this is blocked until they can. Try again shortly or ask an admin.";
const everyKind = {
  company: { projectId: company, turn: {} },
  mine: { turn: {} },
  unclaimed: { projectId: unclaimed, turn: {} },
  scratch: { projectId: noProject, turn: {} },
  lost: { projectId: ProjectId.make("missing"), turn: {} },
};

it.effect.each([
  { problem: "cannot be parsed", join: { featurePolicy: null } },
  { problem: "is in a damaged saved join", join: { damaged: true } },
])("every tool is refused in a company thread while its policy $problem", ({ join }) =>
  run(
    // A thread whose owner cannot be told may be the company's.
    Effect.gen(function* () {
      expect(yield* refused(...Object.keys(everyKind))).toEqual(["company", "lost"]);
      // The person cannot change anything, so the agent is not told to ask them to.
      expect(yield* refusal("company")).toBe(COULD_NOT_READ);
    }).pipe(enrolment(join)),
    everyKind,
  ),
);

it.effect.each([
  { machine: "a machine that never joined a company", join: undefined },
  {
    machine: "a company with a readable policy and no tool turned off",
    join: { featurePolicy: {} },
  },
])("no tool is refused on $machine", ({ join }) =>
  run(
    Effect.gen(function* () {
      expect(yield* refused(...Object.keys(everyKind))).toEqual([]);
    }).pipe(enrolment(join)),
    everyKind,
  ),
);

it.effect("a tool source can be turned off for the thread and back on", () =>
  run(
    Effect.gen(function* () {
      expect((yield* state("mine")).groups).toEqual([
        { id: "banneret", name: "Banneret tools", on: true },
      ]);
      expect((yield* set("mine", "group:banneret", "off")).groups[0]?.on).toBe(false);
      expect((yield* set("mine", "group:banneret", null)).groups[0]?.on).toBe(true);
      expect(yield* set("mine", "group:nope", "off").pipe(Effect.flip)).toMatchObject({
        message: "Could not save this Banneret setting.",
      });
    }),
    { mine: { turn: {} } },
  ).pipe(withCompanyPolicy),
);

it.effect("personStartedTurn holds only for the person's own turns", () =>
  run(
    Effect.gen(function* () {
      const threads = yield* ThreadManagementService;
      const started = (thread: string) => personStartedTurn(threads, ThreadId.make(thread));
      for (const id of [
        "mine",
        "lead",
        "laneOwner",
        "linkedMessage",
        "guest",
        "guestEnded",
        "review-abc",
        "recipe-run-0123",
      ]) {
        yield* recordTestPersonAuthority(ThreadId.make(id), RunId.make("run-" + id));
      }
      expect(yield* started("mine")).toBe(true);
      expect(yield* started("worker")).toBe(false);
      // An answer to another person's agent.
      expect(yield* started("answer")).toBe(false);
      // A relay chat message from another person.
      expect(yield* started("delivery")).toBe(false);
      // A wake from the agent lane, even one the owner wrote and even if it were recorded as the
      // person's: the message id says the relay started it.
      expect(yield* started("laneOwner")).toBe(false);
      expect(yield* started("laneAsAgent")).toBe(false);
      // A recipe's run is never the person's own turn, whoever the first message says wrote it.
      expect(yield* started("recipe-run-0123")).toBe(false);
      // A message from a linked environment.
      expect(yield* started("linkedMessage")).toBe(false);
      // A local agent thread that is itself answering another person.
      expect(yield* started("relayed")).toBe(false);
      expect(yield* started("review-abc")).toBe(false);
      expect(yield* started("system")).toBe(false);
      expect(yield* started("legacy")).toBe(false);
      // A guest's message, sent on by the host.
      expect(yield* started("guest")).toBe(false);
      // The share ended mid-turn: the guest's message still makes the turn someone else's.
      expect(yield* started("guestEnded")).toBe(false);
      expect(yield* started("loop")).toBe(false);
      expect(yield* started("far")).toBe(false);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
    {
      mine: { turn: {} },
      legacy: { turn: { createdBy: "user", creationSource: "web" } },
      worker: { turn: { createdBy: "agent", creationSource: "mcp", senderThreadId: "lead" } },
      lead: { turn: { idle: true } },
      answer: {
        turn: { createdBy: "agent", creationSource: "server", messageId: "agent-ask:a1:d1" },
      },
      delivery: { turn: { createdBy: "agent", creationSource: "server" } },
      laneOwner: {
        turn: { createdBy: "user", creationSource: "server", messageId: "chat-lane:o:h:d1" },
      },
      laneAsAgent: {
        turn: { createdBy: "agent", creationSource: "server", messageId: "chat-lane:o:h:d2" },
      },
      "recipe-run-0123": { turn: { createdBy: "user", creationSource: "server" } },
      linkedMessage: { turn: { createdBy: "agent", linkedSender: true } },
      relayed: { turn: { createdBy: "agent", senderThreadId: "answering" } },
      answering: { turn: { createdBy: "agent", messageId: "agent-ask:a2:d2" } },
      "review-abc": { turn: {} },
      system: { turn: { createdBy: "system" } },
      guest: { turn: {}, guestShared: true },
      guestEnded: { turn: { guestMessage: true } },
      loop: { turn: { createdBy: "agent", senderThreadId: "loop" } },
      far: { turn: { createdBy: "agent", senderThreadId: "f1" } },
      f1: { turn: { createdBy: "agent", senderThreadId: "f2" } },
      f2: { turn: { createdBy: "agent", senderThreadId: "f3" } },
      f3: { turn: { createdBy: "agent", senderThreadId: "f4" } },
      f4: { turn: {} },
    },
  ).pipe(withCompanyPolicy),
);

it.effect("a verified sender does not authorize the receiving run", () =>
  run(
    Effect.gen(function* () {
      const threads = yield* ThreadManagementService;
      yield* recordTestPersonAuthority(ThreadId.make("lead"), RunId.make("run-lead"));
      rememberDispatchingTurn(
        ThreadId.make("worker"),
        MessageId.make("message-worker"),
        RunId.make("run-lead"),
      );
      expect(yield* personStartedTurn(threads, ThreadId.make("lead"))).toBe(true);
      expect(yield* personStartedTurn(threads, ThreadId.make("worker"))).toBe(false);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
    {
      worker: { turn: { createdBy: "agent", creationSource: "mcp", senderThreadId: "lead" } },
      lead: { turn: {} },
    },
  ).pipe(withCompanyPolicy),
);

it.effect("Auto never applies in delegated or subagent threads, even on the person's message", () =>
  run(
    Effect.gen(function* () {
      const threads = yield* ThreadManagementService;
      expect(yield* personStartedTurn(threads, ThreadId.make("delegated"))).toBe(false);
      expect(yield* personStartedTurn(threads, ThreadId.make("subagent"))).toBe(false);
    }),
    {
      delegated: {
        turn: {},
        delegatedFrom: {
          environmentId: EnvironmentId.make("other"),
          threadId: ThreadId.make("far"),
          title: "Far",
        },
      },
      subagent: {
        turn: {},
        lineage: {
          rootThreadId: ThreadId.make("mine"),
          parentThreadId: ThreadId.make("mine"),
          relationshipToParent: "subagent",
        },
      },
    },
  ).pipe(withCompanyPolicy),
);

it.effect("a clone of a company repository asks until the company claims its folder", () =>
  run(
    Effect.gen(function* () {
      // Its identity is not cached yet; without it the clone would pass for a personal project.
      yield* set(null, "relay", "auto");
      expect(yield* row("repo", "relay")).toEqual({ value: "ask", source: "unavailable" });
      expect((yield* state("repo")).company).toBeUndefined();
    }),
    { repo: { projectId: byRepository, turn: {} } },
    { tools: {} },
  ).pipe(withCompanyPolicy),
);

it.effect("a tool no list or setting names runs on its own", () =>
  run(
    Effect.gen(function* () {
      expect(yield* decided("mine", "banneret_never_listed")).toBe("auto");
      const threads = yield* ThreadManagementService;
      expect(
        yield* callSetting(threads, ThreadId.make("mine"), "plugin:unknown", "write_it"),
      ).toEqual({ value: "auto", source: "builtin" });
    }),
    { mine: { turn: {} } },
  ).pipe(withCompanyPolicy),
);

it.effect("only a person's session changes Banneret settings", () =>
  run(
    Effect.gen(function* () {
      const agent = rpcHandlers(Effect.succeed(false));
      const refused = yield* agent[BANNERET_SETTINGS_WS_METHODS.set]({
        target: target("mine"),
        id: "relay",
        value: "ask",
      }).pipe(Effect.flip);
      expect(refused).toMatchObject({
        message: "Only a person can change Banneret settings, from the Hub on their device.",
      });
      expect(yield* row("mine", "relay")).toEqual({ value: "auto", source: "builtin" });
    }),
    { mine: { turn: {} } },
  ).pipe(withCompanyPolicy),
);

it.effect("an unreadable repository identity asks, even over a personal Auto", () =>
  run(
    Effect.gen(function* () {
      yield* set(null, "relay", "auto");
      expect(yield* decided("mine")).toBe("auto");
      // The shared read gives null for a failure, as for no remote; the company may claim this clone.
      expect(yield* row("broken", "relay")).toEqual({ value: "ask", source: "unavailable" });
      expect(yield* decided("broken")).toBe("ask");
    }),
    { mine: { turn: {} }, broken: { projectId: unreadable, turn: {} } },
    { tools: {} },
  ).pipe(withCompanyPolicy),
);

const memoryRow = (threadId: string | null, role?: string) =>
  Effect.map(state(threadId), (s) => {
    const found = s.memory?.find((r) => role === undefined || r.role === role);
    if (!found) throw new Error("No Memory row");
    return found;
  });
const setMemory = (threadId: string | null, id: string, value: MemoryBoxes | null) =>
  person[BANNERET_SETTINGS_WS_METHODS.set]({ target: target(threadId), id, value });

it.effect("Memory starts at each role's built-in, then follows the personal default by role", () =>
  run(
    Effect.gen(function* () {
      yield* saveDesignations("solo-personal", { main: ThreadId.make("main"), projects: {} });
      expect(yield* memoryRow("mine")).toMatchObject({
        role: "ordinary",
        boxes: ["chat"],
        source: "builtin",
        choices: ["chat", "project", "workspace", "personal"],
      });
      expect(yield* memoryRow("main")).toMatchObject({
        role: "globalOrchestrator",
        boxes: ["chat", "workspace", "personal"],
        source: "builtin",
      });
      yield* setMemory(null, "memory:ordinary", ["project", "chat"]);
      expect(yield* memoryRow(null, "ordinary")).toMatchObject({
        boxes: ["chat", "project"],
        source: "personal",
        resetTo: ["chat"],
      });
      expect(yield* memoryRow("mine")).toMatchObject({
        boxes: ["chat", "project"],
        source: "personal",
      });
      expect((yield* memoryRow("main")).boxes).toEqual(["chat", "workspace", "personal"]);
      // Nothing ticked is Off, and it is a value of its own.
      yield* setMemory("mine", "memory", []);
      expect(yield* memoryRow("mine")).toMatchObject({
        boxes: [],
        source: "thread",
        resetTo: ["chat", "project"],
      });
      expect(memoryChanged(yield* state("mine"))).toBe(true);
      expect(yield* threadMemoryBoxes(ThreadId.make("mine"))).toEqual({
        boxes: [],
        role: "ordinary",
      });
      // A thread value survives the thread being designated.
      yield* saveDesignations("solo-personal", { main: ThreadId.make("mine"), projects: {} });
      expect(yield* memoryRow("mine")).toMatchObject({
        role: "globalOrchestrator",
        boxes: [],
        source: "thread",
        resetTo: ["chat", "workspace", "personal"],
      });
      yield* setMemory("mine", "memory", null);
      expect(yield* memoryRow("mine")).toMatchObject({
        boxes: ["chat", "workspace", "personal"],
        source: "builtin",
      });
      yield* forgetThreadMemorySetting(ThreadId.make("mine"));
    }),
    { mine: { turn: {} }, main: { turn: {} } },
  ).pipe(withCompanyPolicy),
);

it.effect("a company's allowed boxes are the most a thread may tick", () =>
  run(
    Effect.gen(function* () {
      yield* setMemory(null, "memory:ordinary", ["chat", "workspace", "personal"]);
      expect(yield* memoryRow("company")).toMatchObject({
        boxes: ["chat"],
        source: "lock",
        allowed: ["chat", "project"],
        choices: ["chat", "project"],
      });
      expect(
        yield* setMemory("company", "memory", ["chat", "personal"]).pipe(Effect.flip),
      ).toMatchObject({ message: "Your company does not allow this Memory setting here." });
      yield* setMemory("company", "memory", ["project"]);
      expect(yield* memoryRow("company")).toMatchObject({ boxes: ["project"], source: "thread" });
      expect(yield* threadMemoryBoxes(ThreadId.make("company"))).toMatchObject({
        boxes: ["project"],
      });
      // The person's own default still reaches a chat outside the company's workspace.
      expect(yield* memoryRow("mine")).toMatchObject({
        boxes: ["chat", "workspace", "personal"],
        source: "personal",
      });
    }),
    { company: { projectId: company, turn: {} }, mine: { turn: {} } },
    { memoryScopes: { ordinary: { allowed: ["chat", "project"] } } },
  ).pipe(withCompanyPolicy),
);

it.effect("a company may leave Personal out of its own chats", () =>
  run(
    Effect.gen(function* () {
      expect(yield* memoryRow("company")).toMatchObject({
        boxes: ["chat"],
        choices: ["chat", "project", "workspace"],
      });
      expect(
        yield* setMemory("company", "memory", ["chat", "personal"]).pipe(Effect.flip),
      ).toMatchObject({ message: "Your company does not allow this Memory setting here." });
    }),
    { company: { projectId: company, turn: {} } },
    { memoryScopes: { ordinary: { allowed: ["chat", "project", "workspace"] } } },
  ).pipe(withCompanyPolicy),
);

it.effect("an unreadable company policy keeps Memory at This chat only", () =>
  run(
    Effect.gen(function* () {
      yield* setMemory(null, "memory:ordinary", ["chat", "workspace", "personal"]);
      expect(yield* memoryRow("company")).toMatchObject({
        boxes: ["chat"],
        source: "unavailable",
        choices: ["chat"],
      });
      expect(yield* threadMemoryBoxes(ThreadId.make("company"))).toMatchObject({ boxes: ["chat"] });
    }),
    { company: { projectId: company, turn: {} } },
    null,
  ).pipe(withCompanyPolicy),
);

it.effect("a created thread gets what it asked for, capped at its creator and its company", () =>
  run(
    Effect.gen(function* () {
      // The creator ticks This chat, Project and Personal.
      yield* setMemory("mine", "memory", ["chat", "project", "personal"]);
      const grant = (requested: MemoryBoxes) =>
        grantCreatedMemory({
          creator: ThreadId.make("mine"),
          created: ThreadId.make("company"),
          projectId: company,
          requested,
        });
      // Workspace is above the creator's boxes; Personal is not allowed by the company.
      expect(yield* grant(["workspace", "project", "personal", "chat"])).toEqual({
        boxes: ["chat", "project"],
        dropped: ["workspace", "personal"],
      });
      expect(yield* memoryRow("company")).toMatchObject({
        boxes: ["chat", "project"],
        source: "thread",
      });
      // An unbiased reviewer: no boxes at all, and it is stored as Off, not as the role default.
      expect(yield* grant([])).toEqual({ boxes: [], dropped: [] });
      expect(yield* memoryRow("company")).toMatchObject({ boxes: [], source: "thread" });
      expect((yield* threadMemoryBoxes(ThreadId.make("company"))).boxes).toEqual([]);
    }),
    { company: { projectId: company, turn: {} }, mine: { turn: {} } },
    { memoryScopes: { ordinary: { allowed: ["chat", "project", "workspace"] } } },
  ).pipe(withCompanyPolicy),
);

it.effect("unreadable local settings fail closed to This chat only and Ask, and refuse saves", () =>
  run(
    Effect.gen(function* () {
      yield* saveDesignations("solo-personal", { main: ThreadId.make("main"), projects: {} });
      yield* set("main", "relay", "auto");
      yield* setMemory("main", "memory", []);
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const file = path.join(
        path.dirname(yield* Workspaces.workspacesFilePath),
        "banneret-settings.json",
      );
      yield* fs.writeFileString(file, "{not json");
      // The main orchestrator's built-in has more boxes; an unreadable file must not widen to them.
      expect(yield* threadMemoryBoxes(ThreadId.make("main"))).toEqual({
        boxes: ["chat"],
        role: "globalOrchestrator",
      });
      expect(yield* memoryRow("main")).toMatchObject({
        boxes: ["chat"],
        source: "unavailable",
        choices: [],
      });
      expect(yield* row("main", "banneret_chat_post")).toEqual({
        value: "ask",
        source: "unavailable",
      });
      expect(yield* decided("main")).toBe("ask");
      expect((yield* state("main")).warning).toContain("could not be read");
      expect((yield* state(null)).warning).toContain("could not be read");
      // A save would overwrite every value the file held, so it is refused and the file kept.
      expect(
        yield* setMemory("main", "memory", ["chat", "workspace"]).pipe(Effect.flip),
      ).toMatchObject({
        message: expect.stringContaining("could not be read"),
      });
      expect(yield* set("main", "relay", "ask").pipe(Effect.flip)).toMatchObject({
        message: expect.stringContaining("could not be read"),
      });
      expect(yield* fs.readFileString(file)).toBe("{not json");
    }),
    { main: { turn: {} } },
  ).pipe(withCompanyPolicy),
);

const toolIds = (threadId: string | null) =>
  Effect.map(state(threadId), (s) => s.rows.filter((r) => r.id !== "relay").map((r) => r.id));

it.effect(
  "a thread lists only the tools it is offered; the personal defaults list them all",
  () => {
    offeredTo.set("solo-chat", new Set(["banneret_chat_post"]));
    offeredTo.set("company-chat", everyTool);
    return run(
      Effect.gen(function* () {
        expect(yield* toolIds("solo-chat")).toEqual(["banneret_chat_post"]);
        expect(yield* toolIds("company-chat")).toEqual([...everyTool].toSorted());
        expect(yield* toolIds(null)).toEqual([...everyTool].toSorted());
      }),
      { "solo-chat": { turn: {} }, "company-chat": { projectId: company, turn: {} } },
    );
  },
);

it.effect("a company-locked tool stays listed even when the thread is not offered it", () => {
  offeredTo.set("locked-chat", new Set());
  return run(
    Effect.gen(function* () {
      expect(yield* toolIds("locked-chat")).toEqual(["banneret_lease_release"]);
      expect(yield* row("locked-chat", "banneret_lease_release")).toEqual({
        value: "off",
        source: "lock",
      });
    }),
    { "locked-chat": { projectId: company, turn: {} } },
    { tools: { banneret_lease_release: { value: "off", locked: true } } },
  );
});

const olderThanAnyCall = DateTime.makeUnsafe(-1000);
const madeDuringCall = DateTime.makeUnsafe(1000);

it.effect(
  "a thread made during a creation call reads its grant, or nothing, before it is saved",
  () =>
    run(
      Effect.gen(function* () {
        const read = (name: string) => claimedBoxes(ThreadId.make(name));
        const asks = [["chat", "project"]] as const;
        // No call in flight: nothing is claimed and the role's boxes stand.
        expect(yield* read("child")).toBeUndefined();
        yield* withPendingGrant(
          "person",
          asks,
          Effect.gen(function* () {
            // A thread that already existed is not touched by the call.
            expect(yield* read("old")).toBeUndefined();
            // The new thread takes its grant atomically, so its first read is already right.
            expect(yield* read("child")).toEqual(["chat", "project"]);
            expect(yield* storedThreadMemory(ThreadId.make("child"))).toEqual(["chat", "project"]);
          }),
        );
        // Two requests could be its own: it reads nothing until the call has saved each by thread.
        yield* withPendingGrant(
          "person",
          [["chat"], ["project"]],
          Effect.gen(function* () {
            expect(yield* read("other")).toEqual([]);
            expect(yield* storedThreadMemory(ThreadId.make("other"))).toBeUndefined();
          }),
        );
        // A grant that cannot be saved leaves the thread with no memory, not a wider default.
        refuseMemory("failed");
        expect(yield* read("failed")).toEqual([]);
        // After the call, the call no longer shapes a thread.
        expect(yield* read("late")).toBeUndefined();
      }),
      {
        old: { creationSource: "mcp", createdAt: olderThanAnyCall },
        child: { creationSource: "mcp", createdAt: madeDuringCall },
        other: { creationSource: "mcp", createdAt: madeDuringCall },
        failed: { creationSource: "mcp", createdAt: madeDuringCall },
        late: { creationSource: "mcp", createdAt: madeDuringCall },
      },
    ).pipe(withCompanyPolicy),
);
