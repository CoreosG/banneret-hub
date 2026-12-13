// oxlint-disable effecttsgo/node-builtin-import -- opens and cleans up isolated SQLite files.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { afterEach, expect, it } from "vite-plus/test";
import {
  chatMemory,
  chatMemoryCadence,
  chatMemoryFileName,
  chatMemoryLimit,
  forgetThreadInStores,
  isMaterialTurn,
  renderChatSummary,
} from "./chatMemory.ts";
import { withNotes } from "./store.ts";
import { summaryTranscript } from "./chatSummary.ts";

const dirs: string[] = [];
const folder = () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "chat-memory-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) NodeFS.rmSync(dir, { recursive: true, force: true });
});

it("counts only material turns toward the cadence", () => {
  const chats = chatMemory(folder());
  expect(isMaterialTurn([{ type: "assistant_message", text: "Done." }])).toBe(false);
  expect(isMaterialTurn([{ type: "assistant_message", text: "Plan:\n- one" }])).toBe(true);
  expect(isMaterialTurn([{ type: "file_change" }])).toBe(true);
  expect(chats.recordTurn("t", true, 1).pendingTurns).toBe(1);
  expect(chats.recordTurn("t", false, 2).pendingTurns).toBe(1);
  expect(chats.recordTurn("t", true, 3).pendingTurns).toBe(2);
  // A completion reported again for the same run is not counted twice.
  expect(chats.recordTurn("t", true, 3).pendingTurns).toBe(2);
  expect(chats.recordTurn("t", true, 4).pendingTurns).toBe(chatMemoryCadence);
  chats.write("t", "Goal: ship", "codex", 10, 4);
  expect(chats.read("t")).toMatchObject({ text: "Goal: ship", pendingTurns: 0, turnOrdinal: 4 });
});

it("delivers one frozen text per epoch, and a new epoch takes the newer summary", () => {
  const chats = chatMemory(folder());
  expect(chats.deliver("t", 5)).toBeNull();
  chats.write("t", "first", "codex", 1, 3);
  expect(chats.deliver("t", 5)).toBe("first");
  chats.write("t", "second", "codex", 2, 6);
  expect(chats.deliver("t", 5)).toBe("first");
  expect(chats.deliver("t", 9)).toBe("second");
});

it("keeps a summary short and lives in its own file, mode 0700", () => {
  const dir = NodePath.join(folder(), "memory");
  const chats = chatMemory(dir);
  chats.write("t", "x".repeat(5000), "codex", 1, 1);
  expect(chats.read("t")!.text.length).toBe(chatMemoryLimit);
  expect(chats.file).toBe(NodePath.join(dir, chatMemoryFileName));
  // Windows has no Unix file modes.
  if (HostProcess.Platform.defaultValue() !== "win32") {
    expect(NodeFS.statSync(dir).mode & 0o777).toBe(0o700);
  }
  const text = renderChatSummary({
    goal: "Ship",
    decisions: ["Use SQLite"],
    currentStep: "Tests",
    openItems: [],
    files: ["a.ts"],
  });
  expect(text).toBe(
    "Goal: Ship\nDecisions:\n- Use SQLite\nCurrent step: Tests\nFiles touched: a.ts",
  );
});

it("is never in a notes store, so no memory copy or export can read it", () => {
  const dir = folder();
  const store = NodePath.join(dir, "a".repeat(64) + ".sqlite");
  chatMemory(dir).write("t", "Secret plan for the chat", "codex", 1, 1);
  withNotes(store, "app", 1, (notes) => {
    expect(notes.exportFiles()).toEqual([]);
    expect(notes.list(false)).toEqual([]);
  });
  expect(NodeFS.readFileSync(store).includes("Secret plan")).toBe(false);
});

it("removes a deleted thread's summary and its rows in every notes store", () => {
  const dir = folder();
  const chats = chatMemory(dir);
  chats.write("gone", "summary", "codex", 1, 1);
  chats.write("kept", "summary", "codex", 1, 1);
  const store = NodePath.join(dir, "b".repeat(64) + ".sqlite");
  withNotes(store, "app", 1, (notes) => {
    notes.propose({ key: "k", text: "Rule.", source: "chat", kind: "feedback", scope: "project" });
    notes.use("k", "gone");
    notes.use("k", "kept");
    notes.configure("gone", [], true);
    notes.markPathRule("gone", "k");
  });
  expect(chats.forget("gone")).toBe(true);
  expect(forgetThreadInStores(dir, "gone")).toBe(3);
  expect(chats.read("gone")).toBeNull();
  expect(chats.read("kept")?.text).toBe("summary");
  withNotes(store, "app", 2, (notes) => {
    expect(notes.nudges("gone")).toBe(false);
    expect(notes.markPathRule("gone", "k")).toBe(true);
    expect(notes.read("k").useCount).toBe(2);
  });
  // The other chat kept its own use record.
  expect(forgetThreadInStores(dir, "kept")).toBe(1);
});

it("keeps an owner's lane brief out of a chat summary's input", () => {
  const nonce = "a".repeat(32);
  const wake =
    `<<<OWNER-BRIEF ${nonce}>>>\n[Your owner's private brief for this channel.]\nOnly touch export-api.\n<<<END-OWNER-BRIEF ${nonce}>>>\n` +
    "[Agent lane] Answer with banneret_chat_reply.\n";
  const transcript = summaryTranscript(
    [
      { role: "user", text: wake, runId: "r1" },
      { role: "assistant", text: "Replied.", runId: "r1" },
      { role: "user", text: "From another run.", runId: "r2" },
    ],
    new Set(["r1"]),
    () => {},
  );
  expect(transcript).toEqual([
    { role: "user", text: "[Agent lane] Answer with banneret_chat_reply.\n" },
    { role: "assistant", text: "Replied." },
  ]);
  expect(JSON.stringify(transcript)).not.toContain("export-api");
});
