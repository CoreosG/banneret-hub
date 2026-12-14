import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ProviderDriverKind,
  ThreadId,
  type ServerProvider,
  type OrchestrationProjectShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as Secrets from "../../auth/ServerSecretStore.ts";
import { ServerConfig } from "../../config.ts";
import { ServerEnvironmentIdentity } from "../../environment/ServerEnvironment.ts";
import { enterpriseWorkspaceId, relayHash } from "../relay/Enrolment.ts";
import { projectPathKey } from "../relay/Facts.ts";
import { put } from "../Workspaces.ts";
import { recordScratchOwner } from "../ScratchOwnership.ts";
import { provider } from "../usageGuard/fixtures.testkit.ts";
import { WorkspaceAccounts, type Request } from "./Gate.ts";
import { previewClaudeSelection } from "./preview.ts";
import { remedies } from "./selection.ts";
import { make } from "./WorkspaceAccounts.ts";

const origin = (key: string) => "https://" + key + ".example.invalid";
const workspace = (key: string) => enterpriseWorkspaceId(origin(key));
const fixture = (base: string, world: { providers: ServerProvider[] }, machine = "desk") =>
  Layer.effect(
    WorkspaceAccounts,
    make({
      projects: {
        getShell: (id) =>
          Effect.succeedSome({
            id,
            workspaceRoot: base + "/" + id,
            legacyScratch: id === "scratch",
          } as OrchestrationProjectShell),
      },
      enrichment: {
        peek: () =>
          Effect.succeed({
            repositoryIdentityResolved: true,
            repositoryIdentity: null,
            faviconPath: null,
          }),
      },
      registry: {
        getProviders: Effect.sync(() => world.providers),
        streamChanges: Stream.empty,
      },
      settings: {
        getSettings: Effect.succeed({
          ...DEFAULT_SERVER_SETTINGS,
          providerInstances: {
            [ProviderInstanceId.make("one")]: {
              driver: ProviderDriverKind.make("claudeAgent"),
              enabled: true,
            },
            [ProviderInstanceId.make("two")]: {
              driver: ProviderDriverKind.make("claudeAgent"),
              enabled: true,
            },
          },
        }),
      },
    }),
  ).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        Secrets.layer,
        Layer.succeed(ServerEnvironmentIdentity, {
          getEnvironmentId: Effect.succeed(EnvironmentId.make(machine)),
        }),
      ),
    ),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), base)),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

const setup = Effect.fn("Test.memberships")(function* (base: string) {
  const fs = yield* FileSystem.FileSystem,
    path = yield* Path.Path;
  const dir = path.join((yield* ServerConfig).stateDir, "banneret", "relays");
  yield* fs.makeDirectory(dir, { recursive: true });
  const keys = ["a", "b"];
  const workspaces = keys.map((key) => ({
    id: workspace(key),
    kind: "enterprise" as const,
    name: key,
    relay: { origin: origin(key), displayName: key },
    projectKeys: [projectPathKey("desk", base + "/" + key)],
    updatedAt: "2026-01-01T00:00:00Z",
  }));
  yield* put({ workspaces });
  for (const key of keys) {
    yield* fs.writeFileString(
      path.join(dir, relayHash(origin(key)) + ".json"),
      JSON.stringify({
        state: "configured",
        relayOrigin: origin(key),
        displayName: key,
        machineId: key + "-1",
        label: "fixture",
        kind: "desktop",
        me: {
          id: "member-" + key,
          login: "member",
          role: { id: "staff", name: "Staff" },
          admission: "member",
          permissions: [],
        },
      }),
    );
    yield* recordScratchOwner(ThreadId.make("scratch-" + key), workspace(key));
  }
});
const choose = Effect.fn("Test.select")(function* (key: string, id: string, share = false) {
  const gate = (yield* WorkspaceAccounts)!;
  const workspaceId = workspace(key);
  const view = yield* gate.manage({ workspaceId });
  const selected = view.choices.find((x) => x.instanceId === id)!;
  return yield* gate.manage({
    workspaceId,
    change: { kind: "choose", instanceId: id, confirmation: selected.confirmation!, share },
  });
});

