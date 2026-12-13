// oxlint-disable effecttsgo/node-builtin-import -- isolated SQLite fixtures.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { newCopySalt } from "./copyCrypto.ts";
import { scanMemory } from "./files.ts";
import {
  forwardCandidate,
  installRepeatJudge,
  materialize,
  propose,
  recoverForwards,
  roleKey,
  triage,
} from "./funnel.ts";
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
    secretScan: Effect.succeed(scanMemory),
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
        { thread: holder as never, title: "Project lead", holder: holder },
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

it("a memory model's verdict replaces the word-overlap check where it answered", () => {
  const w = world();
  const raise = (key: string, text: string, verdicts?: ReadonlyMap<string, boolean>) =>
    w.shared((s) =>
      s.raiseCandidate({
        holder,
        proposal: body(key, text),
        chain: [chat],
        projectId: "app",
        verdicts,
      }),
    );
  raise("lint-a", "Always run the linter before pushing.");
  // Different words, same instruction: the model says so, and it is one item seen twice.
  expect(
    raise(
      "lint-b",
      "Lint your changes ahead of any push.",
      new Map([["Always run the linter before pushing.", true]]),
    ),
  ).toMatchObject({ key: "lint-a", seen: 2 });
  // Same words, but the model says they are not the same rule: two items.
  expect(
    raise(
      "lint-c",
      "Always run the linter before pushing.",
      new Map([["Always run the linter before pushing.", false]]),
    ),
  ).toMatchObject({ key: "lint-c", seen: 1 });
  expect(w.shared((s) => s.heldCandidates(holder))).toHaveLength(2);
});

/** A confirmed note in the workspace store, and the same for another project's store of the same file. */
const confirmed = (
  w: ReturnType<typeof world>,
  key: string,
  text: string,
  extra: Partial<Proposal> = {},
) =>
  w.shared((s) => {
    s.propose({ ...body(key, text), ...extra });
    s.review(key, s.list(true).find((n) => n.key === key)!.version, { kind: "confirm" });
  });

it("a model is shown only wording the proposing chat may see", () => {
  const w = world();
  confirmed(w, "ws-rule", "Run the linter before pushing.");
  confirmed(w, "proj-rule", "Name branches after the ticket.", {
    scope: "project",
  });
  confirmed(w, "codex-only", "Use apply_patch for edits.", { providers: ["codex"] });
  // Another project's note lives in the same file but is not this chat's to see.
  withNotes(w.files.shared, "elsewhere", w.state.now, (s) => {
    s.propose({ ...body("other-proj", "Keep the other project's secret plan."), scope: "project" });
    s.review("other-proj", s.list(true)[0]!.version, { kind: "confirm" });
  });
  w.shared((s) => {
    s.raiseCandidate({
      holder,
      proposal: body("mine", "Prefer small commits.", "personal"),
      chain: [chat],
      projectId: "app",
    });
    s.raiseCandidate({
      holder,
      proposal: body("held-ws", "Review before merging."),
      chain: [chat],
      projectId: "app",
    });
  });
  const texts = (scope: Proposal["scope"], driver: string | undefined) =>
    w.shared((s) => s.comparableTexts(holder, { scope, projectId: "app", driver }));
  const workspace = texts("workspace", "claude");
  expect(workspace).toEqual(
    expect.arrayContaining([
      "Run the linter before pushing.",
      "Name branches after the ticket.",
      "Review before merging.",
    ]),
  );
  // Another project, wording for another provider and Personal candidates stay out of a workspace proposal.
  expect(workspace).not.toContain("Keep the other project's secret plan.");
  expect(workspace).not.toContain("Use apply_patch for edits.");
  expect(workspace).not.toContain("Prefer small commits.");
  // The provider the note is for sees it; an unknown driver does not.
  expect(texts("workspace", "codex")).toContain("Use apply_patch for edits.");
  expect(texts("workspace", undefined)).not.toContain("Use apply_patch for edits.");
  // A Personal proposal sees Personal candidates; nothing else is added for it.
  expect(texts("personal", "claude")).toContain("Prefer small commits.");
});

