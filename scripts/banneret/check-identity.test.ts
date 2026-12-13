// oxlint-disable effecttsgo/node-builtin-import -- runs the standalone identity checker in a temporary Git repository.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";

it.each([
  [
    "apps/server/src/banneret/service/launcherNames.ts",
    'export const POSIX_LAUNCHER = "banneret";',
    'export const POSIX_LAUNCHER = "t3";',
  ],
  [
    "apps/mobile/src/banneret/crashReportConfig.ts",
    'env.EXPO_PUBLIC_BANNERET_CRASH_REPORTS === "1"',
    'env.EXPO_PUBLIC_BANNERET_CRASH_REPORTS === "t3"',
  ],
])("rejects a bare upstream launcher string in %s", (source, original, regression) => {
  const cwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "banneret-identity-check-"));
  try {
    const scripts = [
      "scripts/banneret/check-identity.mjs",
      "scripts/banneret/brand.mjs",
      "scripts/banneret/egress/brand.mjs",
      "scripts/banneret/identity-baseline.json",
    ];
    for (const file of [...scripts, source]) {
      const target = NodePath.join(cwd, file);
      NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true });
      NodeFS.copyFileSync(new URL(`../../${file}`, import.meta.url), target);
    }

    NodeChildProcess.execFileSync("git", ["init", "-q"], { cwd });
    NodeChildProcess.execFileSync("git", ["add", "--", source], { cwd });
    const check = () =>
      NodeChildProcess.spawnSync(process.execPath, ["scripts/banneret/check-identity.mjs"], {
        cwd,
        encoding: "utf8",
      });

    const clean = check();
    expect(clean.status, clean.stderr).toBe(0);

    const target = NodePath.join(cwd, source);
    const text = NodeFS.readFileSync(target, "utf8");
    expect(text).toContain(original);
    NodeFS.writeFileSync(target, text.replace(original, regression));

    const rejected = check();
    expect(rejected.status, rejected.stderr).toBe(1);
    expect(rejected.stderr).toContain(`${source} :: launcher-name :: `);
  } finally {
    NodeFS.rmSync(cwd, { recursive: true, force: true });
  }
});
