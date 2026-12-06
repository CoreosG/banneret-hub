import { NodeId, RunId, RuntimeRequestId, TurnItemId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import { type FakeThread, threadWithHistory } from "../../../test/fakeEnvironment";

const AT = DateTime.makeUnsafe("2026-03-17T19:12:28.000Z");

/** A one-turn thread whose agent waits on an answer to one question. */
export function threadWithQuestion(name: string, question: string): FakeThread {
  const thread = threadWithHistory(name, 1);
  const requestId = RuntimeRequestId.make(`${name}-request`);
  const id = `${name}-question`;
  return {
    ...thread,
    items: [
      ...thread.items,
      {
        id: TurnItemId.make(id),
        threadId: thread.id,
        runId: RunId.make(`${name}-run-0`),
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 2,
        status: "completed" as const,
        title: null,
        startedAt: AT,
        completedAt: AT,
        updatedAt: AT,
        type: "user_input_request",
        requestId,
        responseMode: "message",
        questions: [
          {
            id: "choice",
            header: "Choice",
            question,
            required: true,
            allowCustomAnswer: false,
            options: [{ label: "Continue", value: "continue", description: "Resume work" }],
          },
        ],
      },
    ],
    runtimeRequests: [
      {
        id: requestId,
        nodeId: NodeId.make(`${name}-node`),
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "user_input",
        status: "pending",
        responseCapability: { type: "message" },
        createdAt: AT,
        resolvedAt: null,
      },
    ],
  };
}
