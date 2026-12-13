// oxlint-disable effecttsgo/node-builtin-import -- names the key's secret by hash and mints pending ids.
import * as NodeCrypto from "node:crypto";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import type { MemoryCopyCall, MemoryRelayCopyView } from "@t3tools/contracts";
import type * as Secrets from "../../auth/ServerSecretStore.ts";
import type { RelayEnrolment } from "../relay/Enrolment.ts";
import { deriveCopyKey, generateRecoveryPhrase, newCopySalt } from "./copyCrypto.ts";
import type { MemoryScan } from "./files.ts";
import {
  COPY_FULL,
  CopyCallError,
  listRelayCopy,
  relayCopySalt,
  removeRelayCopy,
  syncRelayCopy,
  type CopyKey,
  type CopyPreview,
  type RelayCopyContext,
} from "./relayCopy.ts";
import { withNotes } from "./store.ts";

type Run = <A, E>(effect: Effect.Effect<A, E>, options?: { signal?: AbortSignal }) => Promise<A>;

/**
 * Keys derived on this Hub and waiting for the person: a new setup until they confirm they saved
 * the phrase, or an unlocked copy until they import it. Only the derived key is held, in memory.
 */
const pending = new Map<
  string,
  { file: string; origin: string; kind: "setup" | "restore"; copyKey: CopyKey; expires: number }
>();
const PENDING_MS = 15 * 60_000;
const work = new Map<string, Promise<unknown>>();
const timers = new Map<string, AbortController>();
function serialize<T>(file: string, run: () => Promise<T>) {
  const next = (work.get(file) ?? Promise.resolve()).catch(() => {}).then(run);
  work.set(file, next);
  return next.finally(() => {
    if (work.get(file) === next) work.delete(file);
  });
}

class CopyRefusal extends Schema.TaggedError<CopyRefusal>()("CopyRefusal", {
  message: Schema.String,
}) {}
const refuse = (message: string) => new CopyRefusal({ message });
const isCopyRefusal = Schema.is(CopyRefusal);

/** One secret per note store, relay and salt. Its value is the 32-byte derived key, nothing else. */
const keyName = (file: string, origin: string, salt: string) =>
  "banneret-memory-copy-" +
  NodeCrypto.createHash("sha256")
    .update(JSON.stringify([file, origin, salt]))
    .digest("hex");

const decodeAvailable = (body: unknown) => {
  const memory =
    body && typeof body === "object" && "memory" in body ? (body.memory as unknown) : undefined;
  if (!memory || typeof memory !== "object") return false;
  const { relayCopy, envelopeVersions } = memory as {
    relayCopy?: unknown;
    envelopeVersions?: unknown;
  };
  return relayCopy === true && Array.isArray(envelopeVersions) && envelopeVersions.includes(1);
};

export interface RelayCopyDeps {
  readonly file: string;
  readonly project: string;
  readonly now: () => number;
  readonly scan: () => Promise<MemoryScan>;
  /** The configured company relay of this note store; undefined in a Solo workspace. */
  readonly origin: string | undefined;
  readonly run: Run;
  readonly relay: (origin: string) => Effect.Effect<RelayEnrolment | undefined>;
  /** Where the derived key is kept; without one this Hub offers no relay copy. */
  readonly secrets: Option.Option<Secrets.ServerSecretStore["Service"]>;
  readonly delay: (signal: AbortSignal) => Promise<void>;
  readonly enabled: () => Promise<boolean>;
}