it.live(
  "checks project and No project against the executing machine, pins history, and fails closed after a restart",
  () =>
    Effect.gen(function* () {
      const base = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
        prefix: "workspace-account-",
      });
      const now = yield* DateTime.now;
      const claude = (id: string, login = id, extra: Partial<ServerProvider> = {}) =>
        provider(id, "claudeAgent", undefined, {
          status: "ready",
          checkedAt: DateTime.formatIso(now),
          auth: { status: "authenticated", type: "max", email: login + "@example.invalid" },
          continuation: { groupKey: "claude:home:" + id },
          models: [
            {
              slug: "sonnet",
              name: "Sonnet",
              isDefault: true,
              isCustom: false,
              capabilities: null,
            },
          ],
          ...extra,
        });
      const a = claude("one"),
        b = claude("two");
      const world = { providers: [a, b, provider("codex", "codex", undefined)] };
      const profile = fixture(base, world);
      const A = {
        projectId: "a",
        instanceId: "one",
        model: "sonnet",
        threadId: ThreadId.make("project-a"),
      };
      const B = {
        projectId: "b",
        instanceId: "two",
        model: "sonnet",
        threadId: ThreadId.make("project-b"),
      };
      const request = (key: string, id: string) => ({
        projectId: "scratch",
        instanceId: id,
        threadId: ThreadId.make("scratch-" + key),
        model: "sonnet",
      });
      const received: string[] = [];
      yield* Effect.gen(function* () {
        yield* setup(base);
        const gate = (yield* WorkspaceAccounts)!;
        const start = Effect.fn("RecordingAdapter.start")(function* (input: Request) {
          const result = yield* gate.resolve({ ...input, remember: true });
          if ("hold" in result) return result.hold;
          received.push(
            world.providers.find((p) => p.instanceId === result.id)!.continuation!.groupKey,
          );
          return result.workspace;
        });
        expect(yield* start(A)).toEqual("account_required");
        yield* choose("a", "one");
        expect(yield* Effect.isFailure(choose("b", "one"))).toBe(true);
        yield* choose("b", "two");
        expect(
          yield* Effect.all(
            [start(A), start(B), start(request("a", "one")), start(request("b", "two"))],
            { concurrency: "unbounded" },
          ),
        ).toEqual([workspace("a"), workspace("b"), workspace("a"), workspace("b")]);
        expect(yield* start({ ...A, instanceId: "two" })).toEqual("selection_conflict");
        expect(yield* start({ ...A, projectId: "b", instanceId: "two" })).toEqual(
          "selection_conflict",
        );
        expect(
          yield* start({ ...A, sourceThreadId: B.threadId, threadId: ThreadId.make("fork") }),
        ).toEqual("selection_conflict");
        expect(
          yield* gate.resolve({ ...A, transferred: true, requiredWorkspace: workspace("b") }),
        ).toEqual({ hold: "workspace_unknown" });
        expect(
          yield* gate.resolve({
            ...A,
            transferred: true,
            requiredWorkspace: workspace("a"),
            implicit: true,
            instanceId: "remote",
          }),
        ).toEqual({ id: "one", workspace: workspace("a") });
        expect(yield* gate.resolve({ ...A, instanceId: "codex" })).toEqual({ id: "codex" });
        expect(yield* gate.eligible(workspace("a"), origin("a"))).toBe("one");
        expect(yield* gate.eligible(workspace("b"), origin("a"))).toBeUndefined();
        expect(yield* gate.eligible(null)).toBeUndefined();
        const release = yield* gate.observeStops((_p, _id, _m, w) =>
          Effect.succeed(w === workspace("a") ? "paused" : undefined),
        );
        expect(yield* start(A)).toBe("usage_held");
        release();
        world.providers.push(
          claude("alias", "one", {
            usageLimits: {
              checkedAt: DateTime.formatIso(now),
              windows: [{ id: "session", kind: "session", label: "Session", usedPercent: 100 }],
            },
          }),
        );
        expect(yield* start(A)).toBe("usage_held");
        expect(yield* gate.resolve(B)).toEqual({ id: "two", workspace: workspace("b") });
        world.providers.pop();
        const old = (yield* gate.manage({ workspaceId: workspace("a") })).choices.find(
          (c) => c.instanceId === "one",
        )!;
        world.providers[0] = claude("one", "changed");
        expect(
          yield* Effect.isFailure(
            gate.manage({
              workspaceId: workspace("a"),
              change: {
                kind: "choose",
                instanceId: "one",
                share: true,
                confirmation: old.confirmation!,
              },
            }),
          ),
        ).toBe(true);
        expect(yield* start(A)).toBe("account_changed");
        world.providers[0] = claude("one", "one", { auth: { status: "unauthenticated" } });
        expect(yield* start(A)).toBe("account_unavailable");
        world.providers.shift();
        expect(yield* start(A)).toBe("account_unavailable");
        world.providers.unshift(
          claude("one", "one", { continuation: { groupKey: "claude:home:replacement" } }),
        );
        expect(yield* start(A)).toBe("account_changed");
        world.providers[0] = claude("one", "one", { enabled: false });
        expect(yield* start(A)).toBe("account_unavailable");
        world.providers[0] = claude("one", "one", { checkedAt: "2026-01-01T00:00:00Z" });
        expect(yield* start(A)).toBe("account_unavailable");
        world.providers[0] = a;
        expect(yield* start(A)).toBe(workspace("a"));
        expect(received.toSorted()).toEqual([
          "claude:home:one",
          "claude:home:one",
          "claude:home:one",
          "claude:home:two",
          "claude:home:two",
        ]);
      }).pipe(Effect.provide(profile));
      yield* Effect.gen(function* () {
        const gate = (yield* WorkspaceAccounts)!;
        expect(yield* gate.eligible(workspace("a"), origin("a"))).toBeUndefined();
        expect(
          yield* gate.resolve({
            ...request("a", "one"),
            transferred: true,
            requiredWorkspace: workspace("a"),
          }),
        ).toEqual({ hold: "account_required", workspace: workspace("a") });
      }).pipe(Effect.provide(fixture(base, world, "linked")));
      yield* Effect.gen(function* () {
        const gate = (yield* WorkspaceAccounts)!;
        expect(yield* gate.resolve(A)).toEqual({ id: "one", workspace: workspace("a") });
        yield* choose("a", "two", true);
        expect(yield* gate.resolve({ ...A, instanceId: "two" })).toEqual({
          hold: "selection_conflict",
          workspace: workspace("a"),
        });
        yield* gate.manage({ workspaceId: workspace("a"), change: { kind: "clear" } });
        expect(yield* gate.resolve(A)).toEqual({
          hold: "account_required",
          workspace: workspace("a"),
        });
        yield* choose("a", "one");
        yield* gate.forget(origin("a"));
        expect(yield* gate.eligible(workspace("a"), origin("a"))).toBeUndefined();
        expect(yield* gate.resolve(B)).toEqual({ id: "two", workspace: workspace("b") });
      }).pipe(Effect.provide(profile));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("previews which pick clears a hold and which needs a new thread", () =>
  Effect.gen(function* () {
    const base = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
      prefix: "workspace-preview-",
    });
    const now = yield* DateTime.now;
    const claude = (id: string) =>
      provider(id, "claudeAgent", undefined, {
        status: "ready",
        checkedAt: DateTime.formatIso(now),
        auth: { status: "authenticated", type: "max", email: id + "@example.invalid" },
        continuation: { groupKey: "claude:home:" + id },
        models: [
          { slug: "sonnet", name: "Sonnet", isDefault: true, isCustom: false, capabilities: null },
        ],
      });
    const world = { providers: [claude("one"), claude("two")] };
    yield* Effect.gen(function* () {
      yield* setup(base);
      const gate = (yield* WorkspaceAccounts)!;
      const threadId = ThreadId.make("held");
      const preview = (instanceId: string, previousId?: string) =>
        previewClaudeSelection(gate.resolve, {
          projectId: ProjectId.make("a"),
          threadId,
          instanceId,
          model: "sonnet",
          implicit: false,
          ...(previousId && { previousId }),
        });
      expect(yield* preview("one")).toEqual({
        hold: remedies.account_required,
        code: "account_required",
        workspace: workspace("a"),
      });
      yield* choose("a", "one");
      yield* gate.resolve({ projectId: "a", threadId, instanceId: "one", remember: true });
      expect(yield* preview("two", "one")).toEqual({
        hold: "This workspace uses another Claude instance. Select it, then press Send.",
        code: "selection_conflict",
        workspace: workspace("a"),
        reselect: "one",
      });
      expect(yield* preview("one", "one")).toEqual({ instanceId: "one" });
      world.providers.shift();
      expect(yield* preview("two", "one")).toEqual({
        hold: remedies.account_unavailable,
        code: "account_unavailable",
        workspace: workspace("a"),
      });
      world.providers.unshift(claude("one"));
      // The workspace moves to another login, so neither pick can continue this thread.
      yield* choose("a", "two");
      const newThread = {
        hold: remedies.selection_conflict,
        code: "selection_conflict",
        workspace: workspace("a"),
      };
      expect(yield* preview("one", "one")).toEqual(newThread);
      expect(yield* preview("two", "one")).toEqual(newThread);
    }).pipe(Effect.provide(fixture(base, world)));
  }).pipe(Effect.provide(NodeServices.layer)),
);
