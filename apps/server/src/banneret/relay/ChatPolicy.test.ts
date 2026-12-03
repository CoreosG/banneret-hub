import { expect, it } from "vite-plus/test";
import { CHAT_ANSWER_MODE_FLAG, CHAT_LIMITS_FLAG } from "@t3tools/contracts";
import { chatSettingsAnswerMode, checkChatWrite, makeChatPolicy } from "./ChatPolicy.ts";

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

const section = {
  id: "chat",
  kind: "chat",
  version: 1,
  flags: [CHAT_LIMITS_FLAG, CHAT_ANSWER_MODE_FLAG],
};
const limits = {
  maxTextBytes: 100,
  maxChannels: 2,
  maxManagers: 1,
  maxChannelMembers: 3,
  rate: {
    postsPerMinute: 1,
    postsPerHour: 2,
    openAsks: 1,
    hopCap: 1,
    pairPerMinute: 1,
    agentAsks: { sameQuestion: 1, declineCooloffSeconds: 1, answerMode: "read_only" },
  },
};

it.each([
  { id: undefined },
  { id: "invalid id" },
  { version: undefined },
  { version: 2 },
  { kind: "team" },
  { flags: ["configurable_limit", CHAT_ANSWER_MODE_FLAG] },
  { flags: [CHAT_LIMITS_FLAG, CHAT_ANSWER_MODE_FLAG, CHAT_LIMITS_FLAG] },
])("rejects a malformed chat section %j without changing the saved policy", (patch) => {
  const policies = makeChatPolicy();
  const me = { id: "person", machineId: "machine" };
  const signed = { me, sections: [section], chat: limits };
  const invalid = {
    ...signed,
    sections: [{ ...section, ...patch }],
    chat: {
      ...limits,
      maxTextBytes: 500,
      rate: { ...limits.rate, agentAsks: { ...limits.rate.agentAsks, answerMode: "owner_policy" } },
    },
  };
  const refresh = (body: unknown) => policies.advertise(me.machineId, me.id, body, 0);
  const current = () => policies.current(me.machineId, me.id);
  const acceptedWithoutPolicy = refresh(invalid);
  const initial = current();
  expect(refresh(signed)).toBe(true);
  const saved = current();
  expect(refresh(invalid)).toBe(false);
  expect(current()).toBe(saved);
  expect(acceptedWithoutPolicy).toBe(false);
  expect(initial).toBeUndefined();
  expect(
    chatSettingsAnswerMode(current(), { agentAsks: { answerMode: "owner_policy" } }).agentAsks,
  ).toMatchObject({ effectiveAnswerMode: { mode: "read_only", source: "company" } });
});
