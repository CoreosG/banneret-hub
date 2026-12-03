import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

NodeTest.test("checks the committed patch against the cap without recording a total", () => {
  const cwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "banneret-hook-budget-"));
  try {
    const git = (...args) =>
      NodeChildProcess.execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    const commit = (title) => {
      git("add", ".");
      git(
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.test",
        "commit",
        "-qm",
        title,
      );
    };
    const check = (...args) =>
      NodeChildProcess.spawnSync(process.execPath, ["scripts/banneret/hook-budget.mjs", ...args], {
        cwd,
        encoding: "utf8",
      });

    git("init", "-q");
    NodeFS.mkdirSync(NodePath.join(cwd, "scripts/banneret"), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(cwd, "scripts/banneret/UPSTREAM_TAG"), "v0.1.13\n");
    NodeFS.writeFileSync(NodePath.join(cwd, "upstream.txt"), "upstream\n");
    commit("upstream");
    git("update-ref", "refs/upstream-tags/v0.1.13", "HEAD");
    NodeFS.copyFileSync(
      new URL("../../scripts/banneret/hook-budget.mjs", import.meta.url),
      NodePath.join(cwd, "scripts/banneret/hook-budget.mjs"),
    );
    NodeFS.writeFileSync(NodePath.join(cwd, "fork.txt"), "fork only\n".repeat(901));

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
  } finally {
    NodeFS.rmSync(cwd, { recursive: true, force: true });
  }
});
