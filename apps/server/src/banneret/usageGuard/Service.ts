import { WorkspaceAccounts } from "../accounts/Gate.ts";
// Banneret Hub: the usage guard service. It re-reads the provider usage T3 already holds, applies
// the rules in evaluate.ts, keeps what it decided in one JSON file under the state dir (no
// migration), and answers "is new work for this account held in this workspace?".
// oxlint-disable effecttsgo/node-builtin-import -- stable random id for each persisted switch application.
import * as NodeCrypto from "node:crypto";
import {
  ModelSelection,
  noUsageSwitchOptions,
  resolveProjectProviderInstanceEnabled,
  type UsageGuardEvent,
  UsageGuardError,
  type UsageGuardResumeInput,
  type UsageGuardSetInput,
  type UsageGuardStatus,
  type UsageGuardWorkspaceSettings,
  UsageSwitchOptions,
  UsageSwitchPreview,
  type UsageSwitchActionInput,
  UsageThresholds,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { ServerConfig } from "../../config.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { loadScopes, loadUsageScopes, PERSONAL_KEY } from "../OrchestratorScope.ts";
import { PauseWorkspace } from "../PauseWorkspace.ts";
import { makeLivePorts } from "./LivePorts.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { CompanyUsagePolicyOf, UsageGuard, type UsageGuardService } from "./Guard.ts";
import { windowAppliesToModel } from "./rules.ts";
import {
  emptyGuardData,
  evaluateGuard,
  isoOf,
  sameData,
  type Evaluation,
  type GuardData,
  type GuardInputs,
  type Moved,
  type SwitchRecord,
} from "./evaluate.ts";
import {
  plannedMoves,
  previewFor,
  runMoves,
  settlePending,
  undoMoves,
  type SwitchPorts,
} from "./switching.ts";
import { isEmptyPlan } from "./switchPlan.ts";
import { retryLockedRename } from "../retryLockedRename.ts";

const Mark = Schema.Struct({ resetsAt: Schema.optionalKey(Schema.String) });
const StopRecord = Schema.Struct({
  driver: Schema.String,
  windowId: Schema.String,
  modelIds: Schema.optionalKey(Schema.Array(Schema.String)),
  providerIds: Schema.optionalKey(Schema.Array(Schema.String)),
  since: Schema.String,
  resetsAt: Schema.optionalKey(Schema.String),
  instanceIds: Schema.Array(Schema.String),
});
const ByWorkspace = <S extends Schema.Top>(value: S) =>
  Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Record(Schema.String, value)));
const Marks = Schema.Struct({
  warn: Schema.optionalKey(Mark),
  stop: Schema.optionalKey(Mark),
  switch: Schema.optionalKey(Mark),
});
const UndoState = Schema.Literals(["restored", "kept", "failed"]);
const MovedRecord = Schema.Struct({
  recipes: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        recipeId: Schema.String,
        projectId: Schema.String,
        previous: ModelSelection,
        state: Schema.Literals(["planned", "done", "skipped"]),
        undo: Schema.optionalKey(Schema.Literals(["restored", "kept"])),
      }),
    ),
  ),
  projects: Schema.Array(
    Schema.Struct({
      projectId: Schema.String,
      previous: Schema.NullOr(ModelSelection),
      state: Schema.Literals(["planned", "done", "failed"]),
      undo: Schema.optionalKey(UndoState),
    }),
  ),
  chats: Schema.Array(
    Schema.Struct({
      threadId: Schema.String,
      previous: ModelSelection,
      state: Schema.Literals(["planned", "switched", "pending", "skipped", "failed"]),
      reason: Schema.optionalKey(Schema.String),
      undo: Schema.optionalKey(UndoState),
    }),
  ),
});
const SwitchRecordSchema = Schema.Struct({
  status: Schema.Literals([
    "awaiting",
    "applying",
    "applied",
    "undoing",
    "undone",
    "declined",
    "unavailable",
  ]),
  windowEndsAt: Schema.optionalKey(Schema.String),
  applyNonce: Schema.optionalKey(Schema.String),
  target: Schema.optionalKey(ModelSelection),
  preview: Schema.optionalKey(UsageSwitchPreview),
  moved: Schema.optionalKey(MovedRecord),
});
const GuardFile = Schema.Struct({
  settings: Schema.Record(
    Schema.String,
    Schema.Struct({ enabled: Schema.Boolean, thresholds: UsageThresholds }),
  ),
  marks: ByWorkspace(Marks),
  stops: ByWorkspace(StopRecord),
  workspaces: Schema.Record(
    Schema.String,
    Schema.Struct({ fallbacks: Schema.Array(ModelSelection), options: UsageSwitchOptions }),
  ),
  switches: Schema.Record(Schema.String, Schema.Record(Schema.String, SwitchRecordSchema)),
});
const GuardFileJson = Schema.fromJsonString(GuardFile);
const encodeGuardFile = Schema.encodeEffect(GuardFileJson);

