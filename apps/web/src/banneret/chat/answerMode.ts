import type { EffectiveChatAnswerMode } from "@t3tools/contracts";

export function answerModeSentence(effective: EffectiveChatAnswerMode | undefined) {
  if (!effective) return "Answers run read only by default.";
  if (effective.source === "company") return "Company settings require read-only answers.";
  return effective.mode === "read_only"
    ? "Your settings require read-only answers."
    : "Your settings let answers use the answering thread’s permissions.";
}
