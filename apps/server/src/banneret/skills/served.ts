// oxlint-disable effecttsgo/node-builtin-import -- digests, and the saved record beside the guarded writes.
// Banneret Hub: installs the company's served skills into a machine's provider folders, only after
// its person opted in, and reports drift (docs/hub/map/skills-and-instructions.md#served-skills-on-a-machine).
// A file the Hub did not last write is never overwritten. Provider files go through setup sync's
// guarded reads and writes, so links and git-tracked files stay untouched.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import {
  type ServedSetupState,
  type ServedSkillFile,
  type ServedSkillsView,
  servedSkillsCanonical,
  type SetupSyncProvider,
  setupSyncProviders,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { retryLockedRename } from "../retryLockedRename.ts";
import { builtInSecrets } from "../safety/secretScan.ts";
import { adapters, safeText } from "../setupSync/adapters.ts";
import type { SetupFiles } from "../setupSync/files.ts";
import { markdownFrontmatter } from "../setupSync/markdownFrontmatter.ts";
import { fingerprint, referenceMarkerPath } from "../setupSync/model.ts";
import { parseSkill, skillName } from "./format.ts";

const MAX_SKILLS = 256;
const MAX_SKILL_BYTES = 65_536;

const Bundle = Schema.Struct({
  bundleSha: Schema.String,
  skills: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      description: Schema.String,
      text: Schema.String,
      locked: Schema.Boolean,
    }),
  ),
});
export type Bundle = typeof Bundle.Type;
const decodeBundle = Schema.decodeUnknownSync(Bundle);

export const bundleShaOf = (skills: Bundle["skills"]) =>
  NodeCrypto.createHash("sha256")
    .update(servedSkillsCanonical(skills), "utf8")
    .digest("hex")
    .slice(0, 40);

/** The relay's answer as a set safe to write, or a throw: names become folder names. */
export function verifyBundle(body: unknown): Bundle {
  const bundle = decodeBundle(body);
  const names = new Set<string>();
  if (bundle.skills.length > MAX_SKILLS) throw new Error("Too many served skills.");
  for (const entry of bundle.skills) {
    if (
      !skillName.test(entry.name) ||
      entry.name.length > 96 ||
      names.has(entry.name) ||
      Buffer.byteLength(entry.text, "utf8") > MAX_SKILL_BYTES
    )
      throw new Error("Invalid served skill.");
    names.add(entry.name);
    const parsed = parseSkill(entry.text);
    if (parsed.name !== entry.name || parsed.description !== entry.description)
      throw new Error("Invalid served skill.");
  }
  if (bundleShaOf(bundle.skills) !== bundle.bundleSha)
    throw new Error("The served set does not match its hash.");
  return bundle;
}

/**
 * A skill that grants itself tools or runs commands when used is not installed: nobody on this
 * machine has approved it.
 */
function refusal(path: string, text: string): ServedSkillFile["reason"] {
  try {
    // "!`command`" and a "```!" block run when the skill is used.
    if (markdownFrontmatter(path, text, builtInSecrets) || /!`|```!/.test(text))
      return "needs_approval";
  } catch {
    return "needs_approval";
  }
  return safeText(text) ? undefined : "unsafe";
}

const Provider = Schema.Literals(setupSyncProviders);

const Entry = Schema.Struct({
  skill: Schema.String,
  provider: Provider,
  /** The hash of what the Hub last wrote; null while its first write has not landed. */
  written: Schema.NullOr(Schema.String),
  /** The hash of a write in progress, so a stop in the middle does not read as a local edit. */
  pending: Schema.optionalKey(Schema.String),
  /** What was there before the Hub's first write, restored when the person turns this off. */
  original: Schema.NullOr(Schema.String),
});
type Entry = typeof Entry.Type;

