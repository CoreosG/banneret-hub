import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import {
  CALM_HOST_PRESSURE,
  CROSS_WORKSPACE_WS_METHODS,
  ORCHESTRATOR_SETUP_METHOD,
  EnvironmentId,
  ThreadId,
  type BanneretPeerGrant,
  type SetupMachine,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import * as ServerConfig from "../config.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { seededGrant, testAuthority } from "./grantAuthority.testkit.ts";
import { crossWorkspaceGrants } from "./crossWorkspace.ts";
import { WorkspacePolicySource } from "./workspacePolicy.ts";
import { crossWorkspaceRpcHandlers } from "./crossWorkspacePeers.ts";
import { saveDesignations } from "./OrchestratorState.ts";
import { bindPeerLinkEnvironment } from "./peerLinkEnvironment.ts";

import {
  grantSources,
  makeSetupTab,
  orchestratorSetupRpcHandlers,
  sourceOfLayer,
  type LinkRow,
  type SetupSources,
} from "./OrchestratorSetupTab.ts";

const DAY = 86_400_000;
const NOW = 100 * DAY;
const MAIN = ThreadId.make("main");
const machine = (patch: Partial<SetupMachine> & { id: string }): SetupMachine => ({
  name: patch.id,
  group: "own",
  online: true,
  offlineSince: null,
  loadPercent: null,
  diskPercent: null,
  warning: null,
  ...patch,
});

const world = (overrides: Partial<SetupSources> = {}) => {
  const state = {
    relayOrigin: undefined as string | undefined,
    held: true,
    links: [
      {
        environmentId: "laptop",
        label: "Laptop",
        access: "full-access",
        expiresAt: NOW + 12 * DAY,
        status: "reachable",
      },
      {
        environmentId: "old",
        label: "Old desk",
        access: "read",
        expiresAt: NOW - 2 * DAY,
        status: "expired",
      },
    ] as LinkRow[],
    grants: [
      {
        linkId: "l1",
        threadId: ThreadId.make("t1"),
        linkLabel: "Laptop link",
        environmentId: null,
        environmentLabel: null,
        title: "Plan the release",
      },
    ] as BanneretPeerGrant[],
    unlinked: [] as string[],
    revoked: [] as string[],
    skills: [
      {
        name: "export-invoices",
        description: "Turns a billing export into a report",
        layer: "company",
        locked: true,
      },
      {
        name: "review-changes",
        description: "Reviews a pull request",
        layer: "default",
        locked: false,
      },
      { name: "write-notes", description: "Drafts notes", layer: "project", locked: false },
      { name: "my-habits", description: "Personal habit", layer: "personal", locked: false },
    ],
    reads: [] as string[],
  };
  const sources: SetupSources = {
    holds: (_scope, threadId) =>
      Effect.succeed(
        state.held && threadId === MAIN ? { relayOrigin: state.relayOrigin } : undefined,
      ),
    ownMachines: Effect.sync(() => {
      state.reads.push("own");
      return [
        machine({
          id: "this",
          name: "This machine",
          diskPercent: 93,
          warning: "Disk is almost full: new agents may fail to save work.",
        }),
      ];
    }),
    companyMachines: () =>
      Effect.sync(() => {
        state.reads.push("company");
        return [
          machine({
            id: "b1",
            group: "company",
            loadPercent: 94,
            warning: "Heavy load: new agents will wait.",
          }),
          machine({
            id: "b2",
            group: "company",
            online: false,
            offlineSince: "2026-12-06T10:00:00Z",
          }),
        ];
      }),
    links: Effect.sync(() => {
      state.reads.push("links");
      return state.links;
    }),
    grants: Effect.sync(() => {
      state.reads.push("grants");
      return state.grants;
    }),
    unlink: (id) =>
      Effect.sync(() => {
        state.unlinked.push(id);
        state.links = state.links.filter((l) => l.environmentId !== id);
      }),
    revokeGrant: (linkId, threadId) =>
      Effect.sync(() => {
        state.revoked.push(`${linkId}/${threadId}`);
        state.grants = state.grants.filter(
          (g) => !(g.linkId === linkId && g.threadId === threadId),
        );
      }),
    skills: () => Effect.succeed(state.skills),
  };
  return { state, tab: makeSetupTab({ ...sources, ...overrides }) };
};
const yes = Effect.succeed(true);
const no = Effect.succeed(false);

it.effect("Personal: own machines, the links and grants, and the person's rules and skills", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    const { tab } = world();
    const view = yield* tab.read("personal", MAIN, yes);
    expect(view.machines.map((m) => m.id)).toEqual(["this"]);
    expect(view.machines[0]).toMatchObject({
      diskPercent: 93,
      warning: expect.stringContaining("Disk is almost full"),
    });
    expect(view.access.map((a) => [a.direction, a.title, a.state])).toEqual([
      ["reach", "Laptop", "active"],
      ["reach", "Old desk", "expired"],
      ["reached", "Plan the release", "active"],
    ]);
    expect(view.rules.map((r) => [r.title, r.source, r.skill])).toEqual([
      ["export-invoices", "Company", true],
      ["review-changes", "Built-in", true],
      ["write-notes", "Project", true],
      ["my-habits", "Personal", true],
    ]);
    expect(view.rules.find((r) => r.title === "export-invoices")?.locked).toBe(true);
  }),
);

