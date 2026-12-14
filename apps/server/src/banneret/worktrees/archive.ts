// oxlint-disable effecttsgo/node-builtin-import -- walks the worktree and joins binary patch files byte for byte.
// Banneret Hub: save a worktree's unpushed commits and uncommitted changes as one patch that
// `git am` restores. Nothing in the worktree, its index or its branches changes here, and the
// patch is kept only after replaying it reproduces the saved files exactly.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";

type Git = GitVcsDriver.GitVcsDriver["Service"];

export class WorktreeArchiveError extends Schema.TaggedError<WorktreeArchiveError>()(
  "WorktreeArchiveError",
  { detail: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return this.detail;
  }
}

const refuse = (detail: string) => new WorktreeArchiveError({ detail });
const io = <A>(detail: string, run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => new WorktreeArchiveError({ detail, cause }),
  });

const WALK_LIMIT = 2_000_000;
const IN_PROGRESS = [
  "MERGE_HEAD",
  "MERGE_AUTOSTASH",
  "CHERRY_PICK_HEAD",
  "REVERT_HEAD",
  "rebase-merge",
  "rebase-apply",
  "BISECT_LOG",
];
// The user's Git settings must not change the shape of a patch.
const PATCH_CONFIG = [
  "-c",
  "diff.noprefix=false",
  "-c",
  "diff.mnemonicPrefix=false",
  "-c",
  "core.quotePath=true",
  "-c",
  "format.signoff=false",
];
// Commits made only to carry uncommitted files into the patch. No ref ever names them.
const CARRIER_IDENTITY = {
  GIT_AUTHOR_NAME: "Banneret Hub",
  GIT_AUTHOR_EMAIL: "archive@banneret.local",
  GIT_COMMITTER_NAME: "Banneret Hub",
  GIT_COMMITTER_EMAIL: "archive@banneret.local",
};

const runner = (git: Git, cwd: string) =>
  Effect.fnUntraced(function* (args: ReadonlyArray<string>, env?: NodeJS.ProcessEnv) {
    const result = yield* git.execute({
      operation: "BanneretWorktrees.archive",
      cwd,
      args,
      ...(env === undefined ? {} : { env }),
      maxOutputBytes: 32 * 1024 * 1024,
      timeoutMs: 600_000,
    });
    if (result.stdoutTruncated) return yield* refuse("Git printed more than could be checked.");
    return result.stdout.replace(/\n$/, "");
  });

const exists = (path: string) =>
  NodeFSP.lstat(path).then(
    () => true,
    () => false,
  );

/** A repository below the root: Git records only a pointer to it, and removal deletes it. */
async function nestedRepository(root: string): Promise<string | null> {
  const pending = [root];
  let seen = 0;
  while (pending.length > 0) {
    const directory = pending.pop()!;
    const entries = await NodeFSP.readdir(directory, { withFileTypes: true });
    seen += entries.length;
    if (seen > WALK_LIMIT) throw new Error("too many files to inspect");
    const names = new Set(entries.map((entry) => entry.name.toLowerCase()));
    if (
      directory !== root &&
      (names.has(".git") || (names.has("head") && names.has("objects") && names.has("refs")))
    )
      return directory;
    for (const entry of entries)
      if (entry.isDirectory() && !(directory === root && entry.name === ".git"))
        pending.push(NodePath.join(directory, entry.name));
  }
  return null;
}

