import { describe, expect, it } from "vite-plus/test";
import ask from "../../../docs/banneret/relay-v1/examples/chat-ask.json" with { type: "json" };
import { lenientAsks, lenientChanges, lenientMessages, lenientThread } from "./banneretChat.ts";

const oldShape = (id: string) => ({
  ...ask,
  id,
  kind: "review",
  pr: { repo: "acme/app", number: 1, headSha: "a".repeat(40) },
});

describe("lenientPage", () => {
  it("drops the item that does not decode and keeps the others", () => {
    const result = lenientAsks({
      items: [ask, oldShape("a_old_one"), { ...ask, id: "a_two" }],
      nextCursor: "next",
    });
    expect(result.page.items.map((a) => a.id)).toEqual([ask.id, "a_two"]);
    expect(result.page.nextCursor).toBe("next");
    expect(result.dropped).toEqual(["a_old_one"]);
    expect(result.received).toBe(3);
  });

  it("reports a dropped item once", () => {
    expect(lenientAsks({ items: [oldShape("a_seen")], nextCursor: null }).fresh).toEqual([
      "a_seen",
    ]);
    const again = lenientAsks({ items: [oldShape("a_seen")], nextCursor: null });
    expect(again.dropped).toEqual(["a_seen"]);
    expect(again.fresh).toEqual([]);
  });

  it("still fails when the page's own fields are wrong", () => {
    expect(() => lenientAsks({ items: [ask], nextCursor: 4 })).toThrow();
    expect(() => lenientAsks({ nextCursor: null })).toThrow();
    expect(() => lenientAsks(null)).toThrow();
  });

  it("drops a message that carries an unreadable ask, not the page", () => {
    const message = {
      id: "m_one",
      conversationId: "c_one",
      seq: 1,
      author: { kind: "person", id: "p_one", login: "one" },
      kind: "text",
      text: "hello",
      mentions: [],
      replyCount: 0,
      reactions: [],
      createdAt: "2026-11-20T10:00:00Z",
      deleted: false,
    };
    const withAsk = { ...message, id: "m_ask", seq: 2, kind: "ask", ask: oldShape("a_in_message") };
    const page = lenientMessages({ items: [message, withAsk], nextCursor: null }).page;
    expect(page.items.map((m) => m.id)).toEqual(["m_one"]);
    // A thread keeps its root strict: a thread cannot be shown without it.
    expect(lenientThread({ root: message, items: [withAsk], nextCursor: null }).page.items).toEqual(
      [],
    );
    expect(() => lenientThread({ root: withAsk, items: [message], nextCursor: null })).toThrow();
  });

  it("counts a skipped change, so paging by size is unchanged", () => {
    const change = {
      seq: 8,
      kind: "read.moved",
      read: { conversationId: "c_one", seq: 3 },
    } as const;
    const result = lenientChanges({
      items: [change, { seq: 9, kind: "message.created", message: { id: "broken" } }],
      nextSeq: 9,
      resync: false,
    });
    expect(result.received).toBe(2);
    expect(result.page.items).toEqual([change]);
    expect(result.page.nextSeq).toBe(9);
  });
});
