import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import {
  type BanneretFeaturePolicy,
  type BanneretEnrolmentView,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ServerConfig from "../config.ts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as SqlClient from "effect/sql/SqlClient";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { rpcHandlers as leaseHandlers } from "./lease/LeaseService.ts";
import { saveDesignations } from "./OrchestratorState.ts";
import { makePause } from "./Pause.ts";
import { Features, layer, machineFeatureEnabled, type FeatureService } from "./Features.ts";
import {
  BanneretEnrolment,
  enterpriseWorkspaceId,
  type RelayEnrolment,
} from "./relay/Enrolment.ts";
import * as Workspaces from "./Workspaces.ts";

it.effect("restores independent Personal and company choices for the enrolled member", () =>
  Effect.gen(function* () {
    const dir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    const origin = "https://relay.example.test";
    let memberId = "member-1";
    let featurePolicy: BanneretFeaturePolicy | undefined;
    const view = Effect.sync(
      () =>
        ({
          state: "configured",
          workspaceId: "company",
          relayOrigin: origin,
          ...(featurePolicy !== undefined && { featurePolicy }),
          me: {
            id: memberId,
            login: memberId,
            admission: "member",
            permissions: [],
            role: { id: "staff", name: "Staff" },
          },
        }) satisfies BanneretEnrolmentView,
    );
    const configLayer = ServerConfig.layerTest(process.cwd(), dir);
    const services = layer.pipe(
      Layer.provideMerge(
        Layer.succeed(BanneretEnrolment, {
          ...BanneretEnrolment.defaultValue(),
          status: (requested) =>
            requested === origin
              ? view
              : Effect.succeed({
                  state: "configured",
                  workspaceId: "company-b",
                  relayOrigin: requested,
                }),
          list: Effect.map(view, (current) => [current]),
        }),
      ),
      Layer.provideMerge(configLayer),
    );
    yield* Effect.gen(function* () {
      yield* Workspaces.put({
        workspaces: [
          {
            id: "company",
            kind: "enterprise",
            name: "Company",
            projectKeys: [],
            relay: { origin, displayName: "Company" },
            updatedAt: "2026-12-02T00:00:00Z",
          },
        ],
      });
      yield* saveDesignations("company", { main: ThreadId.make("company-main"), projects: {} });
      yield* leaseHandlers["memory.setSetting"]({ enabled: true });
      const features = yield* Features;
      yield* Effect.all(
        [
          features.set({ workspaceId: null, feature: "pause", enabled: false }),
          features.set({ workspaceId: "company", feature: "orchestrators", enabled: false }),
        ],
        { concurrency: "unbounded" },
      );
    }).pipe(Effect.provide(services));

    yield* Effect.gen(function* () {
      const features = yield* Features;
      expect(yield* features.enabled("pause")).toBe(false);
      expect(yield* features.enabled("pause", origin)).toBe(true);
      expect(yield* features.enabled("orchestrators")).toBe(true);
      expect(yield* features.enabled("orchestrators", origin)).toBe(false);
      expect(yield* leaseHandlers["memory.targets"]()).toEqual([]);
      featurePolicy = { orchestrators: { enabled: true }, teamChat: { enabled: false } };
      expect(yield* features.enabled("orchestrators", origin)).toBe(true);
      expect(yield* features.enabled("teamChat", origin)).toBe(false);
      expect(yield* features.enabled("asks", origin)).toBe(false);
      expect(yield* features.enabled("teamChat", undefined, "company")).toBe(false);
      expect(yield* features.enabled("teamChat", "https://other.example.test")).toBe(true);
      expect(yield* features.enabled("teamChat")).toBe(true);
      expect(
        yield* Effect.flip(
          features.set({
            workspaceId: "company",
            feature: "orchestrators",
            enabled: true,
          }),
        ),
      ).toMatchObject({ message: "Locked by your company" });
      expect(yield* Stream.runHead(features.watch)).toMatchObject({
        value: { policies: { company: featurePolicy } },
      });
      featurePolicy = {};
      expect(yield* features.enabled("orchestrators", origin)).toBe(false);
      expect(yield* features.enabled("asks", origin)).toBe(true);
      featurePolicy = null;
      expect(yield* features.enabled("boards", origin)).toBe(false);
      expect(yield* features.enabled("boards")).toBe(true);
      featurePolicy = undefined;
      memberId = "member-2";
      expect(yield* features.enabled("orchestrators", origin)).toBe(true);
      expect(yield* leaseHandlers["memory.targets"]()).toEqual(["company-main"]);
      yield* leaseHandlers["memory.setSetting"]({ enabled: false });
      expect(yield* leaseHandlers["memory.targets"]()).toEqual([]);
      expect(yield* features.enabled("orchestrators", origin)).toBe(true);
      const visible = yield* Stream.runHead(features.watch);
      expect(visible).toMatchObject({
        _tag: "Some",
        value: { choices: [{ workspaceId: null, feature: "pause", enabled: false }] },
      });
    }).pipe(Effect.provide(services));
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect(
  "keeps local workspace choices and disables dependents without replacing their choices",
  () =>
    Effect.gen(function* () {
      const dir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      const services = layer.pipe(Layer.provideMerge(ServerConfig.layerTest(process.cwd(), dir)));
      yield* Effect.gen(function* () {
        const features = yield* Features;
        yield* Workspaces.put({
          workspaces: [
            {
              id: "local-workspace",
              kind: "solo",
              name: "Local workspace",
              projectKeys: [],
              updatedAt: "2026-12-01T00:00:00Z",
            },
          ],
        });
        const set = (feature: import("@t3tools/contracts").BanneretFeature, enabled: boolean) =>
          features.set({ workspaceId: "local-workspace", feature, enabled });
        const available = (feature: import("@t3tools/contracts").BanneretFeature) =>
          features.enabled(feature, undefined, "local-workspace");
        yield* set("asks", true);
        yield* set("teamChat", false);
        expect(yield* available("asks")).toBe(false);
        expect(yield* available("pinnedChats")).toBe(false);
        expect(yield* features.enabled("asks")).toBe(true);
        yield* set("teamChat", true);
        expect(yield* available("asks")).toBe(true);
        yield* set("more", false);
        expect(yield* available("asks")).toBe(false);
        expect(yield* available("portsPanel")).toBe(false);
        expect(yield* available("boards")).toBe(true);
        yield* set("more", true);
        expect(yield* available("asks")).toBe(true);
      }).pipe(Effect.provide(services));
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect(
  "uses Personal for unscoped Ports and disk reads on a machine with multiple workspaces",
  () =>
    Effect.gen(function* () {
      const dir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      const updatedAt = "2026-12-03T08:00:00Z";
      const lockedOrigin = "https://locked.example.test";
      const openOrigin = "https://open.example.test";
      const service = Layer.succeed(BanneretEnrolment, {
        ...BanneretEnrolment.defaultValue(),
        status: (origin) =>
          Effect.succeed({
            state: "configured",
            relayOrigin: origin,
            workspaceId: origin === lockedOrigin ? "locked" : "open",
            ...(origin === lockedOrigin && {
              featurePolicy: {
                portsPanel: { enabled: false },
                worktreeHousekeeping: { enabled: false },
              },
            }),
          }),
      });
      yield* Effect.gen(function* () {
        yield* Workspaces.put({
          workspaces: [
            { id: "solo", name: "Solo", kind: "solo", projectKeys: [], updatedAt },
            {
              id: "locked",
              name: "Locked",
              kind: "enterprise",
              projectKeys: [],
              updatedAt,
              relay: { origin: lockedOrigin, displayName: "Locked" },
            },
            {
              id: "open",
              name: "Open",
              kind: "enterprise",
              projectKeys: [],
              updatedAt,
              relay: { origin: openOrigin, displayName: "Open" },
            },
          ],
        });
        const features = yield* Features;
        for (const feature of ["portsPanel", "worktreeHousekeeping"] as const) {
          expect(yield* machineFeatureEnabled(feature)).toBe(true);
          expect(yield* machineFeatureEnabled(feature, "locked")).toBe(false);
          expect(yield* machineFeatureEnabled(feature, "open")).toBe(true);
          expect(yield* machineFeatureEnabled(feature, "solo")).toBe(true);
          yield* features.set({ feature, workspaceId: null, enabled: false });
          expect(yield* machineFeatureEnabled(feature)).toBe(false);
          expect(yield* machineFeatureEnabled(feature, null)).toBe(false);
          expect(yield* machineFeatureEnabled(feature, "solo")).toBe(true);
          expect(yield* machineFeatureEnabled(feature, "open")).toBe(true);
        }
      }).pipe(
        Effect.provide(
          layer.pipe(
            Layer.provideMerge(service),
            Layer.provideMerge(ServerConfig.layerTest(process.cwd(), dir)),
          ),
        ),
      );
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect.each([
  '[{"workspaceId":null,"memberId":null,"feature":"pause","enabled":false}',
  '[{"workspaceId":null,"memberId":null,"feature":"pause","enabled":false},{"feature":"unknown"}]',
])("recovers from damaged choices on restart (%s)", (damaged) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    const services = layer.pipe(
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), dir)),
      Layer.provideMerge(NodeSqliteClient.layer({ filename: dir + "/pause.sqlite" })),
      Layer.provideMerge(Layer.mock(ThreadManagementService)({})),
    );
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT,project_id TEXT,title TEXT)`;
      yield* sql`CREATE TABLE orchestration_v2_projection_runs(thread_id TEXT,run_id TEXT,status TEXT,ordinal INTEGER)`;
      yield* (yield* makePause()).change({ kind: "pause" });
      yield* (yield* Features).set({ workspaceId: null, feature: "pause", enabled: false });
    }).pipe(Effect.provide(services));

    const { stateDir } = yield* ServerConfig.ServerConfig.pipe(
      Effect.provide(ServerConfig.layerTest(process.cwd(), dir)),
    );
    const folder = stateDir + "/banneret";
    yield* fs.writeFileString(folder + "/features.json", damaged);

    yield* Effect.gen(function* () {
      const features = yield* Features;
      expect(yield* features.enabled("pause")).toBe(true);
      expect(yield* Stream.runHead(features.watch)).toMatchObject({
        value: { choices: [], problem: expect.stringContaining("Damaged feature settings") },
      });
      const backups = (yield* fs.readDirectory(folder)).filter((file) =>
        file.startsWith("features.json.unreadable-"),
      );
      expect(backups).toHaveLength(1);
      expect(yield* fs.readFileString(folder + "/" + backups[0])).toBe(damaged);
      expect(yield* Workspaces.list()).toMatchObject({ workspaces: [] });
      const pause = yield* makePause();
      expect(yield* pause.change({ kind: "resumeLocal" })).toMatchObject({ paused: false });
      yield* features.set({ workspaceId: null, feature: "orchestrators", enabled: false });
      expect(yield* Stream.runHead(features.watch)).toMatchObject({
        value: { choices: [{ workspaceId: null, feature: "orchestrators", enabled: false }] },
      });
      expect(yield* Stream.runHead(features.watch)).not.toHaveProperty("value.problem");
    }).pipe(Effect.provide(services));

    expect(
      yield* Effect.flatMap(Features, (features) => features.enabled("orchestrators")).pipe(
        Effect.provide(services),
      ),
    ).toBe(false);
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("takes the host company to be the one joined company whose pool lists this host", () =>
  Effect.gen(function* () {
    const dir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    // The ID is read from the process environment, not through Config.
    yield* Effect.sync(() => vi.stubEnv("BANNERET_POOL_HOST_ID", "pool-host-1"));
    yield* Effect.addFinalizer(() => Effect.sync(() => vi.unstubAllEnvs()));
    const origin = (company: string) => `https://${company}.example.test`;
    const join = (
      company: string,
      state: BanneretEnrolmentView["state"],
      featurePolicy?: BanneretFeaturePolicy,
    ): BanneretEnrolmentView => ({
      state,
      workspaceId: company,
      relayOrigin: origin(company),
      ...(featurePolicy !== undefined && { featurePolicy }),
    });
    let joins: ReadonlyArray<BanneretEnrolmentView> = [];
    let damaged: ReadonlyArray<string> = [];
    // The hosts each relay's pool lists; a relay with no entry cannot be read.
    const pools = new Map<string, ReadonlyArray<{ hostId: string; kind?: "personal" }>>();
    const list = (company: string, ...hosts: ReadonlyArray<string>) =>
      pools.set(
        origin(company),
        hosts.map((hostId) => ({ hostId })),
      );
    const relay = (relayOrigin: string) => ({
      signedGet: () => {
        const hosts = pools.get(relayOrigin);
        if (!hosts) return Effect.fail("unreachable");
        return Effect.succeed({
          body: {
            sandboxes: null,
            bookings: [],
            me: { workspaces: [] },
            hosts: hosts.map((host) => ({
              ...host,
              workspaces: "on",
              showNames: "on",
              reporting: true,
              heldCount: 0,
              waitingCount: 0,
              policy: null,
              contention: null,
            })),
          },
        });
      },
    });
    const services = layer.pipe(
      Layer.provide(
        Layer.succeed(BanneretEnrolment, {
          ...BanneretEnrolment.defaultValue(),
          list: Effect.sync(() => joins),
          unreadableWorkspaces: Effect.sync(() => damaged),
          relay: (relayOrigin) => Effect.succeed(relay(relayOrigin) as never),
        }),
      ),
      Layer.provide(ServerConfig.layerTest(process.cwd(), dir)),
    );

    yield* Effect.gen(function* () {
      const features = yield* Features;
      const allowed = features.hostAllows("workspaceFileTransfer");
      // Past the five minutes an answer is kept, the next question starts a new read.
      const later = TestClock.adjust("6 minutes").pipe(Effect.andThen(allowed));
      expect(yield* allowed).toBe(false);

      // Never read: nothing is listed.
      joins = [join("a", "configured")];
      expect(yield* allowed).toBe(false);
      list("a", "pool-host-1");
      yield* later;
      expect(yield* allowed).toBe(true);

      joins = [join("a", "configured", { workspaceFileTransfer: { enabled: false } })];
      expect(yield* allowed).toBe(false);
      joins = [join("a", "configured", null)];
      expect(yield* allowed).toBe(false);
      // A damaged saved join has a policy nobody can read.
      joins = [join("a", "configured")];
      damaged = ["a"];
      expect(yield* allowed).toBe(false);
      damaged = [];
      expect(yield* allowed).toBe(true);
      // A join in repair counts while it holds a policy.
      joins = [join("a", "approved", {})];
      expect(yield* allowed).toBe(true);
      joins = [join("a", "revoked")];
      expect(yield* allowed).toBe(false);

      // A relay that stops answering keeps its last answer.
      joins = [join("a", "configured")];
      pools.delete(origin("a"));
      yield* later;
      expect(yield* allowed).toBe(true);

      // Another company that does not list this host changes nothing; two that do are refused.
      joins = [join("a", "configured"), join("b", "configured")];
      list("a", "pool-host-1");
      list("b", "another-host");
      yield* later;
      expect(yield* allowed).toBe(true);
      list("b", "pool-host-1");
      yield* later;
      expect(yield* allowed).toBe(false);

      // Not listed any more, or listed only as someone's own computer.
      joins = [join("a", "configured")];
      list("a", "another-host");
      yield* later;
      expect(yield* allowed).toBe(false);
      pools.set(origin("a"), [{ hostId: "pool-host-1", kind: "personal" }]);
      yield* later;
      expect(yield* allowed).toBe(false);
    }).pipe(Effect.provide(services));
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("treats a damaged saved join as an unreadable policy, not as no company rules", () =>
  Effect.gen(function* () {
    const dir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    const origin = "https://relay.example.test";
    const damaged = enterpriseWorkspaceId(origin);
    const services = layer.pipe(
      Layer.provideMerge(
        Layer.succeed(BanneretEnrolment, {
          ...BanneretEnrolment.defaultValue(),
          unreadableWorkspaces: Effect.succeed([damaged]),
        }),
      ),
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), dir)),
    );
    yield* Effect.gen(function* () {
      const features = yield* Features;
      // Found by relay origin, and by workspace id.
      for (const [relay, workspaceId] of [
        [origin, undefined],
        [undefined, damaged],
      ]) {
        expect(yield* features.enabled("boards", relay, workspaceId)).toBe(false);
        expect(yield* features.toolPolicy(relay, workspaceId)).toBeNull();
        expect(yield* features.memoryPolicy(relay, workspaceId)).toBeNull();
      }
      expect(yield* Stream.runHead(features.watch)).toMatchObject({
        value: { policies: { [damaged]: null } },
      });
      // Personal, a local workspace and another company are as before.
      for (const [relay, workspaceId] of [
        [undefined, undefined],
        [undefined, "solo-personal"],
        ["https://other.example.test", undefined],
      ]) {
        expect(yield* features.enabled("boards", relay, workspaceId)).toBe(true);
        expect(yield* features.toolPolicy(relay, workspaceId)).toBeUndefined();
        expect(yield* features.memoryPolicy(relay, workspaceId)).toBeUndefined();
      }
    }).pipe(Effect.provide(services));
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("hands a joined enrolment the feature switches as soon as the service starts", () =>
  Effect.gen(function* () {
    const dir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    const view: BanneretEnrolmentView = {
      state: "configured",
      workspaceId: "company",
      relayOrigin: "https://relay.example.test",
      featurePolicy: { usageDisplay: { enabled: false } },
    };
    let allows: FeatureService["enabled"] | undefined;
    const services = layer.pipe(
      Layer.provide(
        Layer.succeed(BanneretEnrolment, {
          ...BanneretEnrolment.defaultValue(),
          list: Effect.succeed([view]),
          status: () => Effect.succeed(view),
          relay: () =>
            Effect.succeed({
              installFeatureChoices: (enabled: FeatureService["enabled"]) =>
                Effect.sync(() => {
                  allows = enabled;
                }),
            } as unknown as RelayEnrolment),
        }),
      ),
      Layer.provide(ServerConfig.layerTest(process.cwd(), dir)),
    );
    yield* Effect.void.pipe(Effect.provide(services));

    expect(yield* allows!("usageDisplay", view.relayOrigin)).toBe(false);
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);
