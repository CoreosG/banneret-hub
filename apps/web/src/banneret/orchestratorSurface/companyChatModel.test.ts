import { describe, expect, it } from "vite-plus/test";

import { waitingCount } from "./companyChatModel";

const chat = (kind: "channel" | "dm", unread: number, mentions = 0) =>
  ({ kind, me: { unread, mentions } }) as never;

describe("waitingCount", () => {
  it("counts every unread message in channels and direct messages", () => {
    expect(waitingCount([chat("channel", 3), chat("dm", 2)])).toBe(5);
  });
  it("counts a mention at least once, never twice", () => {
    expect(waitingCount([chat("channel", 5, 2)])).toBe(5);
    expect(waitingCount([chat("channel", 0, 2)])).toBe(2);
  });
  it("is nothing for quiet conversations", () => {
    expect(waitingCount([chat("channel", 0), chat("dm", 0)])).toBe(0);
    expect(waitingCount([])).toBe(0);
  });
});
