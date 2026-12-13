// oxlint-disable effecttsgo/node-builtin-import -- the saved record and the backups beside the guarded writes.
// Banneret Hub: keeps a machine's personal instructions in ~/AGENTS.md, or one project's in the
// AGENTS.md of each folder, with each provider's file following it, only after a preview and an apply
// (docs/hub/prd/PRD-MEM-canonical-instructions-and-shim.md#shim-spec). A file edited since the Hub
// wrote it is never overwritten. Provider files go through setup sync's guarded reads and writes, so
// links and git-tracked files are never written. A project merge that would change a tracked file is
// only shown, for the person to copy or hand to an agent.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import {
  type InstructionsChange,
  type InstructionsDrift,
  InstructionsError,
  type InstructionsPreviewView,
  type InstructionsView,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { retryLockedRename } from "../retryLockedRename.ts";
import { safeText } from "../setupSync/adapters.ts";
import type { SetupFiles } from "../setupSync/files.ts";
import { fingerprint, referenceMarkerPath, RETENTION_MS } from "../setupSync/model.ts";
import { append, knownLines, plain, sort, units, type Unit } from "./sort.ts";
import type { Target, Unsupported } from "./targets.ts";

const SHIM_MARK = "<!-- banneret:shim -->";
const shimLine = "Edit AGENTS.md, not this file.";
const homeShimLine = "Edit ~/AGENTS.md, not this file.";
/** The whole of a pointer file. `source` is the shared file as that pointer reaches it. */
export const shim = (source: string) =>
  `${SHIM_MARK}\n${source.startsWith("~") ? homeShimLine : shimLine}\n@${source}\n`;
export const SHIM = shim("~/AGENTS.md");

/** Git may check a file out with other line endings; that is not an edit. */
const lf = (text: string) => text.replaceAll("\r\n", "\n");

const block = /<!-- banneret:copy sha256=([0-9a-f]{64}) -->[\s\S]*?<!-- banneret:copy end -->/;
const copyBlock = (source: string) =>
  `<!-- banneret:copy sha256=${fingerprint(source.trim())} -->\n${source.trim()}\n<!-- banneret:copy end -->`;
const withBlock = (own: string, next: string) =>
  block.test(own)
    ? own.replace(block, () => next)
    : `${own.trim() ? `${own.trimEnd()}\n\n` : ""}${next}\n`;

const Entry = Schema.Struct({
  kind: Schema.Literals(["source", "pointer", "rules", "copy"]),
  agent: Schema.NullOr(Schema.String),
  label: Schema.String,
  /** Exactly what the Hub last wrote there. */
  wrote: Schema.String,
  /** A pointer's rules file: where lines kept for that provider go. */
  rules: Schema.optionalKey(Schema.String),
  /** The AGENTS.md it follows, when that is in a folder below the project's root. */
  source: Schema.optionalKey(Schema.String),
  /** Files that, with text in them, are read instead of this one. */
  overrides: Schema.Array(Schema.String),
  /** The saved original, under the backups folder; null when there was no file. */
  backup: Schema.NullOr(Schema.String),
  savedAt: Schema.Number,
  /** The person changed it between two applies, so Undo leaves it. */
  mine: Schema.optionalKey(Schema.Boolean),
});
type Entry = typeof Entry.Type;

const Saved = Schema.Struct({
  state: Schema.Literals(["applied", "undone"]),
  appliedAt: Schema.Number,
  files: Schema.Record(Schema.String, Entry),
  /** What the last undo left as it was. */
  left: Schema.Array(Schema.String),
  /** The person asked for copies to be updated by themselves. Off until then. */
  keepInStep: Schema.optionalKey(Schema.Boolean),
});
type Saved = typeof Saved.Type;
const decodeSaved = Schema.decodeUnknownSync(Schema.fromJsonString(Saved));

type Read = Awaited<ReturnType<SetupFiles["read"]>>;

interface Planned extends InstructionsChange {
  readonly expected: NonNullable<Read>["stamp"] | null;
  readonly rules?: string;
  readonly source?: string;
  readonly overrides: ReadonlyArray<string>;
}

