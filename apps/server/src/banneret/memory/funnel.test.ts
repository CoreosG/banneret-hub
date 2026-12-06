// @effect-diagnostics nodeBuiltinImport:off - isolated SQLite fixtures.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { newCopySalt } from "./copyCrypto.ts";
import { scanMemory } from "./files.ts";
import { materialize, triage } from "./funnel.ts";
import { syncRelayCopy } from "./relayCopy.ts";
import { machine, memoryRelay, tempDir } from "./relayCopy.testkit.ts";
import {
  droppedKeepMs,
  withNotes,
  type ChainStep,
  type NoteStore,
  type Proposal,
} from "./store.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) NodeFS.rmSync(dir, { recursive: true, force: true });
});

const DAY = 86400000;
const chat: ChainStep = { role: "chat", threadId: "chat-1", title: "Fix the build" };
const sub: ChainStep = { role: "subagent", threadId: "sub-1", title: "Review agent" };
const body = (key: string, text: string, scope: Proposal["scope"] = "workspace"): Proposal => ({
  key,
  text,
  kind: "feedback",
  scope,
  source: "chat",
  why: "Seen in a chat.",
});

/** A person's machine: a workspace store and a Personal store, opened at a settable time. */
function world() {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "funnel-"));
  dirs.push(dir);
  const state = { now: 1000 };
  const files = {
    shared: NodePath.join(dir, "workspace.sqlite"),
    own: NodePath.join(dir, "personal.sqlite"),
  };
  const shared = <T>(f: (s: NoteStore) => T) => withNotes(files.shared, "app", state.now, f);
  const own = <T>(f: (s: NoteStore) => T) =>
    withNotes(files.own, "", state.now, f, undefined, true, scanMemory, undefined, true);
  // The same shape as a thread's memory access, for the code under test.
  const raw = {
    open: (f: (s: NoteStore) => unknown) => Effect.sync(() => shared(f)),
    openPersonal: (f: (s: NoteStore) => unknown) => Effect.sync(() => own(f)),
  };
  const agent = (main: boolean, boxes: readonly string[] = ["chat", "workspace", "personal"]) =>
    ({ orchestrator: true, main, boxes }) as never;
  return { state, shared, own, raw: raw as never, agent, files };
}
const holder = "orchestrator-1";

it("keeps a candidate away from the person until the orchestrator forwards it", () => {
  const w = world();
  w.shared((s) =>
    s.raiseCandidate({
      holder,
      proposal: body("small-prs", "Keep pull requests small."),
      chain: [chat],
      projectId: "app",
    }),
  );
  // A candidate is not a note, so no review list, count or copy sees it.
  expect(w.shared((s) => s.list(false))).toEqual([]);
  expect(w.shared((s) => s.counts(true).total)).toBe(0);
  expect(w.shared((s) => s.heldCandidates(holder).map((c) => c.key))).toEqual(["small-prs"]);
  // Another orchestrator holds none of it.
  expect(w.shared((s) => s.heldCandidates("someone-else"))).toEqual([]);
});

it.effect(
  "forwards a candidate to the one review queue with its origin chain, layer, count and reason",
  () =>
    Effect.gen(function* () {
      const w = world();
      w.shared((s) =>
        s.raiseCandidate({
          holder,
          proposal: body("small-prs", "Keep pull requests small."),
          chain: [chat],
          projectId: "app",
        }),
      );
      const sent = yield* triage(
        w.raw,
        w.agent(false),
        { thread: holder as never, title: "Project lead" },
        {
          action: "forward",
          key: "small-prs",
          reason: "Came up in two reviews.",
        },
      );
      expect(sent).toMatchObject({ status: "forwarded" });
      const queue = w.shared((s) => s.list(true, true));
      expect(queue).toMatchObject([
        {
          key: "small-prs",
          trust: "proposed",
          scope: "workspace",
          funnel: {
            kind: "candidate",
            seen: 1,
            reason: "Came up in two reviews.",
            chain: [{ role: "chat", title: "Fix the build" }, { role: "projectOrchestrator" }],
          },
        },
      ]);
      expect(w.shared((s) => s.heldCandidates(holder))).toEqual([]);
    }),
);

it("counts the same rule from two subagents once, naming both in its chain", () => {
  const w = world();
  const raise = (key: string, step: ChainStep) =>
    w.shared((s) =>
      s.raiseCandidate({
        holder,
        proposal: body(key, "Always run the linter before pushing."),
        chain: [step],
        projectId: "app",
      }),
    );
  raise("lint-a", chat);
  expect(raise("lint-b", sub)).toMatchObject({ key: "lint-a", seen: 2 });
  const held = w.shared((s) => s.heldCandidates(holder));
  expect(held).toHaveLength(1);
  expect(held[0]).toMatchObject({
    seen: 2,
    chain: [{ threadId: "chat-1" }, { threadId: "sub-1" }],
  });
});

