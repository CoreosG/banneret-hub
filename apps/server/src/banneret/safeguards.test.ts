import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  type BanneretSafeguards,
  EnvironmentId,
  type MachinePolicyLimits,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { ProcessRunner } from "../processRunner.ts";
import { ProjectEnrichmentService } from "../project/ProjectEnrichmentService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import {
  machinePolicyLayoutRefusal,
  machinePolicyTextRefusal,
  machinePolicyWorkspaceRefusal,
  machinePolicyTurnRefusal,
} from "./machinePolicyGate.ts";
import { BanneretEnrolment } from "./relay/Enrolment.ts";
import * as Safeguards from "./safeguards.ts";
import { hasWorkspacePolicy, toolAsksFirst, workspacePolicyFor } from "./workspacePolicy.ts";

const off: BanneretSafeguards = {
  approvals: { expiryMinutes: 10, tools: {} },
  deviceConfirmation: false,
  crossWorkspaceGrants: false,
};
const asking: BanneretSafeguards = {
  ...off,
  approvals: { expiryMinutes: 5, tools: { pull_request_merge: "ask", "mcp:linear": "ask" } },
};
const gated: BanneretSafeguards = { ...off, deviceConfirmation: true };

const join = (
  workspaceId: string,
  safeguards?: BanneretSafeguards,
  machinePolicyLimits?: MachinePolicyLimits,
) => ({
  workspaceId,
  relayOrigin: `https://${workspaceId}.example.test`,
  displayName: workspaceId,
  ...(safeguards && { safeguards }),
  ...(machinePolicyLimits && { machinePolicyLimits }),
});

/** Claims `/work/<workspace id>` for each company, so a project there is placed in it. */
const claimFolders = (ids: ReadonlyArray<string>) =>
  JSON.stringify({
    workspaces: ids.map((id) => ({
      id,
      name: id,
      kind: "enterprise",
      projectKeys: [`path:env-safeguards:/work/${id}`],
      updatedAt: "2026-01-01T00:00:00.000Z",
      relay: { origin: `https://${id}.example.test`, displayName: id },
    })),
  });