it("a judged duplicate of a confirmed note goes to the orchestrator marked, never discarded", () => {
  const w = world();
  confirmed(w, "lint-rule", "Always run the linter before pushing.");
  const judged = new Map([["Always run the linter before pushing.", true]]);
  const raised = w.shared((s) =>
    s.raiseCandidate({
      holder,
      proposal: body("lint-new", "Lint your changes ahead of any push."),
      chain: [chat],
      projectId: "app",
      verdicts: judged,
    }),
  );
  expect(raised).toEqual({ key: "lint-new", seen: 1 });
  const held = w.shared((s) => s.heldCandidates(holder));
  expect(held.map((c) => [c.key, c.reason])).toEqual([
    ["lint-new", "Likely the same as lint-rule."],
  ]);
  // A word-overlap match with no model keeps the old answer: the note is already known.
  expect(
    w.shared((s) =>
      s.raiseCandidate({
        holder,
        proposal: body("lint-again", "Always run the linter before pushing."),
        chain: [chat],
        projectId: "app",
      }),
    ),
  ).toMatchObject({ key: "lint-rule", known: true });
});

it.effect(
  "a candidate marked as likely the same is dropped only with a reason, and can be restored",
  () =>
    Effect.gen(function* () {
      const w = world();
      confirmed(w, "lint-rule", "Always run the linter before pushing.");
      w.shared((s) =>
        s.raiseCandidate({
          holder,
          proposal: body("lint-new", "Lint your changes ahead of any push."),
          chain: [chat],
          projectId: "app",
          verdicts: new Map([["Always run the linter before pushing.", true]]),
        }),
      );
      const run = (input: Parameters<typeof triage>[3]) =>
        triage(
          w.raw,
          w.agent(true),
          { thread: holder as never, title: "Main", holder: holder },
          input,
        );
      const listed = yield* run({ action: "list" });
      expect(JSON.stringify(listed)).toContain("Likely the same as lint-rule.");
      expect(yield* Effect.flip(run({ action: "drop", key: "lint-new" }))).toMatchObject({
        message: expect.stringContaining("reason"),
      });
      yield* run({ action: "drop", key: "lint-new", reason: "Already covered by lint-rule." });
      const dropped = w.shared((s) => s.droppedCandidates(holder));
      expect(dropped.map((c) => [c.key, c.dropReason])).toEqual([
        ["lint-new", "Already covered by lint-rule."],
      ]);
      expect(w.shared((s) => s.droppedCandidate("lint-new", holder).reason)).toBe(
        "Likely the same as lint-rule.",
      );
    }),
);

it.effect("nothing reaches a judge model unless it passed the secret scan", () =>
  Effect.gen(function* () {
    const w = world();
    const asked: string[][] = [];
    yield* installRepeatJudge({
      driverOf: () => Effect.succeed("claude"),
      judge: (_thread, text, existing) =>
        Effect.sync(() => {
          asked.push([text, ...existing]);
          return new Map<string, boolean>();
        }),
    });
    confirmed(w, "lint-rule", "Always run the linter before pushing.");
    const route = {
      kind: "candidate",
      holderKey: holder,
      holder: holder as never,
      holderTitle: "Lead",
      step: chat,
      projectId: "app",
    } as const;
    // A text the scan refuses is never sent, and the proposal is refused too.
    const refused = yield* Effect.exit(
      propose(w.raw, route, body("leaky", "Use the key -----BEGIN PRIVATE KEY----- everywhere.")),
    );
    expect(refused._tag).toBe("Failure");
    expect(asked).toEqual([]);
    // A clean text is sent, with only wording that is clean too.
    yield* propose(w.raw, route, body("clean", "Lint before any push."));
    expect(asked).toEqual([["Lint before any push.", "Always run the linter before pushing."]]);
  }).pipe(Effect.scoped),
);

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
      triage(
        w.raw,
        w.agent(true),
        { thread: holder as never, title: "Main", holder: holder },
        input,
      );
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
        triage(
          w.raw,
          chatAgent,
          { thread: "chat-1" as never, title: "Chat", holder: "role" },
          { action: "list" },
        ),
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
      triage(
        w.raw,
        w.agent(true),
        { thread: holder as never, title: "Main", holder: holder },
        input,
      );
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
        triage(
          w.raw,
          w.agent(true),
          { thread: holder as never, title: "Main", holder: holder },
          input,
        );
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
            { thread: holder as never, title: "Main", holder: holder },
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

