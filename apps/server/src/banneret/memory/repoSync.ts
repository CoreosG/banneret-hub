// oxlint-disable effecttsgo/node-builtin-import -- names the key's secret by hash and mints pending ids.
import * as NodeCrypto from "node:crypto";
import {
  MEMORY_PHRASE_REFUSED,
  type MemoryGitKeyInput,
  type MemoryGitKeyView,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import type * as Secrets from "../../auth/ServerSecretStore.ts";
import { deriveCopyKey, generateRecoveryPhrase, newCopySalt } from "./copyCrypto.ts";
import {
  COPY_LOCKED,
  COPY_UNENCRYPTED,
  copyGate,
  heldCopyKey,
  readCopyMarker,
  resealCopy,
  remoteVerifier,
  syncCopy,
  type CopyContext,
  type CopyKeys,
  type VerifyRemote,
} from "./gitCopy.ts";
import { COPY_ALTERED, COPY_NEWER, opensMarker } from "./gitCopyCrypto.ts";
import type { CopyKey } from "./relayCopy.ts";
import { withNotes } from "./store.ts";

const work = new Map<string, Promise<unknown>>();
const timers = new Map<string, AbortController>();
/** The stores this process has already searched for a copy an earlier one did not make. */
const resumed = new Set<string>();
function serialize<T>(file: string, run: () => Promise<T>) {
  const next = (work.get(file) ?? Promise.resolve()).catch(() => {}).then(run);
  work.set(file, next);
  return next.finally(() => {
    if (work.get(file) === next) work.delete(file);
  });
}

/** New keys waiting until the person says they saved the phrase. Only the derived key is held. */
const pending = new Map<
  string,
  { file: string; url: string; from: CopyKey | undefined; to: CopyKey; expires: number }
>();
const PENDING_MS = 15 * 60_000;

/** The saved sync statuses that mean copying has stopped, by reason. */
const STOPPED = new Map<string, NonNullable<MemoryGitKeyView["stopped"]>>([
  [COPY_UNENCRYPTED, "missing"],
  [COPY_ALTERED, "altered"],
  [COPY_NEWER, "newer"],
]);

/** One secret per note store and salt. Its value is the 32-byte derived key, nothing else. */
export function gitCopyKeys(
  secrets: Option.Option<Secrets.ServerSecretStore["Service"]>,
  file: string,
  run: <A, E>(effect: Effect.Effect<A, E>) => Promise<A>,
): CopyKeys | undefined {
  if (Option.isNone(secrets)) return undefined;
  const store = secrets.value;
  const name = (salt: string) =>
    "banneret-memory-git-key-" +
    NodeCrypto.createHash("sha256")
      .update(JSON.stringify([file, salt]))
      .digest("hex");
  return {
    get: async (salt) => {
      const bytes = await run(store.get(name(salt)));
      return Option.isSome(bytes) && bytes.value.length === 32
        ? Uint8Array.from(bytes.value)
        : undefined;
    },
    set: async ({ salt, key }) => {
      await run(store.set(name(salt), Uint8Array.from(key)));
    },
    remove: async (salt) => {
      await run(store.remove(name(salt)));
    },
  };
}

export function repoCommands(
  ctx: CopyContext & {
    delay: (signal: AbortSignal) => Promise<void>;
    enabled?: () => Promise<boolean>;
  },
  verify: VerifyRemote = remoteVerifier(ctx),
) {
  const open = <T>(f: Parameters<typeof withNotes<T>>[3]) =>
    withNotes(ctx.file, ctx.project, ctx.now(), f);
  const runSync = async () => {
    if (ctx.enabled && !(await ctx.enabled())) return "Memory is off in this workspace.";
    const { url, owed } = open((s) => ({
      url: s.repo.setting().url,
      owed: s.repo.owed(ctx.project),
    }));
    let status: string;
    try {
      status = await syncCopy(ctx, verify);
    } catch (e) {
      status = e instanceof Error ? e.message : "Git copy failed.";
    }
    open((s) => {
      s.repo.status(url, status);
      // Settled when it failed too: the status says so, and Sync now or the next change tries again.
      if (owed !== undefined) s.repo.settle(ctx.project, owed);
    });
    return status;
  };
  const sync = () => serialize(ctx.file, runSync);
  const key = JSON.stringify([ctx.file, ctx.project]);
  const start = () => {
    timers.get(key)?.abort();
    const timer = new AbortController();
    timers.set(key, timer);
    void ctx
      .delay(timer.signal)
      .then(async () => {
        if (timers.get(key) !== timer) return;
        timers.delete(key);
        return sync();
      })
      .catch(() => {});
  };
  const schedule = () => {
    const wanted = open((s) => {
      if (!s.repo.setting().url) return false;
      s.repo.owe(ctx.project);
      return true;
    });
    if (wanted) start();
  };
  /** Schedules a copy that was still waiting when the Hub last stopped. Looks once per run. */
  const resume = () => {
    if (resumed.has(key) || timers.has(key)) return;
    const waiting = open(
      (s) => Boolean(s.repo.setting().url) && s.repo.owed(ctx.project) !== undefined,
    );
    resumed.add(key);
    if (waiting) start();
  };

  const keyView = async (extra: Partial<MemoryGitKeyView> = {}): Promise<MemoryGitKeyView> => {
    const { salt, status } = open((s) => ({
      salt: s.repo.encryption(),
      status: s.repo.setting().status,
    }));
    const state = !salt ? "off" : (await ctx.keys?.get(salt)) ? "on" : "locked";
    const stopped = STOPPED.get(status);
    return { state, status, ...(stopped ? { stopped } : {}), ...extra };
  };
  const destination = async () => {
    if (!ctx.keys) throw new Error("This Hub cannot keep a copy key.");
    const { url, check } = copyGate(ctx, verify);
    if (!url) throw new Error("Save a repository address first.");
    await check();
    return { url, keys: ctx.keys, marker: await readCopyMarker(url) };
  };
  /** Make a phrase for a first key or a new one. The repository changes only on confirm. */
  const prepare = async (rotate: boolean) => {
    const { url, marker } = await destination();
    if (rotate !== Boolean(marker))
      throw new Error(
        rotate
          ? "This repository is not encrypted yet."
          : "This repository is already encrypted. Unlock it with its recovery phrase.",
      );
    const from = marker && (await heldCopyKey(ctx, marker));
    if (marker && !from) throw new Error(COPY_LOCKED);
    const phrase = generateRecoveryPhrase();
    const salt = newCopySalt();
    const to = { salt, key: await deriveCopyKey(phrase, salt) };
    for (const [id, entry] of pending) if (entry.expires < ctx.now()) pending.delete(id);
    const pendingId = NodeCrypto.randomBytes(16).toString("base64url");
    pending.set(pendingId, { file: ctx.file, url, from, to, expires: ctx.now() + PENDING_MS });
    return keyView({ pendingId, phrase: Redacted.make(phrase) });
  };
  const confirm = async (pendingId: string) => {
    const entry = pending.get(pendingId);
    pending.delete(pendingId);
    if (
      !ctx.keys ||
      !entry ||
      entry.file !== ctx.file ||
      entry.expires < ctx.now() ||
      entry.url !== open((s) => s.repo.setting().url)
    )
      throw new Error("This step expired. Start again.");
    // Kept before the commit is sent, so a lost answer cannot leave a copy this machine can't open.
    await ctx.keys.set(entry.to);
    await resealCopy(ctx, entry.to, entry.from, verify);
    open((s) => s.repo.encrypt(entry.to.salt));
    if (entry.from) await ctx.keys.remove(entry.from.salt);
    await runSync();
    return keyView();
  };
  const unlock = async (phrase: Redacted.Redacted<string>) => {
    const { keys, marker } = await destination();
    if (!marker) throw new Error("This repository is not encrypted.");
    const { salt } = marker;
    const copyKey = { salt, key: await deriveCopyKey(Redacted.value(phrase), salt) };
    if (!opensMarker(copyKey, marker)) throw new Error(MEMORY_PHRASE_REFUSED);
    await keys.set(copyKey);
    open((s) => s.repo.encrypt(salt));
    await runSync();
    return keyView();
  };

  return {
    sync,
    schedule,
    resume,
    /** Set up, change or enter the recovery phrase of an encrypted copy. */
    key: (input: MemoryGitKeyInput) =>
      serialize(ctx.file, async () => {
        try {
          switch (input.action) {
            case "read":
              return await keyView();
            case "setup":
              return await prepare(false);
            case "rotate":
              return await prepare(true);
            case "confirm":
              return await confirm(input.pendingId);
            case "cancel":
              pending.delete(input.pendingId);
              return await keyView();
            case "unlock":
              return await unlock(input.phrase);
          }
        } catch (e) {
          return keyView({ error: e instanceof Error ? e.message : "Git copy failed." });
        }
      }),
    configure: (url: string, projects: boolean, privateConfirmed = false) =>
      serialize(ctx.file, async () => {
        if (url) {
          if (!(await ctx.allowed())) throw new Error("Git copy is disabled for this workspace.");
          await verify(url, privateConfirmed || open((s) => s.repo.confirmedPrivate(url)));
        }
        open((s) => {
          s.repo.configure(url, projects);
          if (url && privateConfirmed) s.repo.confirmPrivate(url);
        });
        schedule();
      }),
  };
}
