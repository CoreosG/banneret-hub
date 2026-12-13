// oxlint-disable effecttsgo/node-builtin-import -- use a real temporary Git repository for the checkout test.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import { IssueTrackerKind } from "@t3tools/contracts";
import {
  IssueTrackerError,
  type IssueTrackerApi,
} from "@t3tools/source-control-core/server/IssueTracker";
import * as Effect from "effect/Effect";
import type { FindTracker } from "../trackers.ts";
import { reviewCheckout, reviewSource } from "./ReviewCheckout.ts";

it("checks out the requested PR head in a clean directory and rejects a moved head", async () => {
  const repo = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "review-test-"));
  using cleanup = new DisposableStack();
  cleanup.defer(() => NodeFS.rmSync(repo, { recursive: true, force: true }));
  const git = (cwd: string, ...args: string[]) =>
    NodeChildProcess.execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git(repo, "init", "-q");
  git(
    repo,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.org",
    "commit",
    "--allow-empty",
    "-qm",
    "head",
  );
  const headSha = git(repo, "rev-parse", "HEAD");
  git(repo, "update-ref", "refs/pull/2/head", headSha);
  NodeFS.writeFileSync(NodePath.join(repo, "private"), "builder changes");
  const source = { remote: repo, ref: "refs/pull/2/head" };
  const cwd = await reviewCheckout(source, headSha);
  cleanup.defer(() => NodeFS.rmSync(cwd, { recursive: true, force: true }));
  expect(git(cwd, "status", "--porcelain")).toBe("");
  expect(git(cwd, "rev-parse", "HEAD")).toBe(headSha);
  await expect(reviewCheckout(source, "0".repeat(40))).rejects.toThrow("head_moved");
});

it.effect(
  "fetches only from a host the person has a login on, under the ref the tracker publishes",
  () =>
    Effect.gen(function* () {
      const asked: string[] = [];
      const find: FindTracker = (tracker) => {
        const headRef = {
          github: (n: number) => `refs/pull/${n}/head`,
          gitlab: (n: number) => `refs/merge-requests/${n}/head`,
        }[tracker];
        return headRef === undefined
          ? undefined
          : {
              tracker,
              name: tracker === "gitlab" ? "GitLab" : "GitHub",
              headRef,
              commentEdits: undefined,
              pullRequests: null,
              issues: {
                getViewer: ({ host }: { host: string }) => {
                  asked.push(host);
                  return ["github.com", "gitlab.example.test"].includes(host)
                    ? Effect.succeed("ada")
                    : Effect.fail(
                        new IssueTrackerError({
                          tracker: IssueTrackerKind.make(tracker),
                          operation: "getViewer",
                          reason: "unauthenticated",
                          detail: "No login.",
                        }),
                      );
                },
              } as unknown as IssueTrackerApi,
            };
      };
      const pr = {
        tracker: "gitlab",
        host: "gitlab.example.test",
        repo: "group/sub/app",
        number: 3,
        headSha: "a".repeat(40),
      };
      expect(yield* reviewSource(find, pr)).toEqual({
        remote: "https://gitlab.example.test/group/sub/app.git",
        ref: "refs/merge-requests/3/head",
      });
      expect(yield* reviewSource(find, { ...pr, tracker: "github", host: "github.com" })).toEqual({
        remote: "https://github.com/group/sub/app.git",
        ref: "refs/pull/3/head",
      });
      asked.length = 0;
      for (const other of [
        { tracker: "gitlab", host: "gitlab.attacker.test" },
        { tracker: "forgejo", host: "gitlab.example.test" },
        { tracker: "gitlab", host: "gitlab.example.test@evil.test" },
        { tracker: "gitlab", host: "localhost:8080" },
        { tracker: "gitlab", host: "10.0.0.5" },
        { tracker: "gitlab", host: "127.0xa" },
        { tracker: "gitlab", host: "gitlab.example.test." },
        { tracker: "gitlab", host: "gitlab.example.test:0" },
        { tracker: "gitlab", host: "gitlab.example.test:65536" },
        { tracker: "gitlab", host: "gitlab" },
        { tracker: "gitlab", repo: "group/../app" },
        { tracker: "gitlab", headSha: "abc" },
      ]) {
        const result = yield* Effect.result(reviewSource(find, { ...pr, ...other }));
        expect(result._tag, JSON.stringify(other)).toBe("Failure");
      }
      // Only the host a login was asked for is ever contacted; malformed asks contact nothing.
      expect(asked).toEqual(["gitlab.attacker.test"]);
    }),
);