/** Why a patch could not carry everything in this worktree, or null when it can. */
export const unarchivableReason = Effect.fn("BanneretWorktrees.unarchivable")(function* (
  git: Git,
  cwd: string,
) {
  const run = runner(git, cwd);
  const adminDir = yield* run(["rev-parse", "--absolute-git-dir"]);
  const inAdmin = (name: string) => Effect.promise(() => exists(NodePath.join(adminDir, name)));
  if (yield* inAdmin("locked")) return "The worktree is locked.";
  if (yield* inAdmin("index.lock")) return "Git is using the worktree (its index is locked).";
  for (const name of IN_PROGRESS)
    if (yield* inAdmin(name))
      return "A merge, rebase or bisect is in progress. Finish or abort it first.";
  if (yield* inAdmin("modules")) return "It has submodules, which a patch cannot carry.";
  const sparse = yield* run(["config", "--type=bool", "--default=false", "core.sparseCheckout"]);
  const indexed = yield* run(["ls-files", "-s", "-v", "-z"]);
  for (const record of indexed.split("\0").filter(Boolean)) {
    const tag = record[0]!;
    const mode = record.slice(2, 8);
    const file = record.slice(record.indexOf("\t") + 1);
    const onDisk = () => Effect.promise(() => exists(NodePath.join(cwd, file)));
    if (mode === "160000") {
      if (yield* Effect.promise(() => exists(NodePath.join(cwd, file, ".git"))))
        return "It has submodules, which a patch cannot carry.";
      continue;
    }
    // Lowercase is assume-unchanged, S is skip-worktree: Git would leave their edits out.
    const hidden = /^[a-z]$/.test(tag) || tag === "S";
    if (hidden && !(sparse === "true" && tag === "S" && !(yield* onDisk())))
      return `Git is told to ignore changes to ${file}, so a patch would miss them.`;
  }
  const nested = yield* io("The worktree could not be fully inspected.", () =>
    nestedRepository(cwd),
  );
  return nested === null ? null : `It holds another Git repository (${nested}).`;
});

const temporaryFolder = Effect.acquireRelease(
  io("Could not make a temporary folder.", () =>
    NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "banneret-archive-")),
  ),
  (folder) => Effect.promise(() => NodeFSP.rm(folder, { recursive: true, force: true })),
);

/** The commit, the staged files and every file as it is now. The worktree stays untouched. */
const takeSnapshot = Effect.fnUntraced(function* (git: Git, cwd: string, scratch: string) {
  const run = runner(git, cwd);
  const head = yield* run(["rev-parse", "HEAD"]);
  const headTree = yield* run(["rev-parse", "HEAD^{tree}"]);
  // A copy of the index, so staging everything never touches the worktree's own.
  const index = NodePath.join(scratch, "index");
  const realIndex = NodePath.resolve(cwd, yield* run(["rev-parse", "--git-path", "index"]));
  yield* io("Could not copy the Git index.", () => NodeFSP.copyFile(realIndex, index));
  const staging = { ...CARRIER_IDENTITY, GIT_INDEX_FILE: index };
  const stagedTree = yield* run(["write-tree"], staging);
  yield* run(["add", "--all"], staging);
  const tree = yield* run(["write-tree"], staging);
  return { head, headTree, stagedTree, tree, staging };
});

export interface WorktreeContents {
  readonly head: string;
  readonly stagedTree: string;
  /** Every tracked and untracked file as it was. */
  readonly tree: string;
}

/** Whether every file, staged or not, and the commit are still as they were. */
export const stillHolds = Effect.fn("BanneretWorktrees.stillHolds")(function* (
  git: Git,
  cwd: string,
  saved: WorktreeContents,
) {
  const now = yield* takeSnapshot(git, cwd, yield* temporaryFolder);
  return now.head === saved.head && now.stagedTree === saved.stagedTree && now.tree === saved.tree;
}, Effect.scoped);

export interface SavedPatch extends WorktreeContents {
  /** Null when the worktree held nothing a remote does not already hold. */
  readonly path: string | null;
  /** The commit the patch applies onto; null when it starts from an empty repository. */
  readonly base: string | null;
}

