import type { ChatAnswerMode } from "@t3tools/contracts";

export function answerModeSentence(mode: ChatAnswerMode | undefined) {
  if (!mode) return "Answers run read only by default.";
  return mode === "read_only"
    ? "Your settings require read-only answers."
    : "Your settings let answers use the answering thread’s permissions.";
}
