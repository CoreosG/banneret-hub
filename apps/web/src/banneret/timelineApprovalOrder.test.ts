import { describe, expect, it } from "vite-plus/test";

import { timelineEntryStartsResponse } from "../components/chat/MessagesTimeline.logic";
import type { TimelineEntry } from "~/session-logic";
import { keepApprovalsInTheirTurns, readBoundary } from "./timelineApprovalOrder";

const message = (role: "user" | "assistant", runId: string | null, inputIntent?: string) =>
  ({
    kind: "message",
    message: { role, runId, ...(inputIntent && { inputIntent }) },
  }) as unknown as TimelineEntry;
const work = (itemType: string, runId: string | null) =>
  ({ kind: "work", entry: { itemType, runId } }) as unknown as TimelineEntry;

describe("where a response starts", () => {
  const samples = [
    message("user", "run-1"),
    message("user", null),
    message("user", "run-2", "steer"),
    message("user", "run-3", "promoted_queued_to_steer"),
    message("user", "run-4", "queue"),
    message("assistant", "run-5"),
    work("notification", "run-6"),
    work("notification", null),
    work("approval_request", "run-7"),
    { kind: "proposed-plan" } as unknown as TimelineEntry,
  ];

  it("agrees with the timeline's own boundary for every kind of entry", () => {
    for (const entry of samples)
      expect(readBoundary(entry) !== undefined, JSON.stringify(entry)).toBe(
        timelineEntryStartsResponse(entry),
      );
  });

  it("names the run of an entry that starts one", () => {
    expect(readBoundary(samples[0]!)).toBe("run-1");
    expect(readBoundary(samples[1]!)).toBeNull();
    expect(readBoundary(samples[6]!)).toBe("run-6");
    expect(readBoundary(samples[5]!)).toBeUndefined();
  });
});

describe("approvals in their turns", () => {
  it("puts an approval before the prompt that began the next turn, and leaves other entries alone", () => {
    const first = message("user", "run-1");
    const second = message("user", "run-2");
    const approval = work("approval_request", "run-1");
    expect(keepApprovalsInTheirTurns([first, second, approval])).toEqual([first, approval, second]);
    expect(keepApprovalsInTheirTurns([first, approval, second])).toEqual([first, approval, second]);
  });
});
