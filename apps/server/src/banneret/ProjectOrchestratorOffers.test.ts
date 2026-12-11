import * as NodeURL from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { agentDesignationRefusal } from "./agents/threadHandlers.ts";
import { requirePerson } from "./ProjectOrchestratorLive.ts";
import * as ServerConfig from "../config.ts";
import {
  heaviness,
  makeOffers,
  OFFER_THRESHOLDS,
  type OfferDeps,
  type ProjectFacts,
} from "./ProjectOrchestratorOffers.ts";

const layer = ServerConfig.layerTest(process.cwd(), { prefix: "banneret-offers-test-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
  Layer.provideMerge(SecureRandom.layerWebCrypto),
);

const DAY = 86_400_000;
const NOW = 100 * DAY;
const MAIN = ThreadId.make("main");
const PROJECT = ProjectId.make("api");
const scope = { key: "personal", relayOrigin: undefined };
const quiet: ProjectFacts = {
  agents: 0,
  firstStartedAt: null,
  lastActivityAt: null,
  watchedPullRequests: 0,
  runningAgents: 0,
};

const world = () => {
  const state = {
    main: MAIN as ThreadId | null,
    projects: {} as Record<string, ThreadId>,
    facts: { ...quiet } as ProjectFacts,
    chats: [
      { id: ThreadId.make("chat-1"), title: "Billing work", updatedAt: NOW },
      { id: ThreadId.make("chat-2"), title: "Spike", updatedAt: NOW - DAY },
    ],
    designated: [] as Array<ThreadId | null>,
    created: [] as string[],
    discarded: [] as ThreadId[],
    failDesignate: false,
    working: false,
    threadUpdatedAt: NOW - 30 * DAY,
    lastReport: null as number | null,
    reportThread: ThreadId.make("proj-orch") as ThreadId,
  };
  const deps: OfferDeps = {
    designations: () => Effect.sync(() => ({ main: state.main, projects: state.projects })),
    project: (_scope, id) => Effect.succeed(id === PROJECT ? { name: "api-service" } : undefined),
    facts: () => Effect.sync(() => state.facts),
    chats: (_project, except) =>
      Effect.sync(() => state.chats.filter((chat) => !except.includes(chat.id))),
    thread: () =>
      Effect.sync(() => ({
        working: state.working,
        needsYou: false,
        updatedAt: state.threadUpdatedAt,
      })),
    designate: (_scope, project, thread) =>
      state.failDesignate
        ? Effect.fail({ message: "taken" } as never)
        : Effect.sync(() => {
            state.designated.push(thread);
            if (thread === null) delete state.projects[project];
            else state.projects[project] = thread;
          }),
    create: (_project, title) =>
      Effect.sync(() => {
        state.created.push(title);
        return ThreadId.make("created");
      }),
    discard: (thread) => Effect.sync(() => void state.discarded.push(thread)),
    lastReportAt: (_workspace, _project, thread) =>
      Effect.sync(() => (thread === state.reportThread ? state.lastReport : null)),
  };
  return { state, offers: makeOffers(deps) };
};
const heavy: ProjectFacts = { ...quiet, agents: 3, firstStartedAt: NOW, lastActivityAt: NOW };

describe("heaviness", () => {
  it("one quick request is light; several agents, days of work or pull requests are heavy", () => {
    expect(
      heaviness({ ...quiet, agents: 1, firstStartedAt: NOW, lastActivityAt: NOW }, NOW).heavy,
    ).toBe(false);
    expect(heaviness(heavy, NOW)).toMatchObject({
      heavy: true,
      reasons: ["3 agents started here"],
    });
    const days = { ...quiet, agents: 2, firstStartedAt: NOW - 3 * DAY, lastActivityAt: NOW };
    expect(heaviness(days, NOW).reasons).toEqual(["the work spans 3 days"]);
    // One agent working for days is still one agent.
    expect(heaviness({ ...days, agents: 1 }, NOW).heavy).toBe(false);
    expect(heaviness({ ...quiet, watchedPullRequests: 2 }, NOW).reasons).toEqual([
      "2 pull requests to watch",
    ]);
    expect(OFFER_THRESHOLDS.quietDays).toBe(14);
  });
});

describe("project orchestrator offer", () => {
  it.effect("a light project gets no offer; a heavy one gets one card with its chats", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const { state, offers } = world();
      const light = yield* Effect.flip(offers.raise(scope, MAIN, PROJECT));
      expect(light.message).toContain("not heavy yet");
      state.facts = heavy;
      const offer = yield* offers.raise(scope, MAIN, PROJECT);
      expect(offer).toMatchObject({ status: "open", project: PROJECT, projectName: "api-service" });
      // The agent is told the card exists; the picker's chat titles go to the person only.
      expect(offer.chats).toEqual([]);
      expect((yield* offers.list(scope)).offers[0]?.chats.map((chat) => chat.title)).toEqual([
        "Billing work",
        "Spike",
      ]);
      // The tool designates nothing.
      expect(state.designated).toEqual([]);
      const second = yield* Effect.flip(offers.raise(scope, MAIN, PROJECT));
      expect(second.message).toContain("already waiting");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("only the main orchestrator offers, once per project that has none", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const { state, offers } = world();
      state.facts = heavy;
      const stranger = yield* Effect.flip(offers.raise(scope, ThreadId.make("other"), PROJECT));
      expect(stranger.message).toContain("Only the main orchestrator");
      const elsewhere = yield* Effect.flip(offers.raise(scope, MAIN, ProjectId.make("nope")));
      expect(elsewhere).toMatchObject({ code: "not_found" });
      state.projects[PROJECT] = ThreadId.make("existing");
      const has = yield* Effect.flip(offers.raise(scope, MAIN, PROJECT));
      expect(has.message).toContain("already has an orchestrator");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("Not now waits for a heavier project; Never stops offers until turned back on", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const { state, offers } = world();
      state.facts = heavy;
      const first = yield* offers.raise(scope, MAIN, PROJECT);
      yield* offers.act(scope, {
        kind: "offer",
        workspaceId: "personal",
        offerId: first.id,
        answer: { choice: "not_now" },
      });
      const same = yield* Effect.flip(offers.raise(scope, MAIN, PROJECT));
      expect(same.message).toContain("grown heavier");
      state.facts = { ...heavy, agents: 5 };
      const again = yield* offers.raise(scope, MAIN, PROJECT);
      yield* offers.act(scope, {
        kind: "offer",
        workspaceId: "personal",
        offerId: again.id,
        answer: { choice: "never" },
      });
      state.facts = { ...heavy, agents: 9 };
      expect((yield* Effect.flip(offers.raise(scope, MAIN, PROJECT))).message).toContain("never");
      expect((yield* offers.list(scope)).neverFor).toEqual([PROJECT]);
      yield* offers.act(scope, { kind: "offersOn", workspaceId: "personal", projectId: PROJECT });
      expect((yield* offers.raise(scope, MAIN, PROJECT)).status).toBe("open");
      expect(state.designated).toEqual([]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("only the click designates: an existing chat, or a new one", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const { state, offers } = world();
      state.facts = heavy;
      const offer = yield* offers.raise(scope, MAIN, PROJECT);
      // The card sits open and designates nothing until answered.
      expect((yield* offers.list(scope)).offers).toHaveLength(1);
      expect(state.designated).toEqual([]);
      const wrong = yield* Effect.flip(
        offers.act(scope, {
          kind: "offer",
          workspaceId: "personal",
          offerId: offer.id,
          answer: { choice: "use_existing", threadId: ThreadId.make("elsewhere") },
        }),
      );
      expect(wrong.message).toContain("this project's chats");
      const done = yield* offers.act(scope, {
        kind: "offer",
        workspaceId: "personal",
        offerId: offer.id,
        answer: { choice: "use_existing", threadId: ThreadId.make("chat-1") },
      });
      expect(state.designated).toEqual([ThreadId.make("chat-1")]);
      expect(done.offers).toMatchObject([
        { status: "designated", chosenThread: ThreadId.make("chat-1"), chats: [] },
      ]);
      expect(done.orchestrators.map((row) => row.thread)).toEqual([ThreadId.make("chat-1")]);
      const closed = yield* Effect.flip(
        offers.act(scope, {
          kind: "offer",
          workspaceId: "personal",
          offerId: offer.id,
          answer: { choice: "create" },
        }),
      );
      expect(closed).toMatchObject({ code: "not_found" });
    }).pipe(Effect.provide(layer)),
  );

  it.effect("an answered card stays for the person for a day, while the answer holds", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const { state, offers } = world();
      state.facts = heavy;
      const answer = (offerId: string, choice: "create" | "not_now" | "never") =>
        offers.act(scope, {
          kind: "offer",
          workspaceId: "personal",
          offerId,
          answer: { choice },
        });
      const shown = Effect.map(offers.list(scope), (list) => list.offers.map((o) => o.status));

      const first = yield* offers.raise(scope, MAIN, PROJECT);
      yield* answer(first.id, "never");
      expect(yield* shown).toEqual(["never"]);
      // The main orchestrator only ever sees open offers.
      expect((yield* offers.listForMain(scope, MAIN)).offers).toEqual([]);
      // Undo takes the line away.
      yield* offers.act(scope, { kind: "offersOn", workspaceId: "personal", projectId: PROJECT });
      expect(yield* shown).toEqual([]);

      const second = yield* offers.raise(scope, MAIN, PROJECT);
      yield* answer(second.id, "create");
      expect(yield* shown).toEqual(["designated"]);
      // Demoted since: the line would no longer be true.
      delete state.projects[PROJECT];
      expect(yield* shown).toEqual([]);

      const third = yield* offers.raise(scope, MAIN, PROJECT);
      yield* answer(third.id, "not_now");
      expect(yield* shown).toEqual(["not_now"]);
      yield* TestClock.setTime(NOW + DAY);
      expect(yield* shown).toEqual([]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("Create one makes a chat and designates it; a failed designation removes it", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const { state, offers } = world();
      state.facts = heavy;
      const offer = yield* offers.raise(scope, MAIN, PROJECT);
      state.failDesignate = true;
      yield* Effect.flip(
        offers.act(scope, {
          kind: "offer",
          workspaceId: "personal",
          offerId: offer.id,
          answer: { choice: "create" },
        }),
      );
      expect(state.discarded).toEqual([ThreadId.make("created")]);
      expect((yield* offers.list(scope)).offers).toHaveLength(1);
      state.failDesignate = false;
      yield* offers.act(scope, {
        kind: "offer",
        workspaceId: "personal",
        offerId: offer.id,
        answer: { choice: "create" },
      });
      expect(state.created).toEqual(["api-service orchestrator", "api-service orchestrator"]);
      expect(state.projects[PROJECT]).toBe(ThreadId.make("created"));
    }).pipe(Effect.provide(layer)),
  );
});

describe("the main's list of project orchestrators", () => {
  it.effect(
    "shows status, running agents and last report; suggests demoting after 14 quiet days",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW);
        const { state, offers } = world();
        state.projects[PROJECT] = ThreadId.make("proj-orch");
        state.facts = { ...quiet, runningAgents: 2 };
        state.working = true;
        state.lastReport = NOW - DAY;
        const busy = (yield* offers.list(scope)).orchestrators[0];
        expect(busy).toMatchObject({ status: "working", agents: 2, suggestDemote: false });
        expect(busy?.lastReportAt).not.toBeNull();

        state.working = false;
        state.facts = quiet;
        state.lastReport = NOW - 13 * DAY;
        state.threadUpdatedAt = NOW - 20 * DAY;
        expect((yield* offers.list(scope)).orchestrators[0]?.suggestDemote).toBe(false);
        state.lastReport = NOW - 15 * DAY;
        expect((yield* offers.list(scope)).orchestrators[0]).toMatchObject({
          status: "idle",
          suggestDemote: true,
        });

        // Keep starts the quiet clock again; Demote leaves an ordinary thread.
        yield* offers.act(scope, {
          kind: "suggestion",
          workspaceId: "personal",
          projectId: PROJECT,
          answer: "keep",
        });
        expect((yield* offers.list(scope)).orchestrators[0]?.suggestDemote).toBe(false);
        yield* TestClock.setTime(NOW + 15 * DAY);
        expect((yield* offers.list(scope)).orchestrators[0]?.suggestDemote).toBe(true);
        const demoted = yield* offers.act(scope, {
          kind: "suggestion",
          workspaceId: "personal",
          projectId: PROJECT,
          answer: "demote",
        });
        expect(state.designated).toEqual([null]);
        expect(demoted.orchestrators).toEqual([]);
      }).pipe(Effect.provide(layer)),
  );
});