it.effect("an orchestrator drops with a reason, merges, rewrites, and cannot confirm", () =>
  Effect.gen(function* () {
    const w = world();
    const raise = (key: string, text: string, step = chat) =>
      w.shared((s) =>
        s.raiseCandidate({ holder, proposal: body(key, text), chain: [step], projectId: "app" }),
      );
    raise("a", "Prefer tabs in Makefiles.");
    raise("b", "Use the staging script to deploy.");
    raise("c", "Deploy through the staging script.", sub);
    const run = (input: Parameters<typeof triage>[3]) =>
      triage(w.raw, w.agent(true), { thread: holder as never, title: "Main" }, input);
    // A drop needs a reason.
    expect(yield* Effect.flip(run({ action: "drop", key: "a" }))).toMatchObject({
      message: expect.stringContaining("reason"),
    });
    expect(
      yield* run({ action: "drop", key: "a", reason: "Only true for one repo." }),
    ).toMatchObject({ status: "dropped" });
    expect(
      yield* run({ action: "rewrite", key: "b", text: "Deploy with the staging script." }),
    ).toMatchObject({ status: "rewritten" });
    expect(yield* run({ action: "merge", key: "c", into: "b" })).toMatchObject({
      status: "merged",
    });
    const held = w.shared((s) => s.heldCandidates(holder));
    expect(held).toMatchObject([{ key: "b", text: "Deploy with the staging script.", seen: 2 }]);
    expect(held[0]!.chain.map((step) => step.threadId)).toEqual(["chat-1", "sub-1"]);
    // There is no way for an agent to confirm: the action does not exist, and a held item is not a note.
    expect(w.shared((s) => s.list(false).filter((n) => n.trust !== "proposed"))).toEqual([]);
    expect(
      yield* Effect.flip(
        run({ action: "confirm" as never, key: "b" }).pipe(
          Effect.catchCause(() => Effect.fail("refused")),
        ),
      ),
    ).toBe("refused");
    // Only an orchestrator triages.
    const chatAgent = { orchestrator: false, main: false, boxes: [] } as never;
    expect(
      yield* Effect.flip(
        triage(w.raw, chatAgent, { thread: "chat-1" as never, title: "Chat" }, { action: "list" }),
      ),
    ).toMatchObject({ message: expect.stringContaining("Only an orchestrator") });
  }),
);

it.effect("keeps a repeated correction in the queue: it can be merged into, never dropped", () =>
  Effect.gen(function* () {
    const w = world();
    for (const id of ["m1", "m2"])
      w.shared((s) =>
        s.correction(
          { thread: "chat-1", id, sentence: "Never skip the tests." },
          "never-skip-tests",
          "workspace",
        ),
      );
    const queue = w.shared((s) => s.list(true, true));
    expect(queue).toMatchObject([
      {
        key: "never-skip-tests",
        funnel: { kind: "correction", seen: 2, reason: "You repeated this correction." },
      },
    ]);
    const run = (input: Parameters<typeof triage>[3]) =>
      triage(w.raw, w.agent(true), { thread: holder as never, title: "Main" }, input);
    expect(
      yield* Effect.flip(run({ action: "drop", key: "never-skip-tests", reason: "Noise." })),
    ).toMatchObject({
      message: expect.stringContaining("never dropped"),
    });
    // A candidate saying the same joins it: one item, seen again.
    w.shared((s) =>
      s.raiseCandidate({
        holder,
        proposal: body("skip-tests", "Do not skip the tests."),
        chain: [sub],
        projectId: "app",
      }),
    );
    expect(
      yield* run({ action: "merge", key: "skip-tests", into: "never-skip-tests" }),
    ).toMatchObject({ status: "merged" });
    expect(w.shared((s) => s.funnelInfo("never-skip-tests"))).toMatchObject({ seen: 3 });
    expect(w.shared((s) => s.heldCandidates(holder))).toEqual([]);
  }),
);

