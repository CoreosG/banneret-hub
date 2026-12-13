// oxlint-disable effecttsgo/node-builtin-import -- the guard reads the Banneret source tree.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import { isNamedHost } from "./trackers.ts";

const ROOT = NodePath.resolve(import.meta.dirname, "../../../..");
const SCANNED = ["apps/server/src/banneret", "apps/web/src/banneret"];
// Memory copies pin one code host by design; their own PRD covers it.
const EXCLUDED = ["apps/server/src/banneret/memory/", "apps/web/src/banneret/MemoryRepo.tsx"];

/** Code that picks a tracker or host by GitHub's name instead of from the ref's tracker and host. */
const BY_NAME = [
  /(?:===|!==)\s*["'`]github["'`]/,
  /["'`]github["'`]\s*(?:===|!==)/,
  /\.(?:get|find)\(\s*["'`]github["'`]\s*\)/,
  /\?\?\s*["'`]github\.com["'`]/,
  /host:\s*["'`]github\.com["'`]/,
  /["'`]https:\/\/github\.com\/["'`]\s*\+/,
  /=\s*["'`]github["'`]\s*;/,
  /\.make\(\s*["'`]github["'`]\s*\)/,
];

const byNameLines = (text: string) =>
  text
    .split("\n")
    .flatMap((line, index) => (BY_NAME.some((rule) => rule.test(line)) ? [index + 1] : []));

const sources = (dir: string): ReadonlyArray<string> =>
  NodeFS.readdirSync(NodePath.join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = NodePath.join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) &&
      !/\.(?:test|browser\.test|testkit)\.tsx?$|\.testkit\.ts$/.test(entry.name) &&
      !EXCLUDED.some((excluded) => path.startsWith(excluded))
      ? [path]
      : [];
  });

describe("tracker selection guard", () => {
  it("finds no driver, tracker or host by the literal github in Banneret code", () => {
    const hits = SCANNED.flatMap(sources).flatMap((path) =>
      byNameLines(NodeFS.readFileSync(NodePath.join(ROOT, path), "utf8")).map(
        (line) => `${path}:${line}`,
      ),
    );
    expect(hits).toEqual([]);
  });

  it("catches a planted lookup", () => {
    expect(
      byNameLines(
        [
          'const d = drivers.find((e) => e.driver.kind === "github");',
          'if (ref.tracker !== "github") return;',
          'const ref = { cwd: "/", host: "github.com", repository };',
          'return "https://github.com/" + pr.repo + ".git";',
          'const GITHUB = "github";',
          'const kind = IssueTrackerKind.make("github");',
          'const named = registry.find("github");',
          'const fallback = host ?? "github.com";',
          "const ok = registry.get(ref.tracker);",
        ].join("\n"),
      ),
    ).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });
});

it("accepts a DNS name in punycode with a valid port", () => {
  expect(isNamedHost("xn--bcher-kva.example:65535")).toBe(true);
});
