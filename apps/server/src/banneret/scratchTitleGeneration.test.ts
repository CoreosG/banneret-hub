import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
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
import {
  NEUTRAL_TITLE_FOLDER,
  scratchTitleCwd,
  keepMessageLabel,
  stripFolderNames,
} from "./scratchTitleGeneration.ts";

const FIRST_MESSAGE = "UITEST X1: reply with OK only.";
// How ManagedProjectFolders names the folder for that first message.
const FOLDER = "2026-12-04-uitest-x1-reply-with-ok-only-eaa5139f";
const basename = (folder: string) => folder.split(/[\\/]/).at(-1) ?? "";
const parentName = (folder: string) => folder.split(/[\\/]/).at(-2) ?? "";
const slugParts = /\d{4}-\d{2}-\d{2}|uitest|reply-with|eaa5139f/i;

const world = (reply: (cwd: string) => string = () => "OK Reply") =>
  Effect.gen(function* () {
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
            return { title: reply(input.cwd) };
          }),
        ),
    });
    const generation = yield* Effect.service(TextGeneration).pipe(
      Effect.provide(scratchTitleCwd.pipe(Layer.provide(fake))),
    );
    const generate = (cwd: string, projectTitle = "No project", message = FIRST_MESSAGE) =>
      generation.generateThreadTitle({
        cwd,
        message,
        projectTitle,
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
      const w = yield* world();
      const folder = w.path.join(w.root, FOLDER);
      const result = yield* w.generate(folder);
      expect(result.title).toBe("UITEST X1 OK Reply");
      const [call] = w.seen;
      expect(call?.cwdExisted).toBe(true);
      expect(call?.input.cwd).not.toBe(folder);
      expect(w.path.basename(call!.input.cwd)).toBe(NEUTRAL_TITLE_FOLDER);
      expect(w.path.basename(w.path.dirname(call!.input.cwd))).not.toMatch(slugParts);
      expect(w.path.basename(w.path.dirname(call!.input.cwd))).not.toMatch(/t3code|title/i);
      expect(call?.input.cwd.startsWith(w.root)).toBe(false);
      // The title is generated from the conversation, exactly as for a project thread.
      expect(call?.input.message).toBe(FIRST_MESSAGE);
      expect(call?.input.projectTitle).toBeUndefined();
      const { prompt } = buildThreadTitlePrompt(call!.input);
      expect(prompt).toContain(FIRST_MESSAGE);
      expect(prompt).not.toContain("No project");
      expect(prompt).not.toContain(FOLDER);
      expect(prompt).not.toContain("eaa5139f");
      // The empty folder is gone once the title is done.
      expect(yield* w.fs.exists(call!.input.cwd)).toBe(false);
      expect(yield* w.fs.exists(w.path.dirname(call!.input.cwd))).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect("a project thread keeps its own folder as the title cwd", () =>
    Effect.gen(function* () {
      const w = yield* world();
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

it.layer(testLayer)("Generated titles", (it) => {
  it.effect("drops a copied No project prefix before or after the person's label", () =>
    Effect.gen(function* () {
      for (const candidate of [
        "No project: OK Reply",
        "UITEST X1 No project: OK Reply",
        "UITEST X1: No project: OK Reply",
      ]) {
        const w = yield* world(() => candidate);
        const { title } = yield* w.generate(w.path.join(w.root, FOLDER));
        expect(title).toBe("UITEST X1 OK Reply");
      }
      const w = yield* world(() => "No project: OK Reply");
      const project = w.path.join(w.baseDir, "other-project");
      yield* w.fs.makeDirectory(project);
      expect((yield* w.generate(project)).title).toBe("UITEST X1 No project: OK Reply");
    }).pipe(Effect.scoped),
  );

  it.effect("drop a copied workspace prefix even when the message mentions a workspace", () =>
    Effect.gen(function* () {
      const message = "UITEST X1: edit the README in this workspace";
      for (const candidate of [
        "workspace: UITEST X1 README Edit",
        "UITEST X1 Workspace: README Edit",
      ]) {
        const w = yield* world(() => candidate);
        const { title } = yield* w.generate(w.path.join(w.root, FOLDER), "No project", message);
        expect(title).toBe("UITEST X1 README Edit");
      }
      // A label the person wrote is theirs.
      const w = yield* world(() => "Workspace: README Edit");
      const folder = w.path.join(w.root, FOLDER);
      expect((yield* w.generate(folder, "No project", "workspace: edit the README")).title).toBe(
        "Workspace: README Edit",
      );
    }).pipe(Effect.scoped),
  );

  it.effect("drop a copied workspace prefix in a project thread too", () =>
    Effect.gen(function* () {
      // Claude runs every title in a folder named "workspace", not in the project's.
      const w = yield* world(() => "workspace: greeting, no task");
      const project = w.path.join(w.baseDir, "banneret-work", "launch-test");
      yield* w.fs.makeDirectory(project, { recursive: true });
      const { title } = yield* w.generate(project, "launch-test", "hello");
      expect(title).toBe("greeting, no task");
    }).pipe(Effect.scoped),
  );

  it.effect("lose the run folder a CLI echoed", () =>
    Effect.gen(function* () {
      const w = yield* world((cwd) => `${basename(cwd)} UITEST X1 Reply`);
      const echoPath = yield* world((cwd) => `${cwd} UITEST X1 Reply`);
      const parent = yield* world((cwd) => `${parentName(cwd)} UITEST X1 Reply`);
      for (const run of [w, echoPath, parent]) {
        const { title } = yield* run.generate(run.path.join(run.root, FOLDER));
        expect(title).toBe("UITEST X1 Reply");
      }
    }).pipe(Effect.scoped),
  );

  it.effect("lose the No project folder's date and id", () =>
    Effect.gen(function* () {
      const w = yield* world(() => `${FOLDER} 2026-12-04 eaa5139f UITEST X1 Reply`);
      const { title } = yield* w.generate(w.path.join(w.root, FOLDER));
      expect(title).toBe("UITEST X1 Reply");
    }).pipe(Effect.scoped),
  );

  it.effect("fall back to no title when nothing else is left", () =>
    Effect.gen(function* () {
      const w = yield* world((cwd) => `t3code-title-dRiOAZ ${basename(cwd)} eaa5139f`);
      const { title } = yield* w.generate(w.path.join(w.root, FOLDER));
      expect(title).toBe("New thread");
    }).pipe(Effect.scoped),
  );

  it.effect("in a project lose its working folder, never the project's name", () =>
    Effect.gen(function* () {
      const w = yield* world(() => "fix-login-7c41e9 Acme login fix");
      const worktree = w.path.join(w.baseDir, "worktrees", "fix-login-7c41e9");
      yield* w.fs.makeDirectory(worktree, { recursive: true });
      const { title } = yield* w.generate(worktree, "Acme");
      expect(title).toBe("UITEST X1 Acme login fix");
    }).pipe(Effect.scoped),
  );
});

describe("stripFolderNames", () => {
  const folderNames = [NEUTRAL_TITLE_FOLDER, "dRiOAZ", FOLDER];

  it("keeps the project's name when its folder is named after it", () => {
    expect(
      stripFolderNames("Frontend login fix", {
        message: "the login button does nothing",
        projectTitle: "Acme Frontend",
        folderNames: ["frontend"],
      }),
    ).toBe("Frontend login fix");
  });

  it("keeps a word the person wrote even when the folder carries it", () => {
    expect(stripFolderNames("Uitest reply check", { message: FIRST_MESSAGE, folderNames })).toBe(
      "Uitest reply check",
    );
    expect(
      stripFolderNames("Rename the workspace eaa5139f", {
        message: "rename the workspace for commit eaa5139f",
        folderNames,
      }),
    ).toBe("Rename the workspace eaa5139f");
  });

  it("drops temp prefixes and hex ids the person never wrote", () => {
    expect(
      stripFolderNames("t3code-title-Xy12Ab Fix (3fa9c0d1) cache", {
        message: "fix the cache",
        folderNames: [],
      }),
    ).toBe("Fix cache");
  });

  it("leaves ordinary words, numbers and short folder names inside words alone", () => {
    expect(
      stripFolderNames("Rapid decade facade 20261204 fix", {
        message: "speed it up",
        folderNames: ["api"],
      }),
    ).toBe("Rapid decade facade 20261204 fix");
    expect(stripFolderNames("api", { message: "speed it up", folderNames: ["api"] })).toBe(
      "New thread",
    );
  });
});

describe("keepMessageLabel", () => {
  const message = "UITEST 1346 W1: reply with OK only.";

  it("puts back a short label the generated title dropped", () => {
    expect(keepMessageLabel("Reply with OK", message)).toBe("UITEST 1346 W1 Reply with OK");
    expect(keepMessageLabel("Uitest Reply", "UITEST: reply")).toBe("Uitest Reply");
  });

  it("leaves a title that already starts with the label, and labels that are too long", () => {
    expect(keepMessageLabel("UITEST 1346 W1 Reply", message)).toBe("UITEST 1346 W1 Reply");
    expect(keepMessageLabel("Fix", "one two three four five six: fix")).toBe("Fix");
    expect(keepMessageLabel("Fix", `${"a".repeat(41)}: fix`)).toBe("Fix");
    expect(keepMessageLabel("Fix", "no colon here")).toBe("Fix");
    expect(keepMessageLabel("New thread", message)).toBe("New thread");
  });

  it.each([
    ["Claude", "claude-title UITEST 1407 reply check"],
    ["Codex", "t3code-title-dRiOAZ UITEST 1407 reply check"],
  ])("drops the run folder %s copied, so the label is not repeated", (_provider, reply) => {
    const message = "UITEST 1407: reply check";
    // The wrapper only knows the thread's folder, not the one the provider ran in.
    const stripped = stripFolderNames(reply, { message, folderNames: ["acme-app"] });
    expect(keepMessageLabel(stripped, message)).toBe("UITEST 1407 reply check");
  });

  it("keeps the label through the folder stripping", () => {
    const folderNames = [
      NEUTRAL_TITLE_FOLDER,
      "2026-12-04-uitest-1346-w1-reply-with-ok-only-eaa5139f",
    ];
    const stripped = stripFolderNames("Reply with OK eaa5139f", { message, folderNames });
    expect(keepMessageLabel(stripped, message)).toBe("UITEST 1346 W1 Reply with OK");
  });
});
