import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";

function withRepository(run) {
  const cwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "banneret-hook-budget-"));
  try {
    const git = (...args) =>
      NodeChildProcess.execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    const write = (file, content) => NodeFS.writeFileSync(NodePath.join(cwd, file), content);
    const commit = (title) => {
      git("add", ".");
      git("commit", "-qm", title);
    };
    const check = (...args) =>
      NodeChildProcess.spawnSync(process.execPath, ["scripts/banneret/hook-budget.mjs", ...args], {
        cwd,
        encoding: "utf8",
      });

    git("init", "-q", "-b", "main");
    git("config", "user.name", "Fixture");
    git("config", "user.email", "fixture@example.test");
    git("config", "commit.gpgSign", "false");
    NodeFS.mkdirSync(NodePath.join(cwd, "scripts/banneret"), { recursive: true });
    write("scripts/banneret/UPSTREAM_TAG", "v0.1.13\n");
    write("upstream.txt", "upstream\n");
    write("another-upstream.txt", "upstream\n");
    commit("upstream");
    git("update-ref", "refs/upstream-tags/v0.1.13", "HEAD");
    git("tag", "v0.1.13");
    NodeFS.copyFileSync(
      new URL("../../scripts/banneret/hook-budget.mjs", import.meta.url),
      NodePath.join(cwd, "scripts/banneret/hook-budget.mjs"),
    );

    run({ cwd, git, write, commit, check });
  } finally {
    NodeFS.rmSync(cwd, { recursive: true, force: true });
  }
}

NodeTest.test("checks the committed patch against the cap without recording a total", () => {
  withRepository(({ cwd, git, write, commit, check }) => {
    write("fork.txt", "fork only\n".repeat(901));

    for (const lines of [899, 900, 901]) {
      NodeFS.writeFileSync(
        NodePath.join(cwd, "upstream.txt"),
        "upstream\n" + "fork change\n".repeat(lines),
      );
      commit(`patch with ${lines} changed lines`);
      const result = check("--by-file");
      NodeAssert.equal(result.status, lines > 900 ? 1 : 0, result.stderr);
      NodeAssert.match(result.stdout, new RegExp(`1 files touched, ${lines} lines changed`));
      NodeAssert.equal(git("status", "--porcelain"), "");
      NodeAssert.equal(
        NodeFS.existsSync(NodePath.join(cwd, "scripts/banneret/hook-budget.json")),
        false,
      );

      if (lines === 899) git("tag", "v0.1.1300");
      if (lines === 900) {
        const summary = check("--summary", "v0.1.1300");
        NodeAssert.equal(summary.status, 0, summary.stderr);
        NodeAssert.equal(
          summary.stdout.trim(),
          "Upstream patch: 1 files / 900 lines (0 files / +1 line since v0.1.1300)",
        );
      }
    }
  });
});

NodeTest.test("checks the result of merging the PR into freshly fetched main", () => {
  withRepository(({ cwd, git, write, commit, check }) => {
    const remotePath = NodePath.join(cwd, ".git", "fixture-origin");
    git("init", "--bare", "-q", remotePath);
    const remote = NodeURL.pathToFileURL(remotePath).href;
    git("remote", "add", "origin", remote);
    git("config", `url.${remote}.insteadOf`, "https://github.com/pingdotgg/t3code.git");
    const output = NodePath.join(cwd, ".git", "github-output");
    const run = (script) =>
      NodeChildProcess.spawnSync(
        "bash",
        [NodeURL.fileURLToPath(new URL(script, import.meta.url))],
        { cwd, encoding: "utf8", env: { ...process.env, GITHUB_OUTPUT: output } },
      );

    write("upstream.txt", "upstream\n" + "fork main\n".repeat(800));
    commit("main when the PR was opened");
    const staleMain = git("rev-parse", "HEAD");
    git("push", "-q", "origin", "main", "refs/tags/v0.1.13");

    git("switch", "-qc", "feature");
    write("another-upstream.txt", "upstream\n" + "fork PR\n".repeat(60));
    commit("PR comfortably within budget on its own");
    const pr = git("rev-parse", "HEAD");
    const before = run("./check-hook-budget.sh");
    NodeAssert.equal(before.status, 0, before.stderr);
    NodeAssert.match(before.stdout, /860 lines changed/);
    NodeAssert.equal(NodeFS.existsSync(output), false);

    git("switch", "-q", "main");
    write("upstream.txt", "upstream\n" + "fork main\n".repeat(850));
    commit("another PR merges while this PR is open");
    const latestMain = git("rev-parse", "HEAD");
    git("push", "-q", "origin", "main");
    NodeAssert.equal(check("--summary").status, 0);

    git("switch", "-q", "--detach", pr);
    git("update-ref", "refs/remotes/origin/main", staleMain);
    const merge = run("./merge-pr-into-main.sh");
    NodeAssert.equal(merge.status, 0, merge.stderr);
    NodeAssert.equal(git("show", "-s", "--format=%P", "HEAD"), `${latestMain} ${pr}`);

    const combined = run("./check-hook-budget.sh");
    NodeAssert.equal(combined.status, 1, combined.stderr);
    NodeAssert.match(combined.stdout, /910 lines changed/);
    NodeAssert.equal(NodeFS.readFileSync(output, "utf8"), "over-budget=true\n");

    NodeFS.unlinkSync(output);
    git("push", "-q", "origin", ":refs/tags/v0.1.13");
    const unavailable = run("./check-hook-budget.sh");
    NodeAssert.notEqual(unavailable.status, 0);
    NodeAssert.equal(NodeFS.existsSync(output), false);
  });
});