const self = (thread: string, holderKey: string) => ({
  thread: thread as never,
  title: "Lead",
  holder: holderKey,
});

it("holds a candidate for the role, so a reassigned orchestrator inherits what was held", () => {
  const w = world();
  w.shared((s) =>
    s.raiseCandidate({
      holder: "main",
      proposal: body("a", "Use pnpm."),
      chain: [chat],
      projectId: "app",
    }),
  );
  // The same role, given to another thread, reads the same candidates; another role reads none.
  expect(w.shared((s) => s.heldCandidates("main").map((c) => c.key))).toEqual(["a"]);
  expect(w.shared((s) => s.heldCandidates("project:app"))).toEqual([]);
  expect(roleKey(true, "app")).toBe("main");
  expect(roleKey(false, "app")).toBe("project:app");
});

it.effect("a reassigned orchestrator thread triages what the role held", () =>
  Effect.gen(function* () {
    const w = world();
    w.shared((s) =>
      s.raiseCandidate({
        holder: "main",
        proposal: body("a", "Use pnpm."),
        chain: [chat],
        projectId: "app",
      }),
    );
    const listed = yield* triage(w.raw, w.agent(true), self("a-new-main-thread", "main"), {
      action: "list",
    });
    expect(listed).toMatchObject({ candidates: [{ key: "a" }] });
  }),
);

it("keeps the same wording from two projects as two destinations, and one project's repeat as one", () => {
  const w = world();
  const raise = (key: string, projectId: string, scope: Proposal["scope"] = "project") =>
    w.shared((s) =>
      s.raiseCandidate({
        holder: "main",
        proposal: body(key, "Deploy with the staging script.", scope),
        chain: [chat],
        projectId,
      }),
    );
  expect(raise("deploy-a", "app-a")).toMatchObject({ key: "deploy-a", seen: 1 });
  expect(raise("deploy-b", "app-b")).toMatchObject({ key: "deploy-b", seen: 1 });
  // The same project and layer is one item seen twice.
  expect(raise("deploy-a2", "app-a")).toMatchObject({ key: "deploy-a", seen: 2 });
  // The same words for the workspace are a third destination.
  expect(raise("deploy-w", "app-a", "workspace")).toMatchObject({ key: "deploy-w", seen: 1 });
  expect(w.shared((s) => s.heldCandidates("main").map((c) => c.key))).toEqual([
    "deploy-a",
    "deploy-b",
    "deploy-w",
  ]);
});

it.effect("refuses to merge candidates that go to different places", () =>
  Effect.gen(function* () {
    const w = world();
    for (const [key, projectId] of [
      ["x-a", "app-a"],
      ["x-b", "app-b"],
    ] as const)
      w.shared((s) =>
        s.raiseCandidate({
          holder: "main",
          proposal: body(key, "Deploy with the staging script.", "project"),
          chain: [chat],
          projectId,
        }),
      );
    const merged = yield* Effect.flip(
      triage(w.raw, w.agent(true), self("t", "main"), {
        action: "merge",
        key: "x-a",
        into: "x-b",
      }).pipe(Effect.catchCause(() => Effect.fail("refused"))),
    );
    expect(merged).toBe("refused");
    expect(w.shared((s) => s.heldCandidates("main"))).toHaveLength(2);
  }),
);

it.effect("refuses a forward of a candidate dropped or rewritten since it was read", () =>
  Effect.gen(function* () {
    const w = world();
    const raise = (key: string) =>
      w.shared((s) =>
        s.raiseCandidate({
          holder: "main",
          proposal: body(key, "Keep it small."),
          chain: [chat],
          projectId: "app",
        }),
      );
    raise("k1");
    const read = w.shared((s) => s.candidate("k1", "main"));
    // Another step rewrote it after it was read.
    w.shared((s) => s.rewriteCandidate("k1", "main", "Keep it very small."));
    const stale = yield* Effect.flip(
      forwardCandidate(w.raw, {
        candidate: read,
        from: "held",
        holder: "main",
        chain: [chat],
        reason: "r",
        scope: "workspace",
      }).pipe(Effect.catchCause(() => Effect.fail("stale"))),
    );
    expect(stale).toBe("stale");
    expect(w.shared((s) => s.list(true, true))).toEqual([]);
    expect(w.shared((s) => s.candidate("k1", "main").text)).toBe("Keep it very small.");
    // A drop since the read refuses too, and the dropped one stays dropped.
    raise("k2");
    const old = w.shared((s) => s.candidate("k2", "main"));
    w.shared((s) => s.dropCandidate("k2", "main", "Not worth it."));
    expect(
      yield* Effect.flip(
        forwardCandidate(w.raw, {
          candidate: old,
          from: "held",
          holder: "main",
          chain: [chat],
          reason: "r",
          scope: "workspace",
        }).pipe(Effect.catchCause(() => Effect.fail("stale"))),
      ),
    ).toBe("stale");
    expect(w.shared((s) => s.droppedCandidates().map((c) => c.key))).toEqual(["k2"]);
    expect(w.shared((s) => s.list(true, true))).toEqual([]);
  }),
);