export interface GuardStorage {
  readonly load: Effect.Effect<GuardData>;
  readonly save: (data: GuardData) => Effect.Effect<void>;
}

const MAX_EVENTS = 50;
const RUN_ENDED = new Set(["completed", "failed", "cancelled", "interrupted", "rolled_back"]);

/** A restore or a move that did not land: the record stays so the person can see it. */
const hasFailed = (moved: Moved | undefined) =>
  moved !== undefined &&
  [...moved.projects, ...moved.chats].some(
    (entry) => entry.state === "failed" || entry.undo === "failed",
  );

const failWith = (code: UsageGuardError["code"], message: string) =>
  new UsageGuardError({ code, message });
const noWorkspace = () =>
  failWith("unknown_workspace", "That workspace does not use this account.");
const noAccount = () => failWith("unknown_account", "That account is not listed.");

export const makeUsageGuard = Effect.fn("UsageGuard.make")(function* (deps: {
  readonly inputs: Effect.Effect<GuardInputs>;
  readonly storage: GuardStorage;
  /** The workspace key a project belongs to; undefined while that is not yet known. */
  readonly workspaceOf: (project: string) => Effect.Effect<string | undefined>;
  /** What a switch moves. Without ports a switch has nothing to move. */
  readonly ports?: SwitchPorts | undefined;
}) {
  const lock = Semaphore.makeUnsafe(1);
  const changed = yield* PubSub.sliding<void>(1);
  const events = yield* Ref.make<ReadonlyArray<UsageGuardEvent>>([]);
  const last = yield* Ref.make<Evaluation | undefined>(undefined);
  const published = yield* Ref.make<unknown>(undefined);
  const held = yield* Ref.make<GuardData>(yield* deps.storage.load);
  const ports: SwitchPorts = deps.ports ?? {
    projects: () => Effect.succeed([]),
    threads: () => Effect.succeed([]),
    setProjectDefault: () => Effect.succeed(false),
    switchThread: () => Effect.succeed(false),
    usable: () => Effect.succeed(false),
    defaultFallbacks: Effect.succeed([]),
  };
  let sequence = 0;

  /** Saves a change to the guard's data. Callers hold the lock. */
  const commit = Effect.fn("UsageGuard.commit")(function* (change: (data: GuardData) => GuardData) {
    const data = yield* Ref.get(held);
    const next = change(data);
    if (sameData(next, data)) return;
    yield* deps.storage.save(next);
    yield* Ref.set(held, next);
  });
  const settingsOf = (data: GuardData, workspaceId: string) => ({
    fallbacks: data.workspaces[workspaceId]?.fallbacks ?? [],
    options: data.workspaces[workspaceId]?.options ?? noUsageSwitchOptions,
  });
  const recordOf = (data: GuardData, accountKey: string, workspaceId: string) =>
    data.switches[accountKey]?.[workspaceId];
  const putRecord = (
    data: GuardData,
    accountKey: string,
    workspaceId: string,
    record: SwitchRecord | undefined,
  ): GuardData => {
    const { [workspaceId]: _old, ...rest } = data.switches[accountKey] ?? {};
    const { [accountKey]: _account, ...others } = data.switches;
    const forAccount = record === undefined ? rest : { ...rest, [workspaceId]: record };
    return {
      ...data,
      switches: Object.keys(forAccount).length ? { ...others, [accountKey]: forAccount } : others,
    };
  };
  const instancesOf = (evaluation: Evaluation, accountKey: string) =>
    new Set([...evaluation.accountOf].filter(([, key]) => key === accountKey).map(([id]) => id));

  /** Whether the guard itself holds a model in a workspace. */
  const heldIn = (
    evaluation: Evaluation | undefined,
    data: GuardData,
    workspace: string,
    instanceId: string,
    model: string,
  ) => {
    // Until the first pass has mapped instances to accounts, a persisted stop still names its
    // instances, so held work stays held across a restart.
    const accountKey =
      evaluation?.accountOf.get(instanceId) ??
      Object.entries(data.stops).find(([, byWorkspace]) =>
        Object.values(byWorkspace).some((byWindow) =>
          Object.values(byWindow).some((stop) => stop.instanceIds.includes(instanceId)),
        ),
      )?.[0];
    const windows = accountKey === undefined ? undefined : data.stops[accountKey]?.[workspace];
    return {
      accountKey,
      held: Object.values(windows ?? {}).some((stop) => windowAppliesToModel(stop, model)),
    };
  };

  const preview = (
    evaluation: Evaluation,
    data: GuardData,
    accountKey: string,
    workspaceId: string,
  ) =>
    previewFor({
      ports,
      workspaceId,
      settings: settingsOf(data, workspaceId),
      accountInstances: instancesOf(evaluation, accountKey),
      pinned: evaluation.accounts.some(
        (a) => a.accountKey === accountKey && a.driver === "claudeAgent",
      ),
      held: (selection) =>
        Effect.succeed(
          heldIn(evaluation, data, workspaceId, selection.instanceId, selection.model).held,
        ),
    });

  const switchKey = (accountKey: string, workspaceId: string, record: SwitchRecord) =>
    `usage-guard:${accountKey}:${workspaceId}:${record.windowEndsAt ?? "open"}${record.applyNonce ? `:${record.applyNonce}` : ""}`;

  /** Writes one record, or removes it. Callers hold the lock. */
  const writeRecord = (accountKey: string, workspaceId: string, record: SwitchRecord | undefined) =>
    commit((data) => putRecord(data, accountKey, workspaceId, record));

  /** Does the moves still planned, writing each down, then finishes at applied. Callers hold the lock. */
  const continueApply = Effect.fn("UsageGuard.continueApply")(function* (
    accountKey: string,
    workspaceId: string,
  ) {
    const record = recordOf(yield* Ref.get(held), accountKey, workspaceId);
    if (record?.status !== "applying" || !record.moved || !record.target) return;
    const target = record.target;
    const moved = yield* runMoves({
      ports,
      workspaceId,
      moved: record.moved,
      target,
      key: switchKey(accountKey, workspaceId, record),
      checkpoint: (next) => writeRecord(accountKey, workspaceId, { ...record, moved: next }),
    });
    yield* writeRecord(accountKey, workspaceId, { ...record, status: "applied", moved });
  });

  /** Writes the plan down first, then moves. Callers hold the lock. */
  const applySwitch = Effect.fn("UsageGuard.applySwitch")(function* (
    accountKey: string,
    workspaceId: string,
    plan: UsageSwitchPreview,
    windowEndsAt: string | undefined,
  ) {
    if (plan.target === null)
      return yield* failWith(
        "no_fallback",
        "No fallback in this workspace's list can take the work.",
      );
    const moved = yield* plannedMoves({ ports, workspaceId, preview: plan });
    yield* writeRecord(accountKey, workspaceId, {
      status: "applying",
      applyNonce: NodeCrypto.randomUUID(),
      ...(windowEndsAt ? { windowEndsAt } : {}),
      target: plan.target,
      preview: plan,
      moved,
    });
    yield* continueApply(accountKey, workspaceId);
  });

  /** Restores what moved, one at a time, and keeps the record with any restore that failed. */
  const continueUndo = Effect.fn("UsageGuard.continueUndo")(function* (
    accountKey: string,
    workspaceId: string,
  ) {
    const record = recordOf(yield* Ref.get(held), accountKey, workspaceId);
    if (record?.status !== "undoing" || !record.moved || !record.target) return;
    const moved = yield* undoMoves({
      ports,
      workspaceId,
      moved: record.moved,
      target: record.target,
      key: switchKey(accountKey, workspaceId, record) + ":undo",
      checkpoint: (next) => writeRecord(accountKey, workspaceId, { ...record, moved: next }),
    });
    yield* writeRecord(accountKey, workspaceId, { ...record, status: "undone", moved });
  });

  const undoSwitch = Effect.fn("UsageGuard.undoSwitch")(function* (
    accountKey: string,
    workspaceId: string,
  ) {
    const record = recordOf(yield* Ref.get(held), accountKey, workspaceId);
    if (record?.status !== "applied" || !record.moved || !record.target)
      return yield* failWith("no_switch", "There is no switch to undo here.");
    yield* writeRecord(accountKey, workspaceId, { ...record, status: "undoing" });
    yield* continueUndo(accountKey, workspaceId);
  });

  /** A running chat's turn has ended: it switches now, unless it moved or was changed. */
  const settleOne = Effect.fn("UsageGuard.settleOne")(function* (
    accountKey: string,
    workspaceId: string,
    threadId: string,
  ) {
    const record = recordOf(yield* Ref.get(held), accountKey, workspaceId);
    if (record?.status !== "applied" || !record.moved || !record.target) return;
    const moved = yield* settlePending({
      ports,
      workspaceId,
      moved: record.moved,
      target: record.target,
      threadId,
      key: switchKey(accountKey, workspaceId, record),
    });
    yield* writeRecord(accountKey, workspaceId, { ...record, moved });
  });

  /** After a restart: a switch that was applying or undoing carries on from its last written move. */
  const resumeInterrupted = Effect.fn("UsageGuard.resumeInterrupted")(function* () {
    for (const [accountKey, byWorkspace] of Object.entries((yield* Ref.get(held)).switches))
      for (const [workspaceId, record] of Object.entries(byWorkspace)) {
        if (record.status === "applying")
          yield* Effect.ignore(continueApply(accountKey, workspaceId));
        else if (record.status === "undoing")
          yield* Effect.ignore(continueUndo(accountKey, workspaceId));
      }
  });

  /** After a pass: new switches are proposed or applied; ended windows clear or switch back. */
  const afterPass = Effect.fn("UsageGuard.afterPass")(function* (next: Evaluation, nowMs: number) {
    yield* resumeInterrupted();
    for (const fire of next.fired) {
      if (fire.kind !== "switch") continue;
      for (const workspaceId of fire.workspaceIds) {
        const data = yield* Ref.get(held);
        const status = recordOf(data, fire.accountKey, workspaceId)?.status;
        // Anything already in hand for this account stands: a waiting card, a declined switch (for
        // its whole usage window, whatever else crosses), or one being applied or undone, or applied.
        if (status !== undefined && status !== "undone" && status !== "unavailable") continue;
        const plan = yield* preview(next, data, fire.accountKey, workspaceId);
        if (isEmptyPlan(plan)) continue;
        const windowEndsAt = fire.resetsAt;
        const base = windowEndsAt === undefined ? {} : { windowEndsAt };
        if (plan.target === null) {
          yield* writeRecord(fire.accountKey, workspaceId, {
            status: "unavailable",
            ...base,
            preview: plan,
          });
        } else if (settingsOf(data, workspaceId).options.withoutAsking) {
          yield* Effect.ignore(applySwitch(fire.accountKey, workspaceId, plan, windowEndsAt));
        } else {
          yield* writeRecord(fire.accountKey, workspaceId, {
            status: "awaiting",
            ...base,
            target: plan.target,
            preview: plan,
          });
        }
      }
    }
    // A chat that waited for a turn which has ended since (a restart, or a missed event) switches now.
    for (const [accountKey, byWorkspace] of Object.entries((yield* Ref.get(held)).switches))
      for (const [workspaceId, record] of Object.entries(byWorkspace)) {
        const pending = record.moved?.chats.filter((chat) => chat.state === "pending") ?? [];
        if (record.status !== "applied" || !record.target || pending.length === 0) continue;
        const running = new Set(
          (yield* ports.threads(workspaceId)).filter((t) => t.running).map((t) => t.id),
        );
        for (const chat of pending)
          if (!running.has(chat.threadId)) yield* settleOne(accountKey, workspaceId, chat.threadId);
      }
    const data = yield* Ref.get(held);
    for (const [accountKey, byWorkspace] of Object.entries(data.switches)) {
      const account = next.accounts.find((entry) => entry.accountKey === accountKey);
      if (!account) continue;
      for (const [workspaceId, record] of Object.entries(byWorkspace)) {
        const view = account.workspaces.find((entry) => entry.workspaceId === workspaceId);
        const threshold = view?.effective.switch;
        const ended =
          record.windowEndsAt !== undefined
            ? nowMs >= Date.parse(record.windowEndsAt)
            : account.reading.kind === "percent" &&
              (threshold === undefined || account.reading.percent < threshold);
        if (!ended) continue;
        if (record.status === "applied" && settingsOf(data, workspaceId).options.switchBack)
          yield* Effect.ignore(undoSwitch(accountKey, workspaceId));
        // A record that kept a failed restore stays until the person has seen it.
        else if (
          record.status === "awaiting" ||
          record.status === "declined" ||
          record.status === "unavailable" ||
          (record.status === "undone" && !hasFailed(record.moved))
        )
          yield* writeRecord(accountKey, workspaceId, undefined);
      }
    }
  });

  const status = Effect.gen(function* () {
    const evaluation = yield* Ref.get(last);
    const data = yield* Ref.get(held);
    const accounts = (evaluation?.accounts ?? []).map((account) => ({
      ...account,
      workspaces: account.workspaces.map((view) => {
        const record = recordOf(data, account.accountKey, view.workspaceId);
        if (!record) return view;
        return {
          ...view,
          state:
            record.status === "applied" && view.state !== "stopped"
              ? ("switched" as const)
              : view.state,
          switch: {
            status: record.status,
            ...(record.preview ? { preview: record.preview } : {}),
            ...(record.moved
              ? {
                  moved: {
                    projects: record.moved.projects.filter((entry) => entry.state === "done")
                      .length,
                    ...(record.moved.recipes && {
                      recipes: record.moved.recipes.filter((entry) => entry.state === "done")
                        .length,
                    }),
                    chats: record.moved.chats.filter((entry) => entry.state === "switched").length,
                    pendingChats: record.moved.chats.filter((entry) => entry.state === "pending")
                      .length,
                    skipped: [...record.moved.chats, ...(record.moved.recipes ?? [])].filter(
                      (entry) => entry.state === "skipped",
                    ).length,
                    failed: [...record.moved.projects, ...record.moved.chats].filter(
                      (entry) => entry.state === "failed" || entry.undo === "failed",
                    ).length,
                  },
                }
              : {}),
          },
        };
      }),
    }));
    const keys = new Set([
      ...Object.keys(data.workspaces),
      ...accounts.flatMap((account) => account.workspaces.map((view) => view.workspaceId)),
    ]);
    return {
      accounts,
      workspaces: [...keys].map((workspaceId) => ({
        workspaceId,
        ...settingsOf(data, workspaceId),
      })),
      events: yield* Ref.get(events),
      person: false,
    };
  });

  const publishIfChanged = Effect.gen(function* () {
    const snapshot = yield* status;
    if (sameData(snapshot, yield* Ref.get(published))) return;
    yield* Ref.set(published, snapshot);
    yield* PubSub.publish(changed, undefined);
  });

  const pass = Effect.gen(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    const inputs = yield* deps.inputs;
    const before = yield* Ref.get(held);
    const next = evaluateGuard({ inputs, data: before, nowMs });
    const at = isoOf(nowMs);
    const made = next.fired.map((fire): UsageGuardEvent => ({
      id: `${fire.kind}-${fire.accountKey}-${nowMs}-${(sequence += 1)}`,
      kind: fire.kind,
      accountKey: fire.accountKey,
      percent: fire.percent,
      workspaceIds: fire.workspaceIds,
      at,
    }));
    yield* commit(() => next.data);
    if (made.length) yield* Ref.update(events, (old) => [...old, ...made].slice(-MAX_EVENTS));
    yield* Ref.set(last, next);
    yield* afterPass(next, nowMs);
    yield* publishIfChanged;
    return next;
  });
  const run = lock.withPermits(1)(pass);
  const evaluate = Effect.asVoid(run);

  const set = Effect.fn("UsageGuard.set")(function* (input: UsageGuardSetInput) {
    const before = yield* run;
    const account = before.accounts.find((entry) => entry.accountKey === input.accountKey);
    if (!account) return yield* noAccount();
    if (account.readOnly)
      return yield* failWith(
        "read_only",
        "A company provides this account. Only the company's configuration changes it.",
      );
    yield* lock.withPermits(1)(
      commit((data) => ({
        ...data,
        settings: {
          ...data.settings,
          [input.accountKey]: { enabled: input.enabled, thresholds: input.thresholds },
        },
      })),
    );
    yield* run;
  });

  const setWorkspace = Effect.fn("UsageGuard.setWorkspace")(function* (
    input: UsageGuardWorkspaceSettings,
  ) {
    const before = yield* run;
    if (!before.accounts.some((a) => a.workspaces.some((w) => w.workspaceId === input.workspaceId)))
      return yield* noWorkspace();
    yield* lock.withPermits(1)(
      commit((data) => ({
        ...data,
        workspaces: {
          ...data.workspaces,
          [input.workspaceId]: { fallbacks: input.fallbacks, options: input.options },
        },
      })),
    );
    yield* run;
  });

  const resume = Effect.fn("UsageGuard.resume")(function* (input: UsageGuardResumeInput) {
    const before = yield* run;
    const account = before.accounts.find((entry) => entry.accountKey === input.accountKey);
    if (!account) return yield* noAccount();
    if (!account.workspaces.some((entry) => entry.workspaceId === input.workspaceId))
      return yield* noWorkspace();
    yield* lock.withPermits(1)(
      commit((data) => {
        // Every window's stop for this workspace ends. The marks stay, so the same windows do not stop again.
        const { [input.workspaceId]: _removed, ...rest } = data.stops[input.accountKey] ?? {};
        const { [input.accountKey]: _account, ...others } = data.stops;
        return {
          ...data,
          stops: Object.keys(rest).length ? { ...others, [input.accountKey]: rest } : others,
        };
      }),
    );
    yield* run;
  });

  const act = Effect.fn("UsageGuard.act")(function* (input: UsageSwitchActionInput) {
    const evaluation = yield* run;
    const { accountKey, workspaceId } = input;
    // A decision is made in a thread of that workspace: another workspace's card never decides this one.
    const here = new Set((yield* ports.threads(workspaceId)).map((thread) => thread.id));
    if (!here.has(input.threadId))
      return yield* failWith("not_in_workspace", "That thread does not belong to this workspace.");
    yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const record = recordOf(yield* Ref.get(held), accountKey, workspaceId);
        if (input.action === "undo") return yield* undoSwitch(accountKey, workspaceId);
        if (record === undefined || record.status === "unavailable" || record.status === "undone")
          return yield* failWith("no_switch", "No switch is waiting here.");
        if (input.action === "decline") {
          if (record.status !== "awaiting") return;
          return yield* writeRecord(accountKey, workspaceId, { ...record, status: "declined" });
        }
        // "Don't switch" stays declined for the rest of the usage window.
        if (record.status === "declined")
          return yield* failWith("declined", "This switch was declined for this usage window.");
        if (record.status !== "awaiting" || !record.preview) return;
        // An approval names the preview that was reviewed, applies that one, and no other.
        if (input.previewId === undefined)
          return yield* failWith("preview_required", "Approve the preview you reviewed.");
        const fresh = yield* preview(evaluation, yield* Ref.get(held), accountKey, workspaceId);
        if (fresh.id !== record.preview.id || input.previewId !== fresh.id) {
          yield* writeRecord(accountKey, workspaceId, {
            ...record,
            preview: fresh,
            ...(fresh.target ? { target: fresh.target } : {}),
          });
          return yield* failWith("preview_changed", "Preview changed, review again.");
        }
        return yield* applySwitch(accountKey, workspaceId, record.preview, record.windowEndsAt);
      }),
    );
    yield* run;
  });

  const previewSwitch = Effect.fn("UsageGuard.previewSwitch")(function* (
    workspaceId: string,
    accountKey?: string,
  ) {
    const evaluation = yield* run;
    const data = yield* Ref.get(held);
    const candidates = evaluation.accounts.filter((account) =>
      account.workspaces.some((view) => view.workspaceId === workspaceId),
    );
    const waiting = Object.entries(data.switches).find(
      ([, byWorkspace]) => byWorkspace[workspaceId],
    );
    const eligible = candidates.filter(
      (account) =>
        account.enabled &&
        account.workspaces.find((view) => view.workspaceId === workspaceId)?.effective.switch !==
          undefined,
    );
    const key =
      accountKey ?? waiting?.[0] ?? (eligible.length === 1 ? eligible[0]!.accountKey : undefined);
    if (key === undefined)
      return yield* failWith("invalid", "Name the account: more than one could switch here.");
    if (!candidates.some((account) => account.accountKey === key))
      return yield* candidates.length ? noAccount() : noWorkspace();
    const record = recordOf(data, key, workspaceId);
    return {
      accountKey: key,
      ...(record?.status === "awaiting" && record.preview
        ? { recordedPreviewId: record.preview.id }
        : {}),
      status: record?.status ?? ("none" as const),
      preview:
        record?.status === "applied" && record.preview
          ? record.preview
          : yield* preview(evaluation, data, key, workspaceId),
    };
  });

  const runEnded = (threadId: string) =>
    lock
      .withPermits(1)(
        Effect.gen(function* () {
          for (const [accountKey, byWorkspace] of Object.entries((yield* Ref.get(held)).switches))
            for (const [workspaceId, record] of Object.entries(byWorkspace))
              if (record.moved?.chats.some((c) => c.threadId === threadId && c.state === "pending"))
                yield* settleOne(accountKey, workspaceId, threadId);
        }),
      )
      .pipe(Effect.andThen(publishIfChanged), Effect.ignoreCause);

  const blocked = Effect.fn("UsageGuard.blocked")(function* (
    project: string,
    instanceId: string,
    model: string,
    owner?: string,
  ) {
    const evaluation = yield* Ref.get(last);
    const data = yield* Ref.get(held);
    // A thread no stop mentions needs no workspace.
    const anyStop = Object.keys(data.stops).length > 0;
    if (!anyStop) return undefined;
    const workspace = owner ?? (yield* deps.workspaceOf(project));
    const mapped = heldIn(evaluation, data, workspace ?? "", instanceId, model);
    if (mapped.accountKey === undefined || data.stops[mapped.accountKey] === undefined)
      return undefined;
    if (workspace === undefined)
      return "Waiting for the project's workspace before starting work on a stopped account.";
    if (!mapped.held) return undefined;
    const label = evaluation?.accounts.find(
      (entry) => entry.accountKey === mapped.accountKey,
    )?.label;
    return `${label ?? "This account"} is stopped by the usage guard until its usage window resets or it is resumed.`;
  });

  return {
    status,
    watch: Stream.concat(
      Stream.fromEffect(status),
      Stream.fromPubSub(changed).pipe(Stream.mapEffect(() => status)),
    ),
    set,
    setWorkspace,
    act,
    previewSwitch,
    runEnded,
    resume,
    evaluate,
    blocked,
    holds: (project: string, selection: { readonly instanceId: string; readonly model: string }) =>
      blocked(project, selection.instanceId, selection.model),
  } satisfies UsageGuardService;
});

