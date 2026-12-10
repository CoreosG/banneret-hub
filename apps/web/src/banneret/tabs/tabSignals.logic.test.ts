import type { BanneretFeedNeedsItem } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  collectTabSignals,
  relayNeedEntries,
  shownMark,
  summarizeOverflow,
  threadMark,
} from "./tabSignals.logic";

const NOW = "2026-12-10T12:00:00.000Z";

type Thread = Parameters<typeof threadMark>[0];

const thread = (patch: Record<string, unknown> = {}) =>
  ({
    archivedAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    pendingGuestMessageCount: 0,
    runtime: null,
    blockedOnThreadWait: false,
    latestRun: null,
    lastVisitedAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    ...patch,
  }) as unknown as Thread;

const finishedUnread = {
  latestRun: { status: "completed", completedAt: "2026-12-10T11:00:00.000Z" },
  lastVisitedAt: "2026-12-10T10:00:00.000Z",
};

describe("a thread's mark", () => {
  it("is what waits on you first, then unread, then working", () => {
    expect(threadMark(thread({ ...finishedUnread, hasPendingApprovals: true }), NOW)).toBe("needs");
    expect(threadMark(thread({ pendingSubagentRequest: "user_input" }), NOW)).toBe("needs");
    expect(threadMark(thread(finishedUnread), NOW)).toBe("unread");
    expect(threadMark(thread({ runtime: { status: "running" } }), NOW)).toBe("working");
    expect(threadMark(thread(), NOW)).toBeNull();
  });

  it("ignores guest messages, archived threads and snoozed ones", () => {
    expect(threadMark(thread({ pendingGuestMessageCount: 2 }), NOW)).toBeNull();
    expect(threadMark(thread({ ...finishedUnread, archivedAt: NOW }), NOW)).toBeNull();
    expect(
      threadMark(
        thread({
          ...finishedUnread,
          snoozedAt: "2026-12-10T11:30:00.000Z",
          snoozedUntil: "2026-12-11T00:00:00.000Z",
        }),
        NOW,
      ),
    ).toBeNull();
  });

  it("shows only what waits on you in the tab you are in", () => {
    expect(shownMark("needs", true)).toBe("needs");
    expect(shownMark("unread", true)).toBeNull();
    expect(shownMark("working", false)).toBe("working");
  });
});

const item = (kind: string, threadId?: string) =>
  ({
    id: `${kind}-${threadId ?? "none"}`,
    kind,
    title: kind,
    createdAt: NOW,
    ...(threadId ? { deepLink: { environmentId: "env", threadId } } : {}),
  }) as BanneretFeedNeedsItem;

describe("a workspace tab's signals", () => {
  it("counts a waiting thread once, whether the thread, its relay or both say so", () => {
    const relayed = relayNeedEntries({
      tab: "acme",
      items: [
        item("thread_approval", "waiting"),
        item("thread_question", "elsewhere"),
        item("chat_ask"),
        item("mention"),
        item("review_request"),
      ],
      environmentId: "env",
      threadIsHere: (threadId) => threadId === "waiting",
      featureOn: () => true,
      threadSource: (threadId) => `env:${threadId}`,
    });
    const signals = collectTabSignals([
      { tab: "acme", source: "env:waiting", mark: "needs" },
      { tab: "acme", source: "env:done", mark: "unread" },
      { tab: "side", source: "env:busy", mark: "working" },
      { tab: "side", source: "env:read", mark: "unread" },
      ...relayed,
    ]);
    // The waiting thread and the agent's chat question; not the other workspace's or people's items.
    expect(signals.get("acme")).toEqual({ mark: "needs", needs: 2 });
    expect(signals.get("side")).toEqual({ mark: "unread", needs: 0 });
  });
});

describe("the overflow button", () => {
  it("counts what waits out of view and scrolls to the next such tab", () => {
    expect(
      summarizeOverflow([
        { index: 0, side: "left", mark: "needs", needs: 1 },
        { index: 6, side: "right", mark: "unread", needs: 0 },
        { index: 8, side: "right", mark: "needs", needs: 2 },
      ]),
    ).toMatchObject({ mark: "needs", needs: 3, target: { index: 8 } });
    expect(summarizeOverflow([{ index: 7, side: "right", mark: null, needs: 0 }])).toMatchObject({
      mark: null,
      target: { index: 7 },
    });
  });
});