it.effect("finishes a Personal forward a restart interrupted, leaving exactly one record", () =>
  Effect.gen(function* () {
    const w = world();
    w.shared((s) =>
      s.raiseCandidate({
        holder: "main",
        proposal: body("habit", "Answer in plain language.", "personal"),
        chain: [chat],
        projectId: "app",
      }),
    );
    const read = w.shared((s) => s.candidate("habit", "main"));
    // The claim was made and the process stopped: the candidate is `forwarding`, which no one can change.
    w.shared((s) =>
      s.claimForward({
        key: "habit",
        from: "held",
        version: read.version,
        holder: "main",
        chain: [chat],
        reason: "A habit.",
        scope: "personal",
      }),
    );
    expect(w.shared((s) => s.heldCandidates("main"))).toEqual([]);
    expect(() => w.shared((s) => s.dropCandidate("habit", "main", "late"))).toThrow();
    expect(w.own((s) => s.list(true, true))).toEqual([]);
    // After a restart the next orchestrator access completes it. Running it twice changes nothing.
    yield* recoverForwards(w.raw);
    yield* recoverForwards(w.raw);
    expect(w.own((s) => s.list(true, true).map((n) => [n.key, n.scope]))).toEqual([
      ["habit", "personal"],
    ]);
    expect(w.shared((s) => s.pendingForwards())).toEqual([]);
    expect(w.shared((s) => s.list(false))).toEqual([]);
    // A crash after the Personal write but before the clear is finished the same way.
    w.shared((s) =>
      s.raiseCandidate({
        holder: "main",
        proposal: body("habit-2", "Prefer small patches.", "personal"),
        chain: [chat],
        projectId: "app",
      }),
    );
    const second = w.shared((s) => s.candidate("habit-2", "main"));
    const claimed = w.shared((s) =>
      s.claimForward({
        key: "habit-2",
        from: "held",
        version: second.version,
        holder: "main",
        chain: [chat],
        reason: "r",
        scope: "personal",
      }),
    );
    w.own((s) => s.acceptForwarded(claimed));
    yield* recoverForwards(w.raw);
    expect(w.own((s) => s.list(true, true).map((n) => n.key)).toSorted()).toEqual([
      "habit",
      "habit-2",
    ]);
    expect(w.shared((s) => s.pendingForwards())).toEqual([]);
  }),
);

it("serves dropped candidates only for the queue asked: one project's never reach another's", () => {
  const w = world();
  for (const [key, holder, projectId] of [
    ["a1", "project:app-a", "app-a"],
    ["b1", "project:app-b", "app-b"],
    ["m1", "main", "app-a"],
  ] as const)
    w.shared((s) => {
      s.raiseCandidate({
        holder,
        proposal: body(key, "Wording " + key + " is unique to " + key + "."),
        chain: [chat],
        projectId,
      });
      s.dropCandidate(key, holder, "No.");
    });
  const keys = (holder?: string) =>
    w.shared((s) =>
      s
        .droppedCandidates(holder)
        .map((c) => c.key)
        .toSorted(),
    );
  expect(keys("project:app-a")).toEqual(["a1"]);
  expect(keys("project:app-b")).toEqual(["b1"]);
  // The main orchestrator's queue covers every project; a project's covers only its own.
  expect(keys(undefined)).toEqual(["a1", "b1", "m1"]);
  expect(() => w.shared((s) => s.droppedCandidate("b1", "project:app-a"))).toThrow("gone");
});