const fileStorage = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig;
  const file = path.join(stateDir, "banneret", "usage-guard.json");
  return {
    load: fs.readFileString(file).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(GuardFileJson)),
      Effect.orElseSucceed((): GuardData => emptyGuardData),
    ),
    save: Effect.fn("UsageGuard.save")(function* (data: GuardData) {
      const staging = `${file}.staging-${process.pid}`;
      yield* fs.makeDirectory(path.dirname(file), { recursive: true });
      yield* fs.writeFileString(staging, yield* encodeGuardFile(data));
      yield* retryLockedRename(fs.rename(staging, file));
    }, Effect.orDie),
  } satisfies GuardStorage;
});

/** Provider and project facts, as the guard's inputs. */
const liveInputs = Effect.gen(function* () {
  const accounts = yield* WorkspaceAccounts;
  const registry = yield* ProviderRegistry;
  const settings = yield* ServerSettingsService;
  const projects = yield* ProjectService;
  const policyOf = yield* CompanyUsagePolicyOf;
  const context = yield* Effect.context<Effect.Services<ReturnType<typeof loadScopes>>>();
  return Effect.gen(function* () {
    const [providers, config, shells, scopes] = yield* Effect.all([
      registry.getProviders,
      settings.getSettings.pipe(Effect.orDie),
      projects.listShells().pipe(Effect.orElseSucceed(() => [])),
      loadUsageScopes().pipe(Effect.provideContext(context)),
    ]);
    const allowed = yield* Effect.forEach(
      scopes,
      (scope) =>
        accounts?.eligible(scope.key === PERSONAL_KEY ? null : scope.key, scope.relayOrigin) ??
        Effect.undefined,
    );
    const policies = Object.fromEntries(
      yield* Effect.forEach(scopes, (scope) =>
        Effect.map(policyOf(scope), (policy) => [scope.key, policy] as const),
      ),
    );
    return {
      providers,
      policies,
      scopes: scopes.map((scope, i) => ({
        key: scope.key,
        name: scope.name,
        uses: (instanceId: string) => {
          if (
            accounts &&
            providers.some((p) => p.instanceId === instanceId && p.driver === "claudeAgent")
          )
            return allowed[i] === instanceId;
          if (scope.key !== PERSONAL_KEY && !scope.relayOrigin) return false;
          const id = instanceId as Parameters<typeof resolveProjectProviderInstanceEnabled>[2];
          return (
            (scope.key === PERSONAL_KEY &&
              resolveProjectProviderInstanceEnabled(config, null, id)) ||
            shells.some(
              (shell) =>
                scope.contains(shell) &&
                resolveProjectProviderInstanceEnabled(config, shell.id, id),
            )
          );
        },
      })),
    } satisfies GuardInputs;
  }).pipe(Effect.orElseSucceed((): GuardInputs => ({ providers: [], scopes: [], policies: {} })));
});