interface Plan {
  readonly id: string;
  readonly changes: ReadonlyArray<Planned>;
  /** The hash of every file the preview was made from. */
  readonly watched: ReadonlyMap<string, string | null>;
  /** It would change a file git tracks, so none of it is written. */
  readonly tracked: boolean;
}

/** The lines of a followed file that the Hub did not put there. */
function added(entry: Entry, text: string) {
  const inBlock = entry.kind === "copy" && block.test(text);
  const [was, is] = inBlock
    ? [block.exec(entry.wrote)![0], block.exec(text)![0]]
    : [entry.wrote, text];
  const had = new Set(was.split(/\r?\n/).map((line) => line.trim()));
  return is
    .split(/\r?\n/)
    .filter((line) => line.trim() && !had.has(line.trim()) && !line.startsWith("<!-- banneret:"))
    .join("\n");
}

const edited = (entry: Entry, text: string) =>
  entry.kind === "copy"
    ? lf(block.exec(text)?.[0] ?? "") !== lf(block.exec(entry.wrote)![0])
    : lf(text) !== lf(entry.wrote);

/** Lines moved from `file` into the rules file still find the files they import. */
const moved = (file: string, rules: string) => {
  const up = NodePath.relative(NodePath.dirname(rules), NodePath.dirname(file)).replaceAll(
    NodePath.sep,
    "/",
  );
  return (unit: Unit): Unit => ({
    ...unit,
    text: unit.text.replace(/^@(?![~/\\]|[A-Za-z]:)/, () => `@${up}/`),
  });
};