it.effect(
  "a company's panel shows the person's machines enrolled there, no peers and no Personal text",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const { state, tab } = world();
      state.relayOrigin = "https://relay.example";
      const view = yield* tab.read("ent-company", MAIN, yes);
      expect(view.machines.map((m) => [m.group, m.id])).toEqual([
        ["company", "b1"],
        ["company", "b2"],
      ]);
      expect(view.machines[1]).toMatchObject({
        online: false,
        offlineSince: "2026-12-06T10:00:00Z",
      });
      // Nothing of the person's own machines or peers is read for a company, and no Personal skill shows.
      expect(state.reads).toEqual(["company"]);
      expect(view.rules.map((r) => r.title)).not.toContain("my-habits");
      // Links belong to the person's own machine: a company's panel never shows them.
      expect(view.access).toEqual([]);
      // Removing one from a company's panel finds nothing to remove.
      const refused = yield* Effect.flip(
        tab.removeAccess(
          "ent-company",
          MAIN,
          { type: "link", environmentId: "laptop" as never },
          yes,
        ),
      );
      expect(refused.code).toBe("not_found");
    }),
);

it.effect("a thread that is not this workspace's orchestrator reads nothing", () =>
  Effect.gen(function* () {
    const { state, tab } = world();
    expect((yield* Effect.flip(tab.read("personal", ThreadId.make("stranger"), yes))).code).toBe(
      "not_orchestrator",
    );
    state.held = false;
    expect((yield* Effect.flip(tab.read("personal", MAIN, yes))).code).toBe("not_orchestrator");
  }),
);

it.effect("a session that is not a person's reads nothing, not even counts", () =>
  Effect.gen(function* () {
    const { state, tab } = world();
    expect((yield* Effect.flip(tab.read("personal", MAIN, no))).code).toBe("not_person");
    expect((yield* Effect.flip(tab.read("ent-company", MAIN, no))).code).toBe("not_person");
    expect(state.reads).toEqual([]);
  }),
);

it.effect("removing access is the person's, and only what the tab lists", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    const { state, tab } = world();
    const link = { type: "link", environmentId: "laptop" as never } as const;
    expect((yield* Effect.flip(tab.removeAccess("personal", MAIN, link, no))).code).toBe(
      "not_person",
    );
    expect(state.unlinked).toEqual([]);

    const after = yield* tab.removeAccess("personal", MAIN, link, yes);
    expect(state.unlinked).toEqual(["laptop"]);
    expect(after.access.map((a) => a.title)).toEqual(["Old desk", "Plan the release"]);

    const grant = { type: "grant", linkId: "l1", threadId: ThreadId.make("t1") } as const;
    const last = yield* tab.removeAccess("personal", MAIN, grant, yes);
    expect(state.revoked).toEqual(["l1/t1"]);
    expect(last.access.map((a) => a.title)).toEqual(["Old desk"]);

    const unknown = yield* Effect.flip(
      tab.removeAccess("personal", MAIN, { type: "link", environmentId: "nowhere" as never }, yes),
    );
    expect(unknown.code).toBe("not_found");
  }),
);

it("layers read as the panel's sources", () => {
  expect(["company", "default", "project", "workspace", "personal"].map(sourceOfLayer)).toEqual([
    "Company",
    "Built-in",
    "Project",
    "Project",
    "Personal",
  ]);
});

const live = Layer.mergeAll(
  ServerConfig.layerTest(process.cwd(), { prefix: "banneret-setup-test-" }),
  NodeSqliteClient.layer({ filename: ":memory:" }),
  Layer.mock(ServerEnvironment)({ getEnvironmentId: Effect.succeed(EnvironmentId.make("desk")) }),
  Layer.mock(ProjectService)({}),
  Layer.mock(ServerSettingsService)({}),
  Layer.mock(HostResources.HostResources)({
    read: Effect.succeed({
      sampledAt: 0,
      cpuUtilization: null,
      cpuCount: 4,
      availableMemoryBytes: 1,
      totalMemoryBytes: 4,
    }),
    readPressure: Effect.succeed(CALM_HOST_PRESSURE),
  }),
  // A thread this machine cannot read has no skills: the tab still answers.
  Layer.mock(ThreadManagementService)({ getThreadRecords: () => Effect.fail("gone" as never) }),
).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, testAuthority)));