export function relayCopyCommands(deps: RelayCopyDeps) {
  const open = <T>(f: Parameters<typeof withNotes<T>>[3]) =>
    withNotes(deps.file, deps.project, deps.now(), f);
  const setting = () => open((s) => s.copy.setting());
  const relay = async () => {
    if (!deps.origin || Option.isNone(deps.secrets)) return undefined;
    const origin = deps.origin;
    return deps.run(
      Effect.gen(function* () {
        const enrolment = yield* deps.relay(origin);
        if (!enrolment) return undefined;
        const reply = yield* enrolment.signedGet("/relay/v1/capabilities");
        return reply.status === 200 && decodeAvailable(reply.body)
          ? { origin, enrolment }
          : undefined;
      }).pipe(Effect.orElseSucceed(() => undefined)),
    );
  };
  const context = async (): Promise<RelayCopyContext & { origin: string }> => {
    const found = await relay();
    if (!found) throw refuse("This company does not offer an encrypted relay copy.");
    return {
      origin: found.origin,
      file: deps.file,
      project: deps.project,
      now: deps.now,
      scan: await deps.scan(),
      call: (call: MemoryCopyCall) =>
        deps.run(
          found.enrolment.signedMemoryCopy(call).pipe(
            Effect.map(({ status, body }) => ({ status, body })),
            Effect.mapError(({ status, code }) => new CopyCallError({ status, code })),
          ),
        ),
    };
  };
  const store = () => {
    if (Option.isNone(deps.secrets)) throw refuse("This Hub cannot keep a copy key.");
    return deps.secrets.value;
  };
  const storedKey = async (origin: string, salt: string) => {
    const bytes = await deps.run(store().get(keyName(deps.file, origin, salt)));
    return Option.isSome(bytes) && bytes.value.length === 32
      ? { salt, key: Uint8Array.from(bytes.value) }
      : undefined;
  };
  const saveKey = (origin: string, copyKey: CopyKey) =>
    deps.run(store().set(keyName(deps.file, origin, copyKey.salt), Uint8Array.from(copyKey.key)));
  const dropKey = (origin: string, salt: string) =>
    deps.run(store().remove(keyName(deps.file, origin, salt)));
  const take = (id: string, kind: "setup" | "restore") => {
    const entry = pending.get(id);
    pending.delete(id);
    for (const [other, value] of pending) if (value.expires < deps.now()) pending.delete(other);
    if (!entry || entry.kind !== kind || entry.file !== deps.file || entry.expires < deps.now())
      throw refuse("This step expired. Start again.");
    return entry;
  };
  const hold = (
    entry: Omit<typeof pending extends Map<string, infer V> ? V : never, "expires">,
  ) => {
    const id = NodeCrypto.randomBytes(16).toString("base64url");
    pending.set(id, { ...entry, expires: deps.now() + PENDING_MS });
    return id;
  };

  async function view(extra: Partial<MemoryRelayCopyView> = {}): Promise<MemoryRelayCopyView> {
    const current = setting();
    if (!(await relay())) return { state: "unavailable", status: "", ...extra };
    return current
      ? { state: current.state, status: current.status, ...extra }
      : { state: "off", status: "", ...extra };
  }

  const runSync = async (): Promise<string> => {
    const current = setting();
    if (!current || current.state !== "active") return "";
    if (!(await deps.enabled())) return "Memory is off in this workspace.";
    let status: string;
    try {
      const ctx = await context();
      const copyKey = await storedKey(ctx.origin, current.salt);
      if (ctx.origin !== current.origin) status = "This copy belongs to another relay.";
      else if (!copyKey)
        status = "Restore the copy with your recovery phrase to sync it on this machine.";
      else {
        const { issues, full } = await syncRelayCopy(ctx, copyKey);
        status = full ? COPY_FULL : issues.join(" ") || "Up to date.";
      }
    } catch (error) {
      status = isCopyRefusal(error) ? error.message : "Relay copy failed. Sync again to retry.";
    }
    open((s) => s.copy.status(status));
    return status;
  };
  const sync = () => serialize(deps.file, runSync);

  const schedule = () => {
    const current = setting();
    // A full copy waits for the person: only a sync they start tries again.
    if (current?.state !== "active" || current.status === COPY_FULL) return;
    timers.get(deps.file)?.abort();
    const timer = new AbortController();
    timers.set(deps.file, timer);
    void deps
      .delay(timer.signal)
      .then(() => {
        if (timers.get(deps.file) !== timer) return;
        timers.delete(deps.file);
        return sync();
      })
      .catch(() => {});
  };

  const guarded =
    <A extends unknown[]>(f: (...args: A) => Promise<MemoryRelayCopyView>) =>
    (...args: A) =>
      serialize(deps.file, async () => {
        try {
          return await f(...args);
        } catch (error) {
          return view({
            error: isCopyRefusal(error)
              ? error.message
              : "The relay copy could not be reached. Try again.",
          });
        }
      });

  return {
    sync,
    schedule,
    view: () => view(),
    /** Generate a phrase and derive its key. The phrase goes back to the person and nowhere else. */
    setup: guarded(async () => {
      if (setting()) throw refuse("Turn off and remove the current relay copy first.");
      const ctx = await context();
      if ((await listRelayCopy(ctx.call)).size)
        throw refuse(
          "The relay already holds an encrypted copy of your notes. Restore it with your recovery phrase.",
        );
      const phrase = generateRecoveryPhrase();
      const salt = newCopySalt();
      const copyKey = { salt, key: await deriveCopyKey(phrase, salt) };
      const pendingId = hold({ file: deps.file, origin: ctx.origin, kind: "setup", copyKey });
      return view({ pendingId, phrase: Redacted.make(phrase) });
    }),
    confirm: guarded(async (id: string) => {
      const entry = take(id, "setup");
      const ctx = await context();
      if (ctx.origin !== entry.origin) throw refuse("This step expired. Start again.");
      if ((await listRelayCopy(ctx.call)).size)
        throw refuse(
          "The relay already holds an encrypted copy of your notes. Restore it with your recovery phrase.",
        );
      await saveKey(entry.origin, entry.copyKey);
      open((s) => s.copy.enable(entry.origin, entry.copyKey.salt));
      await runSync();
      return view();
    }),
    cancel: guarded(async (id: string) => {
      pending.delete(id);
      return view();
    }),
    /** Unlock with a phrase and preview the restore. Nothing local changes here. */
    unlock: guarded(async (phrase: Redacted.Redacted<string>) => {
      if (setting()?.state === "active")
        throw refuse("The relay copy is already on for this machine.");
      const ctx = await context();
      const salt = await relayCopySalt(ctx.call);
      if (!salt) throw refuse("The relay holds no copy to restore.");
      const copyKey = { salt, key: await deriveCopyKey(Redacted.value(phrase), salt) };
      const { preview } = await syncRelayCopy(ctx, copyKey, { dryRun: true });
      if (preview.unreadable && !(preview.restore + preview.same + preview.review))
        throw refuse("This recovery phrase does not open the relay copy.");
      const pendingId = hold({ file: deps.file, origin: ctx.origin, kind: "restore", copyKey });
      return view({ pendingId, preview });
    }),
    /** Import the unlocked copy: new notes arrive, differing ones go to memory review. */
    restore: guarded(async (id: string) => {
      const entry = take(id, "restore");
      const ctx = await context();
      if (ctx.origin !== entry.origin) throw refuse("This step expired. Start again.");
      const previous = setting();
      if (previous && previous.salt !== entry.copyKey.salt)
        await dropKey(previous.origin, previous.salt);
      await saveKey(entry.origin, entry.copyKey);
      open((s) => s.copy.enable(entry.origin, entry.copyKey.salt));
      await runSync();
      return view();
    }),
    pause: guarded(async () => {
      open((s) => s.copy.setState("paused"));
      return view();
    }),
    resume: guarded(async () => {
      open((s) => s.copy.setState("active"));
      await runSync();
      return view();
    }),
    /** Delete this person's notes from the relay, then forget the destination and its key. */
    remove: guarded(async () => {
      const current = setting();
      if (!current) return view();
      const ctx = await context();
      const changed = await removeRelayCopy(ctx.call);
      if (changed) {
        open((s) => s.copy.status(`${changed} notes changed on another machine. Remove again.`));
        return view();
      }
      await dropKey(current.origin, current.salt);
      open((s) => s.copy.clear());
      return view();
    }),
  };
}
export type RelayCopyCommands = ReturnType<typeof relayCopyCommands>;
export type { CopyPreview };
