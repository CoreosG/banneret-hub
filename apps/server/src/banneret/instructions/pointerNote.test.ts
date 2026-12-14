// oxlint-disable effecttsgo/node-builtin-import -- disposable project folders.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

// By path, and only the data: the server executable cannot load zod.
import { builtInProfileData } from "../../../../../packages/banneret-plugin-kit/src/providerProfile/builtIn.ts";
import { prepareTurn } from "../chat/turnPolicy.ts";
import { instructionChain } from "../memory/instructionChain.ts";
import { needsPointer } from "./pointerNote.ts";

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
  Effect.gen(function* () {
    const turn = yield* prepareTurn(
      {
        providerThread: { id: providerThread, driver },
        providerSessionId: providerThread,
        runtimePolicy: { cwd },
        run: { threadId: thread, id: messageId },
        message: { messageId, text, createdBy: "user", creationSource: "web" },
      } as unknown as Parameters<typeof prepareTurn>[0],
      [],
    );
    yield* turn.acceptContext;
    return turn.overrides.message?.text ?? text;
  });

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

it.effect(
  "a rejected start leaves the inline index and instruction paths for the next message",
  () =>
    Effect.gen(function* () {
      const cwd = yield* project;
      const prepare = (
        messageId: string,
        providerSessionId = "first",
        text = "Fix it.",
        resume = false,
        epoch = 0,
      ) =>
        prepareTurn(
          {
            providerThread: { id: "retry-thread", driver: "pi", providerSessionId },
            resume,
            providerSessionId,
            run: { threadId: "chat", id: messageId },
            runtimePolicy: { cwd },
            message: { messageId, text, createdBy: "user", creationSource: "web" },
          } as unknown as Parameters<typeof prepareTurn>[0],
          [{ key: `banneret_memory_index_${epoch}_0`, text: "Prefer small patches." }],
        );
      const first = yield* prepare("rejected");
      expect(first.overrides.message?.text).toContain("Prefer small patches.");
      expect(first.overrides.message?.text).toContain("AGENTS.md");
      const next = yield* prepare("accepted");
      expect(next.overrides.message?.text).toBe(first.overrides.message?.text);
      yield* next.acceptContext;
      expect((yield* prepare("accepted")).overrides.message?.text).toBe(
        first.overrides.message?.text,
      );
      expect((yield* prepare("later")).overrides.message).toBeUndefined();
      const resumed = yield* prepare("resume", "first", "Continue", true);
      expect(resumed.overrides.message).toBeUndefined();
      yield* resumed.acceptContext;
      expect((yield* prepare("after-resume")).overrides.message).toBeUndefined();
      const compacted = yield* prepare("compacted", "first", "Continue", false, 2);
      expect(compacted.overrides.message?.text).toContain("Prefer small patches.");
      expect(compacted.overrides.message?.text).not.toContain("AGENTS.md");
      // The new prompt never started. Its epoch must not displace the last accepted one.
      expect((yield* prepare("still-first")).overrides.message).toBeUndefined();
      const slash = yield* prepare("command", "second", "/compact");
      expect(slash.overrides.message).toBeUndefined();
      yield* slash.acceptContext;
      expect((yield* prepare("fresh", "second")).overrides.message?.text).toBe(
        first.overrides.message?.text,
      );
    }).pipe(Effect.scoped),
);
