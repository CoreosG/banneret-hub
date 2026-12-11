// Banneret Hub: when the served skills are checked and written. Checks happen when the relay's event
// stream opens (so at Hub start), on `bundle.changed` and `reset`, and when a turn ends; there is no
// timer. Writes wait until no turn is running on this machine. A machine that has not opted in
// writes nothing, and reads the relay's set only when its person opens the settings for it.
import {
  elsewhereOwners,
  ServedSkillsError,
  type ServedSkillsInput,
  type ServedSkillsView,
  type SetupSyncProvider,
  servedSkillsMethod,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { ServerConfig } from "../../config.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ProviderInstanceRegistry } from "../../provider/ProviderInstanceRegistry.ts";
import { Features } from "../Features.ts";
import { BanneretEnrolment } from "../relay/Enrolment.ts";
import { nativeFiles } from "../setupSync/files.ts";
import { writableOn } from "../setupSync/model.ts";
import { makeServedSkills, verifyBundle } from "./served.ts";

export class ServedSkills extends Context.Reference<{
  readonly run: (input: ServedSkillsInput) => Effect.Effect<ServedSkillsView, ServedSkillsError>;
  /** The served set of this relay may have changed. Returns at once. */
  readonly notice: (relayOrigin: string) => Effect.Effect<void>;
}>("t3/banneret/skills/ServedSkills", {
  defaultValue: () => ({
    run: () => Effect.fail(new ServedSkillsError({ reason: "unavailable" })),
    notice: () => Effect.void,
  }),
}) {}

const advertised = Schema.is(
  Schema.Struct({ skills: Schema.Struct({ registry: Schema.Literal(true) }) }),
);
/** A set that can be installed names its hash; a relay without one serves skills to chats only. */
const hashed = Schema.is(Schema.Struct({ bundleSha: Schema.String }));
const drivers: Record<string, SetupSyncProvider> = {
  claudeAgent: "claudeCode",
  codex: "codex",
  cursor: "cursor",
};
const ended = new Set(["completed", "failed", "cancelled", "interrupted", "rolled_back"]);
const live = new Set(["preparing", "queued", "starting", "running", "waiting"]);

const fail = (reason: ServedSkillsError["reason"]) => new ServedSkillsError({ reason });

export const layer = Layer.effect(
  ServedSkills,
  Effect.gen(function* () {
    const { stateDir } = yield* ServerConfig;
    const home = yield* HostProcess.HomeDirectory;
    const platform = yield* HostProcess.Platform;
    const supported = writableOn(platform);
    const invocation = platform === "linux" ? undefined : yield* resolveSelfInvocation();
    const enrolment = yield* BanneretEnrolment;
    const features = yield* Features;
    const threads = yield* ThreadManagementService;
    const registry = yield* ProviderInstanceRegistry;
    const scope = yield* Effect.scope;
    const engine = makeServedSkills(stateDir, home, nativeFiles(null, platform, invocation));
    const lock = Semaphore.makeUnsafe(1);

    const disk = <A>(run: () => Promise<A>) =>
      Effect.tryPromise({ try: run, catch: () => fail("failed") });

    const off: ServedSkillsView = {
      supported,
      relayOrigin: null,
      state: null,
      installedSha: null,
      offeredSha: null,
      files: [],
      current: [],
    };

    /**
     * The relay's current set, verified against its hash. `unavailable`: the company does not offer
     * one. `rejected`: what it sent does not match its hash. `failed`: it did not answer.
     */
    const fetchBundle = Effect.fn("ServedSkills.fetch")(function* (relayOrigin: string) {
      const relay = yield* enrolment.relay(relayOrigin);
      if (!relay || !(yield* features.enabled("skills", relayOrigin)))
        return yield* fail("unavailable");
      const get = (target: string) =>
        relay.signedGet(target).pipe(Effect.mapError(() => fail("failed")));
      const capabilities = yield* get("/relay/v1/capabilities");
      if (capabilities.status !== 200) return yield* fail("failed");
      if (!advertised(capabilities.body) || elsewhereOwners(capabilities.body)?.skills)
        return yield* fail("unavailable");
      const reply = yield* get("/relay/v1/skills");
      if (reply.status !== 200) return yield* fail("failed");
      if (!hashed(reply.body)) return yield* fail("unavailable");
      return yield* Effect.try({
        try: () => verifyBundle(reply.body),
        catch: () => fail("rejected"),
      });
    });

    /** True while any turn runs here. An unreadable answer counts as busy. */
    const busy = Effect.gen(function* () {
      const ids = (yield* threads.listActiveShellIndex())
        .filter((entry) => entry.mayBeLive)
        .map((entry) => entry.id);
      if (ids.length === 0) return false;
      const { threads: shells } = yield* threads.getShellSnapshot({
        location: "active",
        threadIds: ids,
      });
      return shells.some((shell) => live.has(shell.activityRunStatus ?? shell.status));
    }).pipe(Effect.orElseSucceed(() => true));

    /** False once the person has left that company: its set is then written no further. */
    const joined = Effect.fn("ServedSkills.joined")(function* (relayOrigin: string) {
      const relay = yield* enrolment.relay(relayOrigin);
      return relay !== undefined && (yield* relay.status).state === "configured";
    });

    /** Writes when no turn is running; otherwise only records where the machine stands. */
    const settle = Effect.gen(function* () {
      const saved = yield* disk(engine.saved);
      if (!saved) return off;
      const writable =
        !(yield* busy) &&
        (yield* joined(saved.relayOrigin)) &&
        (yield* features.enabled("skills", saved.relayOrigin));
      return (yield* disk(writable ? engine.apply : engine.rescan)) ?? off;
    });

    const check = Effect.fn("ServedSkills.check")(function* (relayOrigin: string) {
      const saved = yield* disk(engine.saved);
      if (saved?.relayOrigin !== relayOrigin) return;
      const bundle = yield* fetchBundle(relayOrigin).pipe(
        Effect.tapError((error) =>
          Effect.logWarning("Banneret served skills: the company's set could not be read").pipe(
            Effect.andThen(error.reason === "rejected" ? disk(engine.reject) : Effect.void),
          ),
        ),
        Effect.option,
      );
      if (bundle._tag === "Some") yield* disk(() => engine.offer(relayOrigin, bundle.value));
      yield* settle;
    });

    const quietly = <A, E>(effect: Effect.Effect<A, E>) =>
      lock
        .withPermits(1)(effect)
        .pipe(
          Effect.asVoid,
          Effect.catchCause((cause) => Effect.logWarning("Banneret served skills failed", cause)),
        );

    yield* Stream.suspend(() => threads.streamDomainEvents).pipe(
      Stream.runForEach((event) =>
        event.type === "run.updated" && ended.has(event.payload.status)
          ? quietly(settle)
          : Effect.void,
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("Banneret served skills stopped following turns", cause),
      ),
      Effect.forkScoped,
    );

    /** The providers installed here that have a skills folder. */
    const installed = Effect.gen(function* () {
      const found = new Set<SetupSyncProvider>();
      for (const instance of yield* registry.listInstances) {
        const snapshot = yield* instance.snapshot.getSnapshot;
        const provider = drivers[snapshot.driver];
        if (provider && snapshot.installed) found.add(provider);
      }
      return [...found];
    });

    /** What that relay offers now: no hash when it offers no installable set. */
    const offer = Effect.fn("ServedSkills.offer")(function* (relayOrigin: string) {
      const origin = (yield* enrolment.relay(relayOrigin))?.origin;
      if (!origin) return off;
      const offeredSha = yield* fetchBundle(origin).pipe(
        Effect.map((bundle) => bundle.bundleSha as string | null),
        Effect.catchIf(
          (error) => error.reason === "unavailable",
          () => Effect.succeed(null),
        ),
      );
      return { ...off, offeredSha };
    });

    const act = Effect.fn("ServedSkills.run")(function* (input: ServedSkillsInput) {
      if (input.kind === "status") {
        const installing = yield* disk(engine.rescan);
        if (installing) return installing;
        return input.relayOrigin && supported ? yield* offer(input.relayOrigin) : off;
      }
      if (input.kind === "offer") return yield* offer(input.relayOrigin);
      if (!supported) return yield* fail("unsupported");
      if (input.kind === "disable") {
        if (yield* busy) return yield* fail("busy");
        yield* disk(engine.disable);
        return off;
      }
      if (yield* disk(engine.referenceOnly)) return yield* fail("refused");
      if (input.kind === "takeLatest") {
        if (yield* busy) return yield* fail("busy");
        const view = yield* disk(() => engine.takeLatest(input.path));
        return view ?? (yield* fail("stale"));
      }
      // Writes no provider file, so a running turn does not hold it back.
      if (input.kind === "keepMine") {
        const view = yield* disk(() => engine.keepMine(input.path));
        return view ?? (yield* fail("stale"));
      }
      const origin = (yield* enrolment.relay(input.relayOrigin))?.origin;
      if (!origin) return yield* fail("unavailable");
      const saved = yield* disk(engine.saved);
      // One company per machine: its skills share the person's provider folders.
      if (saved && saved.relayOrigin !== origin) return yield* fail("refused");
      const bundle = yield* fetchBundle(origin);
      const providers = yield* installed;
      if (providers.length === 0) return yield* fail("unsupported");
      if (input.kind === "preview") return yield* disk(() => engine.preview(providers, bundle));
      if (bundle.bundleSha !== input.bundleSha) return yield* fail("stale");
      yield* disk(() => engine.offer(origin, bundle, providers, input.replace ?? []));
      return yield* settle;
    });

    return {
      run: Effect.fn("ServedSkills.locked")(function* (input: ServedSkillsInput) {
        return yield* lock.withPermits(1)(act(input));
      }),
      notice: Effect.fn("ServedSkills.notice")(function* (relayOrigin: string) {
        yield* Effect.forkIn(quietly(check(relayOrigin)), scope);
      }),
    };
  }),
);

/** Opting in, taking the latest and turning it off are the person's own; an agent only reads. */
export const rpcHandlers = (person: Effect.Effect<boolean>) => ({
  [servedSkillsMethod]: Effect.fn("ServedSkills.rpc")(function* (input: ServedSkillsInput) {
    const reads = input.kind === "status" || input.kind === "offer";
    if (!reads && !(yield* person)) return yield* fail("refused");
    return yield* (yield* ServedSkills).run(input);
  }),
});
