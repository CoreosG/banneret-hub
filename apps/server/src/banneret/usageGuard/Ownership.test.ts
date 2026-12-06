import { assert, it } from "@effect/vitest";
import { isOwnThread } from "./ownership.ts";

const linkOrigin = { kind: "link" } as never;

it("counts a plain chat as the workspace's own", () => {
  assert.isTrue(isOwnThread({ id: "thread-a" }, {}));
});

it("never counts a linked, delegated or guest-shared chat, even inside a project", () => {
  assert.isFalse(isOwnThread({ id: "thread-b", linkOrigin }));
  assert.isFalse(isOwnThread({ id: "thread-c", delegatedFrom: { threadId: "elsewhere" } }));
  assert.isFalse(isOwnThread({ id: "thread-d" }, { guestShare: { id: "share" } }));
});
