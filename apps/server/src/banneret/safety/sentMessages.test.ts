import { assert, describe, it } from "@effect/vitest";
import { ComposerContextId, MessageId, ThreadId } from "@t3tools/contracts";

import { MASKED_NOTE, UNCHECKED_NOTICE, WITHHELD_NOTICE } from "./localSecretPolicy.ts";
import { makeSentMessages, notKept } from "./sentMessages.ts";

const context = (text: string) => ({
  version: 1 as const,
  records: [
    {
      version: 1 as const,
      kind: "terminal" as const,
      contextId: ComposerContextId.make("terminal-1"),
      label: "Terminal",
      terminalId: "terminal",
      terminalLabel: "Terminal",
      lineStart: 1,
      lineEnd: 1,
      text,
    },
  ],
});

const message = (text: string, attached?: string, thread = "thread", id = "message") => ({
  threadId: ThreadId.make(thread),
  id: MessageId.make(id),
  text,
  ...(attached === undefined ? {} : { context: context(attached) }),
});

const sent = message("Use hunter2.", "export KEY=hunter2");
const stored = message(`Use [redacted].\n\n${MASKED_NOTE}`, "export KEY=[redacted]");

const holding = () => {
  const held = makeSentMessages();
  held.hold(sent, stored);
  return held;
};

describe("sent messages held for delivery", () => {
  it("gives a stored message back as it was sent", () => {
    assert.deepEqual(holding().asSent(stored), sent);
  });

  it("has only the stored message after a restart", () => {
    assert.strictEqual(makeSentMessages().asSent(stored), stored);
  });

  it("keeps what was sent when the stored message is written back, as a requeue does", () => {
    const held = holding();
    held.hold(stored, stored);
    assert.deepEqual(held.asSent(stored), sent);
  });

  it("keeps the attached text as sent when only the words are edited", () => {
    const held = holding();
    const edited = message("Never mind.", "export KEY=[redacted]");
    held.hold(edited, edited);
    assert.deepEqual(held.asSent(edited), message("Never mind.", "export KEY=hunter2"));
  });

  it("forgets what was sent when it is edited away", () => {
    const held = holding();
    const edited = message("Never mind.", "export nothing");
    held.hold(edited, edited);
    assert.strictEqual(held.asSent(edited), edited);
    assert.strictEqual(held.asSent(stored), stored);
  });

  it("holds a message that is stored as a notice because it could not be checked", () => {
    const held = makeSentMessages();
    held.hold(message("Fix the test."), message(UNCHECKED_NOTICE));
    assert.strictEqual(held.asSent(message(UNCHECKED_NOTICE)).text, "Fix the test.");
  });

  it("holds nothing when the message is stored as sent", () => {
    const held = makeSentMessages();
    const clean = message("Run the tests.");
    held.hold(clean, clean);
    assert.strictEqual(held.asSent(clean), clean);
  });

  it("gives one thread nothing that another sent", () => {
    const other = message(stored.text, "export KEY=[redacted]", "other");
    assert.strictEqual(holding().asSent(other), other);
  });

  it("drops the oldest message past its limit", () => {
    const held = makeSentMessages(2);
    for (const id of ["a", "b", "c"])
      held.hold(message(id, undefined, "thread", id), message("-", undefined, "thread", id));
    assert.deepEqual(
      ["a", "b", "c"].map((id) => held.asSent(message("-", undefined, "thread", id)).text),
      ["-", "b", "c"],
    );
  });

  it("drops the oldest messages past its length, and does not hold one longer than that", () => {
    const held = makeSentMessages(10, 100);
    const hold = (id: string, length: number) =>
      held.hold(
        message("x".repeat(length), undefined, "thread", id),
        message("-", undefined, "thread", id),
      );
    hold("a", 40);
    hold("b", 40);
    hold("c", 40);
    hold("d", 200);
    assert.deepEqual(
      ["a", "b", "c", "d"].map((id) => held.asSent(message("-", undefined, "thread", id)).text[0]),
      ["-", "x", "x", "-"],
    );
  });

  it("forgets a deleted thread's messages and keeps the others", () => {
    const held = holding();
    const other = message("-", undefined, "thread-2");
    held.hold(message("Use hunter2.", undefined, "thread-2"), other);
    held.forget(stored.threadId);
    assert.strictEqual(held.asSent(stored), stored);
    assert.strictEqual(held.asSent(other).text, "Use hunter2.");
  });

  it("calls a message not kept only when nothing of it is left", () => {
    assert.deepEqual(
      [UNCHECKED_NOTICE, WITHHELD_NOTICE, stored.text, "Fix the test."].map((text) =>
        notKept({ text }),
      ),
      [true, true, false, false],
    );
  });
});
