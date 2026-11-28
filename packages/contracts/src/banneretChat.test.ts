import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

import example from "../../../docs/banneret/relay-v1/examples/chat-system-lines.json" with { type: "json" };
import { ChatMessage, ChatMessages } from "./banneretChat.ts";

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
