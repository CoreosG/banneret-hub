import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { expect, test } from "vite-plus/test";

const script = NodeURL.fileURLToPath(new URL("./check-path-case.mjs", import.meta.url));
const check = (cwd) =>
  NodeChildProcess.spawnSync(process.execPath, [script], { cwd, encoding: "utf8" });

test("rejects tracked paths that differ only by case", () => {
  const cwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "banneret-path-case-"));
  try {
    const git = (args, input) =>
      NodeChildProcess.execFileSync("git", args, { cwd, input, encoding: "utf8" }).trim();
    git(["init", "-q"]);
    const blob = git(["hash-object", "-w", "--stdin"], "fixture");
    // Populate the index directly so the fixture works on case-insensitive disks.
    git(
      ["-c", "core.ignoreCase=false", "update-index", "--index-info"],
      `100644 ${blob}\tUI/Clock.ts\n100644 ${blob}\tui/clock.ts\n`,
    );

    const result = check(cwd);
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toMatch(/"UI\/Clock\.ts".*"ui\/clock\.ts".*rename one/i);
  } finally {
    NodeFS.rmSync(cwd, { recursive: true, force: true });
  }
});

test("accepts the repository's tracked paths", () => {
  const cwd = NodeURL.fileURLToPath(new URL("../..", import.meta.url));
  const result = check(cwd);
  expect(result.status, result.stderr).toBe(0);
});