describe("agents never designate", () => {
  it("refuses a project designation by an agent, and leaves main and clear to their own rules", () => {
    expect(agentDesignationRefusal({ action: "set", projectId: "api" })).toContain(
      "Only your person",
    );
    expect(agentDesignationRefusal({ action: "set" })).toBeUndefined();
    expect(agentDesignationRefusal({ action: "clear", projectId: "api" })).toBeUndefined();
  });
});

describe("review fixes", () => {
  it.effect("the main reads the list; no chat titles reach it; no other thread reads it", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const { state, offers } = world();
      state.facts = heavy;
      yield* offers.raise(scope, MAIN, PROJECT);
      const other = yield* Effect.flip(offers.listForMain(scope, ThreadId.make("sibling")));
      expect(other.message).toContain("Only the main orchestrator");
      const forMain = yield* offers.listForMain(scope, MAIN);
      expect(forMain.offers).toHaveLength(1);
      expect(JSON.stringify(forMain)).not.toContain("Billing work");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("overlapping raises make one card", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const { state, offers } = world();
      state.facts = heavy;
      const results = yield* Effect.forEach(
        [0, 1],
        () => Effect.result(offers.raise(scope, MAIN, PROJECT)),
        { concurrency: "unbounded" },
      );
      expect(results.filter((result) => result._tag === "Success")).toHaveLength(1);
      expect((yield* offers.list(scope)).offers).toHaveLength(1);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("Not now remembers the weight at the click, not when the card was raised", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const { state, offers } = world();
      state.facts = heavy;
      const offer = yield* offers.raise(scope, MAIN, PROJECT);
      // The project grows while the card sits open, then the person says not now.
      state.facts = { ...heavy, agents: 6 };
      yield* offers.act(scope, {
        kind: "offer",
        workspaceId: "personal",
        offerId: offer.id,
        answer: { choice: "not_now" },
      });
      const same = yield* Effect.flip(offers.raise(scope, MAIN, PROJECT));
      expect(same.message).toContain("grown heavier");
      state.facts = { ...heavy, agents: 7 };
      expect((yield* offers.raise(scope, MAIN, PROJECT)).status).toBe("open");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("only the project orchestrator's own reports reset the quiet clock", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const { state, offers } = world();
      state.projects[PROJECT] = ThreadId.make("proj-orch");
      state.lastReport = NOW - DAY;
      state.reportThread = ThreadId.make("some-other-thread");
      const row = (yield* offers.list(scope)).orchestrators[0];
      expect(row).toMatchObject({ lastReportAt: null, suggestDemote: true });
    }).pipe(Effect.provide(layer)),
  );

  it.effect("only a verified person session may answer", () =>
    Effect.gen(function* () {
      expect(yield* Effect.flip(requirePerson(Effect.succeed(false)))).toMatchObject({
        code: "not_person",
      });
      yield* requirePerson(Effect.succeed(true));
    }),
  );

  it.effect("the RPC is wired to the server-verified person check", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const rpc = yield* fs.readFileString(
        NodeURL.fileURLToPath(new URL("./rpc.ts", import.meta.url)),
      );
      expect(rpc).toContain("projectOrchestratorRpcHandlers(person)");
    }).pipe(Effect.provide(layer)),
  );
});
