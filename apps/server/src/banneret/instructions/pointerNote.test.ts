// @effect-diagnostics nodeBuiltinImport:off - disposable project folders.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

// By path, and only the data: the server executable cannot load zod.
import { builtInProfileData } from "../../../../../packages/banneret-plugin-kit/src/providerProfile/builtIn.ts";
import { instructionChain } from "../memory/instructionChain.ts";
import { needsPointer, withPointerNote } from "./pointerNote.ts";

const project = Effect.acquireRelease(
  Effect.promise(async () => {
    const root = await NodeFSP.realpath(
      await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "hub-pointer-")),
    );
    await NodeFSP.mkdir(NodePath.join(root, ".git"));
    await NodeFSP.mkdir(NodePath.join(root, "web"));
    await NodeFSP.writeFile(NodePath.join(root, "AGENTS.md"), "- Be brief.\n");
    await NodeFSP.writeFile(NodePath.join(root, "web", "AGENTS.md"), "- Use React.\n");
    return root;
  }),
  (root) => Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true })),
);

const send = (
  driver: string,
  cwd: string,
  { thread = "thread-1", providerThread = driver, messageId = "m1", text = "Fix it." } = {},
) =>
  withPointerNote(
    {
      providerThread: { id: providerThread, driver } as never,
      runtimePolicy: { cwd } as never,
      run: { threadId: thread },
    },
    { messageId, text } as never,
  ).pipe(Effect.map((message) => message.text));

it("every provider with a profile reads AGENTS.md itself, or is given a setting that makes it", () => {
  for (const { id, instructions } of builtInProfileData) {
    const reads = "value" in instructions.agentsMd && instructions.agentsMd.value === "native";
    expect(reads || !!instructions.hubSessionSettings, id).toBe(true);
    expect(needsPointer(id)).toBe(false);
  }
});

it.effect(
  "names the AGENTS.md files once to a provider without a profile, without their text",
  () =>
    Effect.gen(function* () {
      const root = yield* project;
      const web = NodePath.join(root, "web");
      const first = yield* send("kiro", web);
      expect(first).toContain(
        `- ${NodePath.join(root, "AGENTS.md")}\n- ${NodePath.join(web, "AGENTS.md")}`,
      );
      expect(first.startsWith("Fix it.\n\n<banneret_instructions>")).toBe(true);
      expect(first).not.toContain("Be brief");
      // A retry of the same message says it again; the next message does not.
      expect(yield* send("kiro", web)).toBe(first);
      expect(yield* send("kiro", web, { messageId: "m2" })).toBe("Fix it.");
      // The files changed.
      yield* Effect.promise(() => NodeFSP.rm(NodePath.join(web, "AGENTS.md")));
      expect(yield* send("kiro", web, { messageId: "m3" })).toContain("<banneret_instructions>");
    }).pipe(Effect.scoped),
);

it.effect(
  "adds nothing for a provider that has a profile, a slash command or an outside chat",
  () =>
    Effect.gen(function* () {
      const root = yield* project;
      for (const driver of ["codex", "claudeAgent", "cursor"])
        expect(yield* send(driver, root)).toBe("Fix it.");
      expect(yield* send("pi", root, { text: "/compact" })).toBe("/compact");
      expect(yield* send("pi", root, { thread: "outside-sandbox-1" })).toBe("Fix it.");
      const persona = "persona-chat-00000000-0000-4000-8000-000000000000";
      expect(yield* send("pi", root, { thread: persona })).toBe("Fix it.");
      expect(yield* send("pi", NodeOS.devNull)).toBe("Fix it.");
    }).pipe(Effect.scoped),
);

it.effect("lists the files the note names as what such a chat follows", () =>
  Effect.gen(function* () {
    const root = yield* project;
    const { files } = yield* Effect.promise(() =>
      instructionChain({ driver: "muse", startFolder: root, home: root, platform: "linux" }),
    );
    expect(files).toMatchObject([
      { path: NodePath.join(root, "AGENTS.md"), state: "onDemand", level: "project" },
    ]);
  }).pipe(Effect.scoped),
);
