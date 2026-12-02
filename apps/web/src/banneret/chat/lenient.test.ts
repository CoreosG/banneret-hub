import { expect, it, vi } from "vite-plus/test";
import { chatRpc, history } from "./client";
import { decodeAsksPage } from "./lenient";
import ask from "../../../../../docs/banneret/relay-v1/examples/chat-ask.json";

const message = (id: string, seq: number, extra: object = {}) => ({
  id,
  conversationId: "c_one",
  seq,
  author: { kind: "person", id: "p_one", login: "one" },
  kind: "text",
  text: "hello " + id,
  mentions: [],
  replyCount: 0,
  reactions: [],
  createdAt: "2026-11-20T10:00:00Z",
  deleted: false,
  ...extra,
});
const oldShape = (id: string) => ({
  ...ask,
  id,
  kind: "review",
  pr: { repo: "acme/app", number: 1, headSha: "a".repeat(40) },
});
const target = { environmentId: "env", relayOrigin: "https://relay.test" } as never;

it("shows the other messages of a channel page that holds one old-shape ask", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(chatRpc, "run").mockResolvedValue({
    items: [
      message("m_two", 2),
      message("m_old_ask", 1, { kind: "ask", ask: oldShape("a_old_message") }),
      message("m_one", 0),
    ],
    nextCursor: null,
  });
  const shown = await history(target, "c_one", undefined, 1);
  expect(shown.items.map((m) => m.id)).toEqual(["m_one", "m_two"]);
  expect(warn).toHaveBeenCalledTimes(1);
  // The same page read again logs nothing more.
  await history(target, "c_one", undefined, 1);
  expect(warn).toHaveBeenCalledTimes(1);
  warn.mockRestore();
});

it("lists the readable asks and keeps the page's cursor", () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const page = decodeAsksPage({ items: [oldShape("a_old_list"), ask], nextCursor: "next" });
  expect(page.items.map((a) => a.id)).toEqual([ask.id]);
  expect(page.nextCursor).toBe("next");
});
