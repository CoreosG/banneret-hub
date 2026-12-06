import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import {
  ORCHESTRATOR_SETUP_METHOD,
  ThreadId,
  type BanneretPeerGrant,
  type SetupMachine,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import * as ServerConfig from "../config.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { saveDesignations } from "./OrchestratorState.ts";

import {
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

const world = () => {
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
    ],
    standing: ["Keep summaries short"],
  };
  const sources: SetupSources = {
    holds: (_scope, threadId) =>
      Effect.succeed(
        state.held && threadId === MAIN ? { relayOrigin: state.relayOrigin } : undefined,
      ),
    ownMachines: Effect.succeed([
      machine({
        id: "this",
        name: "This machine",
        diskPercent: 93,
        warning: "Disk is almost full: new agents may fail to save work.",
      }),
    ]),
    companyMachines: () =>
      Effect.succeed([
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
      ]),
    links: Effect.sync(() => state.links),
    grants: Effect.sync(() => state.grants),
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
    standingRules: () => Effect.succeed(state.standing),
  };
  return { state, tab: makeSetupTab(sources) };
};
const yes = Effect.succeed(true);
const no = Effect.succeed(false);

it.effect("Personal: own machines, the links and grants, and the person's rules and skills", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    const { tab } = world();
    const view = yield* tab.read("personal", MAIN);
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
      ["Keep summaries short", "Personal", false],
      ["export-invoices", "Company", true],
      ["review-changes", "Built-in", true],
      ["write-notes", "Project", true],
    ]);
    expect(view.rules.find((r) => r.title === "export-invoices")?.locked).toBe(true);
  }),
);

it.effect("a company's panel adds its machines and shows no peer links or grants", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    const { state, tab } = world();
    state.relayOrigin = "https://relay.example";
    const view = yield* tab.read("ent-company", MAIN);
    expect(view.machines.map((m) => [m.group, m.id])).toEqual([
      ["company", "b1"],
      ["company", "b2"],
      ["own", "this"],
    ]);
    expect(view.machines[1]).toMatchObject({ online: false, offlineSince: "2026-12-06T10:00:00Z" });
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
    expect((yield* Effect.flip(tab.read("personal", ThreadId.make("stranger")))).code).toBe(
      "not_orchestrator",
    );
    state.held = false;
    expect((yield* Effect.flip(tab.read("personal", MAIN))).code).toBe("not_orchestrator");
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
  Layer.mock(ServerEnvironment)({}),
  Layer.mock(ProjectService)({}),
  Layer.mock(ServerSettingsService)({}),
  Layer.mock(ThreadManagementService)({}),
).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

it.effect(
  "through the live call: a stranger reads nothing, and a session that is not a person removes nothing",
  () =>
    Effect.gen(function* () {
      yield* saveDesignations("personal", { main: MAIN, projects: {} });
      const call = (yield* orchestratorSetupRpcHandlers(no))[ORCHESTRATOR_SETUP_METHOD];
      const stranger = yield* Effect.flip(
        call({ kind: "read", scope: "personal", threadId: ThreadId.make("stranger") }),
      );
      expect(stranger.code).toBe("not_orchestrator");
      const refused = yield* Effect.flip(
        call({
          kind: "removeAccess",
          scope: "personal",
          threadId: MAIN,
          access: { type: "link", environmentId: "laptop" as never },
        }),
      );
      expect(refused.code).toBe("not_person");
    }).pipe(Effect.provide(live)),
);
