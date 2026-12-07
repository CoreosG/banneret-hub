import { BanneretThreadMoveError } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { ProcessRunner } from "../processRunner.ts";
import { RepositoryIdentityResolver } from "../project/RepositoryIdentityResolver.ts";
import { explicitBareRepositoryEnv, unsetInheritedRepositoryEnv } from "../vcs/VcsProcess.ts";

const unknownIdentity = () =>
  new BanneretThreadMoveError({ message: "Could not verify project repository ownership." });

const notRepository = "fatal: not a git repository (or any of the parent directories): .git";
const filesystemBoundary =
  /^fatal: not a git repository \(or any parent up to mount point [^\n]*\)\nStopping at filesystem boundary \(GIT_DISCOVERY_ACROSS_FILESYSTEM not set\)\.$/;

const hasRepositoryMarker = Effect.fnUntraced(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let directory = yield* fs.realPath(root);
  while (true) {
    const entries = yield* fs.readDirectory(directory);
    if (entries.includes(".git") || (entries.includes("HEAD") && entries.includes("objects")))
      return true;
    const parent = path.dirname(directory);
    if (parent === directory) return false;
    directory = parent;
  }
});

export const freshRepositoryIdentity = Effect.fn("BanneretLinkedOrganization.repositoryIdentity")(
  function* (root: string) {
    const resolver = Option.getOrUndefined(yield* Effect.serviceOption(RepositoryIdentityResolver));
    const runner = Option.getOrUndefined(yield* Effect.serviceOption(ProcessRunner));
    if (!resolver || !runner) return yield* unknownIdentity();
    const platform = yield* HostProcess.Platform;
    const env = {
      ...unsetInheritedRepositoryEnv(process.env, platform),
      ...explicitBareRepositoryEnv(process.env, platform),
      LC_ALL: "C",
    };
    const git = (args: readonly string[]) =>
      runner
        .run({
          command: "git",
          args: ["-C", root, ...args],
          env,
          timeout: "3 seconds",
          timeoutBehavior: "timedOutResult",
        })
        .pipe(
          Effect.mapError(unknownIdentity),
          Effect.filterOrFail(
            (result) =>
              !result.timedOut &&
              !result.stdoutTruncated &&
              !result.stderrTruncated &&
              !result.stdoutInvalidUtf8 &&
              !result.stderrInvalidUtf8,
            unknownIdentity,
          ),
        );

    const implicit = yield* git(["rev-parse", "--absolute-git-dir"]);
    const diagnostic = implicit.stderr.trimEnd();
    let gitDirectory = implicit.stdout.replace(/\n$/, "");
    if (
      implicit.code === 128 &&
      diagnostic.startsWith("fatal: cannot use bare repository '") &&
      diagnostic.endsWith("' (safe.bareRepository is 'explicit')")
    ) {
      const fs = yield* FileSystem.FileSystem;
      const entries = yield* fs.readDirectory(root).pipe(Effect.mapError(unknownIdentity));
      const bare = yield* git([
        entries.includes("HEAD") ? "--git-dir=." : "--git-dir=.git",
        "rev-parse",
        "--is-bare-repository",
        "--absolute-git-dir",
      ]);
      if (bare.code !== 0 || bare.stderr || !bare.stdout.startsWith("true\n"))
        return yield* unknownIdentity();
      gitDirectory = bare.stdout.slice("true\n".length).replace(/\n$/, "");
    } else if (implicit.code !== 0) {
      if (
        implicit.code !== 128 ||
        implicit.stdout ||
        (diagnostic !== notRepository && !filesystemBoundary.test(diagnostic)) ||
        // Git can report the same diagnostic for an incomplete repository.
        (yield* hasRepositoryMarker(root).pipe(Effect.mapError(unknownIdentity)))
      )
        return yield* unknownIdentity();
      return null;
    } else if (implicit.stderr) {
      return yield* unknownIdentity();
    }

    if (!(yield* Path.Path).isAbsolute(gitDirectory)) return yield* unknownIdentity();
    const gitDir = `--git-dir=${gitDirectory}`;
    const [remotes, config] = yield* Effect.all(
      [
        git([gitDir, "remote", "-v"]),
        git([gitDir, "config", "--get-regexp", "^remote\\..*\\.(url|gh-resolved)$"]),
      ],
      { concurrency: 2 },
    );
    if (
      remotes.code !== 0 ||
      remotes.stderr ||
      ![0, 1].includes(config.code ?? -1) ||
      config.stderr
    )
      return yield* unknownIdentity();
    if (!remotes.stdout) return null;
    const identity = yield* resolver.resolve(root, { refresh: true }).pipe(
      Effect.timeoutOrElse({
        duration: "5 seconds",
        orElse: () => Effect.fail(unknownIdentity()),
      }),
    );
    if (!identity) return yield* unknownIdentity();
    return identity;
  },
);