export function makeInstructions(options: {
  readonly stateDir: string;
  readonly home: string;
  readonly files: SetupFiles;
  readonly supported: boolean;
  /** The providers on this machine that the Hub knows how to point at the shared file. */
  readonly targets: () => Promise<ReadonlyArray<Target | Unsupported>>;
  /** The project's folder, when these are its own files and not the person's. */
  readonly project?: string;
}) {
  const { stateDir, home, files, project } = options;
  const sourcePath = NodePath.join(project ?? home, "AGENTS.md");
  const own = NodePath.join(
    stateDir,
    "banneret",
    ...(project ? ["instructions-projects", fingerprint(project).slice(0, 32)] : []),
  );
  const savedPath = NodePath.join(own, "instructions.json");
  const backups = NodePath.join(own, "instructions-backups");
  /** A preview waiting for its apply; a restart forgets it. */
  let pending: Plan | undefined;

  /** How the screen names a file: in a project, its path from the root. */
  const inProject = (path: string) =>
    NodePath.relative(project!, path).replaceAll(NodePath.sep, "/");
  const sharedLabel = (path: string) => (project ? inProject(path) : "AGENTS.md");
  const follows = (entry: Entry) => entry.source ?? sourcePath;

  const load = async (): Promise<Saved | null> => {
    try {
      return decodeSaved(await NodeFSP.readFile(savedPath, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  };

  const save = async (saved: Saved | null) => {
    if (!saved) return NodeFSP.rm(savedPath, { force: true });
    await NodeFSP.mkdir(NodePath.dirname(savedPath), { recursive: true });
    await NodeFSP.writeFile(`${savedPath}.new`, JSON.stringify(saved), { mode: 0o600 });
    await Effect.runPromise(
      retryLockedRename(
        Effect.tryPromise({
          try: () => NodeFSP.rename(`${savedPath}.new`, savedPath),
          catch: (cause) => ({ cause }),
        }),
        // Rejects with the rename's own error.
      ).pipe(Effect.catch(({ cause }) => Effect.die(cause))),
    );
  };

  const keep = async (name: string, text: string) => {
    const path = NodePath.join(backups, name);
    await NodeFSP.mkdir(NodePath.dirname(path), { recursive: true, mode: 0o700 });
    const file = await NodeFSP.open(path, "wx", 0o600);
    try {
      await file.writeFile(text);
      await file.sync();
    } finally {
      await file.close();
    }
  };

  const original = (entry: Entry) =>
    entry.backup === null
      ? Promise.resolve(null)
      : NodeFSP.readFile(NodePath.join(backups, entry.backup), "utf8");

  /** Backup folders are named after when they were made. */
  const prune = async (now: number) => {
    for (const name of await NodeFSP.readdir(backups).catch(() => [])) {
      if (now - Number(name.split("-")[0]) > RETENTION_MS)
        await NodeFSP.rm(NodePath.join(backups, name), { recursive: true, force: true });
    }
  };

  const look = async (path: string, allowTracked = false): Promise<Read | "protected"> => {
    try {
      return await files.read(path, { allowTracked });
    } catch {
      return "protected";
    }
  };

  /** Only a tracked file reads when tracked files are allowed and not otherwise. */
  const isTracked = async (path: string) =>
    (await look(path)) === "protected" && (await look(path, true)) !== "protected";

  /** Whether git now tracks a project file the Hub changed, so undoing would write it. */
  async function committed(saved: Saved) {
    for (const [path, entry] of Object.entries(saved.files))
      if ((await original(entry)) !== entry.wrote && (await isTracked(path))) return true;
    return false;
  }

  const replace = (path: string, from: Read, after: string | null) =>
    files.replace(
      { path, before: from?.text ?? null, after, expected: from?.stamp ?? null },
      async () => {},
    );

  const referenceOnly = () =>
    NodeFSP.access(referenceMarkerPath(stateDir)).then(
      () => true,
      () => false,
    );

  const refuseReferenceOnly = async () => {
    if (await referenceOnly()) throw new InstructionsError({ reason: "refused" });
  };

  async function driftOf(saved: Saved): Promise<InstructionsDrift[]> {
    const found: InstructionsDrift[] = [];
    const entries = Object.entries(saved.files);
    const texts = new Map<string, string | undefined>();
    for (const path of new Set(
      entries.flatMap(([path, entry]) =>
        entry.kind === "source" ? [path] : entry.kind === "rules" ? [] : [follows(entry)],
      ),
    )) {
      const source = await look(path, true);
      const text = source === "protected" ? undefined : (source?.text ?? "");
      texts.set(path, text);
      if (text !== undefined && !text.trim())
        found.push({
          path,
          label: sharedLabel(path),
          agent: null,
          state: "source_missing",
          added: "",
        });
    }
    for (const [path, entry] of entries) {
      if (entry.kind !== "pointer" && entry.kind !== "copy") continue;
      const report = (state: InstructionsDrift["state"], lines = "") =>
        found.push({
          path,
          label: entry.label,
          agent: entry.agent,
          state,
          added: lines,
          ...(entry.kind === "copy" && { copy: true }),
        });
      const file = await look(path);
      if (file === "protected" && project) {
        // Committed since it was applied: only a change to it is worth saying.
        const current = await look(path, true);
        if (current !== "protected" && current && !edited(entry, current.text)) continue;
      }
      if (file === "protected") report("protected");
      else if (!file) report("missing");
      else if (edited(entry, file.text))
        report("edited", safeText(file.text) ? added(entry, file.text) : "");
      else {
        let hidden = false;
        for (const override of entry.overrides) {
          const other = await look(override, true);
          if (other !== "protected" && other?.text.trim()) hidden = true;
        }
        const shared = texts.get(follows(entry))?.trim();
        if (hidden) report("hidden");
        else if (
          entry.kind === "copy" &&
          shared &&
          block.exec(file.text)?.[1] !== fingerprint(shared)
        )
          report("behind");
      }
    }
    return found;
  }

  /** The providers an apply would point at the shared file. */
  async function wouldFollow() {
    const found = [];
    for (const target of await options.targets()) {
      if ("reason" in target) continue;
      if (!target.existingOnly || (await look(target.file)) !== null) found.push(target.agent);
    }
    return found;
  }

  /**
   * With Keep in step on, gives each untouched copy the shared file's latest text. It rewrites only
   * the Hub's own marked block: an edited, deleted or secret-looking file waits for the person.
   */
  async function keepUp() {
    const saved = await load();
    if (saved?.state !== "applied" || !saved.keepInStep || (await referenceOnly())) return;
    const source = await look(sourcePath, true);
    if (source === "protected" || !source?.text.trim() || !safeText(source.text)) return;
    const latest = fingerprint(source.text.trim());
    const entries = { ...saved.files };
    for (const [path, entry] of Object.entries(entries)) {
      if (entry.kind !== "copy") continue;
      const file = await look(path);
      if (file === "protected" || !file || !safeText(file.text) || edited(entry, file.text))
        continue;
      if (block.exec(file.text)![1] === latest) continue;
      const after = withBlock(file.text, copyBlock(source.text));
      try {
        await replace(path, file, after);
      } catch {
        // It stays behind and is shown as that.
        continue;
      }
      entries[path] = {
        ...entry,
        wrote: after,
        // Text of the person's own outside the block: Undo leaves the file.
        ...((entry.mine || file.text !== entry.wrote) && { mine: true }),
      };
      await save({ ...saved, files: entries });
    }
  }

  async function status(now: number): Promise<InstructionsView> {
    await prune(now);
    const saved = await load();
    const applied = saved?.state === "applied";
    const entries = Object.entries(saved?.files ?? {});
    const agents = applied
      ? entries.flatMap(([, entry]) =>
          entry.kind === "pointer" || entry.kind === "copy" ? [entry.agent!] : [],
        )
      : await wouldFollow();
    const savedBackups = [];
    for (const [path, entry] of entries) {
      if (entry.backup === null || now - entry.savedAt > RETENTION_MS) continue;
      savedBackups.push({
        path,
        label: entry.label,
        savedAt: DateTime.formatIso(DateTime.makeUnsafe(entry.savedAt)),
      });
    }
    return {
      supported: options.supported,
      state: saved?.state ?? "off",
      referenceOnly: await referenceOnly(),
      agents: [...new Set(agents)],
      drift: applied ? await driftOf(saved) : [],
      backups: savedBackups,
      canUndo:
        applied && now - saved.appliedAt <= RETENTION_MS && !(project && (await committed(saved))),
      keepInStep: applied && saved.keepInStep === true,
      left: saved?.state === "undone" ? saved.left : [],
    };
  }

  /** Every change a preview shows. Writes nothing. */
  async function plan() {
    const saved = await load();
    const applied = saved?.state === "applied" ? saved.files : {};
    const watched = new Map<string, string | null>();
    const said: Unit[] = [];
    const twice: Unit[] = [];
    const only: Array<{ agent: string; lines: string[] }> = [];
    const merged: string[] = [];
    const skipped: Array<InstructionsPreviewView["skipped"][number]> = [];
    const changes: Planned[] = [];

    /** One folder: its AGENTS.md, and the provider files that are to follow it. */
    async function merge(shared: string, targets: ReadonlyArray<Target>) {
      const at = sharedLabel(shared);
      // A folder below can be left out by itself; the root's file is the merge.
      const leave = (reason: "protected" | "unsafe") => {
        if (shared === sourcePath) throw new InstructionsError({ reason: "failed", file: at });
        skipped.push({ label: at, reason });
      };
      const source = await look(shared, true);
      if (source === "protected") return leave("protected");
      watched.set(shared, source?.stamp.hash ?? null);
      let known = knownLines(source?.text ?? "");
      const moving: Unit[] = [];
      const saidHere: Unit[] = [];
      const twiceHere: Unit[] = [];
      const onlyHere: Array<{ agent: string; lines: string[] }> = [];
      const mergedHere: string[] = [];
      const pointers: Planned[] = [];
      const rules: Planned[] = [];
      const copies: Array<{ target: Target; file: Read; label: string }> = [];

      for (const target of targets) {
        if (NodePath.relative(target.file, shared) === "") continue;
        const label = project
          ? inProject(target.file)
          : target.mode === "pointer"
            ? NodePath.basename(target.file)
            : `${target.agent}'s AGENTS.md`;
        // A project's tracked files are read too: the preview shows them, nothing here writes them.
        const file = await look(target.file, project !== undefined);
        if (target.existingOnly && file === null && !applied[target.file]) continue;
        if (file === "protected" || (file && !safeText(file.text))) {
          skipped.push({ label, reason: file === "protected" ? "protected" : "unsafe" });
          continue;
        }
        watched.set(target.file, file?.stamp.hash ?? null);
        const entry = applied[target.file];
        // An edited file has its own card; a preview never offers to overwrite it.
        if (entry && file && edited(entry, file.text)) continue;
        if (target.mode === "copy") {
          copies.push({ target, file, label });
          continue;
        }
        const pointer: Planned = {
          path: target.file,
          kind: "pointer",
          agent: target.agent,
          label,
          before: file?.text ?? null,
          expected: file?.stamp ?? null,
          after: shim(target.source),
          rules: target.rules!,
          ...(shared !== sourcePath && { source: shared }),
          overrides: [],
        };
        if (!file || lf(file.text) === pointer.after) {
          // Already a pointer: kept as it is on disk.
          pointers.push(file ? { ...pointer, after: file.text } : pointer);
          continue;
        }
        const kept = file.text
          .split(/\r?\n/)
          .filter((line) => line !== SHIM_MARK && line !== shimLine && line !== homeShimLine)
          .join("\n");
        const knownWithThis = new Set(known);
        const sorted = sort(kept, target.words, knownWithThis);
        if (sorted.only.length) {
          const rulesLabel = project ? inProject(target.rules!) : `${target.agent}'s own rules`;
          const current = await look(target.rules!, project !== undefined);
          // With nowhere to move its own lines, the file stays as it is.
          if (current === "protected" || (current && !safeText(current.text))) {
            skipped.push({ label, reason: current === "protected" ? "protected" : "unsafe" });
            continue;
          }
          watched.set(target.rules!, current?.stamp.hash ?? null);
          // A second file of the same provider adds to what the first one already moved.
          const earlier = rules.findIndex((change) => change.path === target.rules);
          const base = earlier < 0 ? (current?.text ?? "") : rules[earlier]!.after;
          const there = knownLines(base);
          const fresh = sorted.only
            .map(moved(target.file, target.rules!))
            .filter((unit) => !there.has([...knownLines(unit.text)][0]!));
          const after = append(base, fresh);
          if (earlier >= 0) rules[earlier] = { ...rules[earlier]!, after };
          else if (after !== base)
            rules.push({
              path: target.rules!,
              kind: "rules",
              agent: target.agent,
              label: rulesLabel,
              before: current?.text ?? null,
              expected: current?.stamp ?? null,
              after,
              overrides: [],
            });
          onlyHere.push({ agent: target.agent, lines: sorted.only.map(plain) });
        }
        known = knownWithThis;
        moving.push(...sorted.shared);
        saidHere.push(...sorted.shared, ...sorted.twice);
        twiceHere.push(...sorted.twice);
        if (units(kept).length) mergedHere.push(target.agent);
        pointers.push(pointer);
      }

      const text = append(source?.text ?? "", moving);
      // Nothing to share here, so nothing in this folder changes.
      if (!text.trim()) return;
      if (!safeText(text)) return leave("unsafe");
      said.push(...saidHere);
      twice.push(...twiceHere);
      for (const { agent, lines } of onlyHere) {
        const listed = only.find((group) => group.agent === agent);
        if (listed) listed.lines.push(...lines);
        else only.push({ agent, lines });
      }
      for (const agent of mergedHere) if (!merged.includes(agent)) merged.push(agent);
      changes.push(
        {
          path: shared,
          kind: "source",
          agent: null,
          label: at,
          before: source?.text ?? null,
          expected: source?.stamp ?? null,
          after: text,
          overrides: [],
        },
        ...pointers,
        ...rules,
        ...copies.map(({ target, file, label }): Planned => ({
          path: target.file,
          kind: "copy",
          agent: target.agent,
          label,
          before: file?.text ?? null,
          expected: file?.stamp ?? null,
          after: withBlock(file?.text ?? "", copyBlock(text)),
          overrides: target.overrides,
        })),
      );
    }

    // The root first, then each folder below it with a file of a provider.
    const folders = new Map<string, Target[]>([[sourcePath, []]]);
    for (const target of await options.targets()) {
      if ("reason" in target) {
        skipped.push({ label: target.agent, reason: target.reason });
        continue;
      }
      const shared = target.shared ?? sourcePath;
      const group = folders.get(shared);
      if (group) group.push(target);
      else folders.set(shared, [target]);
    }
    for (const [shared, targets] of folders) await merge(shared, targets);
    if (!changes.length) throw new InstructionsError({ reason: "empty" });
    const changed = changes.filter((change) => change.before !== change.after);
    const tracked = [];
    if (project)
      for (const change of changed) if (await isTracked(change.path)) tracked.push(change.label);
    const id = NodeCrypto.randomUUID();
    pending = { id, changes, watched, tracked: tracked.length > 0 };
    const preview: InstructionsPreviewView = {
      id,
      tracked,
      files: changed.map(({ path, kind, label, agent, before, after }) => ({
        path,
        kind,
        label,
        agent,
        before,
        after,
      })),
      merged,
      shared: [...new Set(said.map(plain))],
      only,
      twice: [...new Set(twice.map(plain))],
      skipped,
    };
    return preview;
  }

  return {
    status,
    keepUp,

    /** Turning it on brings the copies up to date at once. */
    async keepInStep(on: boolean, now: number): Promise<InstructionsView> {
      // The Hub writes nothing in a project by itself.
      if (project) throw new InstructionsError({ reason: "refused" });
      if (on) await refuseReferenceOnly();
      const saved = await load();
      if (saved?.state !== "applied") throw new InstructionsError({ reason: "stale" });
      await save({ ...saved, keepInStep: on });
      await keepUp();
      return status(now);
    },

    async preview(now: number): Promise<InstructionsView> {
      await refuseReferenceOnly();
      const preview = await plan();
      return { ...(await status(now)), preview };
    },

    async apply(previewId: string, now: number): Promise<InstructionsView> {
      await refuseReferenceOnly();
      const planned = pending;
      if (!planned || planned.id !== previewId) throw new InstructionsError({ reason: "stale" });
      // Its files depend on each other, so writing only the untracked ones would lose lines.
      if (planned.tracked) throw new InstructionsError({ reason: "tracked" });
      for (const [path, hash] of planned.watched) {
        const file = await look(path, true);
        if (file === "protected" || (file?.stamp.hash ?? null) !== hash) {
          pending = undefined;
          throw new InstructionsError({ reason: "stale" });
        }
      }
      const saved = await load();
      const prior = saved?.state === "applied" ? saved : undefined;
      const folder = `${now}-${previewId}`;
      const entries: Record<string, Entry> = { ...prior?.files };
      for (const [index, change] of planned.changes.entries()) {
        // Every original is on disk before the first provider file changes.
        if (change.before !== null) await keep(`${folder}/${index}`, change.before);
        const had = prior?.files[change.path];
        const mine = had?.mine || (had && change.before !== null && change.before !== had.wrote);
        entries[change.path] = {
          kind: change.kind,
          agent: change.agent,
          label: change.label,
          wrote: change.after,
          ...(change.rules && { rules: change.rules }),
          ...(change.source && { source: change.source }),
          overrides: change.overrides,
          backup: had ? had.backup : change.before === null ? null : `${folder}/${index}`,
          savedAt: had?.savedAt ?? now,
          ...(mine && { mine: true }),
        };
      }
      await keep(
        `${folder}/list.json`,
        JSON.stringify(
          planned.changes.map((change) => ({
            path: change.path,
            existed: change.before !== null,
            before: change.expected?.hash ?? null,
            written: fingerprint(change.after),
          })),
        ),
      );
      // Saved first, so a stop in the middle still leaves Undo and the backups.
      await save({
        state: "applied",
        appliedAt: prior?.appliedAt ?? now,
        files: entries,
        left: [],
        ...(prior?.keepInStep && { keepInStep: true }),
      });
      const written: Planned[] = [];
      for (const change of planned.changes) {
        if (change.before === change.after) continue;
        try {
          await replace(
            change.path,
            change.before === null ? null : { text: change.before, stamp: change.expected! },
            change.after,
          );
          written.push(change);
        } catch (error) {
          for (const done of written.reverse()) {
            const file = await look(done.path, true);
            if (file !== "protected" && file?.text === done.after)
              await replace(done.path, file, done.before).catch(() => {});
          }
          await save(saved);
          // The folder keeps this attempt's names from colliding with the next one.
          await NodeFSP.rm(NodePath.join(backups, folder), { recursive: true, force: true });
          throw new InstructionsError({
            reason: (error as Error).message === "changed" ? "stale" : "failed",
            file: change.label,
          });
        }
      }
      pending = undefined;
      return status(now);
    },

    async undo(now: number): Promise<InstructionsView> {
      const saved = await load();
      if (saved?.state !== "applied" || now - saved.appliedAt > RETENTION_MS)
        throw new InstructionsError({ reason: "stale" });
      if (project && (await committed(saved))) throw new InstructionsError({ reason: "tracked" });
      const left: string[] = [];
      for (const [path, entry] of Object.entries(saved.files)) {
        const before = await original(entry);
        // The Hub never changed it.
        if (before === entry.wrote) continue;
        const file = await look(path, true);
        if (file !== "protected" && (file?.text ?? null) === before) continue;
        if (file === "protected" || entry.mine || file?.text !== entry.wrote) {
          left.push(entry.label);
          continue;
        }
        await replace(path, file, before).catch(() => left.push(entry.label));
      }
      pending = undefined;
      await save({ ...saved, state: "undone", left, keepInStep: false });
      return status(now);
    },

    /** What to do with the lines someone added to a file that follows the shared one. */
    async resolve(
      path: string,
      choice: "move" | "keep" | "discard",
      now: number,
    ): Promise<InstructionsView> {
      await refuseReferenceOnly();
      const saved = await load();
      const entry = saved?.state === "applied" ? saved.files[path] : undefined;
      const file = await look(path);
      if (!entry || file === "protected" || !file || !edited(entry, file.text))
        throw new InstructionsError({ reason: "stale" });
      const shared = follows(entry);
      const source = await look(shared, true);
      // Nothing is written while the shared file is gone: a pointer would lead nowhere.
      if (source === "protected" || !source?.text.trim())
        throw new InstructionsError({ reason: "failed", file: sharedLabel(shared) });
      const lines = added(entry, file.text);
      let restored =
        entry.kind === "copy" && block.test(file.text)
          ? file.text.replace(block, () => block.exec(entry.wrote)![0])
          : entry.wrote;
      const addTo = async (target: string, label: string, unit: Unit) => {
        const current = await look(target);
        if (current === "protected") throw new InstructionsError({ reason: "failed", file: label });
        await replace(target, current, append(current?.text ?? "", [unit])).catch(() => {
          throw new InstructionsError({ reason: "failed", file: label });
        });
      };
      if (lines && choice === "move")
        await addTo(shared, sharedLabel(shared), { headings: [], text: lines });
      if (lines && choice === "keep") {
        if (entry.rules)
          await addTo(
            entry.rules,
            `${entry.agent}'s own rules`,
            moved(path, entry.rules)({ headings: [], text: lines }),
          );
        // A copy keeps the provider's own lines outside the block.
        else restored = `${restored.trimEnd()}\n\n${lines}\n`;
      }
      await replace(path, file, restored).catch(() => {
        throw new InstructionsError({ reason: "failed", file: entry.label });
      });
      return status(now);
    },

    async original(path: string, now: number): Promise<InstructionsView> {
      const entry = (await load())?.files[path];
      if (!entry || entry.backup === null || now - entry.savedAt > RETENTION_MS)
        throw new InstructionsError({ reason: "stale" });
      return { ...(await status(now)), original: (await original(entry))! };
    },
  };
}
