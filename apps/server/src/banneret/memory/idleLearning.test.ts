import { expect, it } from "@effect/vitest";
import { ThreadId, type UsageGuardAccountView } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import { dueAtMessage } from "./capture.ts";
import { allowanceIsLow, idleChats, idleHorizonMs } from "./idleLearning.ts";

const minute = 60_000;
const quiet = (id: string, at: number) => ({
  ...liveThreadShell(ThreadId.make(id), { activeRunId: null }),
  latestRunId: liveThreadShell(ThreadId.make(id)).activeRunId,
  latestRunCompletedAt: DateTime.makeUnsafe(at),
});

it("is due at every full count of the person's messages, and only for the newest", () => {
  const messages = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `m${i + 1}` }));
  expect(dueAtMessage(messages(9), "m9", 10)).toBe(false);
  expect(dueAtMessage(messages(10), "m10", 10)).toBe(true);
  expect(dueAtMessage(messages(11), "m11", 10)).toBe(false);
  expect(dueAtMessage(messages(20), "m20", 10)).toBe(true);
  // An older message reported again after the tenth arrived.
  expect(dueAtMessage(messages(10), "m9", 10)).toBe(false);
});

it("takes chats idle for the set time, longest quiet first, and leaves old ones alone", () => {
  const now = 10 * idleHorizonMs;
  const idle = 30 * minute;
  const shells = [
    quiet("fresh", now - 29 * minute),
    quiet("idle", now - 31 * minute),
    quiet("longer", now - 120 * minute),
    quiet("backlog", now - idle - idleHorizonMs),
    {
      ...quiet("working", now - 60 * minute),
      activeRunId: liveThreadShell(ThreadId.make("r")).activeRunId,
    },
    { ...quiet("archived", now - 60 * minute), archivedAt: DateTime.makeUnsafe(now) },
    { ...quiet("never-ran", now - 60 * minute), latestRunId: null },
  ];
  expect(idleChats(shells, now, 30).map(({ shell }) => shell.id)).toEqual(["longer", "idle"]);
});

it("reads the usage guard's warning, stop or switch as a low allowance", () => {
  const account = (state: string) =>
    ({ accountKey: "claude:a", workspaces: [{ state }] }) as unknown as UsageGuardAccountView;
  for (const state of ["warned", "stopped", "switched"])
    expect(allowanceIsLow([account(state)], "claude:a"), state).toBe(true);
  for (const state of ["off", "normal", "unreadable"])
    expect(allowanceIsLow([account(state)], "claude:a"), state).toBe(false);
  expect(allowanceIsLow([account("stopped")], "codex:b")).toBe(false);
});