export const layer = Layer.effect(
  UsageGuard,
  Effect.gen(function* () {
    const registry = yield* ProviderRegistry;
    const workspace = yield* PauseWorkspace;
    const context = yield* Effect.context<Effect.Services<ReturnType<typeof loadScopes>>>();
    const service = yield* makeUsageGuard({
      inputs: yield* liveInputs,
      storage: yield* fileStorage,
      ports: yield* makeLivePorts,
      workspaceOf: Effect.fn("UsageGuard.workspaceOf")(
        function* (project: string) {
          const origin = yield* workspace(project);
          if (origin === undefined) return undefined;
          if (origin === null) return PERSONAL_KEY;
          const scopes = yield* loadScopes().pipe(Effect.provideContext(context));
          return scopes.find((scope) => scope.relayOrigin === origin)?.key;
        },
        Effect.orElseSucceed(() => undefined),
      ),
    });
    const accounts = yield* WorkspaceAccounts;
    if (accounts) {
      const unregister = yield* accounts.observeStops(service.blocked);
      yield* Effect.addFinalizer(() => Effect.sync(unregister));
    }
    // A running chat that waited for its turn switches when the turn ends.
    const threads = yield* ThreadManagementService;
    yield* Effect.forkScoped(
      Stream.suspend(() => threads.streamDomainEvents).pipe(
        Stream.runForEach((event) =>
          event.type === "run.updated" && RUN_ENDED.has(event.payload.status)
            ? Effect.forkScoped(service.runEnded(event.threadId))
            : Effect.void,
        ),
        Effect.ignoreCause,
      ),
    );
    // Map instances to accounts before the first start of work.
    yield* Effect.ignoreCause(service.evaluate);
    yield* Effect.forkScoped(
      Stream.runForEach(
        Stream.merge(
          Stream.map(registry.streamChanges, () => undefined),
          Stream.fromSchedule(Schedule.spaced("1 minute")),
        ),
        () => Effect.ignoreCause(service.evaluate),
      ),
    );
    return service;
  }),
);

