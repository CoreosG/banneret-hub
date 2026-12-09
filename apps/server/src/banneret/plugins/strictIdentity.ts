// Banneret Hub: a repository identity read that tells "no remote" from "could not read". The shared
// resolver returns null for both, which would turn a company's repository claim into Personal.
import type { RepositoryIdentity } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { ProcessRunner } from "../../processRunner.ts";
import { ProjectEnrichmentService } from "../../project/ProjectEnrichmentService.ts";
import { unsetInheritedRepositoryEnv } from "../../vcs/VcsProcess.ts";
import { readForMemory } from "../Workspaces.ts";

export class RepositoryUnreadable extends Schema.TaggedError<RepositoryUnreadable>()(
  "RepositoryUnreadable",
  { root: Schema.String },
) {}

export const confirmsNoRepositoryRemote = Effect.fn("Banneret.confirmsNoRepositoryRemote")(
  function* (root: string, runner: ProcessRunner["Service"]) {
    const platform = yield* HostProcess.Platform;
    const result = yield* runner
      .run({
        command: "git",
        args: ["-C", root, "remote"],
        env: {
          ...process.env,
          ...unsetInheritedRepositoryEnv(process.env, platform),
          LC_ALL: "C",
          GIT_TERMINAL_PROMPT: "0",
        },
        timeout: "10 seconds",
        timeoutBehavior: "timedOutResult",
      })
      .pipe(Effect.option);
    const out = Option.getOrUndefined(result);
    if (!out || out.timedOut) return false;
    return out.code === 0
      ? out.stdout.trim() === ""
      : out.code === 128 && out.stderr.startsWith("fatal: not a git repository (");
  },
);

/** Null only when the folder is no repository or has no remote; any other miss fails. */
export const strictRepositoryIdentity = Effect.fn("Banneret.strictRepositoryIdentity")(function* (
  root: string,
) {
  const enrichment = yield* Effect.serviceOption(ProjectEnrichmentService);
  if (Option.isNone(enrichment)) return yield* new RepositoryUnreadable({ root });
  const identity: RepositoryIdentity | null = yield* enrichment.value.readRepositoryIdentity(root);
  if (identity !== null) return identity;
  // Without a repository claim anywhere, the identity cannot change the owner.
  const workspaces = yield* readForMemory.pipe(Effect.orElseSucceed(() => undefined));
  if (workspaces?.every((w) => !w.projectKeys.some((key) => key.startsWith("repo:")))) return null;
  const runner = yield* Effect.serviceOption(ProcessRunner);
  if (Option.isSome(runner) && (yield* confirmsNoRepositoryRemote(root, runner.value))) return null;
  return yield* new RepositoryUnreadable({ root });
});
