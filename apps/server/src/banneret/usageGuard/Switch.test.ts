import { assert, it } from "@effect/vitest";
import {
  noUsageSwitchOptions,
  ProviderInstanceId,
  type ModelSelection,
  type ServerProvider,
  type UsageSwitchOptions,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import { emptyGuardData, type GuardData, type GuardInputs } from "./evaluate.ts";
import { makeUsageGuard } from "./Service.ts";
import type { PortProject, SwitchPorts } from "./switching.ts";
import type { PlanThread } from "./switchPlan.ts";
import { LATER_RESET, RESET, T0, limits, provider } from "./fixtures.testkit.ts";

const PERSONAL = "personal";
const COMPANY = "company";
const pick = (instance: string, model = "model"): ModelSelection => ({
  instanceId: ProviderInstanceId.make(instance),
  model,
});
const claude = (percent: number, resetsAt: string = RESET) =>
  provider("claude", "claude", limits(percent, resetsAt));
const codex = provider("codex", "codex", limits(10));
const cursor = provider("cursor", "cursor", limits(10));
const options = (change: Partial<UsageSwitchOptions>): UsageSwitchOptions => ({
  ...noUsageSwitchOptions,
  ...change,
});

/** A small model of projects and chats in two workspaces, with every change recorded. */
const world = (providers: ReadonlyArray<ServerProvider> = [claude(10), codex, cursor]) =>
  Effect.gen(function* () {
    const inputs = yield* Ref.make<GuardInputs>({
      providers,
      policies: {},
      scopes: [PERSONAL, COMPANY].map((key) => ({
        key,
        name: key,
        uses: () => true,
      })),
    });
    const stored = yield* Ref.make<GuardData>(emptyGuardData);
    const projects = new Map<string, PortProject & { workspace: string }>([
      [
        "p1",
        {
          id: "p1",
          title: "One",
          effective: pick("claude"),
          own: pick("claude"),
          workspace: PERSONAL,
        },
      ],
      ["p2", { id: "p2", title: "Two", effective: pick("claude"), own: null, workspace: PERSONAL }],
      [
        "p3",
        {
          id: "p3",
          title: "Three",
          effective: pick("codex"),
          own: pick("codex"),
          workspace: PERSONAL,
        },
      ],
      [
        "c1",
        {
          id: "c1",
          title: "Company one",
          effective: pick("claude"),
          own: pick("claude"),
          workspace: COMPANY,
        },
      ],
    ]);
    const threads = new Map<string, PlanThread & { workspace: string }>([
      [
        "t-idle",
        {
          id: "t-idle",
          title: "Idle",
          modelSelection: pick("claude"),
          running: false,
          orchestrator: false,
          workspace: PERSONAL,
        },
      ],
      [
        "t-run",
        {
          id: "t-run",
          title: "Running",
          modelSelection: pick("claude"),
          running: true,
          orchestrator: false,
          workspace: PERSONAL,
        },
      ],
      [
        "t-orch",
        {
          id: "t-orch",
          title: "Orchestrator",
          modelSelection: pick("claude"),
          running: false,
          orchestrator: true,
          workspace: PERSONAL,
        },
      ],
      [
        "t-codex",
        {
          id: "t-codex",
          title: "Codex chat",
          modelSelection: pick("codex"),
          running: false,
          orchestrator: false,
          workspace: PERSONAL,
        },
      ],
      [
        "t-co",
        {
          id: "t-co",
          title: "Company chat",
          modelSelection: pick("claude"),
          running: false,
          orchestrator: false,
          workspace: COMPANY,
        },
      ],
    ]);
    const calls: string[] = [];
    const projectKeys: string[] = [];
    let unusable = new Set<string>();
    const failing = new Set<string>();
    const ports: SwitchPorts = {
      projects: (ws) => Effect.succeed([...projects.values()].filter((p) => p.workspace === ws)),
      threads: (ws) => Effect.succeed([...threads.values()].filter((t) => t.workspace === ws)),
      setProjectDefault: (id, selection, key) =>
        Effect.sync(() => {
          if (failing.has(id)) return false;
          const project = projects.get(id)!;
          projects.set(id, { ...project, own: selection, effective: selection ?? pick("claude") });
          calls.push(`project ${id} -> ${selection?.instanceId ?? "inherit"}`);
          projectKeys.push(key);
          return true;
        }),
      switchThread: (id, selection) =>
        Effect.sync(() => {
          threads.set(id, { ...threads.get(id)!, modelSelection: selection });
          calls.push(`thread ${id} -> ${selection.instanceId}`);
          return true;
        }),
      usable: (selection) => Effect.succeed(!unusable.has(selection.instanceId)),
      defaultFallbacks: Effect.succeed([pick("codex")]),
    };
    const build = () =>
      makeUsageGuard({
        inputs: Ref.get(inputs),
        storage: { load: Ref.get(stored), save: (data) => Ref.set(stored, data) },
        workspaceOf: () => Effect.succeed(PERSONAL),
        ports,
      });
    const guard = yield* build();
    yield* TestClock.setTime(T0);
    return {
      guard,
      build,
      stored,
      failing,
      projects,
      threads,
      calls,
      projectKeys,
      setProviders: (next: ReadonlyArray<ServerProvider>) =>
        Ref.update(inputs, (current) => ({ ...current, providers: next })),
      makeUnusable: (instance: string) => {
        unusable = new Set([...unusable, instance]);
      },
    };
  });

/** Turns the guard on for claude with a Switch threshold, sets the workspace, and crosses it. */
type World = Effect.Success<ReturnType<typeof world>>;

const crossed = (
  w: World,
  workspace: { fallbacks?: ModelSelection[]; options?: Partial<UsageSwitchOptions> } = {},
) =>
  Effect.gen(function* () {
    yield* w.guard.evaluate;
    yield* w.guard.set({ accountKey: "claude", enabled: true, thresholds: { switch: 90 } });
    yield* w.guard.setWorkspace({
      workspaceId: PERSONAL,
      fallbacks: workspace.fallbacks ?? [],
      options: options(workspace.options ?? {}),
    });
    yield* w.setProviders([claude(95), codex, cursor]);
    yield* w.guard.evaluate;
  });
// The tests read nested optional fields of the status freely.
const switchOf = (status: any, ws = PERSONAL) =>
  status.accounts
    .find((account: any) => account.accountKey === "claude")
    ?.workspaces.find((view: any) => view.workspaceId === ws);

/** A decision made in the orchestrator's thread; an approval names the preview the status shows. */
const act = (w: World, action: "approve" | "decline" | "undo", extra: object = {}) =>
  Effect.gen(function* () {
    const id =
      action === "approve" ? switchOf(yield* w.guard.status)?.switch?.preview?.id : undefined;
    return yield* w.guard.act({
      accountKey: "claude",
      workspaceId: PERSONAL,
      action,
      threadId: "t-orch",
      ...(id ? { previewId: id } : {}),
      ...extra,
    });
  });

it.effect("proposes a switch at the threshold with a preview, and moves nothing yet", () =>
  Effect.gen(function* () {
    const w = yield* world();
    yield* crossed(w, { options: { runningChats: true } });
    const view = switchOf(yield* w.guard.status);
    assert.strictEqual(view.switch.status, "awaiting");
    const preview = view.switch.preview;
    assert.strictEqual(preview.target.instanceId, "codex");
    assert.deepStrictEqual(
      preview.projects.map((p: any) => p.projectId),
      ["p1", "p2"],
    );
    assert.deepStrictEqual(
      preview.chats.map((c: any) => [c.threadId, c.when]),
      [
        ["t-idle", "now"],
        ["t-run", "after_turn"],
      ],
    );
    assert.deepStrictEqual(
      preview.staying.map((s: any) => [s.threadId, s.reason]),
      [["t-orch", "orchestrator"]],
    );
    assert.deepStrictEqual(w.calls, []);
    assert.strictEqual((yield* w.guard.status).events.at(-1)?.kind, "switch");
  }),
);

it.effect("moves projects and chats on approval, running chats after their turn", () =>
  Effect.gen(function* () {
    const w = yield* world();
    yield* crossed(w, { options: { runningChats: true } });
    yield* act(w, "approve");
    assert.strictEqual(w.projects.get("p1")!.own?.instanceId, "codex");
    assert.strictEqual(w.projects.get("p2")!.own?.instanceId, "codex");
    assert.strictEqual(w.projects.get("p3")!.own?.instanceId, "codex");
    assert.strictEqual(w.threads.get("t-idle")!.modelSelection.instanceId, "codex");
    assert.strictEqual(w.threads.get("t-run")!.modelSelection.instanceId, "claude");
    assert.strictEqual(w.threads.get("t-orch")!.modelSelection.instanceId, "claude");
    const view = switchOf(yield* w.guard.status);
    assert.strictEqual(view.state, "switched");
    assert.deepStrictEqual(view.switch.moved, {
      projects: 2,
      chats: 1,
      pendingChats: 1,
      skipped: 0,
      failed: 0,
    });
    // Its turn ends, and then it switches.
    w.threads.set("t-run", { ...w.threads.get("t-run")!, running: false });
    yield* w.guard.runEnded("t-run");
    assert.strictEqual(w.threads.get("t-run")!.modelSelection.instanceId, "codex");
    assert.deepStrictEqual(switchOf(yield* w.guard.status).switch.moved, {
      projects: 2,
      chats: 2,
      pendingChats: 0,
      skipped: 0,
      failed: 0,
    });
  }),
);

it.effect("leaves every other workspace alone", () =>
  Effect.gen(function* () {
    const w = yield* world();
    yield* crossed(w, { options: { runningChats: true } });
    yield* act(w, "approve");
    assert.strictEqual(w.projects.get("c1")!.own?.instanceId, "claude");
    assert.strictEqual(w.threads.get("t-co")!.modelSelection.instanceId, "claude");
  }),
);

it.effect("takes the first usable fallback in the workspace's own order", () =>
  Effect.gen(function* () {
    const w = yield* world();
    w.makeUnusable("codex");
    yield* crossed(w, { fallbacks: [pick("claude"), pick("codex"), pick("cursor", "auto")] });
    const preview = switchOf(yield* w.guard.status).switch.preview;
    // The account's own entry and the unusable one are skipped.
    assert.strictEqual(preview.target.instanceId, "cursor");
  }),
);

it.effect("starts from the saved fallback model when the list is empty", () =>
  Effect.gen(function* () {
    const w = yield* world();
    yield* crossed(w);
    assert.strictEqual(switchOf(yield* w.guard.status).switch.preview.target.instanceId, "codex");
  }),
);

it.effect("reports no fallback when none can take the work, and moves nothing", () =>
  Effect.gen(function* () {
    const w = yield* world();
    w.makeUnusable("codex");
    yield* crossed(w);
    const view = switchOf(yield* w.guard.status);
    assert.strictEqual(view.switch.status, "unavailable");
    assert.strictEqual(view.switch.preview.target, null);
    const refused = yield* Effect.flip(act(w, "approve"));
    assert.strictEqual(refused.code, "no_switch");
    assert.deepStrictEqual(w.calls, []);
  }),
);

it.effect("includes the orchestrator only when asked", () =>
  Effect.gen(function* () {
    const w = yield* world();
    yield* crossed(w, { options: { orchestrator: true } });
    const preview = switchOf(yield* w.guard.status).switch.preview;
    assert.deepStrictEqual(
      preview.chats.map((c: any) => c.threadId),
      ["t-orch"],
    );
    yield* act(w, "approve");
    assert.strictEqual(w.threads.get("t-orch")!.modelSelection.instanceId, "codex");
    assert.strictEqual(w.threads.get("t-idle")!.modelSelection.instanceId, "claude");
  }),
);

it.effect(
  "keeps a Claude subscription in place even with Without asking and a healthy fallback",
  () =>
    Effect.gen(function* () {
      const subscription = (percent: number) =>
        provider("claude", "claudeAgent", limits(percent, RESET));
      const w = yield* world([subscription(10), codex, cursor]);
      yield* w.guard.evaluate;
      yield* w.guard.set({ accountKey: "claude", enabled: true, thresholds: { switch: 90 } });
      yield* w.guard.setWorkspace({
        workspaceId: PERSONAL,
        fallbacks: [pick("codex")],
        options: options({
          withoutAsking: true,
          runningChats: true,
          orchestrator: true,
          switchBack: true,
        }),
      });
      yield* w.setProviders([subscription(95), codex, cursor]);
      yield* w.guard.evaluate;
      yield* w.guard.runEnded("t-running");
      assert.deepStrictEqual(w.calls, []);
      assert.strictEqual(w.projects.get("p1")!.own?.instanceId, "claude");
      assert.strictEqual(switchOf(yield* w.guard.status)?.switch?.status, "unavailable");
    }),
);

it.effect("applies without a card when Without asking is on", () =>
  Effect.gen(function* () {
    const w = yield* world();
    yield* crossed(w, { options: { withoutAsking: true, runningChats: true } });
    const view = switchOf(yield* w.guard.status);
    assert.strictEqual(view.switch.status, "applied");
    assert.strictEqual(w.projects.get("p1")!.own?.instanceId, "codex");
  }),
);

it.effect("uses fresh receipt keys for two switches with the same reset time", () =>
  Effect.gen(function* () {
    const usage = (first: number, second: number) =>
      provider("claude", "claude", {
        ...limits(first),
        windows: [
          { id: "session", kind: "session", label: "Session", usedPercent: first, resetsAt: RESET },
          { id: "weekly", kind: "weekly", label: "Weekly", usedPercent: second, resetsAt: RESET },
        ],
      });
    const w = yield* world([usage(10, 10), codex, cursor]);
    yield* w.guard.evaluate;
    yield* w.guard.set({ accountKey: "claude", enabled: true, thresholds: { switch: 90 } });
    yield* w.setProviders([usage(95, 10), codex, cursor]);
    yield* w.guard.evaluate;
    yield* approve(w);
    const first = w.projectKeys[0]!;
    yield* act(w, "undo");
    assert.strictEqual(w.projectKeys[2], first + ":undo");
    yield* w.setProviders([usage(95, 96), codex, cursor]);
    yield* w.guard.evaluate;
    yield* approve(w);
    const second = w.projectKeys[4]!;
    assert.ok(second);
    assert.notStrictEqual(second, first);
    assert.ok(second.includes(RESET) && first.includes(RESET));
    assert.strictEqual(
      (yield* Ref.get(w.stored)).switches["claude"]?.[PERSONAL]?.applyNonce,
      second.split(":").at(-1),
    );
  }),
);

it.effect("keeps Don't switch declined for the rest of the usage window", () =>
  Effect.gen(function* () {
    const w = yield* world();
    yield* crossed(w);
    yield* act(w, "decline");
    assert.strictEqual(switchOf(yield* w.guard.status).switch.status, "declined");
    // More usage in the same window does not ask again, and approving is refused.
    yield* w.setProviders([claude(99), codex, cursor]);
    yield* w.guard.evaluate;
    assert.strictEqual(switchOf(yield* w.guard.status).switch.status, "declined");
    const refused = yield* Effect.flip(act(w, "approve"));
    assert.strictEqual(refused.code, "declined");
    assert.deepStrictEqual(w.calls, []);
    // The next window arms again.
    yield* TestClock.setTime(Date.parse(RESET) + 1);
    yield* w.setProviders([claude(5, LATER_RESET), codex, cursor]);
    yield* w.guard.evaluate;
    assert.strictEqual(switchOf(yield* w.guard.status).switch, undefined);
    yield* w.setProviders([claude(95, LATER_RESET), codex, cursor]);
    yield* w.guard.evaluate;
    assert.strictEqual(switchOf(yield* w.guard.status).switch.status, "awaiting");
  }),
);

it.effect("undoes exactly what the switch moved", () =>
  Effect.gen(function* () {
    const w = yield* world();
    yield* crossed(w, { options: { runningChats: true } });
    yield* act(w, "approve");
    // Someone changes p2 afterwards: Undo leaves their choice alone.
    w.projects.set("p2", {
      ...w.projects.get("p2")!,
      own: pick("cursor"),
      effective: pick("cursor"),
    });
    yield* act(w, "undo");
    assert.strictEqual(w.projects.get("p1")!.own?.instanceId, "claude");
    assert.strictEqual(w.projects.get("p2")!.own?.instanceId, "cursor");
    // p3 was never on the account, so the switch did not move it, and Undo does not touch it.
    assert.strictEqual(w.projects.get("p3")!.own?.instanceId, "codex");
    assert.strictEqual(w.threads.get("t-idle")!.modelSelection.instanceId, "claude");
    // The record stays, with what was restored and what was left alone.
    assert.strictEqual(switchOf(yield* w.guard.status).switch.status, "undone");
    assert.strictEqual(switchOf(yield* w.guard.status).state, "warned");
  }),
);

it.effect("restores a project that inherited the machine's default to inheriting again", () =>
  Effect.gen(function* () {
    const w = yield* world();
    yield* crossed(w);
    yield* act(w, "approve");
    yield* act(w, "undo");
    assert.strictEqual(w.projects.get("p2")!.own, null);
  }),
);

it.effect("switches back by itself when the window resets, if asked", () =>
  Effect.gen(function* () {
    const w = yield* world();
    yield* crossed(w, { options: { switchBack: true, withoutAsking: true } });
    assert.strictEqual(w.projects.get("p1")!.own?.instanceId, "codex");
    yield* TestClock.setTime(Date.parse(RESET) + 1);
    yield* w.setProviders([claude(5, LATER_RESET), codex, cursor]);
    yield* w.guard.evaluate;
    assert.strictEqual(w.projects.get("p1")!.own?.instanceId, "claude");
    assert.strictEqual(switchOf(yield* w.guard.status).switch.status, "undone");
  }),
);

it.effect("stays switched after the reset when switch back is off, and Undo still works", () =>
  Effect.gen(function* () {
    const w = yield* world();
    yield* crossed(w, { options: { withoutAsking: true } });
    yield* TestClock.setTime(Date.parse(RESET) + 1);
    yield* w.setProviders([claude(5, LATER_RESET), codex, cursor]);
    yield* w.guard.evaluate;
    assert.strictEqual(w.projects.get("p1")!.own?.instanceId, "codex");
    assert.strictEqual(switchOf(yield* w.guard.status).switch.status, "applied");
    yield* act(w, "undo");
    assert.strictEqual(w.projects.get("p1")!.own?.instanceId, "claude");
  }),
);

it.effect("switches a waiting chat on the next pass when its turn has already ended", () =>
  Effect.gen(function* () {
    const w = yield* world();
    yield* crossed(w, { options: { runningChats: true } });
    yield* act(w, "approve");
    w.threads.set("t-run", { ...w.threads.get("t-run")!, running: false });
    yield* w.guard.evaluate;
    assert.strictEqual(w.threads.get("t-run")!.modelSelection.instanceId, "codex");
  }),
);

it.effect("refuses to approve when nothing is waiting", () =>
  Effect.gen(function* () {
    const w = yield* world();
    yield* w.guard.evaluate;
    const refused = yield* Effect.flip(act(w, "approve"));
    assert.strictEqual(refused.code, "no_switch");
  }),
);

it.effect("previews what a switch would move for the tool", () =>
  Effect.gen(function* () {
    const w = yield* world();
    yield* w.guard.evaluate;
    yield* w.guard.set({ accountKey: "claude", enabled: true, thresholds: { switch: 90 } });
    yield* w.guard.setWorkspace({
      workspaceId: PERSONAL,
      fallbacks: [],
      options: options({ runningChats: true }),
    });
    const result = yield* w.guard.previewSwitch(PERSONAL);
    assert.strictEqual(result.accountKey, "claude");
    assert.strictEqual(result.status, "none");
    assert.deepStrictEqual(
      result.preview.projects.map((p) => p.projectId),
      ["p1", "p2"],
    );
  }),
);

const pickWith = (instance: string, effort: string): ModelSelection => ({
  ...pick(instance),
  options: [{ id: "effort", value: effort }],
});
const approve = (w: World) => act(w, "approve");

it.effect("approves exactly the preview that was shown, and refuses a changed one", () =>
  Effect.gen(function* () {
    const w = yield* world();
    yield* crossed(w, { options: { runningChats: true } });
    const shown = switchOf(yield* w.guard.status).switch.preview;
    // A project joins the account's work after the preview was made.
    w.projects.set("p4", {
      id: "p4",
      title: "Four",
      effective: pick("claude"),
      own: pick("claude"),
      workspace: PERSONAL,
    });
    const refused = yield* Effect.flip(approve(w));
    assert.strictEqual(refused.code, "preview_changed");
    assert.strictEqual(refused.message, "Preview changed, review again.");
    assert.deepStrictEqual(w.calls, []);
    // The record now shows the new preview, and approving that one moves its projects.
    const again = switchOf(yield* w.guard.status).switch.preview;
    assert.notStrictEqual(again.id, shown.id);
    yield* approve(w);
    assert.strictEqual(w.projects.get("p4")!.own?.instanceId, "codex");
  }),
);

it.effect("refuses an approval of a preview other than the current one", () =>
  Effect.gen(function* () {
    const w = yield* world();
    yield* crossed(w);
    const refused = yield* Effect.flip(act(w, "approve", { previewId: "not-this-one" }));
    assert.strictEqual(refused.code, "preview_changed");
    assert.deepStrictEqual(w.calls, []);
  }),
);

it.effect("refuses an approval that names no preview", () =>
  Effect.gen(function* () {
    const w = yield* world();
    yield* crossed(w);
    const refused = yield* Effect.flip(
      w.guard.act({
        accountKey: "claude",
        workspaceId: PERSONAL,
        action: "approve",
        threadId: "t-orch",
      }),
    );
    assert.strictEqual(refused.code, "preview_required");
    assert.deepStrictEqual(w.calls, []);
    assert.strictEqual(switchOf(yield* w.guard.status).switch.status, "awaiting");
  }),
);

it.effect("refuses a decision made from a thread that is not in the workspace", () =>
  Effect.gen(function* () {
    const w = yield* world();
    yield* crossed(w);
    for (const action of ["approve", "decline", "undo"] as const) {
      // t-co belongs to the company workspace, and no-such is no thread at all.
      for (const threadId of ["t-co", "no-such"]) {
        const refused = yield* Effect.flip(act(w, action, { threadId }));
        assert.strictEqual(refused.code, "not_in_workspace");
      }
    }
    assert.deepStrictEqual(w.calls, []);
    assert.strictEqual(switchOf(yield* w.guard.status).switch.status, "awaiting");
    // The same workspace's own thread decides.
    yield* act(w, "approve", { threadId: "t-idle" });
    assert.strictEqual(w.projects.get("p1")!.own?.instanceId, "codex");
  }),
);

it.effect("refuses an approval after the fallback list changed", () =>
  Effect.gen(function* () {
    const w = yield* world();
    yield* crossed(w, { fallbacks: [pick("codex")] });
    yield* w.guard.setWorkspace({
      workspaceId: PERSONAL,
      fallbacks: [pick("cursor", "auto")],
      options: options({}),
    });
    const refused = yield* Effect.flip(approve(w));
    assert.strictEqual(refused.code, "preview_changed");
    assert.deepStrictEqual(w.calls, []);
  }),
);

const twoWindows = (first: number, second: number, resetsAt = RESET) =>
  provider("claude", "claude", {
    ...limits(first, resetsAt),
    windows: [
      { id: "session", kind: "session", label: "Session", usedPercent: first, resetsAt },
      { id: "weekly", kind: "weekly", label: "Weekly", usedPercent: second, resetsAt: LATER_RESET },
    ],
  });

it.effect("keeps Don't switch declined when another window crosses in the same period", () =>
  Effect.gen(function* () {
    const w = yield* world([twoWindows(10, 10), codex, cursor]);
    yield* w.guard.evaluate;
    yield* w.guard.set({ accountKey: "claude", enabled: true, thresholds: { switch: 90 } });
    yield* w.setProviders([twoWindows(95, 10), codex, cursor]);
    yield* w.guard.evaluate;
    yield* act(w, "decline");
    // The weekly window crosses too: no new card, still declined.
    yield* w.setProviders([twoWindows(95, 96), codex, cursor]);
    yield* w.guard.evaluate;
    assert.strictEqual(switchOf(yield* w.guard.status).switch.status, "declined");
    assert.strictEqual((yield* Effect.flip(approve(w))).code, "declined");
    assert.deepStrictEqual(w.calls, []);
  }),
);

it.effect("leaves a project alone on Undo when only its model options changed", () =>
  Effect.gen(function* () {
    const w = yield* world();
    yield* crossed(w, { fallbacks: [pickWith("codex", "high")] });
    yield* approve(w);
    assert.strictEqual(w.projects.get("p1")!.own?.options?.[0]?.value, "high");
    // A person raises the effort afterwards: the same provider and model, other options.
    w.projects.set("p1", { ...w.projects.get("p1")!, own: pickWith("codex", "max") });
    yield* act(w, "undo");
    assert.strictEqual(w.projects.get("p1")!.own?.options?.[0]?.value, "max");
    assert.strictEqual(w.projects.get("p2")!.own, null);
  }),
);

it.effect("skips a waiting chat that a person changed or that left the workspace", () =>
  Effect.gen(function* () {
    const w = yield* world();
    yield* crossed(w, { options: { runningChats: true } });
    yield* approve(w);
    // The running chat's turn ends, but a person already chose another model for it.
    w.threads.set("t-run", {
      ...w.threads.get("t-run")!,
      running: false,
      modelSelection: pick("cursor", "auto"),
    });
    yield* w.guard.runEnded("t-run");
    assert.strictEqual(w.threads.get("t-run")!.modelSelection.instanceId, "cursor");
    const view = switchOf(yield* w.guard.status);
    assert.deepStrictEqual(view.switch.moved.skipped, 1);
    assert.deepStrictEqual(view.switch.moved.pendingChats, 0);
  }),
);

it.effect("skips a waiting chat that moved to another workspace", () =>
  Effect.gen(function* () {
    const w = yield* world();
    yield* crossed(w, { options: { runningChats: true } });
    yield* approve(w);
    w.threads.set("t-run", { ...w.threads.get("t-run")!, running: false, workspace: COMPANY });
    yield* w.guard.runEnded("t-run");
    assert.strictEqual(w.threads.get("t-run")!.modelSelection.instanceId, "claude");
    assert.strictEqual(switchOf(yield* w.guard.status).switch.moved.skipped, 1);
  }),
);

it.effect("finishes a switch that a restart interrupted, without redoing what landed", () =>
  Effect.gen(function* () {
    const w = yield* world();
    yield* crossed(w);
    yield* approve(w);
    // Written down as the process died: p1 landed, p2 was still planned.
    yield* Ref.update(w.stored, (data) => {
      const record = data.switches["claude"]![PERSONAL]!;
      return {
        ...data,
        switches: {
          claude: {
            [PERSONAL]: {
              ...record,
              status: "applying" as const,
              moved: {
                ...record.moved!,
                projects: record.moved!.projects.map((entry) =>
                  entry.projectId === "p2" ? { ...entry, state: "planned" as const } : entry,
                ),
              },
            },
          },
        },
      };
    });
    w.projects.set("p2", { ...w.projects.get("p2")!, own: null });
    const firstKey = w.projectKeys[0];
    w.calls.length = 0;
    w.projectKeys.length = 0;
    const restarted = yield* w.build();
    yield* restarted.evaluate;
    assert.deepStrictEqual(w.calls, ["project p2 -> codex"]);
    assert.deepStrictEqual(w.projectKeys, [firstKey]);
    const record = (yield* Ref.get(w.stored)).switches["claude"]![PERSONAL]!;
    assert.strictEqual(record.status, "applied");
  }),
);

it.effect("writes the plan down before the first move", () =>
  Effect.gen(function* () {
    const w = yield* world();
    yield* crossed(w);
    // The first move is refused: the record shows what was planned and what failed, not nothing.
    w.failing.add("p1");
    yield* approve(w);
    const record = (yield* Ref.get(w.stored)).switches["claude"]![PERSONAL]!;
    assert.strictEqual(record.status, "applied");
    assert.deepStrictEqual(
      record.moved!.projects.map((entry) => [entry.projectId, entry.state]),
      [
        ["p1", "failed"],
        ["p2", "done"],
      ],
    );
    assert.strictEqual(switchOf(yield* w.guard.status).switch.moved.failed, 1);
  }),
);

it.effect("keeps the record, with the failed restore, when Undo cannot put a project back", () =>
  Effect.gen(function* () {
    const w = yield* world();
    yield* crossed(w);
    yield* approve(w);
    w.failing.add("p1");
    yield* act(w, "undo");
    const view = switchOf(yield* w.guard.status);
    assert.strictEqual(view.switch.status, "undone");
    assert.strictEqual(view.switch.moved.failed, 1);
    assert.strictEqual(w.projects.get("p1")!.own?.instanceId, "codex");
    assert.strictEqual(w.projects.get("p2")!.own, null);
    // It stays after the window ends, until the person has seen it.
    yield* TestClock.setTime(Date.parse(RESET) + 1);
    yield* w.setProviders([claude(5, LATER_RESET), codex, cursor]);
    yield* w.guard.evaluate;
    assert.strictEqual(switchOf(yield* w.guard.status).switch.status, "undone");
  }),
);