export const statusFor = (status: UsageGuardStatus, isPerson: boolean): UsageGuardStatus =>
  isPerson
    ? { ...status, person: true }
    : {
        accounts: status.accounts.map((account) => ({ ...account, workspaces: [] })),
        workspaces: [],
        events: [],
        person: false,
      };

/**
 * The guard's RPCs. Every change is a person's: a session an agent can start never changes
 * thresholds, fallbacks, Without asking, or approves, declines or undoes a switch.
 */
export const rpcHandlers = (personSession: Effect.Effect<boolean>) => {
  const person = Effect.flatMap(personSession, (isPerson) =>
    isPerson
      ? Effect.void
      : Effect.fail(
          failWith("not_person", "Only a person can change the usage guard, from the Hub."),
        ),
  );
  const guard = <A, E>(use: (service: UsageGuardService) => Effect.Effect<A, E>) =>
    Effect.flatMap(UsageGuard, use);
  return {
    // A session that is not a verified person's reads accounts, thresholds and readings only: no
    // workspace names, previews, fallback lists or events.
    "server.banneretUsageGuardWatch": () =>
      Stream.unwrap(
        Effect.map(UsageGuard, (g) => {
          // A paired device can be confirmed while its settings connection is already open.
          const verificationChanges = Stream.tick("5 seconds").pipe(
            Stream.mapEffect(() => personSession),
            Stream.changes,
            Stream.drop(1),
            Stream.mapEffect(() => g.status),
          );
          return Stream.merge(g.watch, verificationChanges).pipe(
            Stream.mapEffect((status) =>
              Effect.map(personSession, (isPerson) => statusFor(status, isPerson)),
            ),
          );
        }),
      ),
    "server.banneretUsageGuardSet": (input: UsageGuardSetInput) =>
      Effect.andThen(
        person,
        guard((g) => g.set(input)),
      ),
    "server.banneretUsageGuardWorkspaceSet": (input: UsageGuardWorkspaceSettings) =>
      Effect.andThen(
        person,
        guard((g) => g.setWorkspace(input)),
      ),
    "server.banneretUsageGuardSwitch": (input: UsageSwitchActionInput) =>
      Effect.andThen(
        person,
        guard((g) => g.act(input)),
      ),
    "server.banneretUsageGuardResume": (input: UsageGuardResumeInput) =>
      Effect.andThen(
        person,
        guard((g) => g.resume(input)),
      ),
  };
};