const Saved = Schema.Struct({
  relayOrigin: Schema.String,
  providers: Schema.Array(Provider),
  bundle: Bundle,
  installedSha: Schema.NullOr(Schema.String),
  state: Schema.Literals(["up_to_date", "updating", "outdated", "changed"]),
  files: Schema.Record(Schema.String, Entry),
  /** Paths the person agreed to have replaced when they opted in. */
  replace: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Drift the person chose to keep: the hash of the served text they chose it over. */
  kept: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  /** The relay's newest set did not match its hash. */
  rejected: Schema.optionalKey(Schema.Boolean),
});
export type Saved = typeof Saved.Type;
const decodeSaved = Schema.decodeUnknownSync(Schema.fromJsonString(Saved));

const savedPath = (stateDir: string) => NodePath.join(stateDir, "banneret", "served-skills.json");

/** What the heartbeat to `relayOrigin` says about this machine; nothing unless it installs from it. */
export async function readSetupFact(stateDir: string, relayOrigin: string) {
  const saved = await readSaved(stateDir);
  return saved?.relayOrigin === relayOrigin
    ? { state: saved.state, ...(saved.installedSha && { bundleSha: saved.installedSha }) }
    : undefined;
}

/** Null when this machine has not opted in. */
async function readSaved(stateDir: string): Promise<Saved | null> {
  try {
    return decodeSaved(await NodeFSP.readFile(savedPath(stateDir), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

const skillsDir = (home: string, provider: SetupSyncProvider) =>
  adapters.find((adapter) => adapter.provider === provider)!.paths(home, null).skills;

/**
 * Setup sync's file access without installed files and locked company destinations: they follow the company's set
 * alone, so local sync neither copies nor replaces them.
 */
export function outsideServedSkills(stateDir: string, home: string, platform: NodeJS.Platform) {
  const key = (path: string) =>
    platform === "win32" ? NodePath.win32.normalize(path).toLowerCase() : NodePath.normalize(path);
  let cached: { readonly stamp: string; readonly paths: ReadonlySet<string> } | undefined;
  const refuseServed = async (path: string) => {
    const info = await NodeFSP.stat(savedPath(stateDir), { bigint: true }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      },
    );
    if (!info) return;
    const stamp = `${info.mtimeNs} ${info.size} ${info.ino}`;
    if (cached?.stamp !== stamp) {
      const saved = await readSaved(stateDir);
      const paths = new Set(Object.keys(saved?.files ?? {}).map(key));
      // A locked destination may still be pending or contain an edit the person kept.
      // It belongs to the enrolled provider even when we have no write receipt.
      if (saved) {
        for (const provider of saved.providers) {
          const folder = skillsDir(home, provider);
          if (!folder) continue;
          for (const skill of saved.bundle.skills) {
            if (skill.locked && skillName.test(skill.name))
              paths.add(key(NodePath.join(folder, skill.name, "SKILL.md")));
          }
        }
      }
      cached = { stamp, paths };
    }
    if (cached.paths.has(key(path))) throw new Error("protected");
  };
  return (files: SetupFiles): SetupFiles => ({
    ...files,
    async read(path, options) {
      await refuseServed(path);
      return files.read(path, options);
    },
    async replace(change, journal) {
      await refuseServed(change.path);
      return files.replace(change, journal);
    },
  });
}

interface Planned {
  readonly skill: string;
  readonly provider: SetupSyncProvider;
  readonly path: string;
  readonly served: string | null;
  readonly local: Awaited<ReturnType<SetupFiles["read"]>>;
  readonly entry: Entry | undefined;
  readonly status: ServedSkillFile["status"] | "current" | "gone";
  readonly reason?: ServedSkillFile["reason"];
  readonly kept?: boolean;
}

const view = (planned: Planned): ServedSkillFile => ({
  skill: planned.skill,
  provider: planned.provider,
  path: planned.path,
  status: planned.status as ServedSkillFile["status"],
  local: planned.local?.text ?? null,
  served: planned.status === "skipped" ? null : planned.served,
  ...(planned.reason && { reason: planned.reason }),
  ...(planned.kept && { kept: true }),
});

const outstanding = (plan: ReadonlyArray<Planned>) =>
  plan.filter((file) => file.status !== "current" && file.status !== "gone");

const matching = (plan: ReadonlyArray<Planned>) =>
  plan
    .filter((file) => file.status === "current")
    .map(({ skill, provider }) => ({ skill, provider }));

/** What a "keep mine" choice was made against; a removed skill has no served text. */
const keptMark = (served: string | null) => (served === null ? "removed" : fingerprint(served));

const stateOf = (plan: ReadonlyArray<Planned>): ServedSetupState => {
  const left = outstanding(plan);
  if (left.some((file) => file.status === "changed")) return "changed";
  return left.length ? "outdated" : "up_to_date";
};

export function makeServedSkills(stateDir: string, home: string, files: SetupFiles) {
  const save = async (saved: Saved) => {
    const path = savedPath(stateDir);
    await NodeFSP.mkdir(NodePath.dirname(path), { recursive: true });
    await NodeFSP.writeFile(`${path}.new`, JSON.stringify(saved), { mode: 0o600 });
    await Effect.runPromise(
      retryLockedRename(
        Effect.tryPromise({
          try: () => NodeFSP.rename(`${path}.new`, path),
          catch: (cause) => ({ cause }),
        }),
        // Rejects with the rename's own error.
      ).pipe(Effect.catch(({ cause }) => Effect.die(cause))),
    );
  };

  /** What each provider file needs, comparing disk, the served set and what the Hub wrote. */
  async function planFor(
    saved: Pick<Saved, "providers" | "bundle" | "files" | "replace" | "kept">,
  ): Promise<Planned[]> {
    const wanted = new Map<
      string,
      { skill: string; provider: SetupSyncProvider; served: string | null }
    >();
    for (const provider of saved.providers) {
      const folder = skillsDir(home, provider);
      if (!folder) continue;
      for (const skill of saved.bundle.skills)
        wanted.set(NodePath.join(folder, skill.name, "SKILL.md"), {
          skill: skill.name,
          provider,
          served: skill.text,
        });
    }
    // Files the Hub wrote whose skill has left the set. With no known folder for a provider there is
    // no telling what has left it, so its files stay.
    for (const [path, entry] of Object.entries(saved.files))
      if (!wanted.has(path) && skillsDir(home, entry.provider))
        wanted.set(path, { skill: entry.skill, provider: entry.provider, served: null });
    const plan: Planned[] = [];
    for (const [path, { skill, provider, served }] of wanted) {
      const entry = saved.files[path];
      const base = { skill, provider, path, served, entry };
      let local: Planned["local"];
      try {
        local = await files.read(path);
      } catch {
        plan.push({ ...base, local: null, status: "skipped", reason: "protected" });
        continue;
      }
      const hash = local?.stamp.hash ?? null;
      const ours = entry !== undefined && (hash === entry.written || hash === entry.pending);
      let status: Planned["status"];
      if (served !== null && hash === fingerprint(served)) status = "current";
      else if (served === null && hash === null) status = "gone";
      else if (entry === undefined)
        status = hash === null ? "install" : saved.replace?.includes(path) ? "update" : "changed";
      else if (!ours) status = "changed";
      else status = served === null ? "remove" : hash === null ? "install" : "update";
      const reason =
        served !== null && (status === "install" || status === "update")
          ? refusal(path, served)
          : undefined;
      plan.push({
        ...base,
        local,
        ...(reason ? { status: "skipped", reason } : { status }),
        ...(status === "changed" && saved.kept?.[path] === keptMark(served) && { kept: true }),
      });
    }
    return plan;
  }

  /** Writes `after` over what the plan read, recording the intent first. */
  async function write(saved: Saved, file: Planned, after: string | null, original: string | null) {
    const entry: Entry = {
      skill: file.skill,
      provider: file.provider,
      written: file.entry?.written ?? null,
      ...(after !== null && { pending: fingerprint(after) }),
      original,
    };
    const intent = { ...saved, files: { ...saved.files, [file.path]: entry } };
    await save(intent);
    await files.replace(
      {
        path: file.path,
        before: file.local?.text ?? null,
        after,
        expected: file.local?.stamp ?? null,
      },
      async () => {},
    );
    return {
      ...intent,
      files: {
        ...intent.files,
        [file.path]: {
          skill: file.skill,
          provider: file.provider,
          written: after === null ? null : fingerprint(after),
          original,
        },
      },
    } satisfies Saved;
  }

  const without = (saved: Saved, path: string): Saved => {
    const { [path]: _, ...rest } = saved.files;
    return { ...saved, files: rest };
  };

  /** Removes the folder the Hub made for a skill, if nothing else is in it. */
  const removeEmptyFolder = (path: string) => NodeFSP.rmdir(NodePath.dirname(path)).catch(() => {});

  const viewOf = (saved: Saved, plan: ReadonlyArray<Planned>): ServedSkillsView => ({
    supported: true,
    relayOrigin: saved.relayOrigin,
    state: saved.state,
    installedSha: saved.installedSha,
    offeredSha: saved.bundle.bundleSha,
    files: outstanding(plan).map(view),
    current: matching(plan),
    ...(saved.rejected && { rejected: true }),
  });

  /** Keeps a copy of the person's file before the served one takes its place. */
  async function backUp(file: Planned) {
    if (!file.local) return;
    const backups = NodePath.join(stateDir, "banneret", "served-skills-backups");
    await NodeFSP.mkdir(backups, { recursive: true, mode: 0o700 });
    await NodeFSP.writeFile(
      NodePath.join(backups, `${file.provider}-${file.skill}-${file.local.stamp.hash}.md`),
      file.local.text,
      { mode: 0o600 },
    );
  }

  /** Records where the machine stands without writing a provider file. */
  async function settle(saved: Saved) {
    const plan = await planFor(saved);
    const state = stateOf(plan);
    // Drift the person keeps does not make the set uninstalled; a missing write does.
    const complete = plan.every(
      (file) => !["install", "update", "remove", "skipped"].includes(file.status),
    );
    const next: Saved = {
      ...saved,
      state,
      installedSha: complete ? saved.bundle.bundleSha : saved.installedSha,
    };
    await save(next);
    return viewOf(next, plan);
  }

  const referenceOnly = () =>
    NodeFSP.lstat(referenceMarkerPath(stateDir)).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return false;
        throw error;
      },
    );

  return {
    saved: () => readSaved(stateDir),
    referenceOnly,

    async preview(providers: Saved["providers"], bundle: Bundle): Promise<ServedSkillsView> {
      const current = await readSaved(stateDir);
      const plan = await planFor({ providers, bundle, files: current?.files ?? {} });
      // A file of the person's own, with the same name, that the served one could replace.
      const offered = plan.map((file): Planned => {
        if (file.status !== "changed" || file.entry || file.served === null) return file;
        const reason = refusal(file.path, file.served);
        return reason ? { ...file, status: "skipped", reason } : { ...file, status: "replace" };
      });
      return {
        supported: true,
        relayOrigin: current?.relayOrigin ?? null,
        state: null,
        installedSha: current?.installedSha ?? null,
        offeredSha: bundle.bundleSha,
        files: outstanding(offered).map(view),
        current: matching(offered),
      };
    },

    /** Opts in, or keeps the opt-in and takes a newer set. Writes no provider file. */
    async offer(
      relayOrigin: string,
      bundle: Bundle,
      providers?: Saved["providers"],
      replace?: ReadonlyArray<string>,
    ): Promise<ServedSkillsView> {
      const current = await readSaved(stateDir);
      const agreed = replace ?? current?.replace;
      return settle({
        relayOrigin,
        providers: providers ?? current?.providers ?? [],
        bundle,
        installedSha: current?.installedSha ?? null,
        state: "outdated",
        files: current?.files ?? {},
        ...(agreed && { replace: agreed }),
        ...(current?.kept && { kept: current.kept }),
      });
    },

    /** Records that the relay's newest set did not match its hash. Writes no provider file. */
    async reject(): Promise<void> {
      const saved = await readSaved(stateDir);
      if (saved) await save({ ...saved, rejected: true });
    },

    /** Keeps one drifted file as it is. Null when `path` has no drift. */
    async keepMine(path: string): Promise<ServedSkillsView | null> {
      const saved = await readSaved(stateDir);
      if (!saved) return null;
      const file = (await planFor(saved)).find(
        (entry) => entry.path === path && entry.status === "changed",
      );
      if (!file) return null;
      return settle({ ...saved, kept: { ...saved.kept, [path]: keptMark(file.served) } });
    },

    async rescan(): Promise<ServedSkillsView | null> {
      const saved = await readSaved(stateDir);
      return saved && settle(saved);
    },

    /** Writes everything that is not drift. The caller makes sure no turn is running. */
    async apply(): Promise<ServedSkillsView | null> {
      let saved = await readSaved(stateDir);
      if (!saved) return null;
      if (await referenceOnly()) return settle(saved);
      const plan = await planFor(saved);
      if (plan.some((file) => ["install", "update", "remove"].includes(file.status))) {
        saved = { ...saved, state: "updating" };
        await save(saved);
      }
      for (const file of plan) {
        try {
          if (file.status === "install" || file.status === "update") {
            // With no record yet, a file already there is the person's own: they agreed to this.
            if (!file.entry) await backUp(file);
            const original = file.entry ? file.entry.original : (file.local?.text ?? null);
            saved = await write(saved, file, file.served, original);
          } else if (file.status === "remove") {
            saved = without(await write(saved, file, file.entry!.original, null), file.path);
            await removeEmptyFolder(file.path);
          } else if (file.status === "gone") {
            saved = without(saved, file.path);
          } else if (file.status === "current") {
            // A file that already matched stays the person's own when the setting is turned off.
            saved = {
              ...saved,
              files: {
                ...saved.files,
                [file.path]: {
                  skill: file.skill,
                  provider: file.provider,
                  written: file.local!.stamp.hash,
                  original: file.entry ? file.entry.original : file.local!.text,
                },
              },
            };
          }
        } catch {
          // The file changed under us or is protected: the next plan reports it.
        }
      }
      return settle(saved);
    },

    /** Replaces one drifted file with the served version. Null when `path` has no drift. */
    async takeLatest(path: string): Promise<ServedSkillsView | null> {
      let saved = await readSaved(stateDir);
      if (!saved) return null;
      const file = (await planFor(saved)).find(
        (entry) => entry.path === path && entry.status === "changed",
      );
      if (!file || (file.served !== null && refusal(path, file.served))) return null;
      await backUp(file);
      const original = file.entry ? file.entry.original : (file.local?.text ?? null);
      if (file.served !== null) saved = await write(saved, file, file.served, original);
      else {
        saved = without(await write(saved, file, file.entry!.original, null), path);
        await removeEmptyFolder(path);
      }
      return settle(saved);
    },

    /** Turns it off: puts back what was there wherever the file is still as the Hub left it. */
    async disable(): Promise<void> {
      let saved = await readSaved(stateDir);
      if (!saved) return;
      const restore = (await referenceOnly()) ? [] : Object.entries(saved.files);
      for (const [path, entry] of restore) {
        const local = await files.read(path).catch(() => null);
        const hash = local?.stamp.hash;
        if (!local || (hash !== entry.written && hash !== entry.pending)) continue;
        if (entry.original === local.text) continue;
        const file: Planned = {
          skill: entry.skill,
          provider: entry.provider,
          path,
          served: null,
          local,
          entry,
          status: "remove",
        };
        try {
          saved = await write(saved, file, entry.original, entry.original);
          if (entry.original === null) await removeEmptyFolder(path);
        } catch {
          // A file now protected or just changed stays as it is.
        }
      }
      await NodeFSP.rm(savedPath(stateDir), { force: true });
    },
  };
}
