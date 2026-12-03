import { expect, it } from "vite-plus/test";
import { checkChatWrite } from "./ChatPolicy.ts";

const tooBig = "é".repeat(8193);

it.each([
  ["POST", "messages", { text: tooBig }],
  ["PATCH", "messages/m_1", { text: tooBig }],
  ["PUT", "messages/m_1/progress", { steps: [{ title: tooBig, state: "working" }] }],
  ["POST", "asks", { choices: [tooBig] }],
  ["POST", "asks/a_1/answer", { text: tooBig }],
  ["POST", "asks/a_1/decision", { reason: tooBig }],
  ["POST", "asks/a_1/confirm", { text: tooBig }],
  ["POST", "conversations", { purpose: tooBig }],
  ["PATCH", "conversations/c_1", { purpose: tooBig }],
  ["POST", "conversations/c_1/requests", { note: tooBig }],
  ["POST", "handoffs/h_1/decline", { reason: tooBig }],
] as const)("checks text before %s %s", (method, path, body) => {
  expect(checkChatWrite(undefined, method, "/relay/v1/chat/" + path, body)).toMatchObject({
    code: "too_large",
    message: "Shorten the chat text to 16384 bytes or less per field.",
  });
});

it("measures a hand-off note together and includes framing in the signed request cap", () => {
  expect(
    checkChatWrite(undefined, "POST", "/relay/v1/chat/handoffs", {
      note: { goal: "é".repeat(4096), next: "é".repeat(4097) },
    }),
  ).toMatchObject({
    code: "too_large",
    message: "Shorten the hand-off note to 16384 bytes or less.",
  });
  expect(
    checkChatWrite(undefined, "POST", "/relay/v1/chat/messages", {
      text: "Brief",
      extra: "a".repeat(1024 * 1024),
    }),
  ).toMatchObject({
    code: "too_large",
    message: "Shorten this chat write to fit within 1 MiB, including its attachments.",
  });
});