it("keeps a dropped candidate seven days, lets the person restore it, then removes it", () => {
  const w = world();
  w.shared((s) =>
    s.raiseCandidate({
      holder,
      proposal: body("idea", "Use pnpm."),
      chain: [chat],
      projectId: "app",
    }),
  );
  w.shared((s) => s.dropCandidate("idea", holder, "Not a rule."));
  expect(w.shared((s) => s.droppedCandidates()).map((c) => [c.key, c.dropReason])).toEqual([
    ["idea", "Not a rule."],
  ]);
  // A dropped candidate is not held and not in the queue.
  expect(w.shared((s) => s.heldCandidates(holder))).toEqual([]);
  expect(w.shared((s) => s.list(true, true))).toEqual([]);
  w.state.now += droppedKeepMs - DAY;
  expect(w.shared((s) => s.droppedCandidates())).toHaveLength(1);
  w.state.now += DAY;
  expect(w.shared((s) => s.droppedCandidates())).toEqual([]);
  expect(() => w.shared((s) => s.droppedCandidate("idea"))).toThrow("gone");
});

it.effect("restores a dropped candidate into the queue as a proposal for the person", () =>
  Effect.gen(function* () {
    const w = world();
    w.shared((s) =>
      s.raiseCandidate({
        holder,
        proposal: body("idea", "Use pnpm."),
        chain: [chat],
        projectId: "app",
      }),
    );
    w.shared((s) => s.dropCandidate("idea", holder, "Not a rule."));
    const candidate = w.shared((s) => s.droppedCandidate("idea"));
    yield* materialize(w.raw, {
      body: candidate,
      chain: candidate.chain,
      seen: candidate.seen,
      reason: "Restored by you.",
      kind: "candidate",
      projectId: candidate.projectId,
    });
    w.shared((s) => s.finishForward("idea"));
    expect(w.shared((s) => s.droppedCandidates())).toEqual([]);
    expect(w.shared((s) => s.list(true, true))).toMatchObject([
      { key: "idea", funnel: { reason: "Restored by you." } },
    ]);
  }),
);

it.effect(
  "queues a Personal candidate in the Personal store, and a project one under its own project",
  () =>
    Effect.gen(function* () {
      const w = world();
      w.shared((s) =>
        s.raiseCandidate({
          holder,
          proposal: body("plain", "Answer in plain language.", "personal"),
          chain: [chat],
          projectId: "app",
        }),
      );
      w.shared((s) =>
        s.raiseCandidate({
          holder,
          proposal: body("deploy", "Deploy with staging.", "project"),
          chain: [chat],
          projectId: "other-app",
        }),
      );
      const run = (input: Parameters<typeof triage>[3]) =>
        triage(w.raw, w.agent(true), { thread: holder as never, title: "Main" }, input);
      yield* run({ action: "forward", key: "plain", reason: "A habit." });
      yield* run({ action: "forward", key: "deploy", reason: "A fact." });
      // The Personal note waits in the Personal store only.
      expect(w.own((s) => s.list(true, true).map((n) => [n.key, n.scope]))).toEqual([
        ["plain", "personal"],
      ]);
      expect(w.shared((s) => s.list(true, true).map((n) => n.key))).toEqual(["deploy"]);
      // The project note belongs to the project it was raised in, not the orchestrator's.
      expect(
        withNotes(w.files.shared, "other-app", 1000, (s) => s.list(false).map((n) => n.key)),
      ).toEqual(["deploy"]);
      // An orchestrator may move a candidate only to a box it has ticked itself.
      w.shared((s) =>
        s.raiseCandidate({
          holder,
          proposal: body("moved", "Keep it short.", "workspace"),
          chain: [chat],
          projectId: "app",
        }),
      );
      expect(
        yield* Effect.flip(
          triage(
            w.raw,
            w.agent(true, ["chat", "workspace"]),
            { thread: holder as never, title: "Main" },
            { action: "forward", key: "moved", box: "personal" },
          ),
        ),
      ).toMatchObject({ message: expect.stringContaining("not ticked") });
    }),
);

it("never lets a candidate, a queued proposal or a Personal note reach the relay copy", async () => {
  const dir = tempDir(dirs);
  const relay = memoryRelay();
  const a = machine(dir, "a", relay.call);
  a.add("style", "Prefer short answers.");
  a.open((s) => {
    s.raiseCandidate({
      holder,
      proposal: body("secret-habit", "A candidate nobody confirmed."),
      chain: [chat],
      projectId: "project",
    });
    s.propose({
      ...body("queued-habit", "A queued proposal nobody confirmed."),
      origin: { threadId: "chat-1" as never, title: "t" },
    });
    s.queueItem({ key: "queued-habit", chain: [chat], seen: 1, reason: "r", kind: "candidate" });
  });
  await syncRelayCopy(a.ctx, { salt: newCopySalt(), key: new Uint8Array(32).fill(3) });
  // Only the confirmed note went up, and no request carried a candidate or a queued proposal.
  expect(relay.notes.size).toBe(1);
  const sent = JSON.stringify(relay.requests);
  expect(sent).not.toContain("secret-habit");
  expect(sent).not.toContain("queued-habit");
});
