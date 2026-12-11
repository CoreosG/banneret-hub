import { describe, expect, it } from "vite-plus/test";

import { feedRows, heldCallRows, needsSource, waitingThreadRows, type Knows } from "./needsYou";

const knows = (threads: string[] = ["t1"], other: string[] = []): Knows => ({
  environment: (id) => id === "desk",
  thread: (_env, id) => (threads.includes(id) ? "here" : other.includes(id) ? "other" : "absent"),
});
const item = (extra: Record<string, unknown>) =>
  ({
    id: "n1",
    kind: "mention",
    title: "A mention",
    createdAt: "2026-12-06T09:00:00.000Z",
    ...extra,
  }) as never;

describe("needsSource", () => {
  it("opens a chat read at its conversation and thread", () => {
    expect(
      needsSource(
        item({ chatRead: { conversationId: "c 1", threadRootId: "r1", seq: 3 } }),
        knows(),
      ),
    ).toEqual({
      kind: "chat",
      href: "/channels/c%201?thread=r1",
      conversationId: "c 1",
      threadRootId: "r1",
      seq: 3,
    });
  });
  it("opens a known thread, else the link out, else says where it is, else is gone", () => {
    const deepLink = { environmentId: "desk", threadId: "t1", machineLabel: "Build machine" };
    expect(needsSource(item({ deepLink }), knows())).toEqual({
      kind: "thread",
      environmentId: "desk",
      threadId: "t1",
    });
    expect(needsSource(item({ deepLink, url: "https://example.com/x" }), knows([]))).toEqual({
      kind: "link",
      url: "https://example.com/x",
    });
    expect(needsSource(item({ deepLink }), knows([]))).toEqual({
      kind: "elsewhere",
      machine: "Build machine",
    });
    expect(needsSource(item({}), knows())).toEqual({ kind: "gone" });
  });
  it("never offers a thread that belongs to another workspace, even with a link out", () => {
    const deepLink = { environmentId: "desk", threadId: "personal-thread" };
    expect(
      needsSource(item({ deepLink, url: "https://example.com/x" }), knows([], ["personal-thread"])),
    ).toEqual({
      kind: "unavailable",
    });
  });
});

describe("rows", () => {
  it("labels relay items by kind and names who they are from", () => {
    const [row] = feedRows(
      [item({ from: { login: "person-a" }, chatRead: { conversationId: "c", seq: 1 } })],
      knows(),
    );
    expect([row?.label, row?.meta]).toEqual(["Mention", "From person-a"]);
  });
  it("lists only pending held calls, each opening the thread that made it", () => {
    const call = (id: string, state: string) =>
      ({
        id,
        threadId: "t1",
        threadTitle: "Release",
        name: "banneret_chat_post",
        state,
        created: 4_102_444_800_000,
      }) as never;
    const rows = heldCallRows("desk", [
      call("a", "pending"),
      call("b", "ran"),
      call("c", "expired"),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      label: "Approval",
      source: { kind: "thread", environmentId: "desk", threadId: "t1", callId: "a" },
    });
  });
});

describe("waitingThreadRows", () => {
  it("calls a background wait waiting, not a question with a card to open at", () => {
    const thread = { threadId: "t1", title: "Sign in", updatedAt: "2026-12-06T09:00:00.000Z" };
    expect(
      waitingThreadRows("desk", [
        { ...thread, kind: "question" },
        { ...thread, kind: "approval" },
        { ...thread, kind: "wait" },
      ]).map(({ label, meta }) => [label, meta]),
    ).toEqual([
      ["Question", "Opens at the question"],
      ["Approval", "Opens at the question"],
      ["Waiting", "Opens the thread"],
    ]);
  });
});
