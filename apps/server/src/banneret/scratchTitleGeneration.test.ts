import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import type { ThreadTitleGenerationInput } from "@t3tools/provider-core/server/textGeneration";
import { buildThreadTitlePrompt } from "@t3tools/provider-core/server/textGenerationPrompts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { ServerConfig } from "../config.ts";
import { scratchFolderRoot } from "../project/ManagedProjectFolders.ts";
import { TextGeneration } from "../textGeneration/TextGeneration.ts";
import { scratchTitleCwd } from "./scratchTitleGeneration.ts";

const FIRST_MESSAGE = "UITEST X1: reply with OK only.";
// How ManagedProjectFolders names the folder for that first message.
const FOLDER = "2026-12-04-uitest-x1-reply-with-ok-only-eaa5139f";
const slugParts = /\d{4}-\d{2}-\d{2}|uitest|reply-with|eaa5139f/i;

const world = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { baseDir } = yield* ServerConfig;
  const seen: Array<{ input: ThreadTitleGenerationInput; cwdExisted: boolean }> = [];
  const fake = Layer.mock(TextGeneration)({
    generateThreadTitle: (input) =>
      fs.exists(input.cwd).pipe(
        Effect.orDie,
        Effect.map((cwdExisted) => {
          seen.push({ input, cwdExisted });
          return { title: "OK Reply" };
        }),
      ),
  });
  const generation = yield* Effect.service(TextGeneration).pipe(
    Effect.provide(scratchTitleCwd.pipe(Layer.provide(fake))),
  );
  const generate = (cwd: string) =>
    generation.generateThreadTitle({
      cwd,
      message: FIRST_MESSAGE,
      projectTitle: "No project",
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6-luna" },
    });
  const root = scratchFolderRoot(baseDir, path);
  yield* fs.makeDirectory(path.join(root, FOLDER), { recursive: true });
  return { fs, path, baseDir, root, seen, generate };
});

const testLayer = Layer.mergeAll(
  NodeServices.layer,
  ServerConfig.layerTest(process.cwd(), { prefix: "scratch-title-" }).pipe(
    Layer.provide(NodeServices.layer),
  ),
);

it.layer(testLayer)("No project thread titles", (it) => {
  it.effect("never see the folder named after the first message", () =>
    Effect.gen(function* () {
      const w = yield* world;
      const folder = w.path.join(w.root, FOLDER);
      const result = yield* w.generate(folder);
      expect(result.title).toBe("OK Reply");
      const [call] = w.seen;
      expect(call?.cwdExisted).toBe(true);
      expect(call?.input.cwd).not.toBe(folder);
      expect(w.path.basename(call!.input.cwd)).not.toMatch(slugParts);
      expect(call?.input.cwd.startsWith(w.root)).toBe(false);
      // The title is generated from the conversation, exactly as for a project thread.
      expect(call?.input.message).toBe(FIRST_MESSAGE);
      expect(call?.input.projectTitle).toBe("No project");
      const { prompt } = buildThreadTitlePrompt(call!.input);
      expect(prompt).toContain(FIRST_MESSAGE);
      expect(prompt).not.toContain(FOLDER);
      expect(prompt).not.toContain("eaa5139f");
      // The empty folder is gone once the title is done.
      expect(yield* w.fs.exists(call!.input.cwd)).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect("a project thread keeps its own folder as the title cwd", () =>
    Effect.gen(function* () {
      const w = yield* world;
      const project = w.path.join(w.baseDir, "projects", "acme-app");
      // Named like a No project folder, but outside the scratch root.
      const lookalike = w.path.join(w.baseDir, "worktrees", FOLDER);
      yield* w.fs.makeDirectory(project, { recursive: true });
      yield* w.fs.makeDirectory(lookalike, { recursive: true });
      yield* w.generate(project);
      yield* w.generate(lookalike);
      yield* w.generate(w.root);
      expect(w.seen.map((call) => call.input.cwd)).toEqual([project, lookalike, w.root]);
    }).pipe(Effect.scoped),
  );
});