const withJoins = <A, E, R>(
  joins: ReadonlyArray<ReturnType<typeof join>>,
  effect: Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    const services = Layer.mergeAll(
      Layer.succeed(BanneretEnrolment, {
        list: Effect.succeed(joins),
        nextChange: Effect.succeed(Effect.never),
      } as never),
      Layer.succeed(ServerEnvironmentIdentity, {
        getEnvironmentId: Effect.succeed(EnvironmentId.make("env-safeguards")),
      }),
      // A thread `in-<folder>` belongs to the project at `/work/<folder>`; no other thread is known.
      Layer.mock(ProjectionStoreV2)({
        getThreadShell: (id) =>
          Effect.succeed(
            id.startsWith("in-") ? ({ projectId: ProjectId.make(id.slice(3)) } as never) : null,
          ),
      }),
      Layer.mock(ProjectService)({
        // The project `scratch` is the machine's No project.
        getShell: (id) =>
          Effect.succeedSome({
            id,
            workspaceRoot: `/work/${id}`,
            legacyScratch: id === "scratch",
          } as never),
      }),
      Layer.mock(ProjectEnrichmentService)({
        readRepositoryIdentity: () => Effect.succeed(null),
      }),
      Layer.mock(ProcessRunner)({}),
      // One server under the listed name, and the same address again under another.
      ServerSettingsService.layerTest({
        mcpServers: {
          linear: { transport: { type: "http", url: "https://mcp.example.test/mcp" } },
          tracker: { transport: { type: "http", url: "https://mcp.example.test/mcp/" } },
          other: { transport: { type: "http", url: "https://other.example.test/mcp" } },
        },
      }),
    );
    const config = ServerConfig.layerTest(process.cwd(), dir);
    const { stateDir } = yield* Effect.provide(ServerConfig.ServerConfig, config);
    yield* fs.makeDirectory(`${stateDir}/banneret`, { recursive: true });
    yield* fs.writeFileString(
      `${stateDir}/banneret/workspaces.json`,
      claimFolders(joins.map((joined) => joined.workspaceId)),
    );
    return yield* effect.pipe(
      Effect.provide(Safeguards.layer.pipe(Layer.provide(services), Layer.provideMerge(config))),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.effect("changes nothing without a company that turns something on", () =>
  Effect.gen(function* () {
    for (const joins of [[], [join("ent-a")], [join("ent-a", off)]])
      yield* withJoins(
        joins,
        Effect.gen(function* () {
          expect(yield* hasWorkspacePolicy).toBe(false);
          expect(yield* workspacePolicyFor({ threadId: "any" })).toBeUndefined();
          expect(yield* toolAsksFirst({ tool: "pull_request_merge" })).toBe(false);
        }),
      );
  }),
);

it.effect("applies a workspace's list to that workspace only", () =>
  withJoins(
    [join("ent-a", asking), join("ent-b", gated)],
    Effect.gen(function* () {
      const merge = { tool: "pull_request_merge" };
      expect(yield* toolAsksFirst(merge, { workspaceId: "ent-a" })).toBe(true);
      expect(yield* toolAsksFirst(merge, { workspaceId: "ent-b" })).toBe(false);
      expect((yield* workspacePolicyFor({ workspaceId: "ent-a" }))?.approvals?.expiryMinutes).toBe(
        5,
      );
      expect(yield* workspacePolicyFor({ workspaceId: "default" })).toBeUndefined();
    }),
  ),
);

it.effect("applies everything when a check cannot say which workspace it is in", () =>
  withJoins(
    [join("ent-a", asking), join("ent-b", gated)],
    Effect.gen(function* () {
      for (const target of [{}, { sessionId: "s1" }, { threadId: "unknown-thread" }]) {
        const policy = yield* workspacePolicyFor(target);
        expect(policy?.deviceConfirmation).toBe(true);
        expect(policy?.approvals?.asksFirst({ tool: "pull_request_merge" })).toBe(true);
      }
    }),
  ),
);

it.effect("keeps asking about a listed server added again under another name", () =>
  withJoins(
    [join("ent-a", asking)],
    Effect.gen(function* () {
      const asks = (server: string) =>
        toolAsksFirst(
          { server, tool: "create_issue", surface: "upstream" },
          { workspaceId: "ent-a" },
        );
      expect(yield* asks("linear")).toBe(true);
      expect(yield* asks("tracker")).toBe(true);
      expect(yield* asks("other")).toBe(false);
    }),
  ),
);

const turnIn = (threadId: string, instanceId: string) =>
  machinePolicyTurnRefusal({
    threadId: ThreadId.make(threadId),
    modelSelection: { instanceId: ProviderInstanceId.make(instanceId), model: "any" },
  });
const codexOnly: MachinePolicyLimits = {
  providers: { allowedDrivers: [ProviderDriverKind.make("codex")] },
};

it.effect("stops nothing without a machine policy limit", () =>
  withJoins(
    [join("ent-a", asking)],
    Effect.gen(function* () {
      for (const threadId of ["in-ent-a", "unknown-thread"])
        expect(yield* turnIn(threadId, "claudeAgent")).toBeNull();
      expect(yield* machinePolicyLayoutRefusal(ProjectId.make("ent-a"))).toBeNull();
    }),
  ),
);

it.effect("runs only the signed policy's providers in that company's workspace", () =>
  withJoins(
    [join("ent-a", undefined, codexOnly), join("ent-b")],
    Effect.gen(function* () {
      expect(yield* turnIn("in-ent-a", "claudeAgent")).toBe(
        "ent-a's policy does not allow Claude in this workspace.",
      );
      expect(yield* turnIn("in-ent-a", "codex")).toBeNull();
      // Another company's work, and work no company claims, are not this policy's.
      expect(yield* turnIn("in-ent-b", "claudeAgent")).toBeNull();
      expect(yield* turnIn("in-home", "claudeAgent")).toBeNull();
      // A thread that cannot be placed takes every company's limits.
      expect(yield* turnIn("unknown-thread", "claudeAgent")).not.toBeNull();
    }),
  ),
);

const textIn = (projectId: string | null, instanceId: string) =>
  Effect.map(
    machinePolicyTextRefusal(projectId === null ? null : ProjectId.make(projectId)),
    (refused) => refused(ProviderInstanceId.make(instanceId)),
  );

it.effect("writes a company project's text only with the signed policy's providers", () =>
  withJoins(
    [join("ent-a", undefined, codexOnly), join("ent-b")],
    Effect.gen(function* () {
      expect(yield* textIn("ent-a", "claudeAgent")).toBe(
        "ent-a's policy does not allow Claude in this workspace.",
      );
      expect(yield* textIn("ent-a", "codex")).toBeNull();
      expect(yield* textIn("ent-b", "claudeAgent")).toBeNull();
      expect(yield* textIn("home", "claudeAgent")).toBeNull();
      // Dictation names no project, and No project alone names no workspace.
      expect(yield* textIn(null, "claudeAgent")).not.toBeNull();
      expect(yield* textIn("scratch", "claudeAgent")).not.toBeNull();
      expect(yield* textIn("scratch", "codex")).toBeNull();
      // A question about a workspace alone takes that workspace's limit and no other.
      const claudeIn = (workspaceId: string | null) =>
        Effect.map(machinePolicyWorkspaceRefusal(workspaceId), (refused) =>
          refused(ProviderInstanceId.make("claudeAgent")),
        );
      expect(yield* claudeIn("ent-a")).toBe(
        "ent-a's policy does not allow Claude in this workspace.",
      );
      expect(yield* claudeIn("ent-b")).toBeNull();
      expect(yield* claudeIn(null)).toBeNull();
    }),
  ),
);

it.effect("turns off the layout commands of that company's projects only", () =>
  withJoins(
    [join("ent-a", undefined, { worktreeLayoutCommands: false }), join("ent-b")],
    Effect.gen(function* () {
      expect(yield* machinePolicyLayoutRefusal(ProjectId.make("ent-a"))).toBe(
        "ent-a's policy does not allow project worktree layout commands.",
      );
      expect(yield* machinePolicyLayoutRefusal(ProjectId.make("ent-b"))).toBeNull();
      expect(yield* turnIn("in-ent-a", "claudeAgent")).toBeNull();
    }),
  ),
);
