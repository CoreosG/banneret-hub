import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { type BanneretSafeguards, EnvironmentId } from "@t3tools/contracts";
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

const join = (workspaceId: string, safeguards?: BanneretSafeguards) => ({
  workspaceId,
  relayOrigin: `https://${workspaceId}.example.test`,
  ...(safeguards && { safeguards }),
});

const withJoins = <A, E, R>(
  joins: ReadonlyArray<ReturnType<typeof join>>,
  effect: Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const dir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    const services = Layer.mergeAll(
      Layer.succeed(BanneretEnrolment, {
        list: Effect.succeed(joins),
        nextChange: Effect.succeed(Effect.never),
      } as never),
      Layer.succeed(ServerEnvironmentIdentity, {
        getEnvironmentId: Effect.succeed(EnvironmentId.make("env-safeguards")),
      }),
      Layer.mock(ProjectionStoreV2)({ getThreadShell: () => Effect.succeed(null) }),
      Layer.mock(ProjectService)({}),
      Layer.mock(ProjectEnrichmentService)({}),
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
    return yield* effect.pipe(
      Effect.provide(
        Safeguards.layer.pipe(
          Layer.provide(services),
          Layer.provideMerge(ServerConfig.layerTest(process.cwd(), dir)),
        ),
      ),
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
