import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { claudeLearnedDisabled, readClaudeMemoryDisabled } from "./claude.ts";

it("uses the selected Claude account, project and inline launch settings", () => {
  const off = { autoMemoryEnabled: false };
  const on = { autoMemoryEnabled: true };
  expect(claudeLearnedDisabled({}, {})).toBe(false);
  expect(claudeLearnedDisabled({}, {}, off)).toBe(true);
  expect(claudeLearnedDisabled({}, off, on)).toBe(true);
  expect(claudeLearnedDisabled({}, on, off)).toBe(false);
  expect(claudeLearnedDisabled({ settings: off }, on)).toBe(true);
  expect(claudeLearnedDisabled({ settings: on }, off)).toBe(false);
  expect(claudeLearnedDisabled({}, { autoMemoryDirectory: "elsewhere" })).toBe(true);
});

it("recognizes explicit environment overrides without changing the launch", () => {
  const env = { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" };
  expect(claudeLearnedDisabled({ env }, { autoMemoryEnabled: true })).toBe(true);
  expect(claudeLearnedDisabled({ settings: { env } }, {})).toBe(true);
  expect(claudeLearnedDisabled({}, { env })).toBe(true);
  expect(claudeLearnedDisabled({ env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "0" } }, { env })).toBe(
    true,
  );
  expect(
    claudeLearnedDisabled(
      { env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "0" } },
      { autoMemoryEnabled: false },
    ),
  ).toBe(false);
});

it.effect("reads the selected Claude profile and local settings from the launch folder", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const first = path.join(root, "one");
    const second = path.join(root, "two");
    const cwd = path.join(root, "repo");
    for (const dir of [first, second, path.join(cwd, ".claude")])
      yield* fs.makeDirectory(dir, { recursive: true });
    yield* fs.writeFileString(path.join(first, "settings.json"), '{"autoMemoryEnabled":false}');
    yield* fs.writeFileString(path.join(second, "settings.json"), '{"autoMemoryEnabled":true}');
    expect(yield* readClaudeMemoryDisabled({ cwd }, true, first)).toBe(true);
    expect(yield* readClaudeMemoryDisabled({ cwd }, true, second)).toBe(false);
    yield* fs.writeFileString(
      path.join(cwd, ".claude", "settings.local.json"),
      '{"autoMemoryEnabled":false}',
    );
    expect(yield* readClaudeMemoryDisabled({ cwd }, true, second)).toBe(true);
  }).pipe(Effect.provide(NodeServices.layer)),
);
