// oxlint-disable effecttsgo/node-builtin-import -- Git prepares a private directory for the review thread.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import type { AskPr } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { type FindTracker, isNamedHost, isRepositoryPath } from "../trackers.ts";

// Git may inherit repository-local paths from the process that started the Hub.
function gitEnvironment() {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  for (const key of [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_COMMON_DIR",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  ])
    delete env[key];
  return env;
}
const exec = NodeUtil.promisify(NodeChildProcess.execFile);

export class ReviewSourceError extends Schema.TaggedError<ReviewSourceError>()(
  "ReviewSourceError",
  { message: Schema.String },
) {}

/** Where a review ask's pull request head is fetched from. */
export interface ReviewSource {
  readonly remote: string;
  readonly ref: string;
}

/**
 * The ask's tracker, host and repository come from another agent. Its head is fetched only from a host
 * the person has a login on with that tracker's driver, and only under the ref that driver publishes.
 */
export const reviewSource = Effect.fn("ReviewCheckout.reviewSource")(function* (
  find: FindTracker,
  pr: AskPr,
) {
  const driver = find(pr.tracker);
  const name = driver?.name ?? pr.tracker;
  const headRef = driver?.headRef;
  if (driver === undefined || headRef === undefined)
    return yield* new ReviewSourceError({
      message: `Reviews of ${name} pull requests are not supported here.`,
    });
  if (
    !isNamedHost(pr.host) ||
    !isRepositoryPath(pr.repo) ||
    !Number.isSafeInteger(pr.number) ||
    pr.number < 1 ||
    !/^[0-9a-f]{40}$/.test(pr.headSha)
  )
    return yield* new ReviewSourceError({
      message: `Choose a ${name} pull request and its full head SHA.`,
    });
  if (driver.issues === undefined)
    return yield* new ReviewSourceError({ message: `${name} cannot say who is signed in.` });
  yield* driver.issues.getViewer({ cwd: "/", host: pr.host }).pipe(
    Effect.mapError(
      () =>
        // oxlint-disable-next-line t3code/require-error-cause -- The client gets a fixed sign-in error without the original credential or response.
        new ReviewSourceError({ message: `Sign in to ${name} on ${pr.host} to review there.` }),
    ),
  );
  return {
    remote: "https://" + pr.host + "/" + pr.repo + ".git",
    ref: headRef(pr.number),
  } satisfies ReviewSource;
});

export async function currentReviewHead(source: ReviewSource) {
  const { stdout } = await exec("git", ["ls-remote", "--exit-code", source.remote, source.ref], {
    timeout: 30000,
    env: gitEnvironment(),
  });
  return stdout.split(/\s/)[0];
}

export async function reviewCheckout(source: ReviewSource, headSha: string) {
  const cwd = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "banneret-review-"));
  const git = async (...args: string[]) =>
    (
      await exec("git", ["-c", "core.hooksPath=/dev/null", ...args], {
        cwd,
        timeout: 120000,
        env: gitEnvironment(),
      })
    ).stdout.trim();
  try {
    await git("init", "--quiet", "--template=");
    await git("remote", "add", "origin", source.remote);
    await git("fetch", "--no-tags", "origin", source.ref);
    if ((await git("rev-parse", "FETCH_HEAD")) !== headSha) throw new Error("head_moved");
    await git("checkout", "--quiet", "--detach", headSha);
    return cwd;
  } catch (error) {
    await NodeFSP.rm(cwd, { recursive: true, force: true });
    throw error;
  }
}
