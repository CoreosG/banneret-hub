import { describe, expect, it } from "vite-plus/test";

import { afterMove, retriable } from "./promoteNotesView";

const note = (key: string, version = "v1") =>
  ({ key, version, text: `Note ${key}.`, about: "feedback" }) as const;

describe("after a move to Personal", () => {
  it("splits what was sent into moved and stayed", () => {
    expect(afterMove(undefined, [note("a"), note("b")], ["b"])).toEqual({
      moved: ["a"],
      stayed: [note("b")],
      tried: 2,
    });
  });

  it("keeps the earlier moves for Undo when a retry succeeds", () => {
    const first = afterMove(undefined, [note("a"), note("b")], ["b"]);
    expect(afterMove(first, [note("b", "v2")], [])).toEqual({
      moved: ["a", "b"],
      stayed: [],
      tried: 1,
    });
  });

  it("retries with the note as it reads now, and skips one that is gone", () => {
    const first = afterMove(undefined, [note("a"), note("b")], ["a", "b"]);
    expect(retriable(first, [note("b", "v2"), note("c")])).toEqual([note("b", "v2")]);
  });
});
