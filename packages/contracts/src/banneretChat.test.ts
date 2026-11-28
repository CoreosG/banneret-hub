import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

import example from "../../../docs/banneret/relay-v1/examples/chat-system-lines.json" with { type: "json" };
import { ChatMessage, ChatMessages, chatSearchFits, trimChatSearch } from "./banneretChat.ts";

const decode = Schema.decodeUnknownSync(ChatMessages);
const decodeLine = Schema.decodeUnknownSync(ChatMessage);

it("keeps every system line's detail, for a person and for an agent", () => {
  expect(decode(example)).toEqual(example);
});

it("reads a line without detail, as a relay without it sends it", () => {
  const { detail: _detail, ...line } = example.items[1]!;
  expect(decodeLine(line)).toEqual(line);
});

it("reads a state it does not know yet", () => {
  const line = { ...example.items[1]!, detail: { state: "parked" } };
  expect(decodeLine(line).detail).toEqual({ state: "parked" });
});

it("counts a search in UTF-8 bytes and in terms, repeats included", () => {
  const terms = (count: number) => Array(count).fill("a").join(" ");
  expect(chatSearchFits(terms(16))).toBe(true);
  expect(chatSearchFits(terms(17))).toBe(false);
  expect(chatSearchFits("é".repeat(128))).toBe(true);
  expect(chatSearchFits("é".repeat(128) + "a")).toBe(false);
  // The relay splits at U+0085 too.
  expect(chatSearchFits(Array(17).fill("a").join("\u0085"))).toBe(false);
});

it("trims a search to whole terms from the start", () => {
  const filters = "kind:ask after:2026-11-28";
  expect(trimChatSearch(filters + " " + "word".repeat(80) + " next")).toBe(filters);
  expect(trimChatSearch(Array.from({ length: 20 }, (_, i) => "w" + i).join("  "))).toBe(
    Array.from({ length: 16 }, (_, i) => "w" + i).join(" "),
  );
  expect(trimChatSearch(filters)).toBe(filters);
});
