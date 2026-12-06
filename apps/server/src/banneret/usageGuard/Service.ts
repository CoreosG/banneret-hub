// Banneret Hub: the usage guard service. It re-reads the provider usage T3 already holds, applies
// the rules in evaluate.ts, keeps what it decided in one JSON file under the state dir (no
// migration), and answers "is new work for this account held in this workspace?".
import {
  resolveProjectProviderInstanceEnabled,
  type UsageGuardEvent,
  UsageGuardError,
  type UsageGuardResumeInput,
  type UsageGuardSetInput,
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
import { loadScopes, PERSONAL_KEY } from "../OrchestratorScope.ts";
import { PauseWorkspace } from "../PauseWorkspace.ts";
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
} from "./evaluate.ts";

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
const GuardFile = Schema.Struct({
  settings: Schema.Record(
    Schema.String,
    Schema.Struct({ enabled: Schema.Boolean, thresholds: UsageThresholds }),
  ),
  marks: ByWorkspace(Marks),
  stops: ByWorkspace(StopRecord),
});
const GuardFileJson = Schema.fromJsonString(GuardFile);
const encodeGuardFile = Schema.encodeEffect(GuardFileJson);

export interface GuardStorage {
  readonly load: Effect.Effect<GuardData>;
  readonly save: (data: GuardData) => Effect.Effect<void>;
}

const MAX_EVENTS = 50;

export const makeUsageGuard = Effect.fn("UsageGuard.make")(function* (deps: {
  readonly inputs: Effect.Effect<GuardInputs>;
  readonly storage: GuardStorage;
  /** The workspace key a project belongs to; undefined while that is not yet known. */
  readonly workspaceOf: (project: string) => Effect.Effect<string | undefined>;
}) {
  const lock = Semaphore.makeUnsafe(1);
  const changed = yield* PubSub.sliding<void>(1);
  const events = yield* Ref.make<ReadonlyArray<UsageGuardEvent>>([]);
  const last = yield* Ref.make<Evaluation | undefined>(undefined);
  const held = yield* Ref.make<GuardData>(yield* deps.storage.load);
  let sequence = 0;

  const run = lock.withPermits(1)(
    Effect.gen(function* () {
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
      if (!sameData(next.data, before)) {
        yield* deps.storage.save(next.data);
        yield* Ref.set(held, next.data);
      }
      if (made.length) yield* Ref.update(events, (old) => [...old, ...made].slice(-MAX_EVENTS));
      const previous = yield* Ref.get(last);
      yield* Ref.set(last, next);
      if (made.length || !sameData(previous?.accounts, next.accounts))
        yield* PubSub.publish(changed, undefined);
      return next;
    }),
  );
  const evaluate = Effect.asVoid(run);

  const status = Effect.gen(function* () {
    const evaluation = yield* Ref.get(last);
    return { accounts: evaluation?.accounts ?? [], events: yield* Ref.get(events) };
  });

  const set = Effect.fn("UsageGuard.set")(function* (input: UsageGuardSetInput) {
    const before = yield* run;
    const account = before.accounts.find((entry) => entry.accountKey === input.accountKey);
    if (!account)
      return yield* new UsageGuardError({
        code: "unknown_account",
        message: "That account is not listed.",
      });
    if (account.readOnly)
      return yield* new UsageGuardError({
        code: "read_only",
        message: "A company provides this account. Only the company's configuration changes it.",
      });
    yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const data = yield* Ref.get(held);
        const next = {
          ...data,
          settings: {
            ...data.settings,
            [input.accountKey]: { enabled: input.enabled, thresholds: input.thresholds },
          },
        };
        yield* deps.storage.save(next);
        yield* Ref.set(held, next);
      }),
    );
    yield* run;
  });

  const resume = Effect.fn("UsageGuard.resume")(function* (input: UsageGuardResumeInput) {
    const before = yield* run;
    const account = before.accounts.find((entry) => entry.accountKey === input.accountKey);
    if (!account)
      return yield* new UsageGuardError({
        code: "unknown_account",
        message: "That account is not listed.",
      });
    if (!account.workspaces.some((entry) => entry.workspaceId === input.workspaceId))
      return yield* new UsageGuardError({
        code: "unknown_workspace",
        message: "That workspace does not use this account.",
      });
    yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const data = yield* Ref.get(held);
        // Every window's stop for this workspace ends. The marks stay, so the same windows do not stop again.
        const { [input.workspaceId]: _removed, ...rest } = data.stops[input.accountKey] ?? {};
        const { [input.accountKey]: _account, ...others } = data.stops;
        const next = {
          ...data,
          stops: Object.keys(rest).length ? { ...others, [input.accountKey]: rest } : others,
        };
        yield* deps.storage.save(next);
        yield* Ref.set(held, next);
      }),
    );
    yield* run;
  });

  const blocked = Effect.fn("UsageGuard.blocked")(function* (
    project: string,
    instanceId: string,
    model: string,
  ) {
    const evaluation = yield* Ref.get(last);
    const data = yield* Ref.get(held);
    // Until the first pass has mapped instances to accounts, a persisted stop still names its
    // instances, so held work stays held across a restart.
    const accountKey =
      evaluation?.accountOf.get(instanceId) ??
      Object.entries(data.stops).find(([, byWorkspace]) =>
        Object.values(byWorkspace).some((byWindow) =>
          Object.values(byWindow).some((stop) => stop.instanceIds.includes(instanceId)),
        ),
      )?.[0];
    const stopped = accountKey === undefined ? undefined : data.stops[accountKey];
    if (stopped === undefined) return undefined;
    const workspace = yield* deps.workspaceOf(project);
    if (workspace === undefined)
      return "Waiting for the project's workspace before starting work on a stopped account.";
    const applying = Object.values(stopped[workspace] ?? {}).filter((stop) =>
      windowAppliesToModel(stop, model),
    );
    if (applying.length === 0) return undefined;
    const label = evaluation?.accounts.find((entry) => entry.accountKey === accountKey)?.label;
    return `${label ?? "This account"} is stopped by the usage guard until its usage window resets or it is resumed.`;
  });

  return {
    status,
    watch: Stream.concat(
      Stream.fromEffect(status),
      Stream.fromPubSub(changed).pipe(Stream.mapEffect(() => status)),
    ),
    set,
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
      yield* fs.rename(staging, file);
    }, Effect.orDie),
  } satisfies GuardStorage;
});

/** Provider and project facts, as the guard's inputs. */
const liveInputs = Effect.gen(function* () {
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
      loadScopes().pipe(Effect.provideContext(context)),
    ]);
    const policies = Object.fromEntries(
      yield* Effect.forEach(scopes, (scope) =>
        Effect.map(policyOf(scope), (policy) => [scope.key, policy] as const),
      ),
    );
    return {
      providers,
      policies,
      scopes: scopes.map((scope) => ({
        key: scope.key,
        name: scope.name,
        uses: (instanceId: string) => {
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

export const rpcHandlers = {
  "server.banneretUsageGuardWatch": () =>
    Stream.unwrap(Effect.map(UsageGuard, (guard) => guard.watch)),
  "server.banneretUsageGuardSet": (input: UsageGuardSetInput) =>
    Effect.flatMap(UsageGuard, (guard) => guard.set(input)),
  "server.banneretUsageGuardResume": (input: UsageGuardResumeInput) =>
    Effect.flatMap(UsageGuard, (guard) => guard.resume(input)),
};
