import { describe, expect, it } from "vite-plus/test";

import { handoffWaiting } from "./askEnding";

describe("handoffWaiting", () => {
  const accepted = { state: "accepted", step: "waiting_take" } as const;
  const text = (h: Parameters<typeof handoffWaiting>[0]) => handoffWaiting(h)?.text;

  it("says why an offer a rule covers still waits when there is no orchestrator", () => {
    expect(text({ state: "offered", waitsForOrchestrator: "here" })).toBe(
      "No orchestrator is set up, so this hand-off waits for you to accept it.",
    );
  });

  it("says an accepted hand-off waits to be taken, not to be accepted", () => {
    expect(text({ ...accepted, waitsForOrchestrator: "here" })).toBe(
      "No orchestrator is set up, so this hand-off waits. Your Hub takes the task once you set one up.",
    );
  });

  it("points at the other machine, and claims a send only when a rule accepted", () => {
    const there = { ...accepted, waitsForOrchestrator: "elsewhere" } as const;
    expect(text({ ...there, byRule: true })).toBe(
      "No orchestrator is set up on the machine chosen to take this task, so this hand-off waits. Set one up there.",
    );
    expect(text(there)).toBe(
      "The machine chosen to take this task has no orchestrator. If you sent the task to your orchestrator, this hand-off waits until you set one up there.",
    );
  });

  it("says nothing for any other hand-off, or once it has moved on", () => {
    expect(handoffWaiting({ state: "offered" })).toBeNull();
    expect(handoffWaiting({ state: "closed", waitsForOrchestrator: "here" })).toBeNull();
  });
});