export const savePatch = Effect.fn("BanneretWorktrees.savePatch")(function* (
  git: Git,
  input: { readonly cwd: string; readonly directory: string; readonly name: string },
) {
  const run = runner(git, input.cwd);
  const scratch = yield* temporaryFolder;
  const {
    head,
    headTree,
    stagedTree,
    tree: fullTree,
    staging,
  } = yield* takeSnapshot(git, input.cwd, scratch);
  const contents = { head, stagedTree, tree: fullTree };

  const lines = (text: string) => text.split("\n").filter(Boolean);
  const unpushed = lines(yield* run(["rev-list", "--first-parent", head, "--not", "--remotes"]));
  if (unpushed.length === 0 && stagedTree === headTree && fullTree === headTree)
    return { ...contents, path: null, base: head } satisfies SavedPatch;
  const oldest = unpushed.at(-1) ?? head;
  const parents = (yield* run(["rev-list", "--parents", "--max-count=1", oldest])).split(" ");
  // With nothing unpushed the patch starts at HEAD, which a remote holds.
  let base: string | null = unpushed.length === 0 ? head : (parents[1] ?? null);
  const merges = yield* run([
    "rev-list",
    "--min-parents=2",
    "--max-count=1",
    head,
    "--not",
    "--remotes",
  ]);
  let tip = head;
  if (merges !== "") {
    // Flatten only the committed history. The index and working files may each hold different edits.
    const subjects = yield* run(["log", "--format=- %s", head, "--not", "--remotes"]);
    tip = yield* run(
      [
        "commit-tree",
        headTree,
        ...(base === null ? [] : ["-p", base]),
        "-m",
        "Unpushed work saved by Banneret Hub",
        "-m",
        subjects,
      ],
      staging,
    );
  }
  const carry = Effect.fnUntraced(function* (tree: string, message: string) {
    tip = yield* run(["commit-tree", tree, "-p", tip, "-m", message], staging);
  });
  const separateIndex = stagedTree !== headTree && stagedTree !== fullTree;
  if (separateIndex) yield* carry(stagedTree, "Staged changes saved by Banneret Hub");
  if (separateIndex || fullTree !== headTree)
    yield* carry(fullTree, "Uncommitted changes saved by Banneret Hub");
  if (tip === base) return yield* refuse("There is nothing to save in this worktree.");

  const patches = NodePath.join(scratch, "patches");
  yield* run([
    ...PATCH_CONFIG,
    "format-patch",
    "--output-directory",
    patches,
    "--binary",
    "--full-index",
    "--no-renames",
    "--no-ext-diff",
    "--no-textconv",
    "--no-signature",
    "--no-cover-letter",
    "--no-thread",
    "--no-attach",
    "--no-stat",
    ...(base === null ? ["--root", tip] : [`${base}..${tip}`]),
  ]);
  const names = yield* io("Could not read the patch files.", () => NodeFSP.readdir(patches));
  if (names.length === 0) return yield* refuse("There is nothing to save in this worktree.");
  const parts = yield* io("Could not read the patch files.", () =>
    Promise.all(
      names
        .sort((a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10))
        .map((name) => NodeFSP.readFile(NodePath.join(patches, name))),
    ),
  );
  const target = NodePath.join(
    input.directory,
    `${input.name}${base === null ? "" : `-on-${base.slice(0, 12)}`}.patch`,
  );
  const draft = NodePath.join(scratch, "all.patch");
  yield* io("Could not write the patch.", () => NodeFSP.writeFile(draft, Buffer.concat(parts)));

  // Replay the joined file the way `git am` reads it: split into mails, apply each in order.
  const mails = NodePath.join(scratch, "mails");
  yield* io("Could not make a temporary folder.", () => NodeFSP.mkdir(mails));
  // `--keep-cr`: without it Git strips carriage returns, and `git am` needs the same flag.
  yield* run(["mailsplit", "--keep-cr", `-o${mails}`, draft]);
  const replay = { GIT_INDEX_FILE: NodePath.join(scratch, "replay-index") };
  yield* run(["read-tree", base === null ? "--empty" : base], replay);
  const series = (yield* io("Could not read the patch back.", () => NodeFSP.readdir(mails))).sort();
  for (const [index, mail] of series.entries()) {
    // Before the final patch, replay must also reproduce any staged-only version.
    if (
      separateIndex &&
      index === series.length - 1 &&
      (yield* run(["write-tree"], replay)) !== stagedTree
    )
      return yield* refuse("The patch would not restore staged changes, so nothing was removed.");
    // An empty commit has a mail but no diff. Keep it for git am --empty=keep.
    yield* run(
      ["apply", "--cached", "--allow-empty", "--whitespace=nowarn", NodePath.join(mails, mail)],
      replay,
    );
  }
  if ((yield* run(["write-tree"], replay)) !== fullTree)
    return yield* refuse("The patch would not restore the files exactly, so nothing was removed.");

  yield* io("Could not save the patch.", async () => {
    await NodeFSP.mkdir(input.directory, { recursive: true, mode: 0o700 });
    // Never over an earlier archive. Flushed before anything it stands in for is deleted.
    const file = await NodeFSP.open(target, "wx", 0o600);
    try {
      await file.writeFile(Buffer.concat(parts));
      await file.sync();
    } finally {
      await file.close();
    }
  });
  return { ...contents, path: target, base } satisfies SavedPatch;
}, Effect.scoped);