const remote = ThreadId.make("remote-orchestrator");
const seedLink = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS auth_sessions (
    session_id TEXT PRIMARY KEY, client_label TEXT, issued_at TEXT NOT NULL,
    expires_at TEXT NOT NULL, revoked_at TEXT
  )`;
  yield* sql`INSERT INTO auth_sessions (session_id, client_label, issued_at, expires_at)
    VALUES ('peer', 'T3 Code · Laptop', '2026-01-01T00:00:00Z', '2999-01-01T00:00:00Z')`;
  yield* bindPeerLinkEnvironment("peer", {
    peerLink: true,
    redirectUri: "http://127.0.0.1/t3code-peer-link?environment=laptop",
  });
  const grants = yield* crossWorkspaceGrants;
  yield* grants.ready;
  yield* grants.grant(remote, "peer", seededGrant(remote, "peer"));
});

it.effect(
  "the real Settings handlers: a person sees and removes a grant, any other session neither",
  () =>
    Effect.gen(function* () {
      yield* seedLink;
      const sql = yield* SqlClient.SqlClient;
      const agent = grantSources(yield* crossWorkspaceRpcHandlers(no));
      expect(yield* agent.grants).toEqual([]);
      expect((yield* Effect.flip(agent.revokeGrant("peer", remote))).code).toBe("unavailable");

      const person = grantSources(yield* crossWorkspaceRpcHandlers(yes));
      expect(
        (yield* person.grants).map(({ linkId, threadId, title }) => [linkId, threadId, title]),
      ).toEqual([["peer", remote, null]]);
      yield* person.revokeGrant("peer", remote);
      expect(yield* person.grants).toEqual([]);
      // A grant whose link has ended is deleted when the list is read.
      const stored = yield* crossWorkspaceGrants;
      yield* stored.grant(remote, "peer", seededGrant(remote, "peer"));
      yield* sql`UPDATE auth_sessions SET revoked_at = issued_at WHERE session_id = 'peer'`;
      expect(yield* person.grants).toEqual([]);
      expect(yield* stored.hasLink("peer", remote)).toBe(false);
    }).pipe(
      Effect.provide(live),
      Effect.provideService(WorkspacePolicySource, () => ({ crossWorkspaceGrants: true })),
    ),
);

it.effect("lists and removes a grant that policy turns on for its thread alone", () =>
  Effect.gen(function* () {
    yield* seedLink;
    const stored = yield* crossWorkspaceGrants;
    const ungoverned = ThreadId.make("ungoverned");
    yield* stored.grant(ungoverned, "peer", seededGrant(ungoverned, "peer"));
    const handlers = yield* crossWorkspaceRpcHandlers(yes);
    expect((yield* handlers[CROSS_WORKSPACE_WS_METHODS.list]()).grantsEnabled).toBe(true);

    const { tab } = world(grantSources(handlers));
    const reached = (view: { access: ReadonlyArray<{ direction: string; title: string }> }) =>
      view.access.filter((row) => row.direction === "reached").map((row) => row.title);
    expect(reached(yield* tab.read("personal", MAIN, yes))).toEqual([
      `T3 Code · Laptop · ${remote}`,
    ]);
    const grant = { type: "grant", linkId: "peer", threadId: remote } as const;
    expect(reached(yield* tab.removeAccess("personal", MAIN, grant, yes))).toEqual([]);
    expect(yield* stored.hasLink("peer", remote)).toBe(false);
  }).pipe(
    Effect.provide(live),
    Effect.provideService(WorkspacePolicySource, ({ threadId }) =>
      threadId === remote ? { crossWorkspaceGrants: true } : undefined,
    ),
  ),
);

it.effect(
  "through the live call: a stranger reads nothing, and a session that is not a person reads or removes nothing",
  () =>
    Effect.gen(function* () {
      yield* saveDesignations("personal", { main: MAIN, projects: {} });
      const asPerson = (yield* orchestratorSetupRpcHandlers(yes))[ORCHESTRATOR_SETUP_METHOD];
      const stranger = yield* Effect.flip(
        asPerson({ kind: "read", scope: "personal", threadId: ThreadId.make("stranger") }),
      );
      expect(stranger.code).toBe("not_orchestrator");
      const tab = yield* asPerson({ kind: "read", scope: "personal", threadId: MAIN });
      expect(tab.machines.map((m) => m.id)).toEqual(["this-machine"]);
      expect(tab.access).toEqual([]);

      const asAgent = (yield* orchestratorSetupRpcHandlers(no))[ORCHESTRATOR_SETUP_METHOD];
      const unread = yield* Effect.flip(
        asAgent({ kind: "read", scope: "personal", threadId: MAIN }),
      );
      expect(unread.code).toBe("not_person");
      const refused = yield* Effect.flip(
        asAgent({
          kind: "removeAccess",
          scope: "personal",
          threadId: MAIN,
          access: { type: "link", environmentId: "laptop" as never },
        }),
      );
      expect(refused.code).toBe("not_person");
    }).pipe(Effect.provide(live)),
);
